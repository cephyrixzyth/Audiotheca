"""Subsonic / OpenSubsonic API, so phone and desktop players can use the library.

Players such as Symfonium, DSub, Ultrasonic, Tempo, substreamer, play:Sub,
Amperfy, Feishin, Sonixd and Supersonic speak this API. It lives at
``/rest/<method>`` (with or without ``.view``), answers in XML or JSON
(``f=json``, ``f=jsonp``) and accepts GET or form POST.

Players sign in with an app password (see ``api.listen_auth``) or an
OpenSubsonic API key. The API is off until an admin turns it on. Members can
listen, star, rate, keep playlists and bookmarks; only admins can start a
library rescan or see other people's shares.
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from typing import Any, Callable
from xml.sax.saxutils import escape, quoteattr

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from api import accounts, listen_auth, listen_media, login_limits, security, shares
from api.service import API_VERSION
from audiotheca import music_index

router = APIRouter()

PROTOCOL_VERSION = "1.16.1"
XMLNS = "http://subsonic.org/restapi"


class SubsonicError(Exception):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


ERR_GENERIC, ERR_MISSING, ERR_CLIENT_OLD, ERR_SERVER_OLD = 0, 10, 20, 30
ERR_AUTH, ERR_TOKEN_UNSUPPORTED, ERR_MECHANISM, ERR_CONFLICT, ERR_BAD_KEY = 40, 41, 42, 43, 44
ERR_FORBIDDEN, ERR_TRIAL, ERR_NOT_FOUND = 50, 60, 70


# --------------------------------------------------------------------------- output


def _xml_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _to_xml(name: str, value: Any) -> str:
    if isinstance(value, list):
        return "".join(_to_xml(name, item) for item in value)
    if not isinstance(value, dict):
        return f"<{name}>{escape(_xml_value(value))}</{name}>"
    attrs = []
    children = []
    text = None
    for key, item in value.items():
        if item is None:
            continue
        if key == "value" and not isinstance(item, (dict, list)):
            text = _xml_value(item)
        elif isinstance(item, (dict, list)):
            children.append(_to_xml(key, item))
        else:
            attrs.append(f" {key}={quoteattr(_xml_value(item))}")
    inner = "".join(children) + (escape(text) if text is not None else "")
    if not inner:
        return f"<{name}{''.join(attrs)}/>"
    return f"<{name}{''.join(attrs)}>{inner}</{name}>"


def _strip_none(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _strip_none(v) for k, v in value.items() if v is not None}
    if isinstance(value, list):
        return [_strip_none(v) for v in value]
    return value


def _envelope(status: str = "ok") -> dict[str, Any]:
    return {
        "status": status,
        "version": PROTOCOL_VERSION,
        "type": "audiotheca",
        "serverVersion": API_VERSION,
        "openSubsonic": True,
    }


def _render(params: dict[str, str], body: dict[str, Any] | None, status: str = "ok") -> Response:
    payload = _envelope(status)
    if body:
        payload.update(body)
    fmt = (params.get("f") or "xml").lower()
    if fmt in {"json", "jsonp"}:
        text = json.dumps({"subsonic-response": _strip_none(payload)}, separators=(",", ":"))
        if fmt == "jsonp":
            callback = params.get("callback") or "callback"
            if not re.fullmatch(r"[A-Za-z_$][\w$.]{0,63}", callback):
                callback = "callback"
            return Response(f"{callback}({text});", media_type="application/javascript")
        return Response(text, media_type="application/json")
    root = dict(payload)
    root["xmlns"] = XMLNS
    xml = '<?xml version="1.0" encoding="UTF-8"?>' + _to_xml("subsonic-response", root)
    return Response(xml, media_type="application/xml; charset=utf-8")


def _error(params: dict[str, str], code: int, message: str) -> Response:
    return _render(params, {"error": {"code": code, "message": message}}, status="failed")


# --------------------------------------------------------------------------- models


def _iso(ts: float | None) -> str | None:
    if not ts:
        return None
    return datetime.fromtimestamp(float(ts), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _relative(path: str) -> str:
    """A path relative to its library folder, so players never see server folders."""
    from pathlib import Path

    target = Path(path)
    for root in security.library_roots():
        try:
            return str(target.relative_to(root)).replace("\\", "/")
        except ValueError:
            continue
    return target.name


class Ctx:
    """Per-request state: who is asking and their stars/ratings."""

    def __init__(self, identity: accounts.Identity, params: dict[str, str], multi: dict[str, list[str]]) -> None:
        self.identity = identity
        self.params = params
        self.multi = multi
        self.key = identity.storage_key
        self._items: dict[str, dict[str, Any]] = {}

    def prefetch(self, ids: list[str]) -> None:
        missing = [item for item in ids if item not in self._items]
        if missing:
            found = music_index.user_items(self.key, missing)
            for item in missing:
                self._items[item] = found.get(item, {})

    def item(self, item_id: str) -> dict[str, Any]:
        if item_id not in self._items:
            self.prefetch([item_id])
        return self._items.get(item_id, {})

    def get(self, name: str, default: str | None = None) -> str | None:
        value = self.params.get(name)
        return value if value not in (None, "") else default

    def need(self, name: str) -> str:
        value = self.get(name)
        if value is None:
            raise SubsonicError(ERR_MISSING, f"Required parameter is missing: {name}")
        return value

    def int(self, name: str, default: int = 0) -> int:
        value = self.get(name)
        if value is None:
            return default
        try:
            return int(float(value))
        except ValueError as exc:
            raise SubsonicError(ERR_GENERIC, f"{name} must be a number") from exc

    def bool(self, name: str, default: bool = False) -> bool:
        value = self.get(name)
        if value is None:
            return default
        return value.lower() in {"1", "true", "yes"}

    def all(self, name: str) -> list[str]:
        return [value for value in self.multi.get(name, []) if value]


def _user_fields(ctx: Ctx, item_id: str) -> dict[str, Any]:
    data = ctx.item(item_id)
    out: dict[str, Any] = {}
    if data.get("starred_at"):
        out["starred"] = _iso(data["starred_at"])
    if data.get("rating"):
        out["userRating"] = int(data["rating"])
    if data.get("play_count"):
        out["playCount"] = int(data["play_count"])
    if data.get("played_at"):
        out["played"] = _iso(data["played_at"])
    return out


def song(ctx: Ctx, track: dict[str, Any]) -> dict[str, Any]:
    suffix = track["suffix"]
    mime = music_index.LISTEN_MIME_BY_SUFFIX.get("." + suffix, "application/octet-stream")
    entry: dict[str, Any] = {
        "id": track["id"],
        "parent": track["dir_id"],
        "isDir": False,
        "title": track["title"],
        "album": track["album"],
        "artist": track["artist"],
        "track": track["track_no"],
        "year": track["year"],
        "genre": track["genre"] or None,
        "coverArt": track["album_id"] if track["cover"] else None,
        "size": track["size"],
        "contentType": mime,
        "suffix": suffix,
        "duration": int(round(float(track["duration"] or 0))),
        "bitRate": track["bitrate"] or None,
        "bitDepth": track["bit_depth"] or None,
        "samplingRate": track["sample_rate"] or None,
        "channelCount": track["channels"] or None,
        "path": _relative(track["path"]),
        "discNumber": track["disc_no"],
        "created": _iso(track["added_at"]),
        "albumId": track["album_id"],
        "artistId": track["artist_id"],
        "type": "audiobook" if track["audiobook"] else "music",
        "mediaType": "song",
        "isVideo": False,
        "bpm": int(track["bpm"]) if track["bpm"] else None,
        "comment": track["comment"] or None,
        "sortName": track["sort_title"] or None,
        "musicBrainzId": track["mbid"] or None,
        "genres": [{"name": track["genre"]}] if track["genre"] else [],
        "artists": [{"id": track["artist_id"], "name": track["artist"]}],
        "displayArtist": track["artist"],
        "albumArtists": [{"id": music_index.short_id("ar-", music_index.norm_key(track["album_artist"])), "name": track["album_artist"]}],
        "displayAlbumArtist": track["album_artist"],
    }
    gain = {
        "trackGain": track["rg_track_gain"],
        "albumGain": track["rg_album_gain"],
        "trackPeak": track["rg_track_peak"],
        "albumPeak": track["rg_album_peak"],
    }
    if any(value is not None for value in gain.values()):
        entry["replayGain"] = gain
    if suffix not in {s.lstrip(".") for s in music_index.BROWSER_NATIVE}:
        entry["transcodedContentType"] = "audio/mpeg"
        entry["transcodedSuffix"] = "mp3"
    entry.update(_user_fields(ctx, track["id"]))
    return entry


def songs(ctx: Ctx, tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ctx.prefetch([track["id"] for track in tracks])
    return [song(ctx, track) for track in tracks]


def album(ctx: Ctx, row: dict[str, Any], *, child_style: bool = False) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": row["id"],
        "name": row["name"],
        "artist": row["artist"],
        "artistId": row["artist_id"],
        "coverArt": row["id"] if row["cover"] else None,
        "songCount": row["song_count"],
        "duration": int(round(float(row["duration"] or 0))),
        "created": _iso(row["added_at"]),
        "year": row["year"],
        "genre": row["genre"] or None,
        "genres": [{"name": row["genre"]}] if row["genre"] else [],
        "artists": [{"id": row["artist_id"], "name": row["artist"]}],
        "displayArtist": row["artist"],
        "isCompilation": False,
        "sortName": music_index.sort_name(row["name"]),
        "mediaType": "album",
    }
    if child_style:
        entry.update({"parent": row["dir_id"] or None, "isDir": True, "title": row["name"], "album": row["name"]})
    entry.update(_user_fields(ctx, row["id"]))
    return entry


def albums(ctx: Ctx, rows: list[dict[str, Any]], *, child_style: bool = False) -> list[dict[str, Any]]:
    ctx.prefetch([row["id"] for row in rows])
    return [album(ctx, row, child_style=child_style) for row in rows]


def artist(ctx: Ctx, row: dict[str, Any]) -> dict[str, Any]:
    entry = {
        "id": row["id"],
        "name": row["name"],
        "albumCount": row["album_count"],
        "coverArt": row["id"] if row["cover"] else None,
        "artistImageUrl": None,
        "sortName": row["sort_name"],
        "mediaType": "artist",
    }
    entry.update(_user_fields(ctx, row["id"]))
    return entry


def _index_letter(name: str) -> str:
    first = music_index.sort_name(name)[:1].upper()
    return first if first.isalpha() else "#"


def _indexed(entries: list[dict[str, Any]], name_key: str = "name") -> list[dict[str, Any]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for entry in entries:
        groups.setdefault(_index_letter(entry[name_key]), []).append(entry)
    return [{"name": letter, "artist": groups[letter]} for letter in sorted(groups, key=lambda k: (k == "#", k))]


# --------------------------------------------------------------------------- handlers

Handler = Callable[[Ctx], "dict[str, Any] | Response | None"]
HANDLERS: dict[str, Handler] = {}
ADMIN_ONLY: set[str] = set()


def handles(*names: str, admin: bool = False) -> Callable[[Handler], Handler]:
    def wrap(fn: Handler) -> Handler:
        for name in names:
            HANDLERS[name.lower()] = fn
            if admin:
                ADMIN_ONLY.add(name.lower())
        return fn

    return wrap


def _folder_id(ctx: Ctx) -> int | None:
    value = ctx.get("musicFolderId")
    if value is None:
        return None
    try:
        return int(value)
    except ValueError:
        return None


def _folders() -> list[Any]:
    return music_index.music_folders(security.library_roots())


@handles("ping")
def h_ping(ctx: Ctx):
    return None


@handles("getLicense")
def h_license(ctx: Ctx):
    return {"license": {"valid": True, "email": "", "licenseExpires": None, "trialExpires": None}}


@handles("getOpenSubsonicExtensions")
def h_extensions(ctx: Ctx):
    return {
        "openSubsonicExtensions": [
            {"name": "formPost", "versions": [1]},
            {"name": "songLyrics", "versions": [1]},
            {"name": "apiKeyAuthentication", "versions": [1]},
            {"name": "transcodeOffset", "versions": [1]},
            {"name": "getPodcastEpisode", "versions": [1]},
            {"name": "indexBasedQueue", "versions": [1]},
        ]
    }


@handles("getMusicFolders")
def h_music_folders(ctx: Ctx):
    folders = [{"id": index, "name": folder.name or str(folder)} for index, folder in enumerate(_folders(), start=1)]
    return {"musicFolders": {"musicFolder": folders}}


@handles("getIndexes")
def h_indexes(ctx: Ctx):
    dirs = music_index.root_dirs(_folder_id(ctx))
    entries = [{"id": row["id"], "name": row["name"]} for row in dirs]
    ctx.prefetch([e["id"] for e in entries])
    for entry in entries:
        entry.update(_user_fields(ctx, entry["id"]))
    status = music_index.scan_status()
    return {
        "indexes": {
            "lastModified": int((status.get("last_scan") or 0) * 1000),
            "ignoredArticles": "The El La Los Las Le Les",
            "index": _indexed(entries),
            "child": songs(ctx, music_index.root_tracks(_folder_id(ctx))),
        }
    }


@handles("getMusicDirectory")
def h_music_directory(ctx: Ctx):
    dir_id = ctx.need("id")
    if dir_id.startswith("al-"):
        row = music_index.get_album(dir_id)
        if row is None:
            raise SubsonicError(ERR_NOT_FOUND, "Directory not found")
        return {"directory": {"id": dir_id, "name": row["name"], "child": songs(ctx, music_index.album_tracks(dir_id))}}
    if dir_id.startswith("ar-"):
        row = music_index.get_artist(dir_id)
        if row is None:
            raise SubsonicError(ERR_NOT_FOUND, "Directory not found")
        return {"directory": {"id": dir_id, "name": row["name"], "child": albums(ctx, music_index.artist_albums(dir_id), child_style=True)}}
    folder = music_index.get_dir(dir_id)
    if folder is None:
        raise SubsonicError(ERR_NOT_FOUND, "Directory not found")
    subdirs, tracks = music_index.dir_children(dir_id)
    children: list[dict[str, Any]] = []
    ctx.prefetch([d["id"] for d in subdirs])
    for sub in subdirs:
        entry = {"id": sub["id"], "parent": dir_id, "isDir": True, "title": sub["name"], "coverArt": sub["id"]}
        entry.update(_user_fields(ctx, sub["id"]))
        children.append(entry)
    children.extend(songs(ctx, tracks))
    body = {"id": dir_id, "name": folder["name"], "parent": folder["parent_id"] or None, "child": children}
    body.update(_user_fields(ctx, dir_id))
    return {"directory": body}


@handles("getArtists")
def h_artists(ctx: Ctx):
    rows = music_index.list_artists(_folder_id(ctx))
    ctx.prefetch([row["id"] for row in rows])
    entries = [artist(ctx, row) for row in rows]
    return {"artists": {"ignoredArticles": "The A An", "index": _indexed(entries)}}


@handles("getArtist")
def h_artist(ctx: Ctx):
    row = music_index.get_artist(ctx.need("id"))
    if row is None:
        raise SubsonicError(ERR_NOT_FOUND, "Artist not found")
    body = artist(ctx, row)
    body["album"] = albums(ctx, music_index.artist_albums(row["id"]))
    return {"artist": body}


@handles("getAlbum")
def h_album(ctx: Ctx):
    row = music_index.get_album(ctx.need("id"))
    if row is None:
        raise SubsonicError(ERR_NOT_FOUND, "Album not found")
    body = album(ctx, row)
    body["song"] = songs(ctx, music_index.album_tracks(row["id"]))
    return {"album": body}


@handles("getSong")
def h_song(ctx: Ctx):
    track = music_index.get_track(ctx.need("id"))
    if track is None:
        raise SubsonicError(ERR_NOT_FOUND, "Song not found")
    return {"song": song(ctx, track)}


def _album_list(ctx: Ctx) -> list[dict[str, Any]]:
    kind = ctx.need("type")
    try:
        return music_index.list_albums(
            kind,
            storage_key=ctx.key,
            size=ctx.int("size", 10),
            offset=ctx.int("offset", 0),
            from_year=ctx.int("fromYear", 0) or None,
            to_year=ctx.int("toYear", 0) or None,
            genre=ctx.get("genre"),
            folder_id=_folder_id(ctx),
        )
    except ValueError as exc:
        raise SubsonicError(ERR_GENERIC, str(exc)) from exc


@handles("getAlbumList")
def h_album_list(ctx: Ctx):
    return {"albumList": {"album": albums(ctx, _album_list(ctx), child_style=True)}}


@handles("getAlbumList2")
def h_album_list2(ctx: Ctx):
    return {"albumList2": {"album": albums(ctx, _album_list(ctx))}}


@handles("getRandomSongs")
def h_random(ctx: Ctx):
    tracks = music_index.random_tracks(
        size=ctx.int("size", 10),
        genre=ctx.get("genre"),
        from_year=ctx.int("fromYear", 0) or None,
        to_year=ctx.int("toYear", 0) or None,
        folder_id=_folder_id(ctx),
    )
    return {"randomSongs": {"song": songs(ctx, tracks)}}


@handles("getGenres")
def h_genres(ctx: Ctx):
    return {"genres": {"genre": [{"songCount": g["songs"], "albumCount": g["albums"], "value": g["name"]} for g in music_index.genres()]}}


@handles("getSongsByGenre")
def h_songs_by_genre(ctx: Ctx):
    tracks = music_index.tracks_by_genre(ctx.need("genre"), count=ctx.int("count", 10), offset=ctx.int("offset", 0), folder_id=_folder_id(ctx))
    return {"songsByGenre": {"song": songs(ctx, tracks)}}


def _search(ctx: Ctx) -> dict[str, list[dict[str, Any]]]:
    return music_index.search(
        ctx.get("query", "") or "",
        artist_count=ctx.int("artistCount", 20),
        artist_offset=ctx.int("artistOffset", 0),
        album_count=ctx.int("albumCount", 20),
        album_offset=ctx.int("albumOffset", 0),
        song_count=ctx.int("songCount", 20),
        song_offset=ctx.int("songOffset", 0),
        folder_id=_folder_id(ctx),
    )


@handles("search2")
def h_search2(ctx: Ctx):
    found = _search(ctx)
    ctx.prefetch([a["id"] for a in found["artists"]])
    return {"searchResult2": {
        "artist": [artist(ctx, a) for a in found["artists"]],
        "album": albums(ctx, found["albums"], child_style=True),
        "song": songs(ctx, found["songs"]),
    }}


@handles("search3")
def h_search3(ctx: Ctx):
    found = _search(ctx)
    ctx.prefetch([a["id"] for a in found["artists"]])
    return {"searchResult3": {
        "artist": [artist(ctx, a) for a in found["artists"]],
        "album": albums(ctx, found["albums"]),
        "song": songs(ctx, found["songs"]),
    }}


@handles("search")
def h_search_old(ctx: Ctx):
    query = ctx.get("any") or ctx.get("title") or ctx.get("album") or ctx.get("artist") or ""
    found = music_index.search(query, artist_count=0, album_count=0, song_count=ctx.int("count", 20), song_offset=ctx.int("offset", 0))
    return {"searchResult": {"offset": ctx.int("offset", 0), "totalHits": len(found["songs"]), "match": songs(ctx, found["songs"])}}


@handles("getArtistInfo", "getArtistInfo2")
def h_artist_info(ctx: Ctx):
    item_id = ctx.need("id")
    tag = "artistInfo2" if ctx.params.get("_method") == "getartistinfo2" else "artistInfo"
    row = music_index.get_artist(item_id)
    info: dict[str, Any] = {"biography": None, "similarArtist": []}
    if row and row["cover"]:
        info["smallImageUrl"] = info["mediumImageUrl"] = info["largeImageUrl"] = None
    return {tag: info}


@handles("getAlbumInfo", "getAlbumInfo2")
def h_album_info(ctx: Ctx):
    ctx.need("id")
    return {"albumInfo": {"notes": None}}


@handles("getSimilarSongs", "getSimilarSongs2")
def h_similar(ctx: Ctx):
    item_id = ctx.need("id")
    tag = "similarSongs2" if ctx.params.get("_method") == "getsimilarsongs2" else "similarSongs"
    count = ctx.int("count", 50)
    track = music_index.get_track(item_id)
    genre = track["genre"] if track else None
    if item_id.startswith("ar-"):
        rows = music_index.artist_albums(item_id)
        genre = rows[0]["genre"] if rows else None
    tracks = music_index.random_tracks(size=count, genre=genre or None)
    return {tag: {"song": songs(ctx, tracks)}}


@handles("getTopSongs")
def h_top_songs(ctx: Ctx):
    name = ctx.need("artist")
    found = music_index.search(name, artist_count=1, album_count=0, song_count=0)
    tracks: list[dict[str, Any]] = []
    if found["artists"]:
        with music_index.connect() as conn:
            rows = conn.execute(
                """SELECT tracks.* FROM tracks LEFT JOIN user_items ui ON ui.item_id = tracks.id AND ui.storage_key = ?
                   WHERE tracks.artist_id = ? ORDER BY COALESCE(ui.play_count, 0) DESC, COALESCE(ui.rating, 0) DESC LIMIT ?""",
                (ctx.key, found["artists"][0]["id"], ctx.int("count", 50)),
            ).fetchall()
        tracks = [dict(r) for r in rows]
    return {"topSongs": {"song": songs(ctx, tracks)}}


@handles("getNowPlaying")
def h_now_playing(ctx: Ctx):
    entries = []
    for row in music_index.now_playing():
        track = music_index.get_track(row["track_id"])
        if track is None:
            continue
        entry = song(ctx, track)
        entry.update({"username": row["username"], "minutesAgo": int((time.time() - row["at"]) // 60), "playerId": 0, "playerName": row["player"]})
        entries.append(entry)
    return {"nowPlaying": {"entry": entries}}


@handles("getStarred")
def h_starred(ctx: Ctx):
    found = music_index.starred(ctx.key)
    ctx.prefetch([a["id"] for a in found["artists"]])
    return {"starred": {
        "artist": [artist(ctx, a) for a in found["artists"]],
        "album": albums(ctx, found["albums"], child_style=True),
        "song": songs(ctx, found["songs"]),
    }}


@handles("getStarred2")
def h_starred2(ctx: Ctx):
    found = music_index.starred(ctx.key)
    ctx.prefetch([a["id"] for a in found["artists"]])
    return {"starred2": {
        "artist": [artist(ctx, a) for a in found["artists"]],
        "album": albums(ctx, found["albums"]),
        "song": songs(ctx, found["songs"]),
    }}


def _star_ids(ctx: Ctx) -> list[str]:
    ids = ctx.all("id") + ctx.all("albumId") + ctx.all("artistId")
    if not ids:
        raise SubsonicError(ERR_MISSING, "Required parameter is missing: id")
    return ids


@handles("star")
def h_star(ctx: Ctx):
    music_index.set_starred(ctx.key, _star_ids(ctx), True)


@handles("unstar")
def h_unstar(ctx: Ctx):
    music_index.set_starred(ctx.key, _star_ids(ctx), False)


@handles("setRating")
def h_rating(ctx: Ctx):
    rating = ctx.int("rating", -1)
    if rating < 0 or rating > 5:
        raise SubsonicError(ERR_GENERIC, "rating must be 0 to 5")
    music_index.set_rating(ctx.key, ctx.need("id"), rating)


@handles("scrobble")
def h_scrobble(ctx: Ctx):
    ids = ctx.all("id")
    if not ids:
        raise SubsonicError(ERR_MISSING, "Required parameter is missing: id")
    times = ctx.all("time")
    submission = ctx.bool("submission", True)
    for index, track_id in enumerate(ids):
        at = None
        if submission:
            at = float(times[index]) / 1000.0 if index < len(times) else None
            music_index.record_play(ctx.key, track_id, at=at)
        else:
            music_index.set_now_playing(ctx.key, listen_auth.player_username(ctx.identity), ctx.get("c", "player") or "player", track_id)
        # The player has already decided this counts as a play.
        listen_media.forward_play(ctx.key, track_id, now_playing=not submission, at=at)
    try:
        from audiotheca import events

        events.emit_listen("listen.scrobble" if submission else "listen.now_playing", ids,
                           listen_auth.player_username(ctx.identity), client=ctx.get("c", "player") or "player")
    except Exception:  # noqa: BLE001 — events are best-effort
        pass


def _emit(event: str, data: dict[str, Any]) -> None:
    try:
        from audiotheca import events

        events.emit(event, data)
    except Exception:  # noqa: BLE001 — events are best-effort
        pass


# Playlists


def _playlist_entry(row: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "comment": row["comment"] or None,
        "owner": row["owner_name"] or listen_auth.player_username(ctx.identity),
        "public": bool(row["public"]),
        "songCount": int(row.get("song_count") or 0),
        "duration": int(round(float(row.get("duration") or 0))),
        "created": _iso(row["created_at"]),
        "changed": _iso(row["updated_at"]),
        "coverArt": row["id"],
        "readonly": row["storage_key"] != ctx.key,
    }


@handles("getPlaylists")
def h_playlists(ctx: Ctx):
    return {"playlists": {"playlist": [_playlist_entry(row, ctx) for row in music_index.list_playlists(ctx.key)]}}


@handles("getPlaylist")
def h_playlist(ctx: Ctx):
    found = music_index.get_playlist(ctx.need("id"), ctx.key)
    if found is None:
        raise SubsonicError(ERR_NOT_FOUND, "Playlist not found")
    row, tracks = found
    body = _playlist_entry(row, ctx)
    body["entry"] = songs(ctx, tracks)
    return {"playlist": body}


@handles("createPlaylist")
def h_create_playlist(ctx: Ctx):
    playlist_id = ctx.get("playlistId")
    name = ctx.get("name")
    if not playlist_id and not name:
        raise SubsonicError(ERR_MISSING, "Required parameter is missing: name")
    try:
        new_id = music_index.save_playlist(
            ctx.key, listen_auth.player_username(ctx.identity), playlist_id=playlist_id, name=name, track_ids=ctx.all("songId")
        )
    except PermissionError as exc:
        raise SubsonicError(ERR_FORBIDDEN, str(exc)) from exc
    ctx.params["id"] = new_id
    return h_playlist(ctx)


@handles("updatePlaylist")
def h_update_playlist(ctx: Ctx):
    public = ctx.get("public")
    try:
        music_index.save_playlist(
            ctx.key,
            listen_auth.player_username(ctx.identity),
            playlist_id=ctx.need("playlistId"),
            name=ctx.get("name"),
            comment=ctx.get("comment"),
            public=None if public is None else public.lower() == "true",
            add_ids=ctx.all("songIdToAdd"),
            remove_indexes=[int(i) for i in ctx.all("songIndexToRemove") if i.isdigit()],
        )
    except PermissionError as exc:
        raise SubsonicError(ERR_FORBIDDEN, str(exc)) from exc


@handles("deletePlaylist")
def h_delete_playlist(ctx: Ctx):
    if not music_index.delete_playlist(ctx.key, ctx.need("id")):
        raise SubsonicError(ERR_NOT_FOUND, "Playlist not found or not yours")


# Play queue and bookmarks


@handles("getPlayQueue")
def h_get_queue(ctx: Ctx):
    queue = music_index.get_play_queue(ctx.key)
    if queue is None:
        return {"playQueue": {"entry": []}}
    return {"playQueue": {
        "current": queue["current"] or None,
        "position": queue["position"],
        "username": listen_auth.player_username(ctx.identity),
        "changed": _iso(queue["updated_at"]),
        "changedBy": queue["changed_by"],
        "entry": songs(ctx, music_index.get_tracks(queue["ids"])),
    }}


@handles("getPlayQueueByIndex")
def h_get_queue_index(ctx: Ctx):
    queue = music_index.get_play_queue(ctx.key)
    if queue is None:
        return {"playQueueByIndex": {"entry": []}}
    ids = queue["ids"]
    current = queue["current"]
    return {"playQueueByIndex": {
        "currentIndex": ids.index(current) if current in ids else None,
        "position": queue["position"],
        "username": listen_auth.player_username(ctx.identity),
        "changed": _iso(queue["updated_at"]),
        "changedBy": queue["changed_by"],
        "entry": songs(ctx, music_index.get_tracks(ids)),
    }}


@handles("savePlayQueue")
def h_save_queue(ctx: Ctx):
    ids = ctx.all("id")
    music_index.save_play_queue(ctx.key, ids, ctx.get("current"), ctx.int("position", 0), ctx.get("c", "") or "")


@handles("savePlayQueueByIndex")
def h_save_queue_index(ctx: Ctx):
    ids = ctx.all("id")
    index = ctx.int("currentIndex", -1)
    current = ids[index] if 0 <= index < len(ids) else None
    music_index.save_play_queue(ctx.key, ids, current, ctx.int("position", 0), ctx.get("c", "") or "")


@handles("getBookmarks")
def h_bookmarks(ctx: Ctx):
    rows = music_index.bookmarks(ctx.key)
    tracks = {t["id"]: t for t in music_index.get_tracks([r["track_id"] for r in rows])}
    out = []
    for row in rows:
        track = tracks.get(row["track_id"])
        if track is None:
            continue
        out.append({
            "position": row["position_ms"],
            "username": listen_auth.player_username(ctx.identity),
            "comment": row["comment"] or None,
            "created": _iso(row["created_at"]),
            "changed": _iso(row["updated_at"]),
            "entry": song(ctx, track),
        })
    return {"bookmarks": {"bookmark": out}}


@handles("createBookmark")
def h_create_bookmark(ctx: Ctx):
    track_id = ctx.need("id")
    if _playable(track_id) is None and music_index.get_track(track_id) is None:
        raise SubsonicError(ERR_NOT_FOUND, "Song not found")
    music_index.save_bookmark(ctx.key, track_id, ctx.int("position", 0), ctx.get("comment", "") or "")


@handles("deleteBookmark")
def h_delete_bookmark(ctx: Ctx):
    music_index.delete_bookmark(ctx.key, ctx.need("id"))


# Lyrics


@handles("getLyrics")
def h_lyrics(ctx: Ctx):
    artist_name = ctx.get("artist", "") or ""
    title = ctx.get("title", "") or ""
    found = music_index.search(title, artist_count=0, album_count=0, song_count=20)
    for track in found["songs"]:
        if artist_name and music_index.norm_key(artist_name) not in music_index.norm_key(track["artist"]):
            continue
        text, _source = music_index.lyrics_for(track)
        if text:
            parsed = music_index.parse_lyrics(text)
            plain = "\n".join(line["value"] for line in parsed["lines"])
            return {"lyrics": {"artist": track["artist"], "title": track["title"], "value": plain}}
    return {"lyrics": {}}


@handles("getLyricsBySongId")
def h_lyrics_by_id(ctx: Ctx):
    track = music_index.get_track(ctx.need("id"))
    if track is None:
        raise SubsonicError(ERR_NOT_FOUND, "Song not found")
    text, _source = music_index.lyrics_for(track)
    if not text:
        return {"lyricsList": {"structuredLyrics": []}}
    parsed = music_index.parse_lyrics(text)
    return {"lyricsList": {"structuredLyrics": [{
        "displayArtist": track["artist"],
        "displayTitle": track["title"],
        "lang": "und",
        "offset": parsed["offset"],
        "synced": parsed["synced"],
        "line": parsed["lines"],
    }]}}


# Media


def _playable(item_id: str) -> dict[str, Any] | None:
    """A library track, or a downloaded podcast episode shaped like one."""
    if item_id.startswith("pe-"):
        episode = _podcasts().get_episode(item_id)
        return _podcasts().episode_track(episode) if episode else None
    return music_index.get_track(item_id)


@handles("stream")
def h_stream(ctx: Ctx):
    track = _playable(ctx.need("id"))
    if track is None:
        raise SubsonicError(ERR_NOT_FOUND, "Song not found")
    offset = 0.0
    try:
        offset = float(ctx.get("timeOffset", "0") or 0)
    except ValueError:
        offset = 0.0
    security.audit("listen_stream", track=track["id"], user=listen_auth.player_username(ctx.identity))
    return listen_media.stream_response(
        track,
        fmt=ctx.get("format"),
        max_bitrate=ctx.int("maxBitRate", 0),
        time_offset=offset,
        allow_transcoding=bool(listen_auth.load_config().get("allow_transcoding", True)),
        estimate_length=ctx.bool("estimateContentLength"),
    )


@handles("download")
def h_download(ctx: Ctx):
    track = _playable(ctx.need("id"))
    if track is None:
        raise SubsonicError(ERR_NOT_FOUND, "Song not found")
    security.audit("listen_download", track=track["id"], user=listen_auth.player_username(ctx.identity))
    return listen_media.stream_response(track, fmt="raw", download=True)


@handles("getCoverArt")
def h_cover(ctx: Ctx):
    item_id = ctx.need("id")
    if item_id.startswith("pc-"):
        from api.routers.listen import _podcast_cover

        try:
            return _podcast_cover(item_id, ctx.int("size", 0))
        except HTTPException as exc:
            raise SubsonicError(ERR_NOT_FOUND, "Cover art not found") from exc
    ref = music_index.cover_for(item_id)
    if not ref:
        raise SubsonicError(ERR_NOT_FOUND, "Cover art not found")
    try:
        return listen_media.cover_response(ref, ctx.int("size", 0))
    except HTTPException as exc:
        raise SubsonicError(ERR_NOT_FOUND, "Cover art not found") from exc


@handles("getAvatar")
def h_avatar(ctx: Ctx):
    raise SubsonicError(ERR_NOT_FOUND, "No avatar")


# Users and scanning


def _user_body(identity: accounts.Identity) -> dict[str, Any]:
    config = listen_auth.load_config()
    can_share = bool(config.get("shares_enabled")) and (identity.is_admin or bool(config.get("members_can_share")))
    return {
        "username": listen_auth.player_username(identity),
        "email": None,
        "scrobblingEnabled": True,
        "adminRole": identity.is_admin,
        "settingsRole": False,
        "downloadRole": True,
        "uploadRole": False,
        "playlistRole": True,
        "coverArtRole": False,
        "commentRole": False,
        "podcastRole": identity.is_admin,
        "streamRole": True,
        "jukeboxRole": False,
        "shareRole": can_share,
        "videoConversionRole": False,
        "folder": list(range(1, len(_folders()) + 1)),
    }


@handles("getUser")
def h_user(ctx: Ctx):
    name = ctx.get("username") or listen_auth.player_username(ctx.identity)
    if name.casefold() != listen_auth.player_username(ctx.identity).casefold() and not ctx.identity.is_admin:
        raise SubsonicError(ERR_FORBIDDEN, "Only an admin can look up other people")
    if name.casefold() == listen_auth.player_username(ctx.identity).casefold():
        return {"user": _user_body(ctx.identity)}
    for user in accounts.list_users():
        if str(user["username"]).casefold() == name.casefold():
            identity = accounts.Identity(kind="user", role=str(user["role"]), user_id=int(user["id"]), username=str(user["username"]))  # type: ignore[arg-type]
            return {"user": _user_body(identity)}
    raise SubsonicError(ERR_NOT_FOUND, "User not found")


@handles("getUsers", admin=True)
def h_users(ctx: Ctx):
    people = [ctx.identity] if not accounts.accounts_enabled() else [
        accounts.Identity(kind="user", role=str(u["role"]), user_id=int(u["id"]), username=str(u["username"]))  # type: ignore[arg-type]
        for u in accounts.list_users() if not u.get("disabled")
    ]
    return {"users": {"user": [_user_body(person) for person in people]}}


def _scan_body() -> dict[str, Any]:
    status = music_index.scan_status()
    return {"scanStatus": {"scanning": bool(status["scanning"]), "count": int(status["count"] or status["tracks"] or 0)}}


@handles("getScanStatus")
def h_scan_status(ctx: Ctx):
    return _scan_body()


@handles("startScan", admin=True)
def h_start_scan(ctx: Ctx):
    music_index.start_scan_thread(_folders(), full=ctx.bool("fullScan"))
    return _scan_body()


# Shares


def _share_entry(ctx: Ctx, share: dict[str, Any], base_url: str) -> dict[str, Any]:
    return {
        "id": share["id"],
        "url": f"{base_url}/share/{share['token']}",
        "description": share["description"] or None,
        "username": share["username"],
        "created": _iso(share["created_at"]),
        "expires": _iso(share["expires_at"]),
        "lastVisited": _iso(share["last_visited_at"]),
        "visitCount": share["visit_count"],
        "entry": songs(ctx, music_index.get_tracks(share["track_ids"])),
    }


def _require_share_role(ctx: Ctx) -> dict[str, Any]:
    config = listen_auth.load_config()
    if not config.get("shares_enabled"):
        raise SubsonicError(ERR_FORBIDDEN, "Sharing is turned off on this server")
    if not ctx.identity.is_admin and not config.get("members_can_share"):
        raise SubsonicError(ERR_FORBIDDEN, "Only admins can share on this server")
    return config


@handles("getShares")
def h_shares(ctx: Ctx):
    base = ctx.params.get("_base_url", "")
    items = shares.list_shares(ctx.identity)
    return {"shares": {"share": [_share_entry(ctx, s, base) for s in items]}}


@handles("createShare")
def h_create_share(ctx: Ctx):
    config = _require_share_role(ctx)
    ids = ctx.all("id")
    if not ids:
        raise SubsonicError(ERR_MISSING, "Required parameter is missing: id")
    expires = ctx.int("expires", 0)
    try:
        share = shares.create_share(
            ctx.identity,
            ids,
            description=ctx.get("description", "") or "",
            expires_at=expires / 1000.0 if expires else None,
            max_days=int(config.get("share_max_days") or 30),
        )
    except ValueError as exc:
        raise SubsonicError(ERR_NOT_FOUND, str(exc)) from exc
    _emit("listen.share_created", {"share": share["id"], "user": listen_auth.player_username(ctx.identity)})
    return {"shares": {"share": [_share_entry(ctx, share, ctx.params.get("_base_url", ""))]}}


@handles("updateShare")
def h_update_share(ctx: Ctx):
    config = _require_share_role(ctx)
    expires = ctx.int("expires", 0)
    if not shares.update_share(
        ctx.identity, ctx.need("id"), description=ctx.get("description"),
        expires_at=expires / 1000.0 if expires else None, max_days=int(config.get("share_max_days") or 30),
    ):
        raise SubsonicError(ERR_NOT_FOUND, "Share not found")


@handles("deleteShare")
def h_delete_share(ctx: Ctx):
    if not shares.delete_share(ctx.identity, ctx.need("id")):
        raise SubsonicError(ERR_NOT_FOUND, "Share not found")


# Podcasts and internet radio (podcasts come from audiotheca.podcasts when present)


def _podcasts():  # noqa: ANN202
    from audiotheca import podcasts

    return podcasts


def _episode(ctx: Ctx, episode: dict[str, Any]) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": episode["id"],
        "channelId": episode["channel_id"],
        "title": episode["title"],
        "description": (episode.get("description") or "")[:4000] or None,
        "publishDate": _iso(episode.get("published_at")),
        "status": episode.get("status") or "new",
        "isDir": False,
        "duration": int(episode.get("duration") or 0) or None,
        "coverArt": episode["channel_id"],
        "type": "podcast",
    }
    playable = _podcasts().episode_track(episode) if episode.get("status") == "completed" else None
    if playable:
        mime = music_index.LISTEN_MIME_BY_SUFFIX.get("." + playable["suffix"], "audio/mpeg")
        entry.update({
            "streamId": episode["id"],
            "parent": episode["channel_id"],
            "album": playable["album"],
            "artist": playable["artist"],
            "size": playable["size"],
            "contentType": mime,
            "suffix": playable["suffix"],
            "path": f"Podcasts/{playable['album']}/{episode['id']}.{playable['suffix']}",
        })
        entry.update(_user_fields(ctx, episode["id"]))
    return entry


@handles("getPodcasts")
def h_podcasts(ctx: Ctx):
    pods = _podcasts()
    include = ctx.bool("includeEpisodes", True)
    only = ctx.get("id")
    out = []
    for channel in pods.list_channels():
        if only and channel["id"] != only:
            continue
        entry = {
            "id": channel["id"],
            "url": channel["url"],
            "title": channel["title"],
            "description": channel.get("description") or None,
            "coverArt": channel["id"],
            "originalImageUrl": channel.get("image_url") or None,
            "status": channel.get("status") or "completed",
            "errorMessage": channel.get("error") or None,
        }
        if include:
            entry["episode"] = [_episode(ctx, e) for e in pods.list_episodes(channel["id"])]
        out.append(entry)
    return {"podcasts": {"channel": out}}


@handles("getNewestPodcasts")
def h_newest_podcasts(ctx: Ctx):
    return {"newestPodcasts": {"episode": [_episode(ctx, e) for e in _podcasts().newest_episodes(ctx.int("count", 20))]}}


@handles("getPodcastEpisode")
def h_podcast_episode(ctx: Ctx):
    episode = _podcasts().get_episode(ctx.need("id"))
    if episode is None:
        raise SubsonicError(ERR_NOT_FOUND, "Episode not found")
    return {"podcastEpisode": _episode(ctx, episode)}


@handles("refreshPodcasts", admin=True)
def h_refresh_podcasts(ctx: Ctx):
    _podcasts().refresh_all_async()


@handles("createPodcastChannel", admin=True)
def h_create_podcast(ctx: Ctx):
    try:
        _podcasts().add_channel(ctx.need("url"))
    except ValueError as exc:
        raise SubsonicError(ERR_GENERIC, str(exc)) from exc


@handles("deletePodcastChannel", admin=True)
def h_delete_podcast(ctx: Ctx):
    if not _podcasts().delete_channel(ctx.need("id")):
        raise SubsonicError(ERR_NOT_FOUND, "Channel not found")


@handles("downloadPodcastEpisode", admin=True)
def h_download_episode(ctx: Ctx):
    try:
        _podcasts().download_episode_async(ctx.need("id"))
    except ValueError as exc:
        raise SubsonicError(ERR_NOT_FOUND, str(exc)) from exc


@handles("deletePodcastEpisode", admin=True)
def h_delete_episode(ctx: Ctx):
    if not _podcasts().delete_episode(ctx.need("id")):
        raise SubsonicError(ERR_NOT_FOUND, "Episode not found")


@handles("getInternetRadioStations")
def h_radio(ctx: Ctx):
    stations = _podcasts().list_radio()
    return {"internetRadioStations": {"internetRadioStation": [
        {"id": s["id"], "name": s["name"], "streamUrl": s["stream_url"], "homePageUrl": s.get("home_url") or None} for s in stations
    ]}}


@handles("createInternetRadioStation", admin=True)
def h_create_radio(ctx: Ctx):
    try:
        _podcasts().add_radio(ctx.need("name"), ctx.need("streamUrl"), ctx.get("homepageUrl", "") or "")
    except ValueError as exc:
        raise SubsonicError(ERR_GENERIC, str(exc)) from exc


@handles("updateInternetRadioStation", admin=True)
def h_update_radio(ctx: Ctx):
    try:
        ok = _podcasts().update_radio(ctx.need("id"), ctx.need("name"), ctx.need("streamUrl"), ctx.get("homepageUrl", "") or "")
    except ValueError as exc:
        raise SubsonicError(ERR_GENERIC, str(exc)) from exc
    if not ok:
        raise SubsonicError(ERR_NOT_FOUND, "Station not found")


@handles("deleteInternetRadioStation", admin=True)
def h_delete_radio(ctx: Ctx):
    if not _podcasts().delete_radio(ctx.need("id")):
        raise SubsonicError(ERR_NOT_FOUND, "Station not found")


# Not offered: video, chat and jukebox control answer with "not authorized".


@handles("getVideos", "getVideoInfo", "getCaptions", "hls", "getChatMessages", "addChatMessage", "jukeboxControl",
         "createUser", "updateUser", "deleteUser", "changePassword")
def h_not_offered(ctx: Ctx):
    method = ctx.params.get("_method", "")
    if method == "getvideos":
        return {"videos": {}}
    if method == "getchatmessages":
        return {"chatMessages": {}}
    raise SubsonicError(ERR_FORBIDDEN, "Manage accounts and passwords in Audiotheca itself, not from a player.")


# --------------------------------------------------------------------------- entry point


def _base_url(request: Request) -> str:
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


async def _params(request: Request) -> tuple[dict[str, str], dict[str, list[str]]]:
    multi: dict[str, list[str]] = {}
    for key, value in request.query_params.multi_items():
        multi.setdefault(key, []).append(value)
    if request.method == "POST":
        content_type = request.headers.get("content-type", "")
        if "application/x-www-form-urlencoded" in content_type:
            from urllib.parse import parse_qsl

            raw = await request.body()
            if len(raw) > 1024 * 1024:
                raise SubsonicError(ERR_GENERIC, "Request body is too large")
            for key, value in parse_qsl(raw.decode("utf-8", "replace"), keep_blank_values=True):
                multi.setdefault(key, []).append(value)
    single = {key: values[0] for key, values in multi.items()}
    return single, multi


def _authenticate(request: Request, params: dict[str, str]) -> accounts.Identity:
    username = params.get("u", "")
    api_key = params.get("apiKey", "")
    password = params.get("p", "")
    token = params.get("t", "")
    salt = params.get("s", "")
    if api_key and (username or password or token):
        raise SubsonicError(ERR_CONFLICT, "Use either apiKey or a username and password, not both.")
    if not api_key and not username:
        raise SubsonicError(ERR_MISSING, "Required parameter is missing: u")
    if not api_key and not password and not (token and salt):
        raise SubsonicError(ERR_MISSING, "Required parameter is missing: p, or t and s")
    address = security.client_address(request)
    who = username or "apikey"
    wait = login_limits.check(who, address)
    if wait:
        raise SubsonicError(ERR_AUTH, login_limits.paused_message(wait))
    identity = listen_auth.authenticate(
        username=username, password=password, token=token, salt=salt, api_key=api_key, client=params.get("c", "")
    )
    if identity is None:
        login_limits.failed(who, address)
        security.audit("listen_auth_failed", username=username[:64], client=address)
        if api_key:
            raise SubsonicError(ERR_BAD_KEY, "Invalid API key")
        raise SubsonicError(ERR_AUTH, "Wrong username or password. Use an app password made in Audiotheca under Listen, Players.")
    login_limits.succeeded(who)
    return identity


@router.api_route("/rest/{method}", methods=["GET", "POST"])
async def subsonic_entry(method: str, request: Request) -> Response:
    from starlette.concurrency import run_in_threadpool

    try:
        params, multi = await _params(request)
    except SubsonicError as exc:
        return _error(dict(request.query_params), exc.code, exc.message)
    name = method[:-5] if method.lower().endswith(".view") else method
    key = name.lower()
    if not listen_auth.subsonic_enabled():
        return _error(params, ERR_FORBIDDEN, "The Subsonic API is turned off. An admin can turn it on in Audiotheca under Listen, Settings.")
    try:
        identity = await run_in_threadpool(_authenticate, request, params)
    except SubsonicError as exc:
        return _error(params, exc.code, exc.message)
    handler = HANDLERS.get(key)
    if handler is None:
        return _error(params, ERR_NOT_FOUND, f"Unknown method: {name}")
    if key in ADMIN_ONLY and not identity.is_admin:
        return _error(params, ERR_FORBIDDEN, "Only an admin can do this.")
    params["_method"] = key
    params["_base_url"] = _base_url(request)
    ctx = Ctx(identity, params, multi)
    token = accounts.current_identity_var.set(identity)
    try:
        result = await run_in_threadpool(handler, ctx)
    except SubsonicError as exc:
        return _error(params, exc.code, exc.message)
    except HTTPException as exc:
        code = ERR_NOT_FOUND if exc.status_code == 404 else ERR_FORBIDDEN if exc.status_code == 403 else ERR_GENERIC
        return _error(params, code, str(exc.detail))
    finally:
        accounts.current_identity_var.reset(token)
    if isinstance(result, Response):
        return result
    return _render(params, result)
