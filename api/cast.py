"""Playing the listening library on other speakers.

Three ways out, all controlled from the Listen page:

* **UPnP / DLNA renderers** (smart TVs, AV receivers, network streamers,
  Sonos, BubbleUPnP, Kodi, moOde, Volumio): found with SSDP on the local
  network and driven with AVTransport (play, pause, seek, next, volume). The
  renderer fetches each song from a cast link that only reaches the queued
  songs and expires after a day.
* **Snapcast** (synchronised multi-room): Audiotheca sends the queue as PCM
  into a Snapcast server's TCP source and sets group streams and client
  volumes over its JSON-RPC control port.
* **DLNA media server**: when turned on, Audiotheca announces itself on the
  network, so TVs and DLNA apps can browse albums, artists, genres, folders and
  public playlists themselves.

Chromecast and AirPlay are started from the browser (the Remote Playback API
and Safari's AirPlay picker), using the same cast links.

Discovery uses multicast on the local network. In Docker that needs host
networking (or macvlan / Unraid's br0); in bridge mode add renderers by
address instead.
"""

from __future__ import annotations

import html
import ipaddress
import json
import os
import re
import secrets
import socket
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from audiotheca import music_index

SSDP_ADDR = ("239.255.255.250", 1900)
AVT = "urn:schemas-upnp-org:service:AVTransport:1"
RC = "urn:schemas-upnp-org:service:RenderingControl:1"
CD = "urn:schemas-upnp-org:service:ContentDirectory:1"
CM = "urn:schemas-upnp-org:service:ConnectionManager:1"
RENDERER = "urn:schemas-upnp-org:device:MediaRenderer:1"
MEDIA_SERVER = "urn:schemas-upnp-org:device:MediaServer:1"
CAST_TTL_S = 24 * 3600


# --------------------------------------------------------------------------- settings


def _settings_path() -> Path:
    return music_index.listen_dir() / "cast.json"


_DEFAULTS: dict[str, Any] = {
    "lan_url": "",  # how speakers reach this server, e.g. http://192.168.1.10:4210
    "manual_renderers": [],  # description URLs added by hand
    "snapcast_host": "",
    "snapcast_control_port": 1705,
    "snapcast_stream_port": 4953,
    "snapcast_stream_name": "Audiotheca",
    "compat_mp3": False,  # send MP3 to renderers instead of the original files
    "dlna_name": "Audiotheca",
}


def load_settings() -> dict[str, Any]:
    data = dict(_DEFAULTS)
    try:
        saved = json.loads(_settings_path().read_text(encoding="utf-8"))
        if isinstance(saved, dict):
            data.update({k: saved[k] for k in _DEFAULTS if k in saved})
    except (OSError, json.JSONDecodeError):
        pass
    if not data.get("dlna_uuid"):
        data["dlna_uuid"] = _server_uuid()
    return data


def _server_uuid() -> str:
    path = music_index.listen_dir() / ".dlna_uuid"
    try:
        value = path.read_text(encoding="utf-8").strip()
        if value:
            return value
    except OSError:
        pass
    value = str(uuid.uuid4())
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding="utf-8")
    return value


def save_settings(values: dict[str, Any]) -> dict[str, Any]:
    data = load_settings()
    if "lan_url" in values:
        url = str(values["lan_url"] or "").strip().rstrip("/")
        if url and not re.match(r"^https?://[^/\s]+$", url):
            raise ValueError("Use an address like http://192.168.1.10:4210 (no path).")
        data["lan_url"] = url
    if "manual_renderers" in values:
        urls = [str(u).strip() for u in values["manual_renderers"] or [] if str(u).strip()]
        for url in urls:
            _check_lan_url(url)
        data["manual_renderers"] = urls[:32]
    if "snapcast_host" in values:
        host = str(values["snapcast_host"] or "").strip()
        if host and not re.match(r"^[A-Za-z0-9.\-:\[\]]+$", host):
            raise ValueError("That Snapcast host name is not valid.")
        data["snapcast_host"] = host
    for key in ("snapcast_control_port", "snapcast_stream_port"):
        if key in values:
            port = int(values[key])
            if not 1 <= port <= 65535:
                raise ValueError("Ports are 1 to 65535.")
            data[key] = port
    for key in ("snapcast_stream_name", "dlna_name"):
        if key in values:
            data[key] = " ".join(str(values[key] or "").split())[:64] or _DEFAULTS[key]
    if "compat_mp3" in values:
        data["compat_mp3"] = bool(values["compat_mp3"])
    path = _settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    saved = {k: data[k] for k in _DEFAULTS}
    path.write_text(json.dumps(saved, indent=2), encoding="utf-8")
    return data


