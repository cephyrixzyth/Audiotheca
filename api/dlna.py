"""A DLNA / UPnP media server for the listening library.

When an admin turns it on, Audiotheca answers SSDP searches and announces
itself, so TVs, receivers and DLNA apps (BubbleUPnP, VLC, Kodi, foobar2000)
can browse Albums, Artists, Genres, Folders, public Playlists and All songs.

DLNA has no sign-in of its own, so these pages answer only to addresses on
the local network, and only while the server is turned on.
"""

from __future__ import annotations

import html
import re
import socket
import struct
import threading
import time
from typing import Any

from audiotheca import music_index

from api import cast

ROOT_DEVICE = "upnp:rootdevice"
_thread: threading.Thread | None = None
_stop = threading.Event()


def base_url() -> str:
    return (cast.load_settings().get("lan_url") or "").rstrip("/")


def server_uuid() -> str:
    return cast.load_settings()["dlna_uuid"]


def description_xml() -> str:
    settings = cast.load_settings()
    udn = f"uuid:{settings['dlna_uuid']}"
    prefix = f"/dlna/{settings['dlna_uuid']}"
    name = html.escape(settings.get("dlna_name") or "Audiotheca")
    return f"""<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0" xmlns:dlna="urn:schemas-dlna-org:device-1-0">
<specVersion><major>1</major><minor>0</minor></specVersion>
<device>
<deviceType>{cast.MEDIA_SERVER}</deviceType>
<friendlyName>{name}</friendlyName>
<manufacturer>Audiotheca</manufacturer>
<modelName>Audiotheca</modelName>
<modelDescription>Audiotheca listening library</modelDescription>
<UDN>{udn}</UDN>
<dlna:X_DLNADOC>DMS-1.50</dlna:X_DLNADOC>
<serviceList>
<service><serviceType>{cast.CD}</serviceType><serviceId>urn:upnp-org:serviceId:ContentDirectory</serviceId>
<SCPDURL>{prefix}/cd.xml</SCPDURL><controlURL>{prefix}/cd/control</controlURL><eventSubURL>{prefix}/cd/events</eventSubURL></service>
<service><serviceType>{cast.CM}</serviceType><serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>
<SCPDURL>{prefix}/cm.xml</SCPDURL><controlURL>{prefix}/cm/control</controlURL><eventSubURL>{prefix}/cm/events</eventSubURL></service>
</serviceList>
</device>
</root>"""


CD_SCPD = """<?xml version="1.0"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0"><specVersion><major>1</major><minor>0</minor></specVersion>
<actionList>
<action><name>Browse</name><argumentList>
<argument><name>ObjectID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_ObjectID</relatedStateVariable></argument>
<argument><name>BrowseFlag</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_BrowseFlag</relatedStateVariable></argument>
<argument><name>Filter</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Filter</relatedStateVariable></argument>
<argument><name>StartingIndex</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Index</relatedStateVariable></argument>
<argument><name>RequestedCount</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>
<argument><name>SortCriteria</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_SortCriteria</relatedStateVariable></argument>
<argument><name>Result</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Result</relatedStateVariable></argument>
<argument><name>NumberReturned</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>
<argument><name>TotalMatches</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>
<argument><name>UpdateID</name><direction>out</direction><relatedStateVariable>SystemUpdateID</relatedStateVariable></argument>
</argumentList></action>
<action><name>GetSystemUpdateID</name><argumentList>
<argument><name>Id</name><direction>out</direction><relatedStateVariable>SystemUpdateID</relatedStateVariable></argument></argumentList></action>
<action><name>GetSearchCapabilities</name><argumentList>
<argument><name>SearchCaps</name><direction>out</direction><relatedStateVariable>SearchCapabilities</relatedStateVariable></argument></argumentList></action>
<action><name>GetSortCapabilities</name><argumentList>
<argument><name>SortCaps</name><direction>out</direction><relatedStateVariable>SortCapabilities</relatedStateVariable></argument></argumentList></action>
</actionList>
<serviceStateTable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_ObjectID</name><dataType>string</dataType></stateVariable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_Result</name><dataType>string</dataType></stateVariable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_BrowseFlag</name><dataType>string</dataType>
<allowedValueList><allowedValue>BrowseMetadata</allowedValue><allowedValue>BrowseDirectChildren</allowedValue></allowedValueList></stateVariable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_Filter</name><dataType>string</dataType></stateVariable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_SortCriteria</name><dataType>string</dataType></stateVariable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_Index</name><dataType>ui4</dataType></stateVariable>
<stateVariable sendEvents="no"><name>A_ARG_TYPE_Count</name><dataType>ui4</dataType></stateVariable>
<stateVariable sendEvents="yes"><name>SystemUpdateID</name><dataType>ui4</dataType></stateVariable>
<stateVariable sendEvents="no"><name>SearchCapabilities</name><dataType>string</dataType></stateVariable>
<stateVariable sendEvents="no"><name>SortCapabilities</name><dataType>string</dataType></stateVariable>
</serviceStateTable></scpd>"""

