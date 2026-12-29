"""Events out: webhooks, MQTT and Home Assistant.

Other parts of Audiotheca call :func:`emit` when something happens (a song
starts, a scan finishes, a share link is made). Each event goes, on a
background thread, to:

* every enabled webhook whose event filter matches, as a JSON POST signed with
  HMAC-SHA256 (header ``X-Audiotheca-Signature: sha256=<hex>``);
* an MQTT broker, as ``<prefix>/event/<name>`` plus retained state topics
  (``<prefix>/now_playing``, ``<prefix>/scan``);
* Home Assistant, through MQTT discovery, so sensors appear on their own;
* extensions that define ``on_event(name, data)``.

Nothing is sent in air-gap mode. Only admins can change the settings.
"""

from __future__ import annotations

import fnmatch
import hashlib
import hmac
import json
import logging
import queue
import secrets
import socket
import ssl
import struct
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from api.paths import report_dir
from audiotheca.local_storage import read_json, write_json

log = logging.getLogger("audiotheca.events")

#: Every event Audiotheca sends, with a short description for the settings page.
EVENTS: dict[str, str] = {
    "listen.now_playing": "A song started playing (web player or a connected app)",
    "listen.scrobble": "A song was played long enough to count",
    "listen.share_created": "Someone made a share link",
    "listen.scan_finished": "The listening library finished indexing",
    "podcast.episode_downloaded": "A podcast episode finished downloading",
    "scan.finished": "A library scan run finished",
    "backup.finished": "An automatic backup finished",
    "test": "A test event from the settings page",
}

_TIMEOUT_S = 8.0
_HISTORY_MAX = 50


def _config_path() -> Path:
    return report_dir() / "events.json"


def _defaults() -> dict[str, Any]:
    return {
        "version": 1,
        "webhooks": [],
        "mqtt": {
            "enabled": False, "host": "", "port": 1883, "tls": False, "username": "", "password": "",
            "prefix": "audiotheca", "ha_discovery": True, "ha_prefix": "homeassistant", "events": ["*"],
        },
    }


def load_config() -> dict[str, Any]:
    data = read_json(_config_path(), _defaults(), known_only=True)
    mqtt = {**_defaults()["mqtt"], **(data.get("mqtt") or {})}
    return {**data, "mqtt": mqtt, "webhooks": list(data.get("webhooks") or [])}


def public_config() -> dict[str, Any]:
    config = load_config()
    hooks = []
    for hook in config["webhooks"]:
        parsed = urlparse(str(hook.get("url", "")))
        hooks.append({**{k: v for k, v in hook.items() if k not in {"url", "secret"}},
                      "url_masked": f"{parsed.scheme}://{parsed.hostname or ''}{'/…' if parsed.path not in {'', '/'} else ''}",
                      "has_secret": bool(hook.get("secret"))})
    mqtt = {k: v for k, v in config["mqtt"].items() if k != "password"}
    mqtt["has_password"] = bool(config["mqtt"].get("password"))
    return {"webhooks": hooks, "mqtt": mqtt, "events": EVENTS, "history": history()}


def _check_patterns(patterns: Any) -> list[str]:
    out = []
    for item in patterns if isinstance(patterns, list) else ["*"]:
        text = str(item).strip()
        if text and len(text) <= 64 and all(c.isalnum() or c in "._*-" for c in text):
            out.append(text)
    return out or ["*"]


def add_webhook(name: str, url: str, events: list[str] | None = None, *, secret: str | None = None) -> dict[str, Any]:
    url = (url or "").strip()
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("Use an http:// or https:// address.")
    if parsed.username or parsed.password:
        raise ValueError("Put tokens in the path or use the signing secret, not in the address.")
    config = load_config()
    if len(config["webhooks"]) >= 32:
        raise ValueError("At most 32 webhooks.")
    hook = {
        "id": secrets.token_hex(6),
        "name": " ".join(str(name or parsed.hostname).split())[:64],
        "url": url,
        "events": _check_patterns(events),
        "secret": secret if secret is not None else secrets.token_urlsafe(24),
        "enabled": True,
    }
    config["webhooks"].append(hook)
    write_json(_config_path(), config)
    return hook