def _is_lan_ip(host: str) -> bool:
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return ip.is_private or ip.is_link_local or ip.is_loopback


def _check_lan_url(url: str) -> str:
    """Only talk UPnP to addresses on the local network (never a public host)."""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "http" or not parsed.hostname:
        raise ValueError("Speaker addresses look like http://192.168.1.20:49152/description.xml")
    if not _is_lan_ip(parsed.hostname):
        raise ValueError("Speakers must be on the local network (a 10.x, 172.16-31.x or 192.168.x address).")
    return url


def _lan_get(url: str, *, timeout: float = 4.0, limit: int = 512 * 1024) -> bytes:
    _check_lan_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": "Audiotheca UPnP"})
    # A direct LAN request: no proxies, no redirects to elsewhere.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=timeout) as response:
        final = response.geturl()
        _check_lan_url(final)
        return response.read(limit)


# --------------------------------------------------------------------------- renderer discovery


_renderers: dict[str, dict[str, Any]] = {}
_renderers_lock = threading.Lock()
_last_discovery = 0.0


def _ssdp_search(target: str, wait: float = 2.0) -> list[tuple[str, str]]:
    """M-SEARCH on the LAN; returns (location, source ip) pairs."""
    message = (
        "M-SEARCH * HTTP/1.1\r\n"
        f"HOST: {SSDP_ADDR[0]}:{SSDP_ADDR[1]}\r\n"
        'MAN: "ssdp:discover"\r\n'
        f"MX: {max(1, int(wait))}\r\n"
        f"ST: {target}\r\n\r\n"
    ).encode("ascii")
    found: list[tuple[str, str]] = []
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(0.3)
        for _ in range(2):
            sock.sendto(message, SSDP_ADDR)
        deadline = time.monotonic() + wait
        while time.monotonic() < deadline:
            try:
                data, addr = sock.recvfrom(8192)
            except socket.timeout:
                continue
            except OSError:
                break
            match = re.search(rb"(?im)^location:\s*(\S+)", data)
            if match:
                found.append((match.group(1).decode("ascii", "replace"), addr[0]))
    except OSError:
        pass
    finally:
        sock.close()
    return found


def _parse_description(location: str, data: bytes) -> dict[str, Any] | None:
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return None
    ns = {"d": "urn:schemas-upnp-org:device-1-0"}
    base = location
    url_base = root.find("d:URLBase", ns)
    if url_base is not None and url_base.text:
        base = url_base.text.strip()
    for device in root.iter("{urn:schemas-upnp-org:device-1-0}device"):
        device_type = (device.findtext("d:deviceType", default="", namespaces=ns) or "").strip()
        services: dict[str, str] = {}
        for service in device.findall("d:serviceList/d:service", ns):
            kind = (service.findtext("d:serviceType", default="", namespaces=ns) or "").strip()
            control = (service.findtext("d:controlURL", default="", namespaces=ns) or "").strip()
            if kind.startswith("urn:schemas-upnp-org:service:AVTransport:"):
                services["avt"] = urllib.parse.urljoin(base, control)
                services["avt_type"] = kind
            elif kind.startswith("urn:schemas-upnp-org:service:RenderingControl:"):
                services["rc"] = urllib.parse.urljoin(base, control)
                services["rc_type"] = kind
        if "avt" in services:
            udn = (device.findtext("d:UDN", default="", namespaces=ns) or location).strip()
            return {
                "id": "upnp:" + re.sub(r"[^A-Za-z0-9:_-]", "", udn)[:80],
                "kind": "upnp",
                "name": (device.findtext("d:friendlyName", default="", namespaces=ns) or "Speaker").strip()[:120],
                "model": " ".join(
                    filter(None, [
                        (device.findtext("d:manufacturer", default="", namespaces=ns) or "").strip(),
                        (device.findtext("d:modelName", default="", namespaces=ns) or "").strip(),
                    ])
                )[:120],
                "type": device_type,
                "location": location,
                **services,
            }
    return None