CM_SCPD = """<?xml version="1.0"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0"><specVersion><major>1</major><minor>0</minor></specVersion>
<actionList><action><name>GetProtocolInfo</name><argumentList>
<argument><name>Source</name><direction>out</direction><relatedStateVariable>SourceProtocolInfo</relatedStateVariable></argument>
<argument><name>Sink</name><direction>out</direction><relatedStateVariable>SinkProtocolInfo</relatedStateVariable></argument>
</argumentList></action></actionList>
<serviceStateTable>
<stateVariable sendEvents="yes"><name>SourceProtocolInfo</name><dataType>string</dataType></stateVariable>
<stateVariable sendEvents="yes"><name>SinkProtocolInfo</name><dataType>string</dataType></stateVariable>
</serviceStateTable></scpd>"""

PROTOCOLS = ",".join(f"http-get:*:{mime}:*" for mime in sorted(set(music_index.LISTEN_MIME_BY_SUFFIX.values())))


# --------------------------------------------------------------------------- browse


def _container(obj_id: str, parent: str, title: str, count: int, upnp_class: str = "object.container", art: str = "") -> str:
    art_xml = f"<upnp:albumArtURI>{html.escape(art)}</upnp:albumArtURI>" if art else ""
    return (f'<container id="{html.escape(obj_id)}" parentID="{html.escape(parent)}" restricted="1" childCount="{count}">'
            f"<dc:title>{html.escape(title)}</dc:title><upnp:class>{upnp_class}</upnp:class>{art_xml}</container>")


def _item(track: dict[str, Any], parent: str) -> str:
    base = base_url()
    prefix = f"{base}/dlna/{server_uuid()}"
    mime = music_index.LISTEN_MIME_BY_SUFFIX.get("." + track["suffix"], "audio/mpeg")
    duration = float(track.get("duration") or 0)
    h, rest = divmod(int(duration), 3600)
    m, s = divmod(rest, 60)
    art = f"<upnp:albumArtURI>{prefix}/cover/{track['album_id']}</upnp:albumArtURI>" if track.get("cover") else ""
    number = f"<upnp:originalTrackNumber>{track['track_no']}</upnp:originalTrackNumber>" if track.get("track_no") else ""
    genre = f"<upnp:genre>{html.escape(track['genre'])}</upnp:genre>" if track.get("genre") else ""
    date = f"<dc:date>{track['year']}-01-01</dc:date>" if track.get("year") else ""
    extra = ""
    if track.get("sample_rate"):
        extra += f' sampleFrequency="{int(track["sample_rate"])}"'
    if track.get("channels"):
        extra += f' nrAudioChannels="{int(track["channels"])}"'
    return (
        f'<item id="{track["id"]}" parentID="{html.escape(parent)}" restricted="1">'
        f"<dc:title>{html.escape(track['title'])}</dc:title><dc:creator>{html.escape(track['artist'])}</dc:creator>"
        f"<upnp:artist>{html.escape(track['artist'])}</upnp:artist><upnp:album>{html.escape(track['album'])}</upnp:album>"
        f"{number}{genre}{date}{art}<upnp:class>object.item.audioItem.musicTrack</upnp:class>"
        f'<res protocolInfo="http-get:*:{mime}:DLNA.ORG_OP=01" size="{int(track.get("size") or 0)}" duration="{h}:{m:02d}:{s:02d}.000"{extra}>'
        f"{prefix}/media/{track['id']}.{track['suffix']}</res></item>"
    )


def _wrap(parts: list[str]) -> str:
    return ('<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" '
            'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' + "".join(parts) + "</DIDL-Lite>")


ROOTS = [("albums", "Albums"), ("artists", "Artists"), ("genres", "Genres"), ("folders", "Folders"), ("playlists", "Playlists"), ("songs", "All songs")]


