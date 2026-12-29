"""Listening library, the Subsonic API, app passwords and share links."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api import accounts, listen_auth, login_limits, security
from api.server import app
from audiotheca import music_index

FFMPEG = shutil.which("ffmpeg")
pytestmark = pytest.mark.skipif(FFMPEG is None, reason="needs ffmpeg to make test audio")


def _tone(path: Path, seconds: float, *, title: str = "", artist: str = "", album: str = "", track: int = 0,
          genre: str = "", year: int = 0) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
           f"sine=frequency=440:duration={seconds}", "-ac", "2"]
    for key, value in (("title", title), ("artist", artist), ("album", album), ("genre", genre)):
        if value:
            cmd += ["-metadata", f"{key}={value}"]
    if track:
        cmd += ["-metadata", f"track={track}"]
    if year:
        cmd += ["-metadata", f"date={year}"]
    cmd.append(str(path))
    subprocess.run(cmd, check=True)


@pytest.fixture
def library(tmp_path, monkeypatch, api_token):
    root = tmp_path / "library"
    _tone(root / "Music" / "Nova" / "First Light" / "01.mp3", 25, title="Dawn", artist="Nova", album="First Light", track=1, genre="Ambient", year=2021)
    _tone(root / "Music" / "Nova" / "First Light" / "02.mp3", 22, title="Noon", artist="Nova", album="First Light", track=2, genre="Ambient", year=2021)
    _tone(root / "Music" / "The Wires" / "Static" / "01.flac", 21, title="Hum", artist="The Wires", album="Static", track=1, genre="Rock", year=1999)
    (root / "Music" / "Nova" / "First Light" / "01.lrc").write_text("[00:01.00]Hello\n[00:03.50]World\n", encoding="utf-8")
    (root / "Music" / "Nova" / "First Light" / "cover.jpg").write_bytes(b"\xff\xd8\xff\xe0fakejpeg")
    # A one-shot sample: shorter than the 20 second cut-off, so it stays out.
    _tone(root / "Samples" / "kick.wav", 0.5)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(root))
    monkeypatch.setenv("AUDIOTHECA_LISTEN_DIR", str(tmp_path / "listen"))
    music_index._initialized.clear()
    listen_auth._ready.clear()
    login_limits.reset()
    result = music_index.scan([root])
    assert result["added"] == 3
    listen_auth.save_config({"subsonic_enabled": True})
    return root


def _owner_password() -> dict:
    return listen_auth.create_app_password(accounts.LOCAL_OWNER, "Phone")


def _rest(client: TestClient, method: str, creds: dict, **params) -> dict:
    query = {"f": "json", "v": "1.16.1", "c": "pytest", **creds, **params}
    res = client.get(f"/rest/{method}.view", params=query)
    assert res.status_code == 200, res.text
    return res.json()["subsonic-response"]


def test_scan_builds_albums_artists_and_skips_short_samples(library):
    status = music_index.scan_status()
    assert status["tracks"] == 3
    assert status["albums"] == 2
    names = sorted(a["name"] for a in music_index.list_artists())
    assert names == ["Nova", "The Wires"]
    # "The" is ignored when sorting.
    assert [a["name"] for a in music_index.list_artists()][1] == "The Wires"


def test_api_is_off_until_enabled(library):
    listen_auth.save_config({"subsonic_enabled": False})
    body = TestClient(app).get("/rest/ping", params={"f": "json", "u": "owner", "p": "x"}).json()["subsonic-response"]
    assert body["status"] == "failed"
    assert body["error"]["code"] == 50


def test_ping_with_plain_hex_and_token_auth(library):
    secret = _owner_password()["secret"]
    client = TestClient(app)
    assert _rest(client, "ping", {"u": "owner", "p": secret})["status"] == "ok"
    assert _rest(client, "ping", {"u": "owner", "p": "enc:" + secret.encode().hex()})["status"] == "ok"
    salt = "c19b2d"
    token = hashlib.md5((secret + salt).encode()).hexdigest()
    body = _rest(client, "ping", {"u": "owner", "t": token, "s": salt})
    assert body["status"] == "ok"
    assert body["openSubsonic"] is True
    wrong = _rest(client, "ping", {"u": "owner", "p": "not-it"})
    assert wrong["status"] == "failed" and wrong["error"]["code"] == 40


def test_api_key_auth_and_conflict(library):
    key = listen_auth.create_app_password(accounts.LOCAL_OWNER, "Feishin", kind="apikey")["secret"]
    client = TestClient(app)
    assert _rest(client, "ping", {"apiKey": key})["status"] == "ok"
    assert _rest(client, "ping", {"apiKey": "nope"})["error"]["code"] == 44
    assert _rest(client, "ping", {"apiKey": key, "u": "owner"})["error"]["code"] == 43


def test_wrong_passwords_pause_sign_in(library, monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LOGIN_ATTEMPTS", "3")
    client = TestClient(app)
    for _ in range(3):
        _rest(client, "ping", {"u": "owner", "p": "bad"})
    secret = _owner_password()["secret"]
    body = _rest(client, "ping", {"u": "owner", "p": secret})
    assert body["status"] == "failed"
    assert "Try again" in body["error"]["message"] or "paused" in body["error"]["message"].lower()


def test_browse_album_song_lyrics_and_stream(library):
    creds = {"u": "owner", "p": _owner_password()["secret"]}
    client = TestClient(app)
    artists = _rest(client, "getArtists", creds)["artists"]["index"]
    letters = [group["name"] for group in artists]
    assert letters == ["N", "W"]
    albums = _rest(client, "getAlbumList2", creds, type="alphabeticalByName")["albumList2"]["album"]
    first = next(a for a in albums if a["name"] == "First Light")
    assert first["songCount"] == 2 and first["year"] == 2021 and first["coverArt"]
    album = _rest(client, "getAlbum", creds, id=first["id"])["album"]
    titles = [s["title"] for s in album["song"]]
    assert titles == ["Dawn", "Noon"]
    song = album["song"][0]
    assert song["path"].startswith("Music/") and not song["path"].startswith("/")
    lyrics = _rest(client, "getLyricsBySongId", creds, id=song["id"])["lyricsList"]["structuredLyrics"][0]
    assert lyrics["synced"] is True
    assert lyrics["line"][1] == {"start": 3500, "value": "World"}
    raw = client.get("/rest/stream", params={**creds, "id": song["id"]})
    assert raw.status_code == 200 and raw.headers["content-type"].startswith("audio/mpeg")
    assert raw.content[:3] in (b"ID3", b"\xff\xfb", b"\xff\xf3")
    ranged = client.get("/rest/stream", params={**creds, "id": song["id"]}, headers={"Range": "bytes=0-99"})
    assert ranged.status_code == 206 and len(ranged.content) == 100
    flac = next(s for s in _rest(client, "search3", creds, query="Hum")["searchResult3"]["song"])
    opus = client.get("/rest/stream", params={**creds, "id": flac["id"], "format": "opus", "maxBitRate": "96"})
    assert opus.status_code == 200 and opus.content[:4] == b"OggS"
    cover = client.get("/rest/getCoverArt", params={**creds, "id": first["id"]})
    assert cover.status_code == 200 and cover.content.startswith(b"\xff\xd8")


def test_xml_output_and_unknown_method(library):
    creds = {"u": "owner", "p": _owner_password()["secret"]}
    client = TestClient(app)
    res = client.get("/rest/getMusicFolders", params=creds)
    assert res.headers["content-type"].startswith("application/xml")
    assert 'status="ok"' in res.text and "<musicFolder" in res.text
    body = _rest(client, "getFooBar", creds)
    assert body["error"]["code"] == 70


def test_stars_ratings_playlists_queue_bookmarks(library):
    creds = {"u": "owner", "p": _owner_password()["secret"]}
    client = TestClient(app)
    song = _rest(client, "getRandomSongs", creds, size=1)["randomSongs"]["song"][0]
    _rest(client, "star", creds, id=song["id"])
    _rest(client, "setRating", creds, id=song["id"], rating=4)
    _rest(client, "scrobble", creds, id=song["id"])
    got = _rest(client, "getSong", creds, id=song["id"])["song"]
    assert got["starred"] and got["userRating"] == 4 and got["playCount"] == 1
    assert len(_rest(client, "getStarred2", creds)["starred2"]["song"]) == 1
    made = _rest(client, "createPlaylist", creds, name="Mix", songId=song["id"])["playlist"]
    assert made["songCount"] == 1
    _rest(client, "updatePlaylist", creds, playlistId=made["id"], name="Mix 2")
    assert _rest(client, "getPlaylists", creds)["playlists"]["playlist"][0]["name"] == "Mix 2"
    _rest(client, "savePlayQueue", creds, id=song["id"], current=song["id"], position=1234)
    queue = _rest(client, "getPlayQueue", creds)["playQueue"]
    assert queue["position"] == 1234 and queue["entry"][0]["id"] == song["id"]
    _rest(client, "createBookmark", creds, id=song["id"], position=5000)
    assert _rest(client, "getBookmarks", creds)["bookmarks"]["bookmark"][0]["position"] == 5000
    _rest(client, "deletePlaylist", creds, id=made["id"])
    assert _rest(client, "getPlaylists", creds)["playlists"]["playlist"] == []


def test_form_post_is_accepted(library):
    secret = _owner_password()["secret"]
    res = TestClient(app).post(
        "/rest/ping.view", data={"u": "owner", "p": secret, "f": "json", "v": "1.16.1", "c": "t"}
    )
    assert res.json()["subsonic-response"]["status"] == "ok"


def test_members_listen_but_cannot_rescan(library):
    admin = accounts.create_user("chris", "correct horse 1", role="admin")
    member = accounts.create_user("sam", "correct horse 2", role="member")
    member_identity = accounts.Identity(kind="user", role="member", user_id=int(member["id"]), username="sam")
    secret = listen_auth.create_app_password(member_identity, "Phone")["secret"]
    client = TestClient(app)
    creds = {"u": "sam", "p": secret}
    assert _rest(client, "ping", creds)["status"] == "ok"
    assert _rest(client, "startScan", creds)["error"]["code"] == 50
    assert _rest(client, "getUser", creds)["user"]["adminRole"] is False
    # Disabling the account cuts its app passwords off too.
    accounts.update_user(int(member["id"]), disabled=True)
    assert _rest(client, "ping", creds)["error"]["code"] == 40
    assert admin["role"] == "admin"


def test_owner_password_made_before_accounts_moves_to_owner(library):
    secret = _owner_password()["secret"]
    accounts.create_user("chris", "correct horse 1", role="admin")
    # The first account is the owner and inherits the shared workspace.
    body = _rest(TestClient(app), "ping", {"u": "chris", "p": secret})
    assert body["status"] == "ok"


def test_share_links_play_only_shared_songs(library):
    listen_auth.save_config({"subsonic_enabled": True, "shares_enabled": True})
    creds = {"u": "owner", "p": _owner_password()["secret"]}
    client = TestClient(app)
    albums = _rest(client, "getAlbumList2", creds, type="alphabeticalByName")["albumList2"]["album"]
    first = next(a for a in albums if a["name"] == "First Light")
    other = next(a for a in albums if a["name"] == "Static")
    share = _rest(client, "createShare", creds, id=first["id"], description="For you")["shares"]["share"][0]
    token = share["url"].rsplit("/", 1)[1]
    page = TestClient(app).get(f"/share/{token}")
    assert page.status_code == 200 and "For you" in page.text and "Dawn" in page.text
    song_id = share["entry"][0]["id"]
    assert TestClient(app).get(f"/share/{token}/stream/{song_id}").status_code == 200
    other_song = _rest(client, "getAlbum", creds, id=other["id"])["album"]["song"][0]["id"]
    assert TestClient(app).get(f"/share/{token}/stream/{other_song}").status_code == 404
    assert TestClient(app).get(f"/share/{token}/download/{song_id}").status_code == 403
    _rest(client, "deleteShare", creds, id=share["id"])
    assert TestClient(app).get(f"/share/{token}").status_code == 404


def test_share_with_password_and_expiry(library):
    from api import shares

    listen_auth.save_config({"shares_enabled": True})
    album_id = music_index.list_albums("alphabeticalByName", storage_key="local")[0]["id"]
    share = shares.create_share(accounts.LOCAL_OWNER, [album_id], password="open sesame", allow_download=True)
    client = TestClient(app)
    locked = client.get(f"/share/{share['token']}")
    assert "needs a password" in locked.text
    track = share["track_ids"][0]
    assert client.get(f"/share/{share['token']}/stream/{track}").status_code == 403
    bad = client.post(f"/share/{share['token']}/unlock", data={"password": "nope"})
    assert "not right" in bad.text
    ok = client.post(f"/share/{share['token']}/unlock", data={"password": "open sesame"}, follow_redirects=False)
    assert ok.status_code == 303
    assert client.get(f"/share/{share['token']}/stream/{track}").status_code == 200
    assert client.get(f"/share/{share['token']}/download/{track}").status_code == 200
    with pytest.raises(ValueError):
        shares.create_share(accounts.LOCAL_OWNER, [album_id], expires_at=1.0)
    # Share links are off when sharing is turned off.
    listen_auth.save_config({"shares_enabled": False})
    assert client.get(f"/share/{share['token']}").status_code == 404


def test_web_listen_api(library, client):
    status = client.get("/api/listen").json()
    assert status["scan"]["tracks"] == 3
    albums = client.get("/api/listen/albums", params={"type": "newest"}).json()["albums"]
    assert len(albums) == 2
    album = client.get(f"/api/listen/albums/{albums[0]['id']}").json()
    assert album["tracks"]
    found = client.get("/api/listen/search", params={"q": "dawn"}).json()
    assert [s["title"] for s in found["songs"]] == ["Dawn"]
    lyrics = client.get(f"/api/listen/lyrics/{found['songs'][0]['id']}").json()
    assert lyrics["synced"] and lyrics["source"] == "file"
    made = client.post("/api/listen/app-passwords", json={"label": "Tablet"}).json()
    assert made["secret"] and made["username"] == "owner"
    listed = client.get("/api/listen/app-passwords").json()["app_passwords"]
    assert listed[0]["label"] == "Tablet" and "secret" not in listed[0]
    stream = client.get(f"/api/listen/media/stream/{found['songs'][0]['id']}")
    assert stream.status_code == 200


def test_lrc_parser_offsets_and_plain_text():
    parsed = music_index.parse_lyrics("[ar:Someone]\n[offset:+500]\n[00:10.00][00:20.5]Chorus\n[01:02.123]End")
    assert parsed["synced"] is True
    assert [line["start"] for line in parsed["lines"]] == [9500, 20000, 61623]
    plain = music_index.parse_lyrics("\nLine one\nLine two\n\n")
    assert plain == {"synced": False, "lines": [{"value": "Line one"}, {"value": "Line two"}], "offset": 0}


def test_podcast_feed_parsing_and_download(library, tmp_path):
    from audiotheca import podcasts

    episode_audio = tmp_path / "ep.mp3"
    _tone(episode_audio, 3)
    feed = """<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