def discover_renderers(*, force: bool = False) -> list[dict[str, Any]]:
    global _last_discovery
    now = time.monotonic()
    if force or now - _last_discovery > 30:
        _last_discovery = now
        locations = _ssdp_search(RENDERER) + _ssdp_search("urn:schemas-upnp-org:service:AVTransport:1", 1.0)
        locations += [(url, urllib.parse.urlparse(url).hostname or "") for url in load_settings()["manual_renderers"]]
        seen: set[str] = set()
        for location, source in locations:
            if location in seen:
                continue
            seen.add(location)
            host = urllib.parse.urlparse(location).hostname or ""
            # The description must come from the device that answered.
            if source and host != source:
                continue
            try:
                info = _parse_description(location, _lan_get(location))
            except Exception:  # noqa: BLE001 — a speaker that won't answer is skipped
                continue
            if info:
                with _renderers_lock:
                    _renderers[info["id"]] = {**info, "seen_at": time.time()}
    with _renderers_lock:
        return sorted(_renderers.values(), key=lambda r: r["name"].casefold())


def renderer(renderer_id: str) -> dict[str, Any] | None:
    with _renderers_lock:
        return _renderers.get(renderer_id)


# --------------------------------------------------------------------------- SOAP


def _soap(url: str, service: str, action: str, args: dict[str, Any], timeout: float = 5.0) -> dict[str, str]:
    _check_lan_url(url)
    body = "".join(f"<{k}>{html.escape(str(v))}</{k}>" for k, v in args.items())
    envelope = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
        f'<s:Body><u:{action} xmlns:u="{service}">{body}</u:{action}></s:Body></s:Envelope>'
    ).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=envelope,
        headers={"Content-Type": 'text/xml; charset="utf-8"', "SOAPACTION": f'"{service}#{action}"', "User-Agent": "Audiotheca UPnP"},
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            data = response.read(256 * 1024)
    except urllib.error.HTTPError as exc:
        detail = exc.read(4096).decode("utf-8", "replace")
        match = re.search(r"<errorDescription>(.*?)</errorDescription>", detail)
        raise RuntimeError(f"The speaker refused {action}: {match.group(1) if match else exc.code}") from exc
    out: dict[str, str] = {}
    try:
        root = ET.fromstring(data)
        for node in root.iter():
            if node.tag.endswith("Response"):
                for child in node:
                    out[child.tag.split("}")[-1]] = child.text or ""
    except ET.ParseError:
        pass
    return out


def didl_for(track: dict[str, Any], url: str, mime: str, cover_url: str = "") -> str:
    duration = float(track.get("duration") or 0)
    hours, rest = divmod(int(duration), 3600)
    minutes, seconds = divmod(rest, 60)
    res_attrs = f'protocolInfo="http-get:*:{mime}:*" duration="{hours}:{minutes:02d}:{seconds:02d}.000"'
    if track.get("size"):
        res_attrs += f' size="{int(track["size"])}"'
    art = f"<upnp:albumArtURI>{html.escape(cover_url)}</upnp:albumArtURI>" if cover_url else ""
    return (
        '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" '
        'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
        f'<item id="{html.escape(track["id"])}" parentID="0" restricted="1">'
        f"<dc:title>{html.escape(track.get('title') or '')}</dc:title>"
        f"<upnp:artist>{html.escape(track.get('artist') or '')}</upnp:artist>"
        f"<dc:creator>{html.escape(track.get('artist') or '')}</dc:creator>"
        f"<upnp:album>{html.escape(track.get('album') or '')}</upnp:album>{art}"
        "<upnp:class>object.item.audioItem.musicTrack</upnp:class>"
        f"<res {res_attrs}>{html.escape(url)}</res></item></DIDL-Lite>"
    )