def update_webhook(hook_id: str, values: dict[str, Any]) -> bool:
    config = load_config()
    for hook in config["webhooks"]:
        if hook.get("id") == hook_id:
            if "enabled" in values:
                hook["enabled"] = bool(values["enabled"])
            if "name" in values:
                hook["name"] = " ".join(str(values["name"]).split())[:64] or hook["name"]
            if "events" in values:
                hook["events"] = _check_patterns(values["events"])
            if values.get("new_secret"):
                hook["secret"] = secrets.token_urlsafe(24)
            write_json(_config_path(), config)
            return True
    return False


def webhook_secret(hook_id: str) -> str | None:
    for hook in load_config()["webhooks"]:
        if hook.get("id") == hook_id:
            return str(hook.get("secret") or "")
    return None


def remove_webhook(hook_id: str) -> bool:
    config = load_config()
    kept = [h for h in config["webhooks"] if h.get("id") != hook_id]
    if len(kept) == len(config["webhooks"]):
        return False
    config["webhooks"] = kept
    write_json(_config_path(), config)
    return True


def save_mqtt(values: dict[str, Any]) -> dict[str, Any]:
    config = load_config()
    mqtt = config["mqtt"]
    for key in ("enabled", "tls", "ha_discovery"):
        if key in values:
            mqtt[key] = bool(values[key])
    if "host" in values:
        host = str(values["host"] or "").strip()
        if host and not all(c.isalnum() or c in ".-:[]" for c in host):
            raise ValueError("That broker host name is not valid.")
        mqtt["host"] = host
    if "port" in values:
        port = int(values["port"])
        if not 1 <= port <= 65535:
            raise ValueError("Ports are 1 to 65535.")
        mqtt["port"] = port
    if "username" in values:
        mqtt["username"] = str(values["username"] or "")[:128]
    if values.get("password") is not None and values.get("password") != "":
        mqtt["password"] = str(values["password"])[:256]
    if values.get("clear_password"):
        mqtt["password"] = ""
    for key in ("prefix", "ha_prefix"):
        if key in values:
            text = str(values[key] or "").strip().strip("/")
            if not text or any(c in text for c in "#+ ") or len(text) > 64:
                raise ValueError("Topic prefixes can't be empty or contain #, + or spaces.")
            mqtt[key] = text
    if "events" in values:
        mqtt["events"] = _check_patterns(values["events"])
    write_json(_config_path(), config)
    _discovery_sent.clear()
    return public_config()["mqtt"]


# --------------------------------------------------------------------------- history


_history: list[dict[str, Any]] = []
_history_lock = threading.Lock()


def _record(event: str, target: str, ok: bool, detail: str = "") -> None:
    with _history_lock:
        _history.insert(0, {"ts": time.time(), "event": event, "target": target, "ok": ok, "detail": detail[:200]})
        del _history[_HISTORY_MAX:]


def history() -> list[dict[str, Any]]:
    with _history_lock:
        return list(_history)


# --------------------------------------------------------------------------- sending


def _matches(name: str, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatchcase(name, p) for p in patterns or ["*"])


def sign(secret: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def _post_webhook(hook: dict[str, Any], payload: dict[str, Any]) -> None:
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "Audiotheca-Events/1.0",
        "X-Audiotheca-Event": payload["event"],
        "X-Audiotheca-Delivery": payload["id"],
    }
    if hook.get("secret"):
        headers["X-Audiotheca-Signature"] = sign(str(hook["secret"]), body)
    req = Request(str(hook["url"]), data=body, headers=headers, method="POST")
    with urlopen(req, timeout=_TIMEOUT_S) as resp:  # noqa: S310 - http(s) checked when added; admin-set
        if resp.status >= 300:
            raise RuntimeError(f"HTTP {resp.status}")


# ---- a minimal MQTT 3.1.1 publisher (QoS 0), so no extra package is needed


def _mqtt_str(text: str) -> bytes:
    data = text.encode("utf-8")
    return struct.pack("!H", len(data)) + data


def _mqtt_len(n: int) -> bytes:
    out = bytearray()
    while True:
        byte = n % 128
        n //= 128
        out.append(byte | (0x80 if n else 0))
        if not n:
            return bytes(out)