def _children(object_id: str) -> tuple[list[str], str]:
    """All children of a container (as DIDL snippets) and the container's title."""
    prefix = f"{base_url()}/dlna/{server_uuid()}"
    if object_id == "0":
        counts = music_index.scan_status()
        sizes = {"albums": counts["albums"], "artists": counts["artists"], "songs": counts["tracks"], "genres": len(music_index.genres()),
                 "folders": len(music_index.root_dirs()), "playlists": len([p for p in music_index.list_playlists("") if p["public"]])}
        return [_container(key, "0", title, sizes.get(key, 0)) for key, title in ROOTS], "Audiotheca"
    if object_id == "albums":
        rows = music_index.list_albums("alphabeticalByName", storage_key="", size=500, offset=0)
        offset = 500
        while len(rows) == offset:
            more = music_index.list_albums("alphabeticalByName", storage_key="", size=500, offset=offset)
            rows += more
            offset += 500
            if not more:
                break
        return [_container(a["id"], "albums", a["name"], a["song_count"], "object.container.album.musicAlbum",
                           f"{prefix}/cover/{a['id']}" if a["cover"] else "") for a in rows], "Albums"
    if object_id == "artists":
        return [_container(a["id"], "artists", a["name"], a["album_count"], "object.container.person.musicArtist") for a in music_index.list_artists()], "Artists"
    if object_id == "genres":
        return [_container("gn-" + g["name"], "genres", g["name"], g["songs"], "object.container.genre.musicGenre") for g in music_index.genres()], "Genres"
    if object_id == "playlists":
        return [_container(p["id"], "playlists", p["name"], p["song_count"], "object.container.playlistContainer")
                for p in music_index.list_playlists("") if p["public"]], "Playlists"
    if object_id == "songs":
        with music_index.connect() as conn:
            rows = [dict(r) for r in conn.execute("SELECT * FROM tracks ORDER BY sort_title LIMIT 20000")]
        return [_item(t, "songs") for t in rows], "All songs"
    if object_id == "folders":
        return [_container(d["id"], "folders", d["name"], 0, "object.container.storageFolder") for d in music_index.root_dirs()], "Folders"
    if object_id.startswith("al-"):
        album = music_index.get_album(object_id)
        return [_item(t, object_id) for t in music_index.album_tracks(object_id)], album["name"] if album else ""
    if object_id.startswith("ar-"):
        artist = music_index.get_artist(object_id)
        return [_container(a["id"], object_id, a["name"], a["song_count"], "object.container.album.musicAlbum",
                           f"{prefix}/cover/{a['id']}" if a["cover"] else "") for a in music_index.artist_albums(object_id)], artist["name"] if artist else ""
    if object_id.startswith("gn-"):
        genre = object_id[3:]
        return [_item(t, object_id) for t in music_index.tracks_by_genre(genre, count=500)], genre
    if object_id.startswith("pl-"):
        found = music_index.get_playlist(object_id, "")
        if not found or not found[0]["public"]:
            return [], ""
        return [_item(t, object_id) for t in found[1]], found[0]["name"]
    if object_id.startswith("dr-"):
        folder = music_index.get_dir(object_id)
        subdirs, tracks = music_index.dir_children(object_id)
        return ([_container(d["id"], object_id, d["name"], 0, "object.container.storageFolder") for d in subdirs]
                + [_item(t, object_id) for t in tracks]), folder["name"] if folder else ""
    return [], ""


def browse(object_id: str, flag: str, start: int, count: int) -> tuple[str, int, int]:
    if flag == "BrowseMetadata":
        if object_id.startswith("tr-"):
            track = music_index.get_track(object_id)
            return (_wrap([_item(track, track["album_id"])]) if track else _wrap([])), 1 if track else 0, 1 if track else 0
        children, title = _children(object_id)
        parent = "-1" if object_id == "0" else "0"
        return _wrap([_container(object_id, parent, title or object_id, len(children))]), 1, 1
    children, _title = _children(object_id)
    start = max(0, start)
    chunk = children[start:start + count] if count > 0 else children[start:]
    return _wrap(chunk), len(chunk), len(children)


