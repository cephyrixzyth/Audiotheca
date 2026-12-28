"""OSC out: settings, message checks, encoding and a real UDP round trip."""

from __future__ import annotations

import socket
import struct

import pytest

from audiotheca import osc_out


@pytest.fixture
def home(monkeypatch, tmp_path):
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    for name in ("AUDIOTHECA_OSC_HOST", "AUDIOTHECA_OSC_PORT", "AUDIOTHECA_AIR_GAP"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


@pytest.fixture
def listener():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("127.0.0.1", 0))
    sock.settimeout(2)
    yield sock
    sock.close()


def _parse(data: bytes):
    def string(i):
        end = data.index(b"\0", i)
        return data[i:end].decode(), (end // 4 + 1) * 4
    address, i = string(0)
    tags, i = string(i)
    args = []
    for tag in tags[1:]:
        if tag == "i":
            args.append(struct.unpack(">i", data[i:i + 4])[0]); i += 4
        elif tag == "f":
            args.append(round(struct.unpack(">f", data[i:i + 4])[0], 4)); i += 4
        else:
            text, i = string(i)
            args.append(text)
    return address, args


def test_encode_pads_to_four_bytes():
    data = osc_out.encode("/prism/bpm", [128.5])
    assert len(data) % 4 == 0
    assert _parse(data) == ("/prism/bpm", [128.5])
    assert _parse(osc_out.encode("/prism/text", ["Chorus", 3])) == ("/prism/text", ["Chorus", 3])
    assert _parse(osc_out.encode("/prism/go", [])) == ("/prism/go", [])


def test_messages_are_checked():
    assert osc_out.check_messages([{"address": "/prism/beat", "args": [1]}]) == [("/prism/beat", [1])]
    for bad in ([], "x", [{"address": "prism"}], [{"address": "/a b"}], [{"address": "/a", "args": [{}]}],
                [{"address": "/a", "args": [float("nan")]}], [{"address": "/a", "args": [2**40]}],
                [{"address": "/a", "args": [1e100]}], [{"address": "/a", "args": ["bad\0text"]}],
                [{"address": "/a"}] * (osc_out.MAX_MESSAGES + 1)):
        with pytest.raises(osc_out.OscError):
            osc_out.check_messages(bad)


def test_settings_validate(home):
    assert osc_out.load_config() == {"enabled": False, "host": "", "port": 9000}
    assert osc_out.update_settings({"enabled": True, "host": "eidolarium.local", "port": 9100})["port"] == 9100
    assert osc_out.load_config()["host"] == "eidolarium.local"
    for bad in ({"port": 80}, {"port": "9000"}, {"host": "http://x/y"}, {"enabled": "yes"}, {"other": 1}):
        with pytest.raises(osc_out.OscError):
            osc_out.update_settings(bad)


def test_send_reaches_a_udp_listener(home, listener):
    port = listener.getsockname()[1]
    osc_out.update_settings({"enabled": True, "host": "127.0.0.1", "port": port})
    result = osc_out.send([{"address": "/prism/bpm", "args": [124.0]}, {"address": "/prism/beat", "args": [1]}])
    assert result == {"ok": True, "sent": 2}
    assert _parse(listener.recv(512)) == ("/prism/bpm", [124.0])
    assert _parse(listener.recv(512)) == ("/prism/beat", [1])


def test_send_needs_a_target_and_air_gap_stays_local(home):
    with pytest.raises(osc_out.OscError):
        osc_out.send([{"address": "/prism/go"}])
    config = {"enabled": True, "host": "8.8.8.8", "port": 9000}
    with pytest.raises(osc_out.OscError, match="Air-gap"):
        osc_out.send([{"address": "/prism/go"}], local_only=True, config=config)


def test_routes(client, home, listener):
    port = listener.getsockname()[1]
    assert client.get("/api/integrations/osc").json()["enabled"] is False
    assert client.put("/api/integrations/osc/settings", json={"port": 1}).status_code == 400
    res = client.put("/api/integrations/osc/settings", json={"enabled": True, "host": "127.0.0.1", "port": port})
    assert res.status_code == 200, res.text
    res = client.post("/api/integrations/osc/send", json={"messages": [{"address": "/prism/cue/2", "args": [1]}]})
    assert res.json() == {"ok": True, "sent": 1}
    assert _parse(listener.recv(512)) == ("/prism/cue/2", [1])
    assert client.post("/api/integrations/osc/send", json={"messages": [{"address": "bad"}]}).status_code == 400


def test_loopback_without_target(client, home):
    result = client.post("/api/integrations/osc/loopback", json={}).json()
    assert result["sent"] == 5
    assert result["received"] == result["sent"]
    assert not osc_out.load_config()["enabled"]


def test_loopback_reports_packet_loss_and_does_not_retry_beats(monkeypatch):
    transmit = osc_out._Sender.transmit
    calls = []

    def drop_last(self, family, address, packets):
        calls.append(len(packets))
        transmit(self, family, address, packets[:-1])

    monkeypatch.setattr(osc_out._Sender, "transmit", drop_last)
    result = osc_out.loopback_test()
    assert calls == [5]
    assert result == {"sent": 5, "received": 4}


def test_full_batch_and_followup_share_one_source_port(listener):
    host, port = listener.getsockname()
    config = {"enabled": True, "host": host, "port": port}
    sources = set()
    for count in (osc_out.MAX_MESSAGES, 2):
        batch = [{"address": "/prism/beat", "args": [i]} for i in range(count)]
        assert osc_out.send(batch, config=config)["sent"] == count
        for i in range(count):
            packet, source = listener.recvfrom(512)
            assert _parse(packet) == ("/prism/beat", [i])
            sources.add(source)
    assert len(sources) == 1
    listener.settimeout(0.05)
    with pytest.raises(TimeoutError):
        listener.recv(512)


def test_delayed_probe_replies_do_not_count_toward_readiness(monkeypatch):
    from unittest.mock import MagicMock

    probe = MagicMock()
    listener = MagicMock()
    listener.recv.side_effect = [TimeoutError(), *(struct.pack(">I", i) for i in range(1, 5))]
    monkeypatch.setattr(osc_out.socket, "socket", MagicMock(return_value=listener))
    listener.__enter__.return_value = listener
    osc_out._prepare_loopback(probe)
    assert probe.sendto.call_count == 4
    assert all(call.args[1] == listener.getsockname() for call in probe.sendto.call_args_list)


def test_live_mixer_can_run_continuously_but_bursts_are_bounded(monkeypatch):
    from types import SimpleNamespace

    from fastapi import HTTPException

    from api import security
    from api.routers import integrations

    monkeypatch.setattr(security, "rate_limiter", security.RateLimiter())
    monkeypatch.setattr(security, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(security, "audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(integrations, "_air_gap", lambda: True)
    monkeypatch.setattr(osc_out, "send", lambda messages, **kwargs: {"sent": len(messages)})
    batch = {"messages": [{"address": "/prism/macro/1", "args": [0.42]}]}
    for tick in range(3100):
        now = tick * 0.020
        assert integrations.post_osc_send(batch)["sent"] == 1
    with pytest.raises(HTTPException) as exc:
        for _ in range(61):
            integrations.post_osc_send(batch)
    assert exc.value.status_code == 429