def _parse_time(text: str) -> float:
    parts = (text or "0").split(":")
    try:
        total = 0.0
        for part in parts:
            total = total * 60 + float(part)
        return total
    except ValueError:
        return 0.0


def _fmt_time(seconds: float) -> str:
    seconds = max(0, int(seconds))
    return f"{seconds // 3600}:{(seconds % 3600) // 60:02d}:{seconds % 60:02d}"


# --------------------------------------------------------------------------- cast links


_casts: dict[str, dict[str, Any]] = {}
_casts_lock = threading.Lock()


def new_cast_token(track_ids: list[str], storage_key: str) -> str:
    token = secrets.token_urlsafe(18)
    now = time.time()
    with _casts_lock:
        for key in [k for k, v in _casts.items() if v["expires"] < now]:
            _casts.pop(key, None)
        _casts[token] = {"track_ids": set(track_ids), "storage_key": storage_key, "expires": now + CAST_TTL_S}
    return token


def extend_cast_token(token: str, track_ids: list[str]) -> None:
    with _casts_lock:
        entry = _casts.get(token)
        if entry:
            entry["track_ids"].update(track_ids)
            entry["expires"] = time.time() + CAST_TTL_S


def cast_allows(token: str, track_id: str) -> bool:
    with _casts_lock:
        entry = _casts.get(token)
        return bool(entry and entry["expires"] > time.time() and track_id in entry["track_ids"])


def cast_url(base: str, token: str, track: dict[str, Any], *, mp3: bool) -> tuple[str, str]:
    suffix = "mp3" if mp3 else track["suffix"]
    mime = "audio/mpeg" if mp3 else music_index.LISTEN_MIME_BY_SUFFIX.get("." + track["suffix"], "audio/mpeg")
    return f"{base}/cast/{token}/{track['id']}.{suffix}", mime


# --------------------------------------------------------------------------- renderer sessions


