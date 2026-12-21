"""Noctiflux bridge: signing, path mapping, routing, starter blueprints and the job lifecycle
against an in-process fake Noctiflux server that checks every signature."""

from __future__ import annotations

import hashlib
import hmac
import json
import shutil
import struct
import uuid
import wave
from pathlib import Path
from urllib.parse import urlparse

import pytest

from audiotheca import noctiflux

TOKEN = "noctiflux-test-token"


def _wav(path: Path, seconds: float = 0.5, rate: int = 8000) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frames = int(seconds * rate)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"".join(struct.pack("<h", (i * 37) % 2000 - 1000) for i in range(frames)))
    return path


class FakeNoctiflux:
    """Just enough of the signed API: blueprints, files, search, lookup, status."""

    def __init__(self, token: str = TOKEN, *, accept_format: str = "noctiflux.blueprint") -> None:
        self.token = token
        self.accept_format = accept_format
        self.blueprints: dict[str, dict] = {}
        self.files: dict[str, dict] = {}
        self.nonces: set[str] = set()
        self.calls: list[tuple[str, str]] = []
        self.process: callable | None = None

    def __call__(self, method: str, url: str, headers: dict[str, str], body: bytes, verify_tls: bool):
        path = urlparse(url).path
        self.calls.append((method, path))
        digest = hashlib.sha256(body).hexdigest() if body else ""
        message = ":".join([method, path, headers["X-Timestamp"], headers["X-Nonce"], digest]).encode()
        expected = hmac.new(self.token.encode(), message, hashlib.sha256).hexdigest()
        if headers["X-Signature"] != expected:
            return 401, json.dumps({"error": "Invalid signature"}).encode()
        if headers["X-Nonce"] in self.nonces:
            return 401, json.dumps({"error": "The nonce has already been used"}).encode()
        self.nonces.add(headers["X-Nonce"])
        data = json.loads(body) if body else None
        if method == "GET" and path == "/api/status":
            return 200, b'{"queued": 0, "processing": 0}'
        if method == "GET" and path == "/api/blueprints":
            return 200, json.dumps(list(self.blueprints.values())).encode()
        if method == "PUT" and path == "/api/blueprints":
            if data.get("format") != self.accept_format:
                return 400, json.dumps({"error": "Not a Noctiflux blueprint"}).encode()
            uid = data.get("id") or str(uuid.uuid4())
            if data.get("id") and uid not in self.blueprints:
                return 404, b'{"error": "Blueprint not found"}'
            revision = self.blueprints.get(uid, {}).get("revision", 0) + 1
            self.blueprints[uid] = {**data, "id": uid, "revision": revision}
            return 200, json.dumps(self.blueprints[uid]).encode()
        if method == "POST" and path == "/api/files":
            for remote in data["paths"]:
                uid = str(uuid.uuid4())
                self.files[uid] = {"id": uid, "path": remote, "status": "queued", "variables": data.get("variables") or {},
                                   "blueprint": data["blueprint"], "failure": None}
            return 204, b""
        if method == "POST" and path == "/api/files/search":
            found = [f for f in self.files.values() if f["path"] == data["path"]]
            return 200, json.dumps(found).encode()
        if method == "POST" and path == "/api/files/lookup":
            out = []
            for uid in data["ids"]:
                record = self.files[uid]
                if record["status"] == "queued" and self.process:
                    self.process(record)
                out.append(record)
            return 200, json.dumps(out).encode()
        if method == "POST" and path == "/api/files/cancel":
            return 204, b""
        return 404, b'{"error": "Unknown endpoint"}'


@pytest.fixture
def setup(monkeypatch, tmp_path):
    from audiotheca import transaction_ledger

    library = tmp_path / "library"
    library.mkdir()
    home = tmp_path / "home"
    monkeypatch.setenv("AUDIOTHECA_HOME", str(home))
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    for name in ("AUDIOTHECA_NOCTIFLUX_URL", "AUDIOTHECA_NOCTIFLUX_TOKEN", "AUDIOTHECA_NOCTIFLUX_OUTPUT"):
        monkeypatch.delenv(name, raising=False)
    fake = FakeNoctiflux()
    noctiflux.set_transport(fake)
    yield {"library": library, "output": tmp_path / "noctiflux-out", "fake": fake, "tmp": tmp_path}
    noctiflux.set_transport(None)