<channel><title>Field Notes</title><description>Sounds</description><itunes:image href="https://example.org/c.jpg"/>
<item><title>Episode 1</title><guid>ep1</guid><pubDate>Mon, 01 Dec 2025 10:00:00 GMT</pubDate>
<itunes:duration>00:03</itunes:duration><enclosure url="https://example.org/ep1.mp3" type="audio/mpeg" length="100"/>
<podcast:chapters url="https://example.org/ep1.json" type="application/json+chapters"/></item>
</channel></rss>""".encode()
    chapters = json.dumps({"version": "1.2.0", "chapters": [{"startTime": 0, "title": "Intro"}, {"startTime": 1.5, "title": "Rain"}]}).encode()

    class Fake:
        def __init__(self, data):
            self.data = data

        def __enter__(self):
            import io

            return io.BytesIO(self.data)

        def __exit__(self, *a):
            return False

    def opener(request):
        url = request.full_url
        if url.endswith(".mp3"):
            return Fake(episode_audio.read_bytes())
        if url.endswith(".json"):
            return Fake(chapters)
        return Fake(feed)

    podcasts.set_opener(opener)
    try:
        channel = podcasts.add_channel("https://example.org/feed.xml")
        assert channel["title"] == "Field Notes"
        episode = podcasts.list_episodes(channel["id"])[0]
        assert episode["duration"] == 3
        assert podcasts.download_episode(episode["id"])["ok"]
        done = podcasts.get_episode(episode["id"])
        assert done["status"] == "completed"
        assert [c["title"] for c in json.loads(done["chapters"])] == ["Intro", "Rain"]
        creds = {"u": "owner", "p": _owner_password()["secret"]}
        client = TestClient(app)
        pods = _rest(client, "getPodcasts", creds)["podcasts"]["channel"]
        assert pods[0]["episode"][0]["streamId"] == episode["id"]
        stream = client.get("/rest/stream", params={**creds, "id": episode["id"]})
        assert stream.status_code == 200
        with pytest.raises(ValueError):
            podcasts.add_channel("ftp://example.org/feed")
    finally:
        podcasts.set_opener(None)


def test_entity_feeds_are_refused():
    from audiotheca import podcasts

    with pytest.raises(ValueError):
        podcasts.parse_feed(b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss><channel/></rss>')


def test_public_paths_do_not_open_the_rest_of_the_api():
    assert security.is_public_path("/rest/ping")
    assert security.is_public_path("/share/abc")
    assert not security.is_public_path("/api/listen")


def test_plays_reach_the_shared_scrobble_service(library, client, monkeypatch):
    import threading

    from api import scrobble

    calls: list[tuple] = []
    done = threading.Event()

    def fake_record(owner, path, **kw):
        calls.append(("play", owner, path, kw))
        if len(calls) >= 3:
            done.set()

    def fake_now(owner, path, **kw):
        calls.append(("now", owner, path, kw))
        if len(calls) >= 3:
            done.set()

    monkeypatch.setattr(scrobble, "record_play", fake_record)
    monkeypatch.setattr(scrobble, "now_playing", fake_now)
    creds = {"u": "owner", "p": _owner_password()["secret"]}
    rest = TestClient(app)
    song = _rest(rest, "getRandomSongs", creds, size=1)["randomSongs"]["song"][0]
    _rest(rest, "scrobble", creds, id=song["id"], submission="false")
    _rest(rest, "scrobble", creds, id=song["id"], time=1_700_000_000_000)
    res = client.post("/api/listen/played", json={"id": song["id"], "played": 2.5})
    assert res.status_code == 200, res.text
    assert done.wait(5)
    kinds = sorted(c[0] for c in calls)
    assert kinds == ["now", "play", "play"]
    track = music_index.get_track(song["id"])
    assert all(c[2] == track["path"] for c in calls)
    plays = [c[3] for c in calls if c[0] == "play"]
    assert any(p.get("started_at") == 1_700_000_000 for p in plays)
    assert any(p.get("played") == 2.5 for p in plays)
    assert all(p["meta"]["title"] == track["title"] for p in plays)