class RendererSession:
    """A queue playing on one UPnP renderer; a thread moves it to the next song."""

    def __init__(self, info: dict[str, Any], base_url: str, storage_key: str) -> None:
        self.info = info
        self.base = base_url.rstrip("/")
        self.storage_key = storage_key
        self.queue: list[str] = []
        self.index = -1
        self.token = ""
        self.state = "STOPPED"
        self.position = 0.0
        self.duration = 0.0
        self.volume: int | None = None
        self.error = ""
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._next_set = -1
        self._lock = threading.RLock()

    def _avt(self, action: str, **args: Any) -> dict[str, str]:
        return _soap(self.info["avt"], self.info.get("avt_type", AVT), action, {"InstanceID": 0, **args})

    def _uri(self, index: int) -> tuple[str, str]:
        track = music_index.get_track(self.queue[index])
        if track is None:
            raise RuntimeError("A queued song is no longer in the library.")
        mp3 = bool(load_settings().get("compat_mp3"))
        url, mime = cast_url(self.base, self.token, track, mp3=mp3)
        cover = f"{self.base}/cast/{self.token}/cover/{track['id']}" if track.get("cover") else ""
        return url, didl_for(track, url, mime, cover)

    def play(self, track_ids: list[str], index: int = 0, position: float = 0.0) -> None:
        with self._lock:
            self.queue = list(track_ids)
            self.index = max(0, min(index, len(self.queue) - 1))
            self.token = new_cast_token(self.queue, self.storage_key)
            self._load(self.index, position)
        self._ensure_thread()

    def _load(self, index: int, position: float = 0.0) -> None:
        url, meta = self._uri(index)
        try:
            self._avt("Stop")
        except Exception:  # noqa: BLE001 — many renderers refuse Stop when idle
            pass
        self._avt("SetAVTransportURI", CurrentURI=url, CurrentURIMetaData=meta)
        self._avt("Play", Speed=1)
        self.index = index
        self._next_set = -1
        self.error = ""
        if position > 1:
            time.sleep(0.8)
            try:
                self._avt("Seek", Unit="REL_TIME", Target=_fmt_time(position))
            except Exception:  # noqa: BLE001
                pass
        self._queue_next()

    def _queue_next(self) -> None:
        """Hand the renderer the next song ahead of time (gapless where it supports it)."""
        nxt = self.index + 1
        if nxt >= len(self.queue) or self._next_set == nxt:
            return
        try:
            url, meta = self._uri(nxt)
            self._avt("SetNextAVTransportURI", NextURI=url, NextURIMetaData=meta)
            self._next_set = nxt
        except Exception:  # noqa: BLE001 — optional action
            self._next_set = -2

    def control(self, action: str, value: float | None = None) -> None:
        with self._lock:
            if action == "pause":
                self._avt("Pause")
            elif action == "play":
                self._avt("Play", Speed=1)
            elif action == "stop":
                self._avt("Stop")
                self._stop.set()
            elif action == "next" and self.index + 1 < len(self.queue):
                self._load(self.index + 1)
            elif action == "previous":
                self._load(max(0, self.index - 1) if self.position < 4 else self.index)
            elif action == "seek" and value is not None:
                self._avt("Seek", Unit="REL_TIME", Target=_fmt_time(value))
            elif action == "jump" and value is not None and 0 <= int(value) < len(self.queue):
                self._load(int(value))
            elif action == "volume" and value is not None and self.info.get("rc"):
                level = max(0, min(100, int(value)))
                _soap(self.info["rc"], self.info.get("rc_type", RC), "SetVolume",
                      {"InstanceID": 0, "Channel": "Master", "DesiredVolume": level})
                self.volume = level

    def poll(self) -> None:
        info = self._avt("GetTransportInfo")
        state = info.get("CurrentTransportState", "")
        pos = self._avt("GetPositionInfo")
        uri = pos.get("TrackURI", "")
        self.position = _parse_time(pos.get("RelTime", "0"))
        self.duration = _parse_time(pos.get("TrackDuration", "0"))
        # The renderer moved on by itself (SetNextAVTransportURI worked).
        if self.token and uri and self.index + 1 < len(self.queue) and f"/{self.queue[self.index + 1]}." in uri:
            self.index += 1
            self._queue_next()
        previous = self.state
        self.state = state or self.state
        if previous == "PLAYING" and state in {"STOPPED", "NO_MEDIA_PRESENT"} and not self._stop.is_set():
            if self.index + 1 < len(self.queue):
                self._load(self.index + 1)
            else:
                self._stop.set()
        if self.info.get("rc") and self.volume is None:
            try:
                got = _soap(self.info["rc"], self.info.get("rc_type", RC), "GetVolume", {"InstanceID": 0, "Channel": "Master"})
                self.volume = int(got.get("CurrentVolume", "0") or 0)
            except Exception:  # noqa: BLE001
                self.volume = -1

    def _ensure_thread(self) -> None:
        self._stop.clear()
        if self._thread and self._thread.is_alive():
            return

        def run() -> None:
            while not self._stop.wait(2.0):
                try:
                    with self._lock:
                        self.poll()
                except Exception as exc:  # noqa: BLE001
                    self.error = str(exc)[:200]

        self._thread = threading.Thread(target=run, name=f"upnp-{self.info['name']}", daemon=True)
        self._thread.start()

    def status(self) -> dict[str, Any]:
        track = music_index.get_track(self.queue[self.index]) if 0 <= self.index < len(self.queue) else None
        return {
            "device": self.info["id"],
            "name": self.info["name"],
            "state": self.state,
            "index": self.index,
            "queue": self.queue,
            "position": self.position,
            "duration": self.duration or (track or {}).get("duration") or 0,
            "track": {"id": track["id"], "title": track["title"], "artist": track["artist"], "album_id": track["album_id"]} if track else None,
            "volume": self.volume,
            "error": self.error,
        }


