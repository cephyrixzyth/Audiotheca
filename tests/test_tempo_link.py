"""Network tempo sync on the server."""

from __future__ import annotations

import pytest

from audiotheca import tempo_link


class FakeLink:
    def __init__(self, bpm, loop=None):
        self.tempo = bpm
        self.beat = 1.5
        self.phase = 1.5
        self.quantum = 1.0
        self.num_peers = 2
        self.playing = False
        self.enabled = False
        self.start_stop_sync_enabled = False


@pytest.fixture
def fake_link(monkeypatch):
    import sys
    import types

    module = types.ModuleType("aalink")
    module.Link = FakeLink
    monkeypatch.setitem(sys.modules, "aalink", module)
    monkeypatch.setattr(tempo_link, "available", lambda: True)
    yield
    tempo_link.shutdown()


def test_status_says_how_to_install_when_missing(client, monkeypatch):
    monkeypatch.setattr(tempo_link, "available", lambda: False)
    body = client.get("/api/studio/link").json()
    assert body == {"available": False, "enabled": False, "install": "pip install aalink"}
    assert client.post("/api/studio/link", json={"enabled": True}).status_code == 400


def test_join_push_tempo_and_leave(client, fake_link):
    body = client.post("/api/studio/link", json={"enabled": True, "tempo": 128, "quantum": 4}).json()
    assert body["enabled"] and body["tempo"] == 128 and body["quantum"] == 4 and body["peers"] == 2
    assert tempo_link._state["link"].enabled and tempo_link._state["link"].start_stop_sync_enabled
    body = client.post("/api/studio/link", json={"tempo": 100.5, "playing": True}).json()
    assert body["tempo"] == 100.5 and body["playing"] is True and "server_time" in body
    assert client.post("/api/studio/link", json={"tempo": 5}).status_code == 400
    assert client.post("/api/studio/link", json={"tempo": "fast"}).status_code == 400
    assert client.post("/api/studio/link", json={"enabled": False}).json()["enabled"] is False