def mqtt_packets(client_id: str, messages: list[tuple[str, bytes, bool]], username: str = "", password: str = "") -> tuple[bytes, bytes]:
    """(CONNECT, PUBLISH... + DISCONNECT) as bytes; PUBLISH is QoS 0, optionally retained."""
    flags = 0x02  # clean session
    payload = _mqtt_str(client_id)
    if username:
        flags |= 0x80
        payload += _mqtt_str(username)
        if password:
            flags |= 0x40
            payload += _mqtt_str(password)
    variable = _mqtt_str("MQTT") + bytes([4, flags]) + struct.pack("!H", 30)
    body = variable + payload
    connect = bytes([0x10]) + _mqtt_len(len(body)) + body
    out = b""
    for topic, data, retain in messages:
        pub = _mqtt_str(topic) + data
        out += bytes([0x30 | (0x01 if retain else 0)]) + _mqtt_len(len(pub)) + pub
    out += bytes([0xE0, 0x00])
    return connect, out


def _mqtt_send(mqtt: dict[str, Any], messages: list[tuple[str, bytes, bool]]) -> None:
    host = str(mqtt.get("host") or "")
    if not host or not messages:
        return
    sock = socket.create_connection((host, int(mqtt.get("port") or 1883)), timeout=_TIMEOUT_S)
    try:
        if mqtt.get("tls"):
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
        connect, rest = mqtt_packets(f"audiotheca-{secrets.token_hex(4)}", messages, str(mqtt.get("username") or ""),
                                     str(mqtt.get("password") or ""))
        sock.sendall(connect)
        ack = sock.recv(4)
        if len(ack) < 4 or ack[0] != 0x20:
            raise RuntimeError("The broker did not accept the connection.")
        if ack[3] != 0:
            reasons = {1: "protocol", 2: "client id", 3: "server unavailable", 4: "bad user name or password", 5: "not authorised"}
            raise RuntimeError(f"The broker refused: {reasons.get(ack[3], ack[3])}.")
        sock.sendall(rest)
    finally:
        try:
            sock.close()
        except OSError:
            pass


_discovery_sent = threading.Event()


def ha_discovery_messages(mqtt: dict[str, Any]) -> list[tuple[str, bytes, bool]]:
    """Home Assistant MQTT discovery: a device with now-playing and library sensors."""
    prefix = mqtt["prefix"]
    ha = mqtt["ha_prefix"]
    device = {"identifiers": ["audiotheca"], "name": "Audiotheca", "manufacturer": "Audiotheca", "model": "Audio library"}
    sensors = [
        ("now_playing", "Now playing", f"{prefix}/now_playing", "{{ value_json.title }}", "mdi:music", f"{prefix}/now_playing"),
        ("now_playing_artist", "Now playing artist", f"{prefix}/now_playing", "{{ value_json.artist }}", "mdi:account-music", None),
        ("listener", "Listener", f"{prefix}/now_playing", "{{ value_json.user }}", "mdi:account", None),
        ("last_scan", "Last library scan", f"{prefix}/scan", "{{ value_json.status }}", "mdi:folder-search", f"{prefix}/scan"),
        ("last_event", "Last event", f"{prefix}/last_event", "{{ value_json.event }}", "mdi:bell", f"{prefix}/last_event"),
    ]
    out = []
    for key, name, topic, template, icon, attrs in sensors:
        config: dict[str, Any] = {
            "name": name, "unique_id": f"audiotheca_{key}", "object_id": f"audiotheca_{key}", "state_topic": topic,
            "value_template": template, "icon": icon, "device": device,
        }
        if attrs:
            config["json_attributes_topic"] = attrs
        out.append((f"{ha}/sensor/audiotheca/{key}/config", json.dumps(config).encode("utf-8"), True))
    return out


def _mqtt_messages(mqtt: dict[str, Any], payload: dict[str, Any]) -> list[tuple[str, bytes, bool]]:
    prefix = mqtt["prefix"]
    name = payload["event"]
    data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    messages = [(f"{prefix}/event/{name.replace('.', '/')}", data, False), (f"{prefix}/last_event", data, True)]
    info = payload.get("data") or {}
    if name == "listen.now_playing":
        state = {"title": info.get("title", ""), "artist": info.get("artist", ""), "album": info.get("album", ""),
                 "user": info.get("user", ""), "track_id": info.get("track_id", ""), "ts": payload["ts"]}
        messages.append((f"{prefix}/now_playing", json.dumps(state).encode("utf-8"), True))
    elif name in {"scan.finished", "listen.scan_finished"}:
        messages.append((f"{prefix}/scan", json.dumps({"status": info.get("status", "done"), **info, "ts": payload["ts"]}).encode("utf-8"), True))
    if mqtt.get("ha_discovery") and not _discovery_sent.is_set():
        messages = ha_discovery_messages(mqtt) + messages
        _discovery_sent.set()
    return messages