_sessions: dict[str, RendererSession] = {}


def start_renderer(renderer_id: str, track_ids: list[str], *, index: int, position: float, base_url: str, storage_key: str) -> dict[str, Any]:
    info = renderer(renderer_id)
    if info is None:
        discover_renderers(force=True)
        info = renderer(renderer_id)
    if info is None:
        raise LookupError("That speaker is not on the network right now.")
    base = load_settings().get("lan_url") or base_url
    session = _sessions.get(renderer_id)
    if session is None or session.base != base.rstrip("/"):
        session = _sessions[renderer_id] = RendererSession(info, base, storage_key)
    session.play(track_ids, index, position)
    return session.status()


def renderer_session(renderer_id: str) -> RendererSession | None:
    return _sessions.get(renderer_id)


# --------------------------------------------------------------------------- Snapcast


def _snap_rpc(method: str, params: dict[str, Any] | None = None, timeout: float = 4.0) -> Any:
    settings = load_settings()
    host = settings.get("snapcast_host")
    if not host:
        raise LookupError("Set the Snapcast server address first.")
    request = json.dumps({"id": 1, "jsonrpc": "2.0", "method": method, **({"params": params} if params else {})}) + "\r\n"
    with socket.create_connection((host, int(settings["snapcast_control_port"])), timeout=timeout) as sock:
        sock.sendall(request.encode("utf-8"))
        buffer = b""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            chunk = sock.recv(65536)
            if not chunk:
                break
            buffer += chunk
            for line in buffer.split(b"\n"):
                if not line.strip():
                    continue
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                if message.get("id") == 1:
                    if "error" in message:
                        raise RuntimeError(str(message["error"].get("message") or message["error"]))
                    return message.get("result")
    raise RuntimeError("The Snapcast server did not answer.")


def snapcast_status() -> dict[str, Any]:
    result = _snap_rpc("Server.GetStatus")
    server = (result or {}).get("server", {})
    groups = []
    for group in server.get("groups", []):
        groups.append({
            "id": group.get("id"),
            "name": group.get("name") or "",
            "stream_id": group.get("stream_id"),
            "muted": bool(group.get("muted")),
            "clients": [
                {
                    "id": c.get("id"),
                    "name": (c.get("config", {}) or {}).get("name") or (c.get("host", {}) or {}).get("name") or c.get("id"),
                    "connected": bool(c.get("connected")),
                    "volume": ((c.get("config", {}) or {}).get("volume", {}) or {}).get("percent", 0),
                    "muted": bool(((c.get("config", {}) or {}).get("volume", {}) or {}).get("muted")),
                    "latency": (c.get("config", {}) or {}).get("latency", 0),
                }
                for c in group.get("clients", [])
            ],
        })
    streams = [{"id": s.get("id"), "status": s.get("status"), "uri": (s.get("uri") or {}).get("raw", "")} for s in server.get("streams", [])]
    return {"groups": groups, "streams": streams, "playing": _snap_player.status()}


def snapcast_control(action: str, target: str, value: Any = None) -> Any:
    if action == "client_volume":
        return _snap_rpc("Client.SetVolume", {"id": target, "volume": {"percent": max(0, min(100, int(value))), "muted": False}})
    if action == "client_mute":
        return _snap_rpc("Client.SetVolume", {"id": target, "volume": {"muted": bool(value)}})
    if action == "client_latency":
        return _snap_rpc("Client.SetLatency", {"id": target, "latency": int(value)})
    if action == "group_mute":
        return _snap_rpc("Group.SetMute", {"id": target, "mute": bool(value)})
    if action == "group_stream":
        return _snap_rpc("Group.SetStream", {"id": target, "stream_id": str(value)})
    if action == "group_clients":
        return _snap_rpc("Group.SetClients", {"id": target, "clients": [str(c) for c in value or []]})
    if action == "group_name":
        return _snap_rpc("Group.SetName", {"id": target, "name": str(value)[:64]})
    raise ValueError("Unknown Snapcast action")


