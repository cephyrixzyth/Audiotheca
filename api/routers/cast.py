"""Play on other devices: UPnP/DLNA speakers, Snapcast rooms, and a DLNA server.

Signed-in routes live under ``/api/listen/cast``. Speakers can't sign in, so
they fetch songs from two public paths:

* ``/cast/<token>/<track>.<ext>`` - a random token made when a queue is sent
  to a speaker. It only opens the songs in that queue and lapses after a day.
* ``/dlna/<server uuid>/...`` - the DLNA media server, on only while an admin
  has turned it on, and only answering addresses on the local network.
"""

from __future__ import annotations

import ipaddress
import re
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import Response

from api import cast, dlna, listen_auth, listen_media, security
from api.routers.listen import _admin, _identity
from api.routers.subsonic import _base_url
from audiotheca import music_index

router = APIRouter()
PREFIX = "/api/listen/cast"


def _playable_ids(track_ids: list[Any]) -> list[str]:
    ids = [str(t) for t in track_ids or [] if isinstance(t, str)][:2000]
    if not ids:
        raise HTTPException(status_code=400, detail="Nothing to play.")
    return ids


# --------------------------------------------------------------------------- settings


@router.get(PREFIX)
def cast_overview(request: Request) -> dict[str, Any]:
    _identity(request)
    settings = cast.load_settings()
    return {
        "settings": {k: v for k, v in settings.items() if k != "dlna_uuid"},
        "dlna": {**dlna.status, "enabled": bool(listen_auth.load_config().get("dlna_enabled"))},
        "snapcast_configured": bool(settings.get("snapcast_host")),
        "suggested_lan_url": _base_url(request),
    }


