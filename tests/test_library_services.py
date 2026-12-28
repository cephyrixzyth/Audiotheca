"""Play counts and scrobbling, offsite copies with rclone, and per-product update checks."""

from __future__ import annotations

import json
import os
import stat
import urllib.parse

import pytest

from api import scrobble, security
from audiotheca import license_vault, offsite_sync, product_updates

needs_crypto = pytest.mark.skipif(not license_vault.crypto_available(), reason="cryptography is not installed")


@pytest.fixture
def lib(monkeypatch, tmp_path):
    root = security.canonical_path(tmp_path / "library")
    root.mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_MARKS_DB", str(tmp_path / "home" / "marks.sqlite3"))
    monkeypatch.setattr(license_vault, "VAULT_PATH", tmp_path / "home" / "license_vault.json", raising=False)
    return root


@pytest.fixture
def posts():
    sent: list[tuple[str, bytes, dict]] = []
    state = {"fail": False}

    def fake(url, data, headers):
        if state["fail"]:
            raise OSError("offline")
        sent.append((url, data, headers))
        if url == scrobble.LASTFM:
            params = dict(urllib.parse.parse_qsl(data.decode()))
            if params["method"] == "auth.getToken":
                return b'{"token": "tok123"}'
            if params["method"] == "auth.getSession":
                return b'{"session": {"name": "chris", "key": "sess"}}'
            return b'{"scrobbles": {}}'
        return b'{"status": "ok"}'

    scrobble.set_poster(fake)
    yield sent, state
    scrobble.set_poster(None)


def test_play_rule():
    assert not scrobble.counts_as_play(25, 25)
    assert scrobble.counts_as_play(200, 100) and not scrobble.counts_as_play(200, 99)
    assert scrobble.counts_as_play(1200, 240) and scrobble.counts_as_play(None, 240)


@needs_crypto
def test_listenbrainz_and_lastfm_scrobbles_with_queue(client, lib, posts):
    sent, state = posts
    path = lib / "song.flac"
    path.write_bytes(b"")
    meta = {"artist": "Band", "title": "Song", "album": "LP"}
    assert client.post("/api/scrobble/play", json={"path": str(path), "played": 120, "duration": 200,
                                                   "meta": meta}).json()["counted"] is True
    assert sent == []  # nothing connected yet: counted locally only
    assert client.put("/api/scrobble/listenbrainz", json={"token": "short"}).status_code == 400
    client.put("/api/scrobble/listenbrainz", json={"token": "a" * 36})
    start = client.post("/api/scrobble/lastfm/start", json={"api_key": "k" * 32, "api_secret": "s" * 32}).json()
    assert start["approve_url"].endswith("token=tok123")
    finished = client.post("/api/scrobble/lastfm/finish").json()
    assert finished["services"]["lastfm"]["user"] == "chris" and not finished["pending_lastfm"]
    sent.clear()
    result = client.post("/api/scrobble/play", json={"path": str(path), "played": 150, "duration": 200,
                                                     "started_at": 1_800_000_000, "meta": meta}).json()
    assert result["scrobble"] == {"listenbrainz": {"sent": 1}, "lastfm": {"sent": 1}}
    lb = json.loads(next(d for u, d, h in sent if u == scrobble.LISTENBRAINZ))
    assert lb["listen_type"] == "single" and lb["payload"][0]["listened_at"] == 1_800_000_000
    assert lb["payload"][0]["track_metadata"]["artist_name"] == "Band"
    assert next(h for u, d, h in sent if u == scrobble.LISTENBRAINZ)["Authorization"] == "Token " + "a" * 36
    fm = dict(urllib.parse.parse_qsl(next(d for u, d, h in sent if u == scrobble.LASTFM).decode()))
    assert fm["method"] == "track.scrobble" and fm["artist[0]"] == "Band" and fm["sk"] == "sess"
    signed = {k: v for k, v in fm.items() if k not in {"api_sig", "format"}}
    assert fm["api_sig"] == scrobble._lastfm_sign(signed, "s" * 32)
    state["fail"] = True
    queued = client.post("/api/scrobble/play", json={"path": str(path), "played": 300, "meta": meta}).json()
    assert queued["scrobble"]["listenbrainz"]["queued"] == 1
    assert client.get("/api/scrobble").json()["queued"]["lastfm"]["count"] == 1
    state["fail"] = False
    assert client.post("/api/scrobble/flush").json() == {"listenbrainz": {"sent": 1}, "lastfm": {"sent": 1}}
    plays = client.get("/api/plays").json()["plays"]
    assert plays[0]["path"] == str(path) and plays[0]["count"] == 3
    assert client.post("/api/plays/lookup", json={"paths": [str(path)]}).json()["items"][str(path)]["count"] == 3
    raw = (lib.parent / "home" / "marks.sqlite3").read_bytes()
    assert b"sess" not in raw and b"a" * 36 not in raw  # secrets are encrypted at rest