def _configure(client, setup, **extra):
    body = {"url": "http://noctiflux.local:8787", "token": TOKEN, "output_dir": str(setup["output"]), **extra}
    res = client.put("/api/integrations/noctiflux/settings", json=body)
    assert res.status_code == 200, res.text
    return res.json()


def test_signature_matches_the_server_rule():
    headers = noctiflux.sign("POST", "/api/files", b'{"a":1}', "secret-token", timestamp=1700000000, nonce="abc")
    message = "POST:/api/files:1700000000:abc:" + hashlib.sha256(b'{"a":1}').hexdigest()
    assert headers["X-Signature"] == hmac.new(b"secret-token", message.encode(), hashlib.sha256).hexdigest()
    empty = noctiflux.sign("GET", "/api/status", b"", "secret-token", timestamp=1, nonce="n")
    assert empty["X-Signature"] == hmac.new(b"secret-token", b"GET:/api/status:1:n:", hashlib.sha256).hexdigest()


def test_path_mapping_both_ways():
    maps = [{"local": r"Z:\lib", "remote": "/mnt/user/lib"}, {"local": r"Z:\lib\Drums", "remote": "/drums"}]
    assert noctiflux.to_remote(r"Z:\lib\Pads\warm.wav", maps) == "/mnt/user/lib/Pads/warm.wav"
    assert noctiflux.to_remote(r"z:\LIB\Drums\kick.wav", maps) == "/drums/kick.wav"
    assert noctiflux.to_remote(r"Y:\other\x.wav", maps) == r"Y:\other\x.wav"
    assert noctiflux.to_local("/mnt/user/lib/Pads/warm.wav", maps) == r"Z:\lib\Pads\warm.wav"
    assert noctiflux.to_remote("/data/libx/a.wav", [{"local": "/data/lib", "remote": "/x"}]) == "/data/libx/a.wav"


def test_starter_blueprints_never_touch_originals():
    for key in noctiflux.USE_CASES:
        blueprint = noctiflux.build_blueprint(key, callback_url="https://audiotheca.local/cb")
        elements = {step["element"] for step in blueprint["steps"]}
        assert not elements & {"file.replace_source", "file.delete_source", "folder.delete_source", "file.delete"}
        assert blueprint["format"] == "noctiflux.blueprint" and blueprint["name"].startswith("Audiotheca: ")
        ids = {step["id"] for step in blueprint["steps"]}
        for step in blueprint["steps"]:
            assert set((step.get("routes") or {}).values()) <= ids
        assert any(s["element"] == "web.request" for s in blueprint["steps"]), key
        for step in blueprint["steps"]:
            for value in (step.get("settings") or {}).values():
                if isinstance(value, str) and "{audiotheca" in value:
                    assert "{audiotheca.output}" in value or "{audiotheca.job}" in value


def test_settings_hide_the_token_and_validate(client, setup):
    config = _configure(client, setup)
    assert config["token_set"] is True and TOKEN not in json.dumps(config)
    assert client.put("/api/integrations/noctiflux/settings", json={"url": "ftp://x"}).status_code == 400
    assert client.put("/api/integrations/noctiflux/settings", json={"modes": {"lossless_flac": "delete"}}).status_code == 400
    assert client.put("/api/integrations/noctiflux/settings", json={"bogus": 1}).status_code == 400
    modes = client.put("/api/integrations/noctiflux/settings", json={"modes": {"lossless_flac": "replace"}}).json()["modes"]
    assert modes["lossless_flac"] == "replace" and modes["archive_repack"] == "review"
    assert client.post("/api/integrations/noctiflux/test").json()["ok"] is True


def test_wrong_token_is_reported(client, setup):
    _configure(client, setup, token="not-the-right-token")
    result = client.post("/api/integrations/noctiflux/test").json()
    assert result["ok"] is False and "signature" in result["error"].lower()


def test_install_falls_back_to_the_older_blueprint_format(client, setup):
    setup["fake"].accept_format = "hellfiles.blueprint"
    _configure(client, setup)
    result = client.post("/api/integrations/noctiflux/blueprints/install", json={"use_cases": ["lossless_flac"]}).json()
    assert result["installed"] == 1
    assert client.get("/api/integrations/noctiflux").json()["blueprint_format"] == "hellfiles.blueprint"
    again = client.post("/api/integrations/noctiflux/blueprints/install", json={"use_cases": ["lossless_flac"]}).json()
    uid = again["results"][0]["id"]
    assert setup["fake"].blueprints[uid]["revision"] == 2
    status = client.get("/api/integrations/noctiflux/blueprints").json()["blueprints"]
    assert next(b for b in status if b["use_case"] == "lossless_flac")["installed"] is True