class SnapcastPlayer:
    """Feeds the queue, as 48 kHz 16-bit stereo PCM, into Snapcast's TCP source."""

    def __init__(self) -> None:
        self.queue: list[str] = []
        self.index = -1
        self.started_at = 0.0
        self.paused = False
        self.error = ""
        self._stop = threading.Event()
        self._skip = threading.Event()
        self._thread: threading.Thread | None = None
        self._proc: subprocess.Popen[bytes] | None = None
        self._offset = 0.0

    def play(self, track_ids: list[str], index: int = 0, position: float = 0.0) -> None:
        self.stop()
        self.queue = list(track_ids)
        self.index = max(0, min(index, len(self.queue) - 1))
        self._offset = position
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="snapcast-feed", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        from api.listen_media import ffmpeg_path, track_file

        settings = load_settings()
        ffmpeg = ffmpeg_path()
        if not ffmpeg:
            self.error = "Sending to Snapcast needs ffmpeg on the server."
            return
        try:
            sock = socket.create_connection((settings["snapcast_host"], int(settings["snapcast_stream_port"])), timeout=5)
        except OSError as exc:
            self.error = (
                f"Could not reach the Snapcast TCP source: {exc}. Add "
                f"source = tcp://0.0.0.0:{settings['snapcast_stream_port']}?name={settings['snapcast_stream_name']}&mode=server "
                "to snapserver.conf."
            )
            return
        self.error = ""
        try:
            while not self._stop.is_set() and 0 <= self.index < len(self.queue):
                track = music_index.get_track(self.queue[self.index])
                if track is None:
                    self.index += 1
                    continue
                cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-re"]
                if self._offset > 0:
                    cmd += ["-ss", f"{self._offset:.2f}"]
                cmd += ["-i", str(track_file(track)), "-vn", "-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1"]
                self.started_at = time.time() - self._offset
                self._offset = 0.0
                self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                assert self._proc.stdout is not None
                while not self._stop.is_set() and not self._skip.is_set():
                    if self.paused:
                        time.sleep(0.1)
                        continue
                    chunk = self._proc.stdout.read(19200)  # 100 ms
                    if not chunk:
                        break
                    sock.sendall(chunk)
                if self._proc.poll() is None:
                    self._proc.kill()
                self._proc.wait(timeout=5)
                if self._skip.is_set():
                    self._skip.clear()
                    continue
                self.index += 1
        except OSError as exc:
            self.error = f"Snapcast stopped: {exc}"
        finally:
            sock.close()
            if self._proc and self._proc.poll() is None:
                self._proc.kill()

    def jump(self, index: int) -> None:
        if 0 <= index < len(self.queue):
            self.index = index - 0
            self._skip.set()

    def next(self) -> None:
        self.jump(self.index + 1)

    def previous(self) -> None:
        self.jump(max(0, self.index - 1))

    def stop(self) -> None:
        self._stop.set()
        if self._proc and self._proc.poll() is None:
            self._proc.kill()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=3)
        self._thread = None

    def status(self) -> dict[str, Any]:
        playing = bool(self._thread and self._thread.is_alive())
        track = music_index.get_track(self.queue[self.index]) if playing and 0 <= self.index < len(self.queue) else None
        return {
            "playing": playing and not self.paused,
            "paused": self.paused,
            "index": self.index,
            "queue": self.queue,
            "position": time.time() - self.started_at if playing else 0,
            "track": {"id": track["id"], "title": track["title"], "artist": track["artist"], "album_id": track["album_id"]} if track else None,
            "error": self.error,
        }


_snap_player = SnapcastPlayer()


def snapcast_player() -> SnapcastPlayer:
    return _snap_player