def _fake_rclone(tmp_path):
    script = tmp_path / "rclone"
    script.write_text('''#!/usr/bin/env python3
import json, os, shutil, sys
args = sys.argv[1:]
def remote(p):
    return os.path.join(os.environ["FAKE_REMOTE"], p.split(":", 1)[1].lstrip("/"))
if args[0] == "version":
    print("rclone v1.68.0"); sys.exit(0)
if args[0] == "listremotes":
    print("b2:"); sys.exit(0)
cmd, src, dst = args[0], args[1], remote(args[2])
dry = "--dry-run" in args
if cmd in ("copy", "sync"):
    for name in sorted(os.listdir(src)):
        target = os.path.join(dst, name)
        if not os.path.exists(target) or os.path.getsize(target) != os.path.getsize(os.path.join(src, name)):
            if not dry:
                os.makedirs(dst, exist_ok=True); shutil.copy(os.path.join(src, name), target)
            print(json.dumps({"level": "info", "msg": "Copied (new)", "object": name}))
    print(json.dumps({"level": "info", "msg": "stats", "stats": {"bytes": 10, "transfers": 1, "checks": 0}}))
    sys.exit(0)
if cmd == "check":
    bad = 0
    for name in sorted(os.listdir(src)):
        target = os.path.join(dst, name)
        if not os.path.exists(target):
            print(json.dumps({"level": "error", "msg": "file not in destination", "object": name})); bad += 1
    sys.exit(1 if bad else 0)
''')
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    return script