def test_routing_rules_fan_out_and_stop(client, setup):
    _configure(client, setup)
    lib = setup["library"]
    wav = _wav(lib / "Drums" / "kick.wav")
    rar = lib / "Installers" / "synth.rar"
    rar.parent.mkdir()
    rar.write_bytes(b"x" * 10)
    routes = [
        {"name": "Big WAVs", "use_cases": ["lossless_flac", "listening_mp3"], "match": {"extensions": ["wav"], "under": [str(lib / "Drums")]}, "mode": "beside"},
        {"name": "Archives", "use_case": "archive_repack", "match": {"extensions": [".rar", ".zip"]}},
    ]
    assert client.put("/api/integrations/noctiflux/routes", json={"routes": routes}).status_code == 200
    plan = client.post("/api/integrations/noctiflux/plan", json={"paths": [str(wav), str(rar)]}).json()
    by_path = {p["path"]: p["sends"] for p in plan["planned"]}
    assert [s["use_case"] for s in by_path[str(wav)]] == ["lossless_flac", "listening_mp3"]
    assert {s["mode"] for s in by_path[str(wav)]} == {"beside"}
    assert by_path[str(rar)][0]["use_case"] == "archive_repack" and by_path[str(rar)][0]["mode"] == "review"
    bad = client.put("/api/integrations/noctiflux/routes", json={"routes": [{"name": "x", "use_case": "nope"}]})
    assert bad.status_code == 400


def test_dry_run_sends_nothing(client, setup):
    _configure(client, setup)
    wav = _wav(setup["library"] / "a.wav")
    res = client.post("/api/integrations/noctiflux/send", json={"paths": [str(wav)], "use_case": "lossless_flac"}).json()
    assert res["dry_run"] is True and res["files"] == 1 and res["estimated_saving"] > 0
    assert not any(path == "/api/files" for _m, path in setup["fake"].calls)
    live = client.post("/api/integrations/noctiflux/send", json={"paths": [str(wav)], "use_case": "lossless_flac", "dry_run": False})
    assert live.status_code == 400  # needs confirm_live


def test_paths_outside_the_library_are_refused(client, setup):
    _configure(client, setup)
    res = client.post("/api/integrations/noctiflux/send", json={"paths": ["/etc/passwd"], "use_case": "lossless_flac"})
    assert res.status_code == 403


def _run_job(client, setup, use_case, source, mode=None, process=None):
    _configure(client, setup)
    assert client.post("/api/integrations/noctiflux/blueprints/install", json={"use_cases": [use_case]}).json()["installed"] == 1
    setup["fake"].process = process
    body = {"paths": [str(source)], "use_case": use_case, "dry_run": False, "confirm_live": True}
    if mode:
        body["mode"] = mode
    res = client.post("/api/integrations/noctiflux/send", json=body)
    assert res.status_code == 200, res.text
    job_id = res.json()["results"][0]["id"]
    sent = next(f for f in setup["fake"].files.values() if f["variables"]["audiotheca.job"] == job_id)
    assert sent["variables"]["audiotheca.output"].endswith(job_id)
    client.post("/api/integrations/noctiflux/jobs/refresh", json={})
    return next(j for j in client.get("/api/integrations/noctiflux/jobs").json()["jobs"] if j["id"] == job_id)


def _copy_as(suffix):
    def process(record):
        out = Path(record["variables"]["audiotheca.output"])
        out.mkdir(parents=True, exist_ok=True)
        shutil.copy(record["path"], out / (Path(record["path"]).stem + suffix))
        record["status"] = "done"
    return process


def test_review_mode_waits_then_applies_beside(client, setup):
    source = _wav(setup["library"] / "Pads" / "warm.wav")
    job = _run_job(client, setup, "loudness_copy", source, process=_copy_as(".levelled.wav"))
    assert job["state"] == "verified" and job["verify"]["ok"] is True
    assert client.post(f"/api/integrations/noctiflux/jobs/{job['id']}/apply", json={"mode": "beside"}).status_code == 400
    applied = client.post(f"/api/integrations/noctiflux/jobs/{job['id']}/apply", json={"mode": "beside", "confirm_live": True}).json()
    assert applied["state"] == "applied" and source.exists()
    assert (source.parent / "warm.levelled.wav").exists()
    assert not Path(job["output_dir"]).exists()


