"""The web UI's Listen area: browse albums and artists, play, lyrics, settings.

Everything here needs the normal sign-in. Media (``/api/listen/media/...``) is
read by ``<audio>`` and ``<img>`` elements, so the UI passes a reusable access
ticket scoped to that path in the query string.
"""

from __future__ import annotations

import json
import time
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import Response

from api import accounts, listen_auth, listen_media, security, shares
from api.routers.subsonic import _base_url
from audiotheca import music_index, podcasts

router = APIRouter()
PREFIX = "/api/listen"


def _identity(request: Request) -> accounts.Identity:
    identity = getattr(request.state, "identity", None)
    return identity if isinstance(identity, accounts.Identity) else accounts.LOCAL_OWNER


def _admin(request: Request, action: str) -> accounts.Identity:
    identity = _identity(request)
    if not identity.is_admin:
        raise HTTPException(status_code=403, detail=f"Only an admin can {action}.")
    return identity


def _folders():  # noqa: ANN202
    return music_index.music_folders(security.library_roots())


def _with_user(identity: accounts.Identity, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items = music_index.user_items(identity.storage_key, [row["id"] for row in rows])
    out = []
    for row in rows:
        entry = {k: v for k, v in row.items() if k not in {"lyrics", "path", "cover"}}
        entry["has_cover"] = bool(row.get("cover"))
        entry["has_lyrics"] = bool(row.get("lyrics"))
        if "path" in row:
            entry["file"] = row["path"]
        entry["chapters"] = []
        if row.get("chapters"):
            try:
                parsed = json.loads(row["chapters"]) if isinstance(row["chapters"], str) else row["chapters"]
                entry["chapters"] = parsed if isinstance(parsed, list) else []
            except ValueError:
                pass
        mine = items.get(row["id"], {})
        entry["starred"] = bool(mine.get("starred_at"))
        entry["rating"] = int(mine.get("rating") or 0)
        entry["play_count"] = int(mine.get("play_count") or 0)
        out.append(entry)
    return out


# --------------------------------------------------------------------------- status and settings


@router.get(PREFIX)
def listen_status(request: Request) -> dict[str, Any]:
    identity = _identity(request)
    config = listen_auth.load_config()
    folders = _folders()
    return {
        "scan": music_index.scan_status(),
        "settings": music_index.load_settings(),
        "server": config,
        "music_folders": [str(f) for f in folders],
        "library_roots": [str(r) for r in security.library_roots()],
        "ffmpeg": bool(listen_media.ffmpeg_path()),
        "is_admin": identity.is_admin,
        "player_username": listen_auth.player_username(identity),
        "server_url": _base_url(request),
        "can_share": bool(config.get("shares_enabled")) and (identity.is_admin or bool(config.get("members_can_share"))),
    }


@router.put(f"{PREFIX}/settings")
def listen_settings(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    _admin(request, "change listening settings")
    try:
        settings = music_index.save_settings({k: v for k, v in body.items() if k in {"music_folders", "min_seconds", "include_audiobooks", "lyrics_online"}})
        server = listen_auth.save_config({k: v for k, v in body.items() if k in listen_auth._DEFAULTS})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    for folder in settings.get("music_folders") or []:
        security.assert_library_path(folder, label="music folder")
    security.audit("listen_settings_changed", keys=sorted(body.keys()))
    return {"settings": settings, "server": server}


@router.post(f"{PREFIX}/scan")
def listen_scan(request: Request, body: dict = Body(default={})) -> dict[str, Any]:
    _admin(request, "rescan the listening library")
    started = music_index.start_scan_thread(_folders(), full=bool(body.get("full")))
    return {"started": started, "scan": music_index.scan_status()}


# --------------------------------------------------------------------------- browsing


@router.get(f"{PREFIX}/albums")
def listen_albums(
    request: Request,
    type: str = Query("alphabeticalByName"),  # noqa: A002 — Subsonic's name
    size: int = Query(60, ge=1, le=500),
    offset: int = Query(0, ge=0),
    genre: str | None = None,
    from_year: int | None = None,
    to_year: int | None = None,
    audiobooks: bool | None = None,
) -> dict[str, Any]:
    identity = _identity(request)
    try:
        rows = music_index.list_albums(
            type, storage_key=identity.storage_key, size=size, offset=offset, genre=genre,
            from_year=from_year, to_year=to_year, audiobooks=audiobooks,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"albums": _with_user(identity, rows)}


@router.get(f"{PREFIX}/albums/{{album_id}}")
def listen_album(request: Request, album_id: str) -> dict[str, Any]:
    identity = _identity(request)
    row = music_index.get_album(album_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Album not found")
    return {"album": _with_user(identity, [row])[0], "tracks": _with_user(identity, music_index.album_tracks(album_id))}


@router.get(f"{PREFIX}/artists")
def listen_artists(request: Request) -> dict[str, Any]:
    return {"artists": _with_user(_identity(request), music_index.list_artists())}


@router.get(f"{PREFIX}/artists/{{artist_id}}")
def listen_artist(request: Request, artist_id: str) -> dict[str, Any]:
    identity = _identity(request)
    row = music_index.get_artist(artist_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Artist not found")
    return {"artist": _with_user(identity, [row])[0], "albums": _with_user(identity, music_index.artist_albums(artist_id))}


@router.get(f"{PREFIX}/search")
def listen_search(request: Request, q: str = Query("", max_length=200)) -> dict[str, Any]:
    identity = _identity(request)
    found = music_index.search(q, artist_count=12, album_count=24, song_count=60)
    return {key: _with_user(identity, rows) for key, rows in found.items()}


@router.get(f"{PREFIX}/genres")
def listen_genres() -> dict[str, Any]:
    return {"genres": music_index.genres()}


@router.get(f"{PREFIX}/random")
def listen_random(request: Request, size: int = Query(50, ge=1, le=500), genre: str | None = None) -> dict[str, Any]:
    return {"tracks": _with_user(_identity(request), music_index.random_tracks(size=size, genre=genre))}


@router.post(f"{PREFIX}/tracks")
def listen_tracks(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    ids = [str(i) for i in (body.get("ids") or [])][:5000]
    return {"tracks": _with_user(_identity(request), music_index.get_tracks(ids))}


@router.get(f"{PREFIX}/starred")
def listen_starred(request: Request) -> dict[str, Any]:
    identity = _identity(request)
    found = music_index.starred(identity.storage_key)
    return {key: _with_user(identity, rows) for key, rows in found.items()}


@router.post(f"{PREFIX}/star")
def listen_star(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    ids = [str(i) for i in body.get("ids") or []]
    music_index.set_starred(identity.storage_key, ids, bool(body.get("starred", True)))
    return {"ok": True}


@router.post(f"{PREFIX}/rating")
def listen_rating(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    music_index.set_rating(identity.storage_key, str(body.get("id") or ""), int(body.get("rating") or 0))
    return {"ok": True}


@router.post(f"{PREFIX}/played")
def listen_played(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    track_id = str(body.get("id") or "")
    if body.get("now_playing"):
        music_index.set_now_playing(identity.storage_key, listen_auth.player_username(identity), "Audiotheca web", track_id)
    else:
        music_index.record_play(identity.storage_key, track_id)
    played = body.get("played")
    listen_media.forward_play(identity.storage_key, track_id, now_playing=bool(body.get("now_playing")),
                              played=float(played) if isinstance(played, (int, float)) else None)
    try:
        from audiotheca import events

        events.emit_listen("listen.now_playing" if body.get("now_playing") else "listen.scrobble",
                           [track_id], listen_auth.player_username(identity), client="Audiotheca web")
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True}


@router.get(f"{PREFIX}/lyrics/{{track_id}}")
def listen_lyrics(request: Request, track_id: str) -> dict[str, Any]:
    track = music_index.get_track(track_id)
    if track is None:
        raise HTTPException(status_code=404, detail="Song not found")
    text, source = music_index.lyrics_for(track)
    parsed = music_index.parse_lyrics(text) if text else {"synced": False, "lines": [], "offset": 0}
    return {"source": source, **parsed}


@router.put(f"{PREFIX}/lyrics/{{track_id}}")
def listen_save_lyrics(request: Request, track_id: str, body: dict = Body(...)) -> dict[str, Any]:
    _admin(request, "edit lyrics")
    if music_index.get_track(track_id) is None:
        raise HTTPException(status_code=404, detail="Song not found")
    text = str(body.get("text") or "")
    music_index.store_lyrics(track_id, text, "edited" if text else "")
    return music_index.parse_lyrics(text)


# --------------------------------------------------------------------------- playlists, queue, bookmarks


@router.get(f"{PREFIX}/playlists")
def listen_playlists(request: Request) -> dict[str, Any]:
    identity = _identity(request)
    rows = music_index.list_playlists(identity.storage_key)
    for row in rows:
        row["mine"] = row["storage_key"] == identity.storage_key
        row.pop("storage_key", None)
    return {"playlists": rows}


@router.get(f"{PREFIX}/playlists/{{playlist_id}}")
def listen_playlist(request: Request, playlist_id: str) -> dict[str, Any]:
    identity = _identity(request)
    found = music_index.get_playlist(playlist_id, identity.storage_key)
    if found is None:
        raise HTTPException(status_code=404, detail="Playlist not found")
    row, tracks = found
    row["mine"] = row.pop("storage_key") == identity.storage_key
    return {"playlist": row, "tracks": _with_user(identity, tracks)}


@router.post(f"{PREFIX}/playlists")
def listen_save_playlist(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    try:
        playlist_id = music_index.save_playlist(
            identity.storage_key,
            listen_auth.player_username(identity),
            playlist_id=body.get("id") or None,
            name=body.get("name"),
            comment=body.get("comment"),
            public=body.get("public"),
            track_ids=body.get("track_ids"),
            add_ids=body.get("add_ids"),
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return {"id": playlist_id}


@router.delete(f"{PREFIX}/playlists/{{playlist_id}}")
def listen_delete_playlist(request: Request, playlist_id: str) -> dict[str, Any]:
    if not music_index.delete_playlist(_identity(request).storage_key, playlist_id):
        raise HTTPException(status_code=404, detail="Playlist not found or not yours")
    return {"ok": True}


@router.get(f"{PREFIX}/queue")
def listen_get_queue(request: Request) -> dict[str, Any]:
    identity = _identity(request)
    queue = music_index.get_play_queue(identity.storage_key)
    if queue is None:
        return {"ids": [], "current": "", "position": 0, "tracks": []}
    queue["tracks"] = _with_user(identity, music_index.get_tracks(queue["ids"]))
    return queue


@router.put(f"{PREFIX}/queue")
def listen_save_queue(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    music_index.save_play_queue(
        identity.storage_key, [str(i) for i in body.get("ids") or []], body.get("current"), int(body.get("position") or 0), "Audiotheca web"
    )
    return {"ok": True}


@router.get(f"{PREFIX}/bookmarks")
def listen_bookmarks(request: Request) -> dict[str, Any]:
    return {"bookmarks": music_index.bookmarks(_identity(request).storage_key)}


@router.put(f"{PREFIX}/bookmarks/{{track_id}}")
def listen_save_bookmark(request: Request, track_id: str, body: dict = Body(...)) -> dict[str, Any]:
    music_index.save_bookmark(_identity(request).storage_key, track_id, int(body.get("position_ms") or 0), str(body.get("comment") or ""))
    return {"ok": True}


@router.delete(f"{PREFIX}/bookmarks/{{track_id}}")
def listen_delete_bookmark(request: Request, track_id: str) -> dict[str, Any]:
    music_index.delete_bookmark(_identity(request).storage_key, track_id)
    return {"ok": True}


# --------------------------------------------------------------------------- media


@router.get(f"{PREFIX}/media/stream/{{track_id}}")
def listen_stream(
    request: Request,
    track_id: str,
    format: str | None = Query(None, max_length=8),  # noqa: A002
    max_bitrate: int = Query(0, ge=0, le=1411),
    offset: float = Query(0.0, ge=0),
) -> Response:
    if track_id.startswith("pe-"):
        episode = podcasts.get_episode(track_id)
        track = podcasts.episode_track(episode) if episode else None
    else:
        track = music_index.get_track(track_id)
    if track is None:
        raise HTTPException(status_code=404, detail="Song not found")
    return listen_media.stream_response(track, fmt=format, max_bitrate=max_bitrate, time_offset=offset)


@router.get(f"{PREFIX}/media/cover/{{item_id}}")
def listen_cover(item_id: str, size: int = Query(0, ge=0, le=2048)) -> Response:
    if item_id.startswith("pc-"):
        return _podcast_cover(item_id, size)
    ref = music_index.cover_for(item_id)
    if not ref:
        raise HTTPException(status_code=404, detail="No cover art")
    return listen_media.cover_response(ref, size)


def _podcast_cover(channel_id: str, size: int) -> Response:
    channel = podcasts.get_channel(channel_id)
    if channel is None or not channel.get("image_file"):
        raise HTTPException(status_code=404, detail="No cover art")
    path = podcasts.podcast_dir() / channel["image_file"]
    if not path.is_file():
        raise HTTPException(status_code=404, detail="No cover art")
    return Response(path.read_bytes(), media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


# --------------------------------------------------------------------------- app passwords (players)


@router.get(f"{PREFIX}/app-passwords")
def listen_app_passwords(request: Request, everyone: bool = False) -> dict[str, Any]:
    identity = _identity(request)
    return {"app_passwords": listen_auth.list_app_passwords(identity, everyone=everyone and identity.is_admin)}


@router.post(f"{PREFIX}/app-passwords")
def listen_create_app_password(request: Request, body: dict = Body(default={})) -> dict[str, Any]:
    identity = _identity(request)
    try:
        created = listen_auth.create_app_password(identity, str(body.get("label") or ""), kind=str(body.get("kind") or "password"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("listen_app_password_created", user=created["username"], kind=created["kind"])
    return created


@router.delete(f"{PREFIX}/app-passwords/{{entry_id}}")
def listen_delete_app_password(request: Request, entry_id: str) -> dict[str, Any]:
    if not listen_auth.delete_app_password(_identity(request), entry_id):
        raise HTTPException(status_code=404, detail="App password not found")
    security.audit("listen_app_password_removed")
    return {"ok": True}


# --------------------------------------------------------------------------- shares


def _share_view(share: dict[str, Any], base: str) -> dict[str, Any]:
    view = dict(share)
    view["url"] = f"{base}/share/{share['token']}"
    view.pop("storage_key", None)
    return view


@router.get(f"{PREFIX}/shares")
def listen_shares(request: Request, everyone: bool = False) -> dict[str, Any]:
    identity = _identity(request)
    base = _base_url(request)
    rows = shares.list_shares(identity, everyone=everyone and identity.is_admin)
    return {"shares": [_share_view(s, base) for s in rows]}


@router.post(f"{PREFIX}/shares")
def listen_create_share(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    identity = _identity(request)
    config = listen_auth.load_config()
    if not config.get("shares_enabled"):
        raise HTTPException(status_code=403, detail="Sharing is off. An admin can turn it on in Listen settings.")
    if not identity.is_admin and not config.get("members_can_share"):
        raise HTTPException(status_code=403, detail="Only admins can make share links here.")
    days = body.get("days")
    expires_at = time.time() + float(days) * 86400 if days else None
    try:
        share = shares.create_share(
            identity,
            [str(i) for i in body.get("ids") or []],
            description=str(body.get("description") or ""),
            expires_at=expires_at,
            max_days=int(config.get("share_max_days") or 30),
            allow_download=bool(body.get("allow_download")),
            password=str(body.get("password") or ""),
            max_visits=int(body["max_visits"]) if body.get("max_visits") else None,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("listen_share_created", share=share["id"], tracks=len(share["track_ids"]))
    try:
        from audiotheca import events

        events.emit("listen.share_created", {"share": share["id"], "user": listen_auth.player_username(identity)})
    except Exception:  # noqa: BLE001
        pass
    return _share_view(share, _base_url(request))


@router.delete(f"{PREFIX}/shares/{{share_id}}")
def listen_delete_share(request: Request, share_id: str) -> dict[str, Any]:
    if not shares.delete_share(_identity(request), share_id):
        raise HTTPException(status_code=404, detail="Share not found")
    security.audit("listen_share_removed", share=share_id)
    return {"ok": True}


# --------------------------------------------------------------------------- podcasts and radio


@router.get(f"{PREFIX}/podcasts")
def listen_podcasts() -> dict[str, Any]:
    return {"channels": podcasts.list_channels(), "radio": podcasts.list_radio()}


@router.get(f"{PREFIX}/podcasts/{{channel_id}}")
def listen_podcast(request: Request, channel_id: str) -> dict[str, Any]:
    channel = podcasts.get_channel(channel_id)
    if channel is None:
        raise HTTPException(status_code=404, detail="Podcast not found")
    identity = _identity(request)
    marks = {b["track_id"]: b["position_ms"] for b in music_index.bookmarks(identity.storage_key)}
    episodes = podcasts.list_episodes(channel_id)
    for episode in episodes:
        episode["resume_ms"] = marks.get(episode["id"], 0)
        try:
            parsed = json.loads(episode["chapters"]) if episode.get("chapters") else []
        except ValueError:
            parsed = []
        episode["chapters"] = parsed if isinstance(parsed, list) else []
    return {"channel": channel, "episodes": episodes}


@router.post(f"{PREFIX}/podcasts")
def listen_add_podcast(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    _admin(request, "subscribe to podcasts")
    try:
        channel = podcasts.add_channel(str(body.get("url") or ""), keep_latest=int(body.get("keep_latest") or 0))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"channel": channel}


@router.put(f"{PREFIX}/podcasts/{{channel_id}}")
def listen_update_podcast(request: Request, channel_id: str, body: dict = Body(...)) -> dict[str, Any]:
    _admin(request, "change podcasts")
    if not podcasts.set_keep_latest(channel_id, int(body.get("keep_latest") or 0)):
        raise HTTPException(status_code=404, detail="Podcast not found")
    return {"ok": True}


@router.post(f"{PREFIX}/podcasts/{{channel_id}}/refresh")
def listen_refresh_podcast(request: Request, channel_id: str) -> dict[str, Any]:
    _admin(request, "refresh podcasts")
    try:
        return podcasts.refresh_channel(channel_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete(f"{PREFIX}/podcasts/{{channel_id}}")
def listen_delete_podcast(request: Request, channel_id: str) -> dict[str, Any]:
    _admin(request, "remove podcasts")
    if not podcasts.delete_channel(channel_id):
        raise HTTPException(status_code=404, detail="Podcast not found")
    return {"ok": True}


@router.post(f"{PREFIX}/episodes/{{episode_id}}/download")
def listen_download_episode(request: Request, episode_id: str) -> dict[str, Any]:
    _admin(request, "download episodes")
    try:
        podcasts.download_episode_async(episode_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"ok": True}


@router.delete(f"{PREFIX}/episodes/{{episode_id}}")
def listen_delete_episode(request: Request, episode_id: str) -> dict[str, Any]:
    _admin(request, "delete episodes")
    if not podcasts.delete_episode(episode_id):
        raise HTTPException(status_code=404, detail="Episode not found")
    return {"ok": True}


@router.post(f"{PREFIX}/radio")
def listen_add_radio(request: Request, body: dict = Body(...)) -> dict[str, Any]:
    _admin(request, "add radio stations")
    try:
        station_id = podcasts.add_radio(str(body.get("name") or ""), str(body.get("stream_url") or ""), str(body.get("home_url") or ""))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"id": station_id}


@router.delete(f"{PREFIX}/radio/{{station_id}}")
def listen_delete_radio(request: Request, station_id: str) -> dict[str, Any]:
    _admin(request, "remove radio stations")
    if not podcasts.delete_radio(station_id):
        raise HTTPException(status_code=404, detail="Station not found")
    return {"ok": True}
