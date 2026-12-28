"""Events out: signed webhooks, the small MQTT publisher and Home Assistant discovery."""

from __future__ import annotations

import hashlib
import hmac
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from audiotheca import events


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(events, "_config_path", lambda: tmp_path / "events.json")
    monkeypatch.delenv("AUDIOTHECA_AIR_GAP", raising=False)
    events._discovery_sent.clear()
    return tmp_path


def _receiver():
    got: list[tuple[dict, bytes]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            body = self.rfile.read(int(self.headers["Content-Length"]))
            got.append((dict(self.headers), body))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):  # noqa: ANN002
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, got


def test_webhook_is_signed_and_filtered(store):
    server, got = _receiver()
    try:
        hook = events.add_webhook("Home", f"http://127.0.0.1:{server.server_port}/hook", ["listen.*"])
        assert events.deliver(events.make_payload("scan.finished", {})) == []
        results = events.deliver(events.make_payload("listen.scrobble", {"title": "Dawn"}))
        assert results == [{"target": "Home", "ok": True}]
        headers, body = got[0]
        expected = "sha256=" + hmac.new(hook["secret"].encode(), body, hashlib.sha256).hexdigest()
        assert headers["X-Audiotheca-Signature"] == expected
        assert headers["X-Audiotheca-Event"] == "listen.scrobble"
        assert json.loads(body)["data"]["title"] == "Dawn"
        public = events.public_config()
        assert "secret" not in public["webhooks"][0] and public["webhooks"][0]["has_secret"]
    finally:
        server.shutdown()


def test_webhook_rejects_odd_addresses(store):
    with pytest.raises(ValueError):
        events.add_webhook("x", "ftp://example.com/hook")
    with pytest.raises(ValueError):
        events.add_webhook("x", "https://user:pass@example.com/hook")


def test_air_gap_sends_nothing(store, monkeypatch):
    server, got = _receiver()
    try:
        events.add_webhook("Home", f"http://127.0.0.1:{server.server_port}/hook")
        monkeypatch.setenv("AUDIOTHECA_AIR_GAP", "1")
        assert events.deliver(events.make_payload("test", {})) == []
        assert got == []
    finally:
        server.shutdown()


def _read_packet(conn: socket.socket) -> tuple[int, bytes]:
    head = conn.recv(1)
    if not head:
        return 0, b""
    mult, length = 1, 0
    while True:
        byte = conn.recv(1)[0]
        length += (byte & 0x7F) * mult
        mult *= 128
        if not byte & 0x80:
            break
    data = b""
    while len(data) < length:
        data += conn.recv(length - len(data))
    return head[0], data


def test_mqtt_publish_with_home_assistant_discovery(store):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]
    seen: list[tuple[int, bytes]] = []

    def broker():
        conn, _ = listener.accept()
        kind, data = _read_packet(conn)
        seen.append((kind, data))
        conn.sendall(bytes([0x20, 0x02, 0x00, 0x00]))
        while True:
            kind, data = _read_packet(conn)
            if not kind:
                break
            seen.append((kind, data))
            if kind == 0xE0:
                break
        conn.close()

    thread = threading.Thread(target=broker, daemon=True)
    thread.start()
    events.save_mqtt({"enabled": True, "host": "127.0.0.1", "port": port, "username": "ha", "password": "pw"})
    results = events.deliver(events.make_payload("listen.now_playing", {"title": "Dawn", "artist": "Nova", "user": "owner"}))
    thread.join(timeout=5)
    listener.close()
    assert results == [{"target": "MQTT", "ok": True}]
    connect = seen[0]
    assert connect[0] == 0x10 and b"MQTT" in connect[1] and b"ha" in connect[1]
    topics = {}
    for kind, data in seen[1:]:
        if kind & 0xF0 == 0x30:
            n = int.from_bytes(data[:2], "big")
            topics[data[2:2 + n].decode()] = (kind & 1, data[2 + n:])
    assert "homeassistant/sensor/audiotheca/now_playing/config" in topics
    assert topics["homeassistant/sensor/audiotheca/now_playing/config"][0] == 1  # retained
    assert json.loads(topics["audiotheca/now_playing"][1])["title"] == "Dawn"
    assert "audiotheca/event/listen/now_playing" in topics
    assert "password" not in events.public_config()["mqtt"]


def test_mqtt_settings_validation(store):
    with pytest.raises(ValueError):
        events.save_mqtt({"prefix": "bad/#"})
    with pytest.raises(ValueError):
        events.save_mqtt({"port": 70000})


def test_long_credentials_still_make_a_valid_connect():
    connect, rest = events.mqtt_packets("id", [("t", b"x", False)], "u" * 100, "p" * 100)
    assert connect[0] == 0x10 and connect[1] & 0x80  # two-byte remaining length
    assert rest.endswith(bytes([0xE0, 0x00]))


def test_events_api_is_admin_only(client, store):
    res = client.get("/api/events")
    assert res.status_code == 200
    assert "listen.now_playing" in res.json()["events"]
    made = client.post("/api/events/webhooks", json={"name": "HA", "url": "http://192.168.1.2:8123/api/webhook/x"})
    assert made.status_code == 200 and made.json()["secret"]