@router.put(PREFIX + "/settings")
def cast_settings(request: Request, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    _admin(request, "change speaker settings")
    try:
        saved = cast.save_settings(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if "dlna_enabled" in body:
        enabled = bool(body["dlna_enabled"])
        listen_auth.save_config({"dlna_enabled": enabled})
        if enabled:
            dlna.start()
        else:
            dlna.stop()
    security.audit("listen_cast_settings", keys=",".join(sorted(body)))
    return {
        "settings": {k: v for k, v in saved.items() if k != "dlna_uuid"},
        "dlna": {**dlna.status, "enabled": bool(listen_auth.load_config().get("dlna_enabled"))},
    }


# --------------------------------------------------------------------------- UPnP renderers


@router.get(PREFIX + "/devices")
def cast_devices(request: Request, refresh: bool = False) -> dict[str, Any]:
    _identity(request)
    found = cast.discover_renderers(force=refresh)
    out = []
    for info in found:
        session = cast.renderer_session(info["id"])
        out.append({
            "id": info["id"],
            "name": info["name"],
            "model": info.get("model", ""),
            "manufacturer": info.get("manufacturer", ""),
            "volume_control": bool(info.get("rc")),
            "session": session.status() if session else None,
        })
    return {"devices": out}


@router.post(PREFIX + "/devices/{device_id}/play")
def cast_play(request: Request, device_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    ids = _playable_ids(body.get("track_ids"))
    try:
        return cast.start_renderer(
            device_id,
            ids,
            index=int(body.get("index") or 0),
            position=float(body.get("position") or 0),
            base_url=_base_url(request),
            storage_key=identity.storage_key,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — the speaker's own error, shown to the user
        raise HTTPException(status_code=502, detail=f"The speaker refused: {exc}") from exc


@router.post(PREFIX + "/devices/{device_id}/control")
def cast_control(request: Request, device_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    _identity(request)
    session = cast.renderer_session(device_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Nothing is playing on that speaker from here.")
    action = str(body.get("action") or "")
    if action not in {"pause", "play", "stop", "next", "previous", "seek", "jump", "volume"}:
        raise HTTPException(status_code=400, detail="Unknown action")
    value = body.get("value")
    try:
        session.control(action, float(value) if value is not None else None)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"The speaker refused: {exc}") from exc
    return session.status()


@router.get(PREFIX + "/devices/{device_id}")
def cast_device_status(request: Request, device_id: str) -> dict[str, Any]:
    _identity(request)
    session = cast.renderer_session(device_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Nothing is playing on that speaker from here.")
    return session.status()


# --------------------------------------------------------------------------- Snapcast


@router.get(PREFIX + "/snapcast")
def snapcast_overview(request: Request) -> dict[str, Any]:
    _identity(request)
    if not cast.load_settings().get("snapcast_host"):
        return {"configured": False, "groups": [], "streams": [], "playing": cast.snapcast_player().status()}
    try:
        return {"configured": True, **cast.snapcast_status()}
    except Exception as exc:  # noqa: BLE001
        return {"configured": True, "error": f"Could not reach Snapcast: {exc}", "groups": [], "streams": [],
                "playing": cast.snapcast_player().status()}


@router.post(PREFIX + "/snapcast/control")
def snapcast_control(request: Request, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    _identity(request)
    try:
        cast.snapcast_control(str(body.get("action") or ""), str(body.get("target") or ""), body.get("value"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Snapcast refused: {exc}") from exc
    return {"configured": True, **cast.snapcast_status()}


@router.post(PREFIX + "/snapcast/play")
def snapcast_play(request: Request, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    _identity(request)
    if not cast.load_settings().get("snapcast_host"):
        raise HTTPException(status_code=400, detail="Set the Snapcast server first.")
    if not listen_media.ffmpeg_path():
        raise HTTPException(status_code=400, detail="Snapcast playback needs ffmpeg on the server.")
    player = cast.snapcast_player()
    player.play(_playable_ids(body.get("track_ids")), int(body.get("index") or 0), float(body.get("position") or 0))
    return player.status()


@router.post(PREFIX + "/snapcast/transport")
def snapcast_transport(request: Request, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    _identity(request)
    player = cast.snapcast_player()
    action = str(body.get("action") or "")
    if action == "stop":
        player.stop()
    elif action == "next":
        player.next()
    elif action == "previous":
        player.previous()
    elif action == "jump":
        player.jump(int(body.get("value") or 0))
    else:
        raise HTTPException(status_code=400, detail="Unknown action")
    return player.status()


# --------------------------------------------------------------------------- public: cast tokens


def _media_track(track_id: str) -> dict[str, Any]:
    track = music_index.get_track(track_id) if track_id.startswith("tr-") else None
    if track is None and track_id.startswith("pe-"):
        from audiotheca import podcasts

        track = podcasts.episode_track(track_id)
    if track is None:
        raise HTTPException(status_code=404, detail="Not found")
    return track


@router.api_route("/cast/{token}/cover/{track_id}", methods=["GET", "HEAD"])
def cast_cover(token: str, track_id: str) -> Response:
    if not cast.cast_allows(token, track_id):
        raise HTTPException(status_code=404, detail="Not found")
    ref = music_index.cover_for(track_id) if track_id.startswith("tr-") else ""
    if not ref:
        raise HTTPException(status_code=404, detail="No cover art")
    return listen_media.cover_response(ref, 600)


@router.api_route("/cast/{token}/{name}", methods=["GET", "HEAD"])
def cast_media(token: str, name: str) -> Response:
    track_id, _, ext = name.rpartition(".")
    if not track_id or not cast.cast_allows(token, track_id):
        raise HTTPException(status_code=404, detail="Not found")
    track = _media_track(track_id)
    fmt = "mp3" if ext == "mp3" and track.get("suffix") != "mp3" else None
    return listen_media.stream_response(track, fmt=fmt, estimate_length=bool(fmt))


# --------------------------------------------------------------------------- public: DLNA server


def _lan_only(request: Request, server: str) -> None:
    if not listen_auth.load_config().get("dlna_enabled") or server != dlna.server_uuid():
        raise HTTPException(status_code=404, detail="Not found")
    # A speaker on the LAN talks to us directly; anything relayed from outside
    # (any forwarded hop that is not a local address) is turned away.
    hops = (request.headers.get("x-forwarded-for") or "").split(",")
    for value in [security.client_address(request), *hops]:
        value = value.strip()
        if not value:
            continue
        try:
            address = ipaddress.ip_address(value)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail="Not found") from exc
        if not (address.is_private or address.is_loopback or address.is_link_local):
            raise HTTPException(status_code=404, detail="Not found")


def _xml(text: str) -> Response:
    return Response(text, media_type='text/xml; charset="utf-8"')


@router.get("/dlna/{server}/description.xml")
def dlna_description(request: Request, server: str) -> Response:
    _lan_only(request, server)
    return _xml(dlna.description_xml())


@router.get("/dlna/{server}/cd.xml")
def dlna_cd_scpd(request: Request, server: str) -> Response:
    _lan_only(request, server)
    return _xml(dlna.CD_SCPD)


@router.get("/dlna/{server}/cm.xml")
def dlna_cm_scpd(request: Request, server: str) -> Response:
    _lan_only(request, server)
    return _xml(dlna.CM_SCPD)


async def _soap_body(request: Request) -> tuple[str, str]:
    action = (request.headers.get("soapaction") or "").strip().strip('"').rpartition("#")[2]
    if not re.fullmatch(r"[A-Za-z]{1,40}", action):
        raise HTTPException(status_code=400, detail="Bad SOAPAction")
    data = await request.body()
    if len(data) > 64 * 1024:
        raise HTTPException(status_code=413, detail="Too large")
    return action, data.decode("utf-8", "replace")


@router.post("/dlna/{server}/cd/control")
async def dlna_cd_control(request: Request, server: str) -> Response:
    _lan_only(request, server)
    action, body = await _soap_body(request)
    try:
        return _xml(dlna.soap_response(action, body))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="No such object") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/dlna/{server}/cm/control")
async def dlna_cm_control(request: Request, server: str) -> Response:
    _lan_only(request, server)
    action, body = await _soap_body(request)
    try:
        return _xml(dlna.soap_response(action, body))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.api_route("/dlna/{server}/media/{name}", methods=["GET", "HEAD"])
def dlna_media(request: Request, server: str, name: str) -> Response:
    _lan_only(request, server)
    track_id = name.rpartition(".")[0]
    if not track_id.startswith("tr-"):
        raise HTTPException(status_code=404, detail="Not found")
    return listen_media.stream_response(_media_track(track_id))


@router.api_route("/dlna/{server}/cover/{album_id}", methods=["GET", "HEAD"])
def dlna_cover(request: Request, server: str, album_id: str) -> Response:
    _lan_only(request, server)
    ref = music_index.cover_for(album_id) if album_id.startswith("al-") else ""
    if not ref:
        raise HTTPException(status_code=404, detail="No cover art")
    return listen_media.cover_response(ref, 600)
