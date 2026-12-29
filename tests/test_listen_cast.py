"""Speakers: cast tokens, the LAN-only DLNA server and its ContentDirectory."""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from api import cast, dlna, listen_auth
from api.server import app
from audiotheca import music_index

from tests.test_listen_subsonic import FFMPEG, library  # noqa: F401 — fixture

pytestmark = pytest.mark.skipif(FFMPEG is None, reason="needs ffmpeg to make test audio")


def _soap(action: str, args: str) -> str:
    return (f'<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
            f'<u:{action} xmlns:u="{cast.CD}">{args}</u:{action}></s:Body></s:Envelope>')


def _tracks() -> list[dict]:
    album = next(a for a in music_index.list_albums("alphabeticalByName", storage_key="local", size=10) if a["name"] == "First Light")
    return music_index.album_tracks(album["id"])


def test_cast_token_only_opens_its_own_songs(library):  # noqa: F811
    tracks = _tracks()
    first, second = tracks[0], tracks[1]
    token = cast.new_cast_token([first["id"]], "local")
    client = TestClient(app)
    ok = client.get(f"/cast/{token}/{first['id']}.{first['suffix']}")
    assert ok.status_code == 200 and len(ok.content) > 1000
    assert client.get(f"/cast/{token}/{second['id']}.{second['suffix']}").status_code == 404
    assert client.get(f"/cast/not-a-token/{first['id']}.{first['suffix']}").status_code == 404


def test_cast_url_and_didl(library):  # noqa: F811
    track = _tracks()[0]
    url, mime = cast.cast_url("http://192.168.1.5:4210", "tok", track, mp3=True)
    assert url.endswith(f"/cast/tok/{track['id']}.mp3") and mime == "audio/mpeg"
    didl = cast.didl_for(track, url, mime)
    assert "<DIDL-Lite" in didl and track["title"] in didl


def test_lan_checks_refuse_public_and_odd_urls():
    with pytest.raises(ValueError):
        cast._check_lan_url("http://8.8.8.8/desc.xml")
    with pytest.raises(ValueError):
        cast._check_lan_url("file:///etc/passwd")
    assert cast._check_lan_url("http://192.168.1.20:49152/desc.xml")
    with pytest.raises(ValueError):
        cast.save_settings({"lan_url": "http://192.168.1.5:4210/some/path"})


def test_dlna_server_is_off_by_default_and_lan_only(library, api_token):  # noqa: F811
    cast.save_settings({"lan_url": "http://192.168.1.5:4210"})
    uuid = dlna.server_uuid()
    client = TestClient(app, client=("192.168.1.30", 50000))
    assert client.get(f"/dlna/{uuid}/description.xml").status_code == 404
    listen_auth.save_config({"dlna_enabled": True})
    desc = client.get(f"/dlna/{uuid}/description.xml")
    assert desc.status_code == 200 and "MediaServer" in desc.text
    assert client.get("/dlna/wrong-uuid/description.xml").status_code == 404
    relayed = client.get(f"/dlna/{uuid}/description.xml", headers={"X-Forwarded-For": "8.8.8.8"})
    assert relayed.status_code == 404
    outside = TestClient(app, client=("8.8.8.8", 50000))
    assert outside.get(f"/dlna/{uuid}/description.xml").status_code == 404


def test_dlna_browse_walks_albums_to_songs(library):  # noqa: F811
    cast.save_settings({"lan_url": "http://192.168.1.5:4210"})
    listen_auth.save_config({"dlna_enabled": True})
    uuid = dlna.server_uuid()
    client = TestClient(app, client=("192.168.1.30", 50000))
    url = f"/dlna/{uuid}/cd/control"

    def browse(object_id: str) -> str:
        res = client.post(url, content=_soap("Browse", f"<ObjectID>{object_id}</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag>"
                                             "<Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>0</RequestedCount>"),
                          headers={"SOAPAction": f'"{cast.CD}#Browse"', "Content-Type": "text/xml"})
        assert res.status_code == 200, res.text
        return res.text

    root = browse("0")
    assert "Albums" in root and "Artists" in root
    albums = browse("albums")
    album_id = re.search(r"id=&quot;(al-[0-9a-f]+)&quot;", albums).group(1)
    songs = browse(album_id)
    assert "musicTrack" in songs and f"/dlna/{uuid}/media/tr-" in songs
    track_id = re.search(r"media/(tr-[0-9a-f]+)\.", songs).group(1)
    media = client.get(f"/dlna/{uuid}/media/{track_id}.mp3")
    assert media.status_code == 200
    bad = client.post(url, content="x", headers={"SOAPAction": '"x#Bad Action"'})
    assert bad.status_code == 400


def test_signed_in_cast_overview_hides_uuid(library, client):  # noqa: F811
    res = client.get("/api/listen/cast")
    assert res.status_code == 200
    assert "dlna_uuid" not in res.json()["settings"]
    snap = client.get("/api/listen/cast/snapcast").json()
    assert snap["configured"] is False
