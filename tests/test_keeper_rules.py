"""Keeper rules choose which duplicate copy to keep across a whole run."""

from __future__ import annotations

import os
import struct
import wave
from types import SimpleNamespace

import pytest

from audiotheca import keeper_rules as kr


def _wav(path, bits=16, rate=44100, channels=1):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(bits // 8)
        handle.setframerate(rate)
        handle.writeframes(b"\x00" * (bits // 8) * channels * 10)
    return str(path)


def _group(key, *members):
    return SimpleNamespace(dedup_key=key, members=[
        SimpleNamespace(full_path=p, size_mb=s, recommendation=r) for p, s, r in members])


def test_header_quality_for_wav_aiff_flac(tmp_path):
    assert kr.audio_quality(_wav(tmp_path / "a.wav", 24, 96000, 2)) == (24, 96000, 2)
    # AIFF: 16 bit, 48 kHz, mono.
    comm = struct.pack(">hIh", 1, 10, 16) + struct.pack(">H", 16383 + 15) + int(48000 * 2 ** (63 - 15)).to_bytes(8, "big")
    body = b"AIFF" + b"COMM" + struct.pack(">I", len(comm)) + comm
    (tmp_path / "b.aif").write_bytes(b"FORM" + struct.pack(">I", len(body)) + body)
    assert kr.audio_quality(str(tmp_path / "b.aif")) == (16, 48000, 1)
    info = (44100 << 44) | (1 << 41) | (23 << 36)  # 44.1 kHz, 2 channels, 24 bit
    (tmp_path / "c.flac").write_bytes(b"fLaC" + b"\x00" * 14 + info.to_bytes(8, "big") + b"\x00" * 16)
    assert kr.audio_quality(str(tmp_path / "c.flac")) == (24, 44100, 2)
    (tmp_path / "d.mp3").write_bytes(b"ID3")
    assert kr.audio_quality(str(tmp_path / "d.mp3")) is None


def test_rules_in_order_and_ties_fall_through(tmp_path):
    lo = _wav(tmp_path / "Library" / "kick.wav", 16)
    hi = _wav(tmp_path / "Backup" / "kick.wav", 24)
    os.utime(lo, (1_000, 1_000))
    os.utime(hi, (2_000, 2_000))
    groups = [_group("k", (lo, 1.0, "KEEP"), (hi, 1.5, "REVIEW"))]

    def keeper(rules):
        return kr.propose(groups, kr.clean_rules(rules))[0]

    assert keeper([{"kind": "highest_quality"}])["keeper"] == hi
    assert keeper([{"kind": "newest"}])["keeper"] == hi
    assert keeper([{"kind": "oldest"}])["keeper"] == lo
    assert keeper([{"kind": "engine"}])["keeper"] == lo
    row = keeper([{"kind": "avoid_words"}, {"kind": "highest_quality"}])
    assert row["keeper"] == lo and row["reason"] == "no copy marker in its path"
    row = keeper([{"kind": "prefer_folder", "folders": [str(tmp_path / "library")]}])
    assert row["keeper"] == lo  # folder match ignores case and slash style
    # A tie on the first rule narrows; the next rule decides.
    assert keeper([{"kind": "shortest_path"}, {"kind": "largest"}])["keeper"] == hi
    same = [_group("s", (lo, 1.0, ""), (lo + "x", 1.0, ""))]
    assert kr.propose(same, [{"kind": "largest"}])[0]["reason"] == "every rule tied"


def test_existing_decisions_and_rejections(tmp_path):
    a, b = _wav(tmp_path / "a.wav"), _wav(tmp_path / "b" / "a.wav")
    groups = [_group("g1", (a, 2.0, ""), (b, 1.0, "")), _group("g2", (a, 1.0, ""), (b, 2.0, "")),
              _group("g3", (a, 1.0, ""), (b, 2.0, ""))]
    rows = kr.propose(groups, [{"kind": "largest"}], existing={"g1": b}, skip={"g3"})
    assert [(r["dedup_key"], r["keeper"], r["changed"]) for r in rows] == [("g1", b, False), ("g2", b, True)]
    rows = kr.propose(groups, [{"kind": "largest"}], existing={"g1": b}, overwrite=True, skip={"g3"})
    assert rows[0]["keeper"] == a and rows[0]["changed"]


def test_bad_rules_are_refused():
    for bad in ([], [{"kind": "nope"}], [{"kind": "prefer_folder"}], [{"kind": "largest"}] * 13):
        with pytest.raises(kr.RuleError):
            kr.clean_rules(bad)


def test_api_previews_then_applies(client, tmp_path, monkeypatch):
    from api import decisions, report_loader

    a, b = _wav(tmp_path / "a.wav", 16), _wav(tmp_path / "Backup" / "a.wav", 24)
    groups = [_group("g1", (a, 1.0, "KEEP"), (b, 1.0, "REVIEW"))]
    saved = {}
    monkeypatch.setattr(report_loader, "load_duplicates", lambda stamp, **kw: (groups, 1))
    monkeypatch.setattr(decisions, "load_run_review_state",
                        lambda stamp: {"keepers": dict(saved), "rejections": []})
    monkeypatch.setattr(decisions, "save_review_decisions", lambda stamp, choices: saved.update(choices))
    body = {"rules": [{"kind": "highest_quality"}]}
    res = client.post("/api/runs/20261217_1200/duplicates/keeper-rules", json=body).json()
    assert res["summary"]["chosen"] == 1 and res["rows"][0]["keeper"] == b and not res["applied"] and not saved
    res = client.post("/api/runs/20261217_1200/duplicates/keeper-rules", json={**body, "apply": True}).json()
    assert res["applied"] and saved == {"g1": b} and res["previous"] == {}
    assert client.post("/api/runs/20261217_1200/duplicates/keeper-rules", json={"rules": []}).status_code == 400