def test_extension_catalog_install_toggle_uninstall(tmp_path, monkeypatch):
    from audiotheca import extensions

    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS", "1")
    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS_DIR", str(tmp_path / "ext"))
    monkeypatch.setattr(extensions, "_state_path", lambda: tmp_path / "extensions.json")
    extensions._loaded["key"] = None
    entries = {e["id"]: e for e in extensions.catalog()["entries"]}
    assert {"listenbrainz_scrobbler", "csv_run_export", "event_log"} <= set(entries)
    assert not entries["csv_run_export"]["installed"]
    extensions.install("csv_run_export")
    described = extensions.describe()
    row = next(r for r in described["extensions"] if r["file"] == "csv_run_export.py")
    assert row["exporter"] and row["installed"]["version"] == "1.0.0"
    extensions.set_disabled("csv_run_export.py", True)
    assert not any(m.__name__.endswith("csv_run_export") for m in extensions.load()[0])
    assert next(r for r in extensions.describe()["extensions"] if r["file"] == "csv_run_export.py")["disabled"]
    extensions.uninstall("csv_run_export.py")
    assert not (tmp_path / "ext" / "csv_run_export.py").exists()
    (tmp_path / "ext" / "mine.py").write_text("NAME = 'Mine'\n")
    with pytest.raises(PermissionError):
        extensions.uninstall("mine.py")


def test_extension_install_needs_extensions_on(tmp_path, monkeypatch):
    from audiotheca import extensions

    monkeypatch.delenv("AUDIOTHECA_EXTENSIONS", raising=False)
    monkeypatch.setattr(extensions, "_state_path", lambda: tmp_path / "extensions.json")
    with pytest.raises(PermissionError):
        extensions.install("event_log")


def test_extension_on_event_gets_events(store, tmp_path, monkeypatch):
    from audiotheca import extensions

    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS", "1")
    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS_DIR", str(tmp_path / "ext"))
    monkeypatch.setenv("AUDIOTHECA_EVENT_LOG", str(tmp_path / "log.jsonl"))
    monkeypatch.setattr(extensions, "_state_path", lambda: tmp_path / "extensions.json")
    extensions._loaded["key"] = None
    extensions.install("event_log")
    events.deliver(events.make_payload("listen.scrobble", {"title": "Dawn"}))
    line = json.loads((tmp_path / "log.jsonl").read_text().splitlines()[0])
    assert line["event"] == "listen.scrobble" and line["data"]["title"] == "Dawn"


def test_osc_in_decodes_messages_and_bundles_and_drops_outside_senders():
    import struct as _struct

    from audiotheca import osc_in, osc_out

    one = osc_out.encode("/audiotheca/track/2/volume", [0.5])
    two = osc_out.encode("/audiotheca/transport/play", [1])
    bundle = b"#bundle\0" + b"\0" * 8 + _struct.pack(">i", len(one)) + one + _struct.pack(">i", len(two)) + two
    assert osc_in.decode(one) == [("/audiotheca/track/2/volume", [0.5])]
    assert [a for a, _ in osc_in.decode(bundle)] == ["/audiotheca/track/2/volume", "/audiotheca/transport/play"]
    before = osc_in.messages_after(0)["seq"]
    assert osc_in.receive(bundle, "192.168.1.40") == 2
    assert osc_in.receive(one, "8.8.8.8") == 0
    got = osc_in.messages_after(before)
    assert [m["address"] for m in got["messages"]] == ["/audiotheca/track/2/volume", "/audiotheca/transport/play"]
    assert osc_in.decode(b"garbage") == []


def test_ai_model_manager_finds_cached_models_and_deletes_only_them(tmp_path, monkeypatch):
    from audiotheca import ai_models

    monkeypatch.setenv("TORCH_HOME", str(tmp_path / "torch"))
    monkeypatch.setenv("AUDIOTHECA_WHISPER_DIR", str(tmp_path / "whisper"))
    monkeypatch.setenv("HF_HOME", str(tmp_path / "hf"))
    monkeypatch.setattr(ai_models, "_settings_path", lambda: tmp_path / "ai.json")
    monkeypatch.setattr(ai_models, "gpu_info", lambda refresh=False: {"torch": False, "cuda": False, "mps": False, "devices": []})
    ckpt = tmp_path / "torch" / "hub" / "checkpoints"
    ckpt.mkdir(parents=True)
    (ckpt / "955717e8-8726e21a.th").write_bytes(b"x" * 1000)
    (ckpt / "f7e0c4bc-ba3fe64a.th").write_bytes(b"x" * 10)  # one of four htdemucs_ft parts
    (ckpt / "other.th").write_bytes(b"keep")
    (tmp_path / "whisper").mkdir()
    (tmp_path / "whisper" / "base.pt").write_bytes(b"w" * 50)
    models = {m["id"]: m for m in ai_models.overview()["models"]}
    assert models["demucs:htdemucs"]["downloaded"] and models["demucs:htdemucs"]["disk_bytes"] == 1000
    assert not models["demucs:htdemucs_ft"]["downloaded"]
    assert models["whisper:base"]["downloaded"]
    assert ai_models.delete("demucs:htdemucs") == 1000
    assert (ckpt / "other.th").exists() and (ckpt / "f7e0c4bc-ba3fe64a.th").exists()
    assert ai_models.demucs_args("four") == ["-n", "htdemucs"]
    ai_models.save_settings({"demucs_model": "htdemucs_ft", "device": "cpu"})
    assert ai_models.demucs_args("four") == ["-n", "htdemucs_ft", "-d", "cpu"]
    assert ai_models.demucs_args("six")[:2] == ["-n", "htdemucs_6s"]
    with pytest.raises(ValueError):
        ai_models.save_settings({"device": "tpu"})
