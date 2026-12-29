"""Find an album online (MusicBrainz, Discogs) and write its tags and cover to a folder, with review and undo.

1. **Search**: from a folder's current tags (album and artist) or its name
   ("Artist - Album (Year)"), a typed query, a barcode or catalogue number,
   or an AcoustID fingerprint of one file. MusicBrainz needs nothing; Discogs
   needs a personal token (``DISCOGS_TOKEN`` or the setting).
2. **Match**: the release's tracks are paired with the folder's files by disc
   and track number when every file has one, otherwise by title similarity and
   length. Each pair gets a score so weak matches stand out.
3. **Review**: the plan lists, per file, every tag that would change from what
   to what, and the cover that would be embedded or saved as ``cover.jpg``.
4. **Write**: only the reviewed fields, recorded as a batch that can be undone.

MusicBrainz asks clients to send at most one request a second and to name
themselves, so requests are spaced and carry the app's name. Lookups respect
the air-gap setting.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from audiotheca import tag_io

MB_ROOT = "https://musicbrainz.org/ws/2"
CAA_ROOT = "https://coverartarchive.org"
DISCOGS_ROOT = "https://api.discogs.com"
USER_AGENT = "Audiotheca/1.12 ( https://github.com/cephyrixzyth/Audiotheca )"
TIMEOUT_S = 15.0
MAX_COVER_BYTES = 8 * 1024 * 1024
WRITE_FIELDS = ("title", "artist", "album", "albumartist", "tracknumber", "discnumber", "date", "originaldate",
                "genre", "label", "catalognumber", "barcode", "isrc", "media", "musicbrainz_trackid",
                "musicbrainz_albumid", "musicbrainz_artistid", "musicbrainz_albumartistid",
                "musicbrainz_releasegroupid", "discogs_release_id")
BATCH_FOLDER = "tag_lookup_batches"

_mb_lock = threading.Lock()
_mb_last = 0.0
Fetcher = Callable[[str, dict[str, str]], bytes]


class LookupError_(Exception):
    pass


def _http(url: str, headers: dict[str, str]) -> bytes:
    from api.security import open_outbound_url

    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **headers})
    with open_outbound_url(req, timeout=TIMEOUT_S) as resp:  # https only, redirects re-checked
        return resp.read(MAX_COVER_BYTES + 1)


_fetch: Fetcher = _http


def set_fetcher(fetcher: Fetcher | None) -> None:
    """Tests swap the network for canned answers."""
    global _fetch
    _fetch = fetcher or _http


def _get(url: str, *, headers: dict[str, str] | None = None, musicbrainz: bool = False) -> bytes:
    from audiotheca.runtime_policy import outbound_allowed

    if not outbound_allowed():
        raise LookupError_("Online lookups are off (air-gap mode).")
    global _mb_last
    if musicbrainz:
        with _mb_lock:
            wait = 1.05 - (time.monotonic() - _mb_last)
            if wait > 0 and _fetch is _http:
                time.sleep(wait)
            _mb_last = time.monotonic()
    try:
        return _fetch(url, headers or {})
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise LookupError_("Not found") from exc
        if exc.code in (401, 403):
            raise LookupError_("The service refused the request (check the Discogs token).") from exc
        raise LookupError_(f"The service answered {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise LookupError_(f"Could not reach the service: {exc}") from exc


def _json(url: str, **kwargs: Any) -> Any:
    try:
        return json.loads(_get(url, **kwargs))
    except ValueError as exc:
        raise LookupError_("The service sent something that is not JSON") from exc


def discogs_token() -> str:
    from audiotheca.local_storage import read_json

    return os.environ.get("DISCOGS_TOKEN", "").strip() or str(read_json(_settings_path(), {}).get("discogs_token") or "")


def _settings_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "tag_lookup_settings.json"


def save_settings(payload: dict[str, Any]) -> dict[str, Any]:
    from audiotheca.local_storage import read_json, write_json

    settings = read_json(_settings_path(), {})
    if "discogs_token" in payload:
        token = str(payload.get("discogs_token") or "").strip()
        if token and not re.fullmatch(r"[A-Za-z0-9]{20,64}", token):
            raise LookupError_("That does not look like a Discogs personal access token")
        settings["discogs_token"] = token
    write_json(_settings_path(), settings)
    return settings_status()


def settings_status() -> dict[str, Any]:
    return {"discogs": bool(discogs_token()), "discogs_from_env": bool(os.environ.get("DISCOGS_TOKEN", "").strip())}


# --------------------------------------------------------------------------- folder reading


def folder_files(folder: Path) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in tag_io.WRITABLE_EXTS
                  and not p.name.startswith("._"))


def _length(path: Path) -> float | None:
    try:
        from mutagen import File as MutagenFile  # type: ignore[import-untyped]

        info = getattr(MutagenFile(str(path)), "info", None)
        return float(info.length) if info and info.length else None
    except Exception:  # noqa: BLE001
        return None


def describe_folder(folder: Path) -> dict[str, Any]:
    files = []
    albums: dict[str, int] = {}
    artists: dict[str, int] = {}
    for item in folder_files(folder):
        try:
            tags = tag_io.read(item)
        except Exception:  # noqa: BLE001
            tags = {}
        files.append({"path": str(item), "name": item.name, "tags": tags, "length": _length(item)})
        for key, bucket in (("album", albums), ("albumartist", artists), ("artist", artists)):
            for value in tags.get(key, [])[:1]:
                bucket[value] = bucket.get(value, 0) + 1
    album = max(albums, key=albums.get) if albums else ""
    artist = max(artists, key=artists.get) if artists else ""
    if not album:
        guess = guess_from_name(folder.name)
        album = guess["album"]
        artist = artist or guess["artist"]
    return {"folder": str(folder), "files": files, "album": album, "artist": artist}


def guess_from_name(name: str) -> dict[str, str]:
    text = re.sub(r"[\[(](?:19|20)\d\d[\])]", "", name)
    text = re.sub(r"[\[(][^\])]*(?:flac|mp3|web|cd|vinyl|24bit|16bit|320)[^\])]*[\])]", "", text, flags=re.I)
    year = re.search(r"(?:19|20)\d\d", name)
    parts = re.split(r"\s+-\s+|\s+–\s+", text.strip(), maxsplit=1)
    if len(parts) == 2:
        return {"artist": parts[0].strip(" ._"), "album": parts[1].strip(" ._"), "year": year.group(0) if year else ""}
    return {"artist": "", "album": text.strip(" ._"), "year": year.group(0) if year else ""}


# --------------------------------------------------------------------------- search


def _mb_query(artist: str, album: str, *, barcode: str = "", catno: str = "") -> str:
    def q(value: str) -> str:
        return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'

    parts = []
    if barcode:
        parts.append(f"barcode:{q(barcode)}")
    if catno:
        parts.append(f"catno:{q(catno)}")
    if album:
        parts.append(f"release:{q(album)}")
    if artist:
        parts.append(f"artist:{q(artist)}")
    return " AND ".join(parts)


def search(*, artist: str = "", album: str = "", barcode: str = "", catno: str = "", sources: tuple[str, ...] = ("musicbrainz",),
           limit: int = 10) -> dict[str, Any]:
    if not any((artist, album, barcode, catno)):
        raise LookupError_("Give an album, an artist, a barcode or a catalogue number")
    results: list[dict[str, Any]] = []
    errors: dict[str, str] = {}
    if "musicbrainz" in sources:
        try:
            query = urllib.parse.urlencode({"query": _mb_query(artist, album, barcode=barcode, catno=catno),
                                            "fmt": "json", "limit": str(limit)})
            data = _json(f"{MB_ROOT}/release/?{query}", musicbrainz=True)
            for rel in data.get("releases") or []:
                results.append({
                    "source": "musicbrainz", "id": rel.get("id"), "title": rel.get("title"),
                    "artist": _credit(rel.get("artist-credit")), "date": rel.get("date") or "",
                    "country": rel.get("country") or "", "tracks": rel.get("track-count"),
                    "format": ", ".join(m.get("format") or "" for m in rel.get("media") or [] if m.get("format")),
                    "label": ", ".join((li.get("label") or {}).get("name") or "" for li in rel.get("label-info") or []),
                    "catno": ", ".join(li.get("catalog-number") or "" for li in rel.get("label-info") or []
                                       if li.get("catalog-number")),
                    "barcode": rel.get("barcode") or "", "score": rel.get("score"),
                })
        except LookupError_ as exc:
            errors["musicbrainz"] = str(exc)
    if "discogs" in sources:
        token = discogs_token()
        if not token:
            errors["discogs"] = "Add a Discogs personal access token to search Discogs."
        else:
            try:
                params = {"type": "release", "per_page": str(limit)}
                if barcode:
                    params["barcode"] = barcode
                if catno:
                    params["catno"] = catno
                if album:
                    params["release_title"] = album
                if artist:
                    params["artist"] = artist
                data = _json(f"{DISCOGS_ROOT}/database/search?{urllib.parse.urlencode(params)}",
                             headers={"Authorization": f"Discogs token={token}"})
                for rel in data.get("results") or []:
                    title = str(rel.get("title") or "")
                    a, _, t = title.partition(" - ")
                    results.append({
                        "source": "discogs", "id": str(rel.get("id")), "title": t or title, "artist": a if t else "",
                        "date": str(rel.get("year") or ""), "country": rel.get("country") or "",
                        "format": ", ".join(rel.get("format") or []), "label": ", ".join((rel.get("label") or [])[:2]),
                        "catno": rel.get("catno") or "", "barcode": ", ".join((rel.get("barcode") or [])[:1]),
                        "thumb": rel.get("thumb") or "",
                    })
            except LookupError_ as exc:
                errors["discogs"] = str(exc)
    return {"results": results, "errors": errors}


def from_acoustid(path: Path) -> dict[str, Any]:
    """Releases that contain the recording AcoustID finds for one file."""
    from audiotheca.acoustid_lookup import lookup_fingerprint
    from audiotheca.audio_fingerprint import fingerprint_file

    fp = fingerprint_file(path)
    if not fp.get("ok"):
        raise LookupError_(fp.get("error") or "Could not fingerprint this file")
    found = lookup_fingerprint(str(fp.get("fingerprint") or ""), fp.get("duration"), meta="recordings+releases")
    if not found.get("ok"):
        raise LookupError_(found.get("error") or "No AcoustID match")
    recordings = [r for row in found.get("results") or [] for r in row.get("recordings") or []]
    results = []
    for rec in recordings[:3]:
        if not rec.get("id"):
            continue
        data = _json(f"{MB_ROOT}/recording/{rec['id']}?inc=releases+artist-credits&fmt=json", musicbrainz=True)
        for rel in data.get("releases") or []:
            results.append({"source": "musicbrainz", "id": rel.get("id"), "title": rel.get("title"),
                            "artist": _credit(data.get("artist-credit")), "date": rel.get("date") or "",
                            "country": rel.get("country") or "", "recording": rec.get("title")})
    return {"results": results[:20], "errors": {}}


def _credit(credits: Any) -> str:
    out = ""
    for credit in credits or []:
        out += str(credit.get("name") or (credit.get("artist") or {}).get("name") or "") + str(credit.get("joinphrase") or "")
    return out.strip()


# --------------------------------------------------------------------------- release details


def release(source: str, release_id: str) -> dict[str, Any]:
    if source == "musicbrainz":
        if not re.fullmatch(r"[0-9a-f-]{36}", release_id or ""):
            raise LookupError_("Not a MusicBrainz release id")
        data = _json(f"{MB_ROOT}/release/{release_id}?inc=recordings+artist-credits+labels+release-groups+isrcs+genres"
                     "&fmt=json", musicbrainz=True)
        group = data.get("release-group") or {}
        album_artist = _credit(data.get("artist-credit"))
        album_artist_id = ((data.get("artist-credit") or [{}])[0].get("artist") or {}).get("id", "")
        labels = data.get("label-info") or []
        genres = [g.get("name") for g in (data.get("genres") or group.get("genres") or []) if g.get("name")]
        media = data.get("media") or []
        tracks = []
        for disc_index, medium in enumerate(media, start=1):
            for track in medium.get("tracks") or []:
                rec = track.get("recording") or {}
                tracks.append({
                    "disc": disc_index, "discs": len(media), "number": int(track.get("position") or 0),
                    "total": len(medium.get("tracks") or []), "title": track.get("title") or rec.get("title") or "",
                    "artist": _credit(track.get("artist-credit") or rec.get("artist-credit")) or album_artist,
                    "artist_id": ((track.get("artist-credit") or rec.get("artist-credit") or [{}])[0].get("artist") or {}).get("id", ""),
                    "length": (track.get("length") or rec.get("length") or 0) / 1000 or None,
                    "recording_id": rec.get("id") or "", "isrc": (rec.get("isrcs") or [""])[0],
                    "media": medium.get("format") or "",
                })
        return {
            "source": "musicbrainz", "id": release_id, "album": data.get("title") or "", "albumartist": album_artist,
            "albumartist_id": album_artist_id, "date": data.get("date") or "",
            "originaldate": group.get("first-release-date") or "", "label": (labels[0].get("label") or {}).get("name", "")
            if labels else "", "catalognumber": labels[0].get("catalog-number") or "" if labels else "",
            "barcode": data.get("barcode") or "", "genre": genres[:3], "releasegroup_id": group.get("id") or "",
            "tracks": tracks, "cover": f"{CAA_ROOT}/release/{release_id}/front-1200"
            if (data.get("cover-art-archive") or {}).get("front") else None,
        }
    if source == "discogs":
        if not re.fullmatch(r"\d{1,12}", release_id or ""):
            raise LookupError_("Not a Discogs release id")
        token = discogs_token()
        headers = {"Authorization": f"Discogs token={token}"} if token else {}
        data = _json(f"{DISCOGS_ROOT}/releases/{release_id}", headers=headers)
        album_artist = " ".join(f"{a.get('anv') or a.get('name', '')}{(' ' + a['join']) if a.get('join') else ''}"
                                for a in data.get("artists") or []).strip()
        album_artist = re.sub(r" \(\d+\)", "", album_artist)
        tracks = []
        discs: set[int] = set()
        counter: dict[int, int] = {}
        for item in data.get("tracklist") or []:
            if item.get("type_", "track") != "track":
                continue
            pos = str(item.get("position") or "")
            match = re.match(r"(?:(\d+)[-.])?([A-Z]?)(\d+)", pos)
            disc = int(match.group(1)) if match and match.group(1) else 1
            discs.add(disc)
            counter[disc] = counter.get(disc, 0) + 1
            artists = item.get("artists") or []
            minutes, _, seconds = str(item.get("duration") or "").partition(":")
            length = int(minutes) * 60 + int(seconds) if minutes.isdigit() and seconds.isdigit() else None
            tracks.append({"disc": disc, "number": counter[disc], "title": item.get("title") or "",
                           "artist": re.sub(r" \(\d+\)", "", " ".join(a.get("name", "") for a in artists)) or album_artist,
                           "length": length, "position": pos})
        for track in tracks:
            track["discs"] = len(discs)
            track["total"] = counter[track["disc"]]
        labels = data.get("labels") or []
        images = [i for i in data.get("images") or [] if i.get("type") == "primary"] or data.get("images") or []
        return {
            "source": "discogs", "id": release_id, "album": data.get("title") or "", "albumartist": album_artist,
            "date": str(data.get("released") or data.get("year") or ""), "originaldate": "",
            "label": re.sub(r" \(\d+\)", "", labels[0].get("name", "")) if labels else "",
            "catalognumber": labels[0].get("catno", "") if labels else "",
            "barcode": next((i.get("value", "") for i in data.get("identifiers") or [] if i.get("type") == "Barcode"), ""),
            "genre": (data.get("styles") or data.get("genres") or [])[:3], "tracks": tracks,
            "cover": images[0].get("uri") if images else None,
        }
    raise LookupError_("source must be musicbrainz or discogs")


# --------------------------------------------------------------------------- matching


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _file_title(f: dict[str, Any]) -> str:
    title = (f["tags"].get("title") or [""])[0]
    if title:
        return title
    stem = Path(f["name"]).stem
    return re.sub(r"^\s*(?:\d+[-.]\s*)?\d{1,3}\s*[-._ ]+\s*", "", stem)


def _file_number(f: dict[str, Any]) -> tuple[int, int] | None:
    raw = (f["tags"].get("tracknumber") or [""])[0]
    disc_raw = (f["tags"].get("discnumber") or ["1"])[0]
    number = re.match(r"\d+", raw or "")
    if not number:
        number = re.match(r"\s*(?:(\d)[-.])?(\d{1,3})\b", Path(f["name"]).stem)
        if not number:
            return None
        disc = int(number.group(1)) if number.group(1) else 1
        return disc, int(number.group(2))
    disc = re.match(r"\d+", disc_raw or "1")
    return (int(disc.group(0)) if disc else 1), int(number.group(0))


def _similarity(a: str, b: str) -> float:
    try:
        from rapidfuzz import fuzz  # type: ignore[import-untyped]

        return fuzz.token_sort_ratio(_norm(a), _norm(b)) / 100
    except ImportError:
        import difflib

        return difflib.SequenceMatcher(None, _norm(a), _norm(b)).ratio()


def match(files: list[dict[str, Any]], tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    pairs: list[dict[str, Any]] = []
    numbers = [_file_number(f) for f in files]
    by_number = {(t["disc"], t["number"]): t for t in tracks}
    if files and all(n is not None for n in numbers) and len(set(numbers)) == len(numbers) \
            and all(n in by_number for n in numbers):
        for f, n in zip(files, numbers):
            pairs.append({"file": f, "track": by_number[n], "by": "number"})
    else:
        candidates = []
        for fi, f in enumerate(files):
            for ti, t in enumerate(tracks):
                score = _similarity(_file_title(f), t["title"])
                if f.get("length") and t.get("length"):
                    score = 0.75 * score + 0.25 * max(0.0, 1 - abs(f["length"] - t["length"]) / 30)
                candidates.append((score, fi, ti))
        used_f: set[int] = set()
        used_t: set[int] = set()
        for score, fi, ti in sorted(candidates, reverse=True):
            if fi in used_f or ti in used_t:
                continue
            used_f.add(fi)
            used_t.add(ti)
            pairs.append({"file": files[fi], "track": tracks[ti], "by": "title"})
        for fi, f in enumerate(files):
            if fi not in used_f:
                pairs.append({"file": f, "track": None, "by": "none"})
    for pair in pairs:
        f, t = pair["file"], pair["track"]
        if t is None:
            pair["score"] = 0.0
            continue
        score = _similarity(_file_title(f), t["title"])
        if f.get("length") and t.get("length"):
            gap = abs(f["length"] - t["length"])
            pair["length_gap"] = round(gap, 1)
            score = 0.7 * score + 0.3 * max(0.0, 1 - gap / 15)
        pair["score"] = round(score, 2)
    return sorted(pairs, key=lambda p: p["file"]["name"])


def _proposed(rel: dict[str, Any], track: dict[str, Any]) -> dict[str, list[str]]:
    values: dict[str, list[str]] = {
        "title": [track["title"]], "artist": [track["artist"]], "album": [rel["album"]],
        "albumartist": [rel["albumartist"]], "tracknumber": [f"{track['number']}/{track['total']}"],
        "discnumber": [f"{track['disc']}/{track.get('discs') or 1}"], "date": [rel["date"]],
        "originaldate": [rel.get("originaldate") or ""], "genre": list(rel.get("genre") or []),
        "label": [rel.get("label") or ""], "catalognumber": [rel.get("catalognumber") or ""],
        "barcode": [rel.get("barcode") or ""], "isrc": [track.get("isrc") or ""], "media": [track.get("media") or ""],
    }
    if rel["source"] == "musicbrainz":
        values.update({"musicbrainz_trackid": [track.get("recording_id") or ""], "musicbrainz_albumid": [rel["id"]],
                       "musicbrainz_artistid": [track.get("artist_id") or ""],
                       "musicbrainz_albumartistid": [rel.get("albumartist_id") or ""],
                       "musicbrainz_releasegroupid": [rel.get("releasegroup_id") or ""]})
    else:
        values["discogs_release_id"] = [rel["id"]]
    return {k: [v for v in vals if v] for k, vals in values.items()}


def plan(folder: Path, source: str, release_id: str, *, fields: list[str] | None = None, keep_existing: bool = False,
         cover: str = "embed", pairs_override: dict[str, int] | None = None) -> dict[str, Any]:
    """What writing ``release`` to ``folder`` would change. ``pairs_override`` maps a file path to a track index."""
    rel = release(source, release_id)
    info = describe_folder(folder)
    wanted = [f for f in (fields or WRITE_FIELDS) if f in WRITE_FIELDS]
    pairs = match(info["files"], rel["tracks"])
    if pairs_override:
        for pair in pairs:
            index = pairs_override.get(pair["file"]["path"])
            if index is not None and 0 <= index < len(rel["tracks"]):
                pair["track"], pair["by"], pair["score"] = rel["tracks"][index], "you", 1.0
    rows = []
    for pair in pairs:
        f, t = pair["file"], pair["track"]
        row: dict[str, Any] = {"path": f["path"], "name": f["name"], "by": pair["by"], "score": pair["score"],
                               "track": t, "changes": {}}
        if t is not None:
            proposed = _proposed(rel, t)
            for key in wanted:
                new = proposed.get(key, [])
                old = f["tags"].get(key, [])
                if keep_existing and old:
                    continue
                if new and new != old:
                    row["changes"][key] = {"from": old, "to": new}
        rows.append(row)
    unmatched_tracks = [t for t in rel["tracks"] if all(r["track"] is not t for r in rows)]
    return {"release": {k: v for k, v in rel.items() if k != "tracks"}, "tracks": rel["tracks"], "rows": rows,
            "unmatched_tracks": unmatched_tracks, "cover": cover if rel.get("cover") else "none", "fields": wanted}


def fetch_cover(url: str) -> bytes:
    host = urllib.parse.urlparse(url).hostname or ""
    if not url.startswith("https://") or not (host.endswith("coverartarchive.org") or host.endswith("archive.org")
                                              or host.endswith("discogs.com")):
        raise LookupError_("Cover art can only come from the Cover Art Archive or Discogs")
    data = _get(url)
    if len(data) > MAX_COVER_BYTES:
        raise LookupError_("The cover is larger than 8 MB")
    if not (data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n"):
        raise LookupError_("The cover is not a JPEG or PNG image")
    return data


def apply(planned: dict[str, Any], *, min_score: float = 0.0) -> dict[str, Any]:
    cover_mode = planned.get("cover") or "none"
    cover_data: bytes | None = None
    cover_error = None
    if cover_mode in {"embed", "file", "both"} and planned["release"].get("cover"):
        try:
            cover_data = fetch_cover(planned["release"]["cover"])
        except LookupError_ as exc:
            cover_error = str(exc)
    done, failed = [], []
    folder = Path(planned["rows"][0]["path"]).parent if planned["rows"] else None
    for row in planned["rows"]:
        if row["track"] is None or row["score"] < min_score:
            continue
        values = {k: v["to"] for k, v in row["changes"].items()}
        embed = cover_data is not None and cover_mode in {"embed", "both"}
        if not values and not embed:
            continue
        path = Path(row["path"])
        try:
            before = {k: tag_io.read(path).get(k, []) for k in values}
            old_cover = tag_io.read_cover(path) if embed else None
            if values:
                tag_io.write(path, values)
            if embed:
                tag_io.write_cover(path, cover_data)
            record: dict[str, Any] = {"path": str(path), "before": before, "after": values}
            if embed:
                from base64 import b64encode

                record["cover_before"] = b64encode(old_cover).decode("ascii") if old_cover else None
                record["cover_after"] = tag_io.cover_digest(cover_data)
            done.append(record)
        except Exception as exc:  # noqa: BLE001
            failed.append({"path": str(path), "error": str(exc)})
    saved_file = None
    if cover_data is not None and cover_mode in {"file", "both"} and folder is not None:
        ext = ".png" if cover_data[:4] == b"\x89PNG" else ".jpg"
        target = folder / f"cover{ext}"
        if not target.exists():
            target.write_bytes(cover_data)
            saved_file = str(target)
    batch = tag_io.record_batch(BATCH_FOLDER, "lookup", done, {
        "label": f"{planned['release'].get('albumartist', '')} - {planned['release'].get('album', '')}",
        "cover_file": saved_file}) if done or saved_file else None
    return {"batch": batch, "written": len(done), "failed": failed, "cover_file": saved_file, "cover_error": cover_error}


def undo(batch: str) -> dict[str, Any]:
    path, data = tag_io.load_batch(BATCH_FOLDER, batch)
    restored, conflicts = 0, []
    for row in data.get("files") or []:
        target = Path(row["path"])
        try:
            current = tag_io.read(target)
            if any(current.get(k, []) != v for k, v in row["after"].items()):
                conflicts.append({"path": row["path"], "error": "Its tags changed since; left as they are"})
                continue
            if row["after"]:
                tag_io.write(target, row["before"])
            if "cover_after" in row and tag_io.cover_digest(tag_io.read_cover(target)) == row["cover_after"]:
                from base64 import b64decode

                tag_io.write_cover(target, b64decode(row["cover_before"]) if row.get("cover_before") else None)
            restored += 1
        except Exception as exc:  # noqa: BLE001
            conflicts.append({"path": row["path"], "error": str(exc)})
    cover_file = data.get("cover_file")
    if cover_file and Path(cover_file).is_file():
        Path(cover_file).unlink()
    tag_io.mark_undone(path, data)
    return {"restored": restored, "conflicts": conflicts}