def test_replace_mode_stages_the_original(client, setup):
    source = _wav(setup["library"] / "Drums" / "snare.wav")

    def smaller(record):
        _wav(Path(record["variables"]["audiotheca.output"]) / "snare.flac", seconds=0.5, rate=4000)
        record["status"] = "done"

    job = _run_job(client, setup, "lossless_flac", source, mode="replace", process=smaller)
    assert job["state"] == "applied", job
    assert not source.exists()
    assert (source.parent / "snare.flac").exists()
    staged = Path(job["applied"]["staged_original"])
    assert staged.exists() and staged.parent.name == "_delete-canidates"


def test_failed_checks_reject_without_changes(client, setup):
    source = _wav(setup["library"] / "long.wav", seconds=1.0)

    def short(record):
        out = Path(record["variables"]["audiotheca.output"])
        _wav(out / "long.flac", seconds=0.2)
        record["status"] = "done"

    job = _run_job(client, setup, "lossless_flac", source, mode="replace", process=short)
    assert job["state"] == "rejected" and source.exists()
    assert any(c["check"] == "length" and c["ok"] is False for c in job["verify"]["checks"])


def test_no_output_and_failure_states(client, setup):
    source = _wav(setup["library"] / "already.wav")

    def nothing(record):
        record["status"] = "done"

    job = _run_job(client, setup, "lossless_flac", source, process=nothing)
    assert job["state"] == "no_output"
    other = _wav(setup["library"] / "broken.wav")

    def fail(record):
        record.update(status="failed", failure="FFmpeg exited with 1")

    job = _run_job(client, setup, "lossless_flac", other, process=fail)
    assert job["state"] == "failed" and job["failure"] == "FFmpeg exited with 1"
    assert client.post(f"/api/integrations/noctiflux/jobs/{job['id']}/discard").json()["state"] == "discarded"


def test_callback_needs_the_secret(client, setup):
    _configure(client, setup, callback_url="https://audiotheca.local:4211")
    secret = noctiflux.load_config()["callback_secret"]
    anonymous = client.__class__(client.app)
    anonymous.headers.clear()
    assert anonymous.post("/api/integrations/noctiflux/callback/wrong?job=abc").status_code == 404
    ok = anonymous.post(f"/api/integrations/noctiflux/callback/{secret}?job=abc")
    assert ok.status_code == 200 and ok.json()["refreshed"] is False
    blueprint = noctiflux.build_blueprint("lossless_flac", callback_url=noctiflux._callback_full_url(noctiflux.load_config()))
    assert blueprint["steps"][-1]["settings"]["url"].startswith(f"https://audiotheca.local:4211/api/integrations/noctiflux/callback/{secret}")


def test_air_gap_blocks_requests(client, setup, monkeypatch):
    _configure(client, setup)
    monkeypatch.setattr(noctiflux, "_air_gapped", lambda: True)
    result = client.post("/api/integrations/noctiflux/test").json()
    assert result["ok"] is False and "air-gap" in result["error"].lower()


def test_batch_finishes_once_and_notifies(client, setup, monkeypatch):
    from audiotheca import notify

    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(notify, "send", lambda title, body, **_: sent.append((title, body)) or {})
    source = _wav(setup["library"] / "Pads" / "air.wav")
    job = _run_job(client, setup, "loudness_copy", source, process=_copy_as(".levelled.wav"))
    assert job["state"] == "verified" and job["batch"]
    batches = client.get("/api/integrations/noctiflux/batches").json()["batches"]
    assert batches[0]["finished"] and batches[0]["summary"]["counts"] == {"verified": 1}
    assert len(sent) == 1 and "1 waiting for your review" in sent[0][1]
    client.post("/api/integrations/noctiflux/jobs/refresh", json={})
    assert len(sent) == 1


def test_batch_notifications_can_be_turned_off(client, setup, monkeypatch):
    from audiotheca import notify

    sent: list[str] = []
    monkeypatch.setattr(notify, "send", lambda title, body, **_: sent.append(title) or {})
    _configure(client, setup, notify_batches=False)
    source = _wav(setup["library"] / "b.wav")
    _run_job(client, setup, "loudness_copy", source, process=_copy_as(".levelled.wav"))
    assert sent == []