def deliver(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Send one event everywhere it should go (runs on the worker thread)."""
    from audiotheca.runtime_policy import is_air_gap

    if is_air_gap():
        return []
    name = payload["event"]
    config = load_config()
    results = []
    for hook in config["webhooks"]:
        if not hook.get("enabled") or not _matches(name, hook.get("events") or ["*"]):
            continue
        try:
            _post_webhook(hook, payload)
            results.append({"target": hook["name"], "ok": True})
            _record(name, hook["name"], True)
        except Exception as exc:  # noqa: BLE001
            results.append({"target": hook["name"], "ok": False, "error": str(exc)[:200]})
            _record(name, hook["name"], False, str(exc))
    mqtt = config["mqtt"]
    if mqtt.get("enabled") and mqtt.get("host") and _matches(name, mqtt.get("events") or ["*"]):
        try:
            _mqtt_send(mqtt, _mqtt_messages(mqtt, payload))
            results.append({"target": "MQTT", "ok": True})
            _record(name, "MQTT", True)
        except Exception as exc:  # noqa: BLE001
            _discovery_sent.clear()
            results.append({"target": "MQTT", "ok": False, "error": str(exc)[:200]})
            _record(name, "MQTT", False, str(exc))
    try:
        from audiotheca import extensions

        for module in extensions.load()[0]:
            hook_fn = getattr(module, "on_event", None)
            if callable(hook_fn):
                try:
                    hook_fn(name, payload.get("data") or {})
                except Exception as exc:  # noqa: BLE001
                    _record(name, getattr(module, "NAME", module.__name__), False, str(exc))
    except Exception:  # noqa: BLE001
        pass
    return results


_queue: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=500)
_worker: threading.Thread | None = None
_worker_lock = threading.Lock()


def _run() -> None:
    while True:
        payload = _queue.get()
        try:
            deliver(payload)
        except Exception:  # noqa: BLE001
            log.exception("Event delivery failed")


def _anything_listening() -> bool:
    config = load_config()
    if any(h.get("enabled") for h in config["webhooks"]):
        return True
    if config["mqtt"].get("enabled") and config["mqtt"].get("host"):
        return True
    try:
        from audiotheca import extensions

        return any(callable(getattr(m, "on_event", None)) for m in extensions.load()[0])
    except Exception:  # noqa: BLE001
        return False


def make_payload(event: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": secrets.token_hex(8), "event": event, "ts": time.time(), "source": "audiotheca", "data": data or {}}


def emit(event: str, data: dict[str, Any] | None = None) -> None:
    """Queue an event. Never raises and never blocks the caller."""
    global _worker
    try:
        if not _anything_listening():
            return
        with _worker_lock:
            if _worker is None or not _worker.is_alive():
                _worker = threading.Thread(target=_run, name="audiotheca-events", daemon=True)
                _worker.start()
        _queue.put_nowait(make_payload(event, data))
    except queue.Full:
        log.warning("Event queue full; dropped %s", event)
    except Exception:  # noqa: BLE001
        log.exception("Could not queue event %s", event)


def emit_listen(event: str, track_ids: list[str], user: str, **extra: Any) -> None:
    """A listen event with the song's title, artist and album filled in."""
    data: dict[str, Any] = {"track_ids": track_ids, "user": user, **extra}
    if track_ids:
        try:
            from audiotheca import music_index

            track = music_index.get_track(track_ids[0])
            if track:
                data.update({"track_id": track["id"], "title": track["title"], "artist": track["artist"],
                             "album": track["album"], "duration": track.get("duration") or 0})
        except Exception:  # noqa: BLE001
            pass
    emit(event, data)


def send_test() -> list[dict[str, Any]]:
    """Send a test event right away and report each target."""
    return deliver(make_payload("test", {"message": "Events from Audiotheca are working."}))