def soap_response(action: str, body: str) -> str:
    match = re.search(rf"<(?:\w+:)?{action}\b[^>]*>(.*?)</(?:\w+:)?{action}>", body, re.S)
    inner = match.group(1) if match else ""

    def arg(name: str, default: str = "") -> str:
        found = re.search(rf"<{name}[^>]*>(.*?)</{name}>", inner, re.S)
        return html.unescape(found.group(1)) if found else default

    if action == "Browse":
        result, returned, total = browse(arg("ObjectID", "0"), arg("BrowseFlag", "BrowseDirectChildren"),
                                         int(arg("StartingIndex", "0") or 0), int(arg("RequestedCount", "0") or 0))
        out = (f"<Result>{html.escape(result)}</Result><NumberReturned>{returned}</NumberReturned>"
               f"<TotalMatches>{total}</TotalMatches><UpdateID>{_update_id()}</UpdateID>")
        service = cast.CD
    elif action == "GetSystemUpdateID":
        out, service = f"<Id>{_update_id()}</Id>", cast.CD
    elif action == "GetSearchCapabilities":
        out, service = "<SearchCaps></SearchCaps>", cast.CD
    elif action == "GetSortCapabilities":
        out, service = "<SortCaps></SortCaps>", cast.CD
    elif action == "GetProtocolInfo":
        out, service = f"<Source>{PROTOCOLS}</Source><Sink></Sink>", cast.CM
    else:
        raise ValueError(action)
    return ('<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
            f's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{action}Response xmlns:u="{service}">'
            f"{out}</u:{action}Response></s:Body></s:Envelope>")


def _update_id() -> int:
    last = music_index.scan_status().get("last_scan") or 0
    return int(last) % 4_000_000_000


# --------------------------------------------------------------------------- SSDP announcer


def _targets() -> list[tuple[str, str]]:
    udn = f"uuid:{server_uuid()}"
    return [
        (ROOT_DEVICE, f"{udn}::{ROOT_DEVICE}"),
        (udn, udn),
        (cast.MEDIA_SERVER, f"{udn}::{cast.MEDIA_SERVER}"),
        (cast.CD, f"{udn}::{cast.CD}"),
        (cast.CM, f"{udn}::{cast.CM}"),
    ]


def _location() -> str:
    return f"{base_url()}/dlna/{server_uuid()}/description.xml"


def _notify(sock: socket.socket, kind: str) -> None:
    for nt, usn in _targets():
        message = (f"NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nCACHE-CONTROL: max-age=1800\r\n"
                   f"LOCATION: {_location()}\r\nNT: {nt}\r\nNTS: ssdp:{kind}\r\nSERVER: Audiotheca UPnP/1.0 DLNADOC/1.50\r\n"
                   f"USN: {usn}\r\n\r\n")
        try:
            sock.sendto(message.encode("ascii"), cast.SSDP_ADDR)
        except OSError:
            pass


def search_reply(request: bytes) -> list[bytes]:
    """SSDP answers for one M-SEARCH (empty when it is not for us)."""
    text = request.decode("ascii", "replace")
    if not text.startswith("M-SEARCH"):
        return []
    match = re.search(r"(?im)^st:\s*(\S+)", text)
    st = match.group(1) if match else ""
    replies = []
    for nt, usn in _targets():
        if st in {"ssdp:all", nt}:
            replies.append((f"HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: {_location()}\r\n"
                            f"SERVER: Audiotheca UPnP/1.0 DLNADOC/1.50\r\nST: {nt}\r\nUSN: {usn}\r\n"
                            f"DATE: {time.strftime('%a, %d %b %Y %H:%M:%S GMT', time.gmtime())}\r\n\r\n").encode("ascii"))
    return replies


def _run() -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            except OSError:
                pass
        sock.bind(("", 1900))
        mreq = struct.pack("4sl", socket.inet_aton(cast.SSDP_ADDR[0]), socket.INADDR_ANY)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
    except OSError as exc:
        status["error"] = f"Could not listen for DLNA searches on UDP 1900: {exc}"
        sock.close()
        return
    sock.settimeout(1.0)
    status["error"] = ""
    status["running"] = True
    last_notify = 0.0
    try:
        while not _stop.is_set():
            if time.monotonic() - last_notify > 600:
                _notify(sock, "alive")
                last_notify = time.monotonic()
            try:
                data, addr = sock.recvfrom(4096)
            except socket.timeout:
                continue
            except OSError:
                break
            if not cast._is_lan_ip(addr[0]):
                continue
            for reply in search_reply(data):
                try:
                    sock.sendto(reply, addr)
                except OSError:
                    pass
        _notify(sock, "byebye")
    finally:
        status["running"] = False
        sock.close()


status: dict[str, Any] = {"running": False, "error": ""}


def start() -> dict[str, Any]:
    global _thread
    if not base_url():
        status["error"] = "Set the address speakers use to reach Audiotheca first."
        return dict(status)
    if _thread and _thread.is_alive():
        return dict(status)
    _stop.clear()
    _thread = threading.Thread(target=_run, name="dlna-ssdp", daemon=True)
    _thread.start()
    time.sleep(0.2)
    return dict(status)


def stop() -> None:
    _stop.set()
    if _thread:
        _thread.join(timeout=3)