def test_offsite_copy_dry_run_run_and_check(client, lib, tmp_path, monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_RCLONE", str(_fake_rclone(tmp_path)))
    monkeypatch.setenv("FAKE_REMOTE", str(tmp_path / "remote"))
    monkeypatch.setenv("AUDIOTHECA_SYNC_SYNC", "1")
    music = lib / "Music"
    music.mkdir()
    (music / "a.flac").write_bytes(b"x" * 10)
    status = client.get("/api/offsite").json()
    assert status["version"] == "rclone v1.68.0" and status["remotes"] == ["b2:"]
    bad = client.put("/api/offsite/targets", json={"source": str(music), "dest": "/etc/passwd"})
    assert bad.status_code == 400
    target = client.put("/api/offsite/targets", json={"source": str(music), "dest": "b2:bucket/music", "mode": "sync",
                                                      "check": "size", "bwlimit": "10M", "excludes": ["*.tmp"]}).json()
    assert target["name"] == "Music to b2"
    cmd = offsite_sync.command(offsite_sync._target(target["id"]), stamp="S")
    assert "--backup-dir" in cmd and "b2:bucket/music/.audiotheca-deleted/S" in cmd and "--bwlimit" in cmd
    dry = client.post(f"/api/offsite/targets/{target['id']}/run", json={}).json()
    assert dry["dry_run"] is True and dry["state"] == "done" and dry["result"]["copied"] == 1
    assert not (tmp_path / "remote" / "bucket" / "music" / "a.flac").exists()
    assert client.post(f"/api/offsite/targets/{target['id']}/run", json={"dry_run": False}).status_code == 400
    run = client.post(f"/api/offsite/targets/{target['id']}/run", json={"dry_run": False, "confirm_live": True}).json()
    assert run["state"] == "done" and run["result"]["check"]["ok"] is True
    assert (tmp_path / "remote" / "bucket" / "music" / "a.flac").read_bytes() == b"x" * 10
    runs = client.get("/api/offsite").json()["runs"]
    assert runs[0]["state"] == "done" and runs[0]["copied"] == 1
    os.remove(tmp_path / "remote" / "bucket" / "music" / "a.flac")
    monkeypatch.setattr(offsite_sync, "command", lambda t, dry_run=False, stamp=None: [
        str(tmp_path / "rclone"), "version"])
    failed = offsite_sync.start(target["id"])
    assert failed["state"] == "failed" and "not in destination" in failed["result"]["check"]["differences"][0]


def test_product_update_checks(client, lib, monkeypatch):
    monkeypatch.setattr(product_updates, "inventory", lambda: [
        {"key": "surge:surgext", "vendor": "Surge", "product": "Surge XT", "version": "1.2.0", "formats": ["VST3"]},
        {"key": "acme:verb", "vendor": "Acme", "product": "Verb", "version": "2.0", "formats": ["VST3"]},
        {"key": "acme:comp", "vendor": "Acme", "product": "Comp", "version": "3.1", "formats": ["AU"]},
        {"key": "acme:eq", "vendor": "Acme", "product": "EQ", "version": "", "formats": ["AU"]}])

    def fetch(url, headers):
        if url.startswith("https://api.github.com/repos/surge-synthesizer/surge/releases"):
            return json.dumps([{"tag_name": "nightly", "prerelease": True},
                               {"tag_name": "release_xt_1.3.4", "html_url": "https://github.com/r", "published_at": "x"}]
                              ).encode()
        if url == "https://acme.example.com/downloads":
            return b"<html><h2>Verb</h2> version 2.1.0 <p>Comp 3.1</p></html>"
        raise AssertionError(url)

    product_updates.set_fetcher(fetch)
    try:
        overview = client.get("/api/product-updates").json()
        surge = next(p for p in overview["products"] if p["key"] == "surge:surgext")
        assert surge["suggestion"] == {"kind": "github", "ref": "surge-synthesizer/surge"}
        put = lambda key, source: client.put("/api/product-updates/source", json={"key": key, "source": source})  # noqa: E731
        assert put("surge:surgext", {"kind": "github", "ref": "not a repo"}).status_code == 400
        put("surge:surgext", {"kind": "github", "ref": "surge-synthesizer/surge"})
        put("acme:verb", {"kind": "page", "ref": "https://acme.example.com/downloads"})
        put("acme:comp", {"kind": "page", "ref": "https://acme.example.com/downloads", "pattern": r"Comp (\d+\.\d+)"})
        put("acme:eq", {"kind": "manual", "version": "5.0"})
        assert put("acme:eq", {"kind": "page", "ref": "http://insecure"}).status_code == 400
        assert client.post("/api/product-updates/check").json() == {"checked": 4, "updates": 2}
        rows = {p["key"]: p["result"] for p in client.get("/api/product-updates").json()["products"]}
        assert rows["surge:surgext"]["version"] == "1.3.4" and rows["surge:surgext"]["status"] == "update"
        assert rows["acme:verb"]["status"] == "update" and rows["acme:comp"]["status"] == "current"
        assert rows["acme:eq"]["status"] == "unknown"
        monkeypatch.setenv("AUDIOTHECA_AIR_GAP", "1")
        product_updates.check(["acme:verb"])
        assert "air-gap" in product_updates.load()["results"]["acme:verb"]["error"]
    finally:
        product_updates.set_fetcher(None)