def _auto_setup(client, setup, **automation):
    _configure(client, setup)
    assert client.post("/api/integrations/noctiflux/blueprints/install",
                       json={"use_cases": ["lossless_flac"]}).json()["installed"] == 1
    inbox = setup["library"] / "Inbox"
    inbox.mkdir(exist_ok=True)
    routes = [{"name": "Inbox WAVs", "use_case": "lossless_flac", "match": {"extensions": ["wav"]}, "auto": True},
              {"name": "Manual only", "use_case": "listening_mp3", "match": {"extensions": ["wav"]}, "stop": False}]
    assert client.put("/api/integrations/noctiflux/routes", json={"routes": routes}).status_code == 200
    body = {"enabled": True, "folders": [str(inbox)], "settle_seconds": 0, **automation}
    res = client.put("/api/integrations/noctiflux/automation", json=body)
    assert res.status_code == 200, res.text
    return inbox


def test_automation_validates_folders_and_times(client, setup):
    _configure(client, setup)
    assert client.put("/api/integrations/noctiflux/automation", json={"folders": ["/etc"]}).status_code == 403
    assert client.put("/api/integrations/noctiflux/automation", json={"enabled": True}).status_code == 400
    assert client.put("/api/integrations/noctiflux/automation", json={"window_start": "25:00"}).status_code == 400
    assert client.put("/api/integrations/noctiflux/automation", json={"window_start": "01:00"}).status_code == 400
    assert client.put("/api/integrations/noctiflux/automation", json={"interval_minutes": 1}).status_code == 400


def test_automatic_pass_sends_new_files_once(client, setup):
    inbox = _auto_setup(client, setup)
    wav = _wav(inbox / "loop.wav")
    dry = client.post("/api/integrations/noctiflux/automation/run", json={}).json()
    assert dry["dry_run"] is True and dry["matched"] == 1 and dry["planned"][0]["use_case"] == "lossless_flac"
    assert not any(path == "/api/files" for _m, path in setup["fake"].calls)
    assert client.post("/api/integrations/noctiflux/automation/run", json={"dry_run": False}).status_code == 400
    live = client.post("/api/integrations/noctiflux/automation/run", json={"dry_run": False, "confirm_live": True}).json()
    assert live["sent"] == 1 and live["batch"]
    job = client.get("/api/integrations/noctiflux/jobs").json()["jobs"][0]
    assert job["source"] == "auto" and job["local_path"] == str(wav)
    again = client.post("/api/integrations/noctiflux/automation/run", json={"dry_run": False, "confirm_live": True}).json()
    assert again["matched"] == 0
    state = client.get("/api/integrations/noctiflux").json()["automation"]
    assert state["last_run"] and state["last_result"]["sent"] == 0


def test_automatic_pass_waits_for_files_to_settle_and_respects_the_cap(client, setup):
    inbox = _auto_setup(client, setup, settle_seconds=3600, max_per_pass=1)
    _wav(inbox / "fresh.wav")
    assert client.post("/api/integrations/noctiflux/automation/run", json={}).json()["matched"] == 0
    client.put("/api/integrations/noctiflux/automation", json={"settle_seconds": 0})
    _wav(inbox / "second.wav")
    capped = client.post("/api/integrations/noctiflux/automation/run", json={}).json()
    assert capped["matched"] == 2 and capped["held_for_next_pass"] == 1 and len(capped["planned"]) == 1


def test_quiet_window_and_due_check():
    from datetime import datetime

    auto = {"window_start": "23:00", "window_end": "05:00"}
    assert noctiflux.in_window(auto, datetime(2026, 1, 1, 23, 30))
    assert noctiflux.in_window(auto, datetime(2026, 1, 1, 4, 59))
    assert not noctiflux.in_window(auto, datetime(2026, 1, 1, 12, 0))
    assert noctiflux.in_window({"window_start": "", "window_end": ""}, datetime(2026, 1, 1, 12, 0))


def test_scheduler_runs_the_automatic_pass_when_due(client, setup):
    from api import schedule_runner

    inbox = _auto_setup(client, setup)
    _wav(inbox / "night.wav")
    result = schedule_runner.noctiflux_pass()
    assert result["auto"]["sent"] == 1
    assert schedule_runner.noctiflux_pass().get("auto") is None  # not due again until the interval passes
