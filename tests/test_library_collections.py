"""Notes and markers, MIDI library and preset library."""

from __future__ import annotations

import gzip
import json
import plistlib
import struct
import wave

import pytest

from api import library_notes, security
from audiotheca import midi_library, preset_library


@pytest.fixture
def lib(monkeypatch, tmp_path):
    root = security.canonical_path(tmp_path / "library")
    root.mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_MARKS_DB", str(tmp_path / "home" / "marks.sqlite3"))
    return root


def _wav_with_markers(path, rate=8000):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * rate * 4)
    cue = struct.pack("<I", 2) + struct.pack("<II4sIII", 1, 0, b"data", 0, 0, rate) + \
        struct.pack("<II4sIII", 2, 0, b"data", 0, 0, rate * 2)
    labl = struct.pack("<I", 1) + b"Verse\x00"
    ltxt = struct.pack("<II4sHHHH", 2, rate, b"rgn ", 0, 0, 0, 0) + b"Hook\x00"
    adtl = b"adtl" + b"labl" + struct.pack("<I", len(labl)) + labl + b"\x00" * (len(labl) & 1) + \
        b"ltxt" + struct.pack("<I", len(ltxt)) + ltxt + b"\x00" * (len(ltxt) & 1)
    with path.open("ab") as f:
        f.write(b"cue " + struct.pack("<I", len(cue)) + cue + b"LIST" + struct.pack("<I", len(adtl)) + adtl)
    raw = bytearray(path.read_bytes())
    raw[4:8] = struct.pack("<I", len(raw) - 8)
    path.write_bytes(bytes(raw))


def test_notes_markers_import_export(client, lib):
    path = lib / "take.wav"
    _wav_with_markers(path)
    data = client.get("/api/library/notes", params={"path": str(path)}).json()
    assert data["text"] == "" and data["file_markers"] == [
        {"start": 1.0, "end": None, "label": "Verse", "note": "", "source": "file"},
        {"start": 2.0, "end": 3.0, "label": "Hook", "note": "", "source": "file"}]
    client.put("/api/library/notes", json={"path": str(path), "text": "Great take, noisy intro"})
    assert client.get("/api/library/notes/search", params={"q": "noisy"}).json()["results"][0]["path"] == str(path)
    imported = client.post("/api/library/markers/import", json={"path": str(path), "source": "file"}).json()
    assert imported == {"added": 2, "found": 2}
    again = client.post("/api/library/markers/import", json={"path": str(path), "source": "file"}).json()
    assert again["added"] == 0
    made = client.post("/api/library/markers", json={"path": str(path), "start": 0.5, "end": 0.9, "label": "Breath",
                                                     "color": "red"}).json()
    assert client.post("/api/library/markers", json={"path": str(path), "start": 2, "end": 1}).status_code == 400
    marks = client.get("/api/library/notes", params={"path": str(path)}).json()["markers"]
    assert [m["label"] for m in marks] == ["Breath", "Verse", "Hook"]
    looked = client.post("/api/library/notes/lookup", json={"paths": [str(path), str(lib / "x.wav")]}).json()
    assert looked["items"] == {str(path): {"note": 1, "markers": 3}}
    audacity = client.get("/api/library/markers/export", params={"path": str(path), "format": "audacity"}).text
    assert audacity.splitlines()[0] == "0.500000\t0.900000\tBreath"
    cue = client.get("/api/library/markers/export", params={"path": str(path), "format": "cue"}).text
    assert 'TITLE "Verse"' in cue and "INDEX 01 00:01:00" in cue
    assert "R1" in client.get("/api/library/markers/export", params={"path": str(path), "format": "reaper"}).text
    assert client.delete(f"/api/library/markers/{made['id']}", params={"path": str(path)}).json() == {"deleted": True}
    text = "1.5\t1.5\tClap\n\\\t100\t200\n3\t4\tOutro\n"
    assert client.post("/api/library/markers/import", json={"path": str(path), "source": "audacity", "text": text,
                                                            "replace": True}).json()["added"] == 2
    assert library_notes.parse_audacity_labels(text)[0] == {"start": 1.5, "end": None, "label": "Clap"}


def _smf(events_by_track, ppq=96):
    def vlq(n):
        out = [n & 0x7F]
        n >>= 7
        while n:
            out.insert(0, (n & 0x7F) | 0x80)
            n >>= 7
        return bytes(out)
    data = b"MThd" + struct.pack(">IHHH", 6, 1, len(events_by_track), ppq)
    for events in events_by_track:
        body = b"".join(vlq(d) + e for d, e in events) + b"\x00\xff\x2f\x00"
        data += b"MTrk" + struct.pack(">I", len(body)) + body
    return data


def test_midi_library(client, lib):
    ppq = 96
    meta = [(0, b"\xff\x03\x05Chord"), (0, b"\xff\x51\x03" + (500000 * 120 // 90).to_bytes(3, "big")),
            (0, b"\xff\x58\x04\x04\x02\x18\x08"), (0, b"\xc0\x00")]
    chord_events = []
    for bar, root in enumerate([57, 53, 60, 55]):  # Am F C G
        third = 3 if root in (57,) else 4
        notes = [root, root + third, root + 7]
        for i, n in enumerate(notes):
            chord_events.append((bar * 4 * ppq if i == 0 and bar == 0 else 0, bytes([0x90, n, 90])) if i else
                                (0 if bar == 0 else 0, bytes([0x90, n, 90])))
        for i, n in enumerate(notes):
            chord_events.append((4 * ppq if i == 0 else 0, bytes([0x80, n, 0])))
    (lib / "Am progression.mid").write_bytes(_smf([meta + chord_events]))
    drums = [(0, b"\xff\x03\x05Drums")]
    for step in range(16):
        drums += [(0 if step == 0 else ppq // 2 - 10, bytes([0x99, 36 if step % 2 == 0 else 42, 100])),
                  (10, bytes([0x89, 36 if step % 2 == 0 else 42, 0]))]
    (lib / "beat 128bpm.mid").write_bytes(_smf([drums]))
    (lib / "broken.mid").write_bytes(b"MThd\x00\x00")
    result = client.post("/api/midi-library/index", json={"root": str(lib)}).json()
    assert result["files"] == 3 and result["failed"] == 1
    rows = {r["name"]: r for r in client.get("/api/midi-library", params={"root": str(lib)}).json()["rows"]}
    chord = rows["Am progression"]
    assert chord["bpm"] == 90 and chord["bars"] == 4 and chord["kind"] == "chords"
    assert chord["key"] in {"Am", "C"} and chord["instruments"] == ["Piano"] and chord["time_signature"] == "4/4"
    beat = rows["beat 128bpm"]
    assert beat["kind"] == "drums" and beat["bpm"] == 128 and beat["bpm_source"] == "name" and beat["channels"] == [10]
    found = client.get("/api/midi-library", params={"root": str(lib), "kind": "drums"}).json()
    assert found["total"] == 1 and found["facets"]["kind"] == {"drums": 1}
    notes = client.get("/api/midi-library/file", params={"path": str(lib / "Am progression.mid")}).json()
    assert len(notes["notes"]) == 12 and notes["notes"][0]["p"] == 57
    assert abs(notes["notes"][3]["t"] - 4 * 60 / 90) < 0.01
    assert midi_library.index(lib)["updated"] == 0


def _msgpack(value):
    if isinstance(value, dict):
        return bytes([0x80 | len(value)]) + b"".join(_msgpack(k) + _msgpack(v) for k, v in value.items())
    if isinstance(value, list):
        return bytes([0x90 | len(value)]) + b"".join(_msgpack(v) for v in value)
    if isinstance(value, int):
        return b"\xd2" + struct.pack(">i", value)
    raw = value.encode()
    return bytes([0xA0 | len(raw)]) + raw if len(raw) < 32 else b"\xd9" + bytes([len(raw)]) + raw


def test_preset_library(client, lib):
    synth = lib / "Presets" / "Wavey" / "Bass"
    synth.mkdir(parents=True)
    fxp = b"CcnK" + struct.pack(">I", 100) + b"FPCh" + struct.pack(">I", 1) + b"WvY1" + struct.pack(">II", 1, 1) + \
        b"Deep Sub".ljust(28, b"\x00") + b"\x00" * 16
    (synth / "deep.fxp").write_bytes(fxp)
    info = ('<?xml version="1.0"?><MetaInfo><Attr id="PlugInName" value="Echoes" type="string"/>'
            '<Attr id="PlugInCategory" value="Fx|Delay" type="string"/></MetaInfo>').encode()
    header = b"VST3" + struct.pack("<I", 1) + b"ABCDEF0123456789ABCDEF0123456789"
    body = b"\x00" * 8
    list_offset = 48 + len(body) + len(info)
    vst3 = header + struct.pack("<q", list_offset) + body + info + b"List" + struct.pack("<I", 1) + b"Info" + \
        struct.pack("<qq", 48 + len(body), len(info))
    (lib / "Echoes" / "Presets").mkdir(parents=True)
    (lib / "Echoes" / "Presets" / "Slap.vstpreset").write_bytes(vst3)
    nisi = struct.pack("<I", 1) + _msgpack({"name": "Glass Keys", "vendor": "Acme", "author": "Sam",
                                            "bankchain": ["Keyzer", "Factory"], "deviceType": "INST",
                                            "types": [["Piano / Keys", "Electric Piano"]], "modes": ["Bright"]})
    plid = struct.pack("<I", 1) + _msgpack({"VST.magic": int.from_bytes(b"KyZr", "big")})
    chunks = b"NISI" + struct.pack("<I", len(nisi)) + nisi + b"\x00" * (len(nisi) & 1) + \
        b"PLID" + struct.pack("<I", len(plid)) + plid + b"\x00" * (len(plid) & 1)
    (lib / "glass.nksf").write_bytes(b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"NIKS" + chunks)
    (lib / "Space.aupreset").write_bytes(plistlib.dumps({"name": "Space", "manufacturer": int.from_bytes(b"Acme", "big"),
                                                         "subtype": int.from_bytes(b"Spcy", "big")}))
    (lib / "lead.vital").write_text(json.dumps({"preset_name": "Saw Lead", "author": "Kim", "preset_style": "Lead"}))
    (lib / "pad.h2p").write_text("/*@Meta\nAuthor:\n'Lee'\n\nDescription:\n'Warm pad'\n\nCategories:\n'Pads'\n*/\n")
    (lib / "rack.adg").write_bytes(gzip.compress(b'<Ableton><GroupDevice><PluginDevice><PlugName Value="Wavey"/>'
                                                 b'</PluginDevice></GroupDevice></Ableton>'))
    assert client.post("/api/preset-library/index", json={"root": str(lib)}).json()["presets"] == 7
    data = client.get("/api/preset-library", params={"root": str(lib)}).json()
    rows = {r["ext"]: r for r in data["rows"]}
    assert rows["fxp"]["name"] == "Deep Sub" and rows["fxp"]["plugin_id"] == "WvY1" and rows["fxp"]["plugin"] == "Wavey"
    assert rows["fxp"]["category"] == "Bass"
    assert rows["vstpreset"]["plugin"] == "Echoes" and rows["vstpreset"]["category"] == "Fx|Delay"
    assert rows["nksf"]["name"] == "Glass Keys" and rows["nksf"]["plugin"] == "Keyzer"
    assert rows["nksf"]["plugin_id"] == "KyZr" and "Electric Piano" in rows["nksf"]["tags"]
    assert rows["aupreset"]["plugin_id"] == "Spcy" and rows["aupreset"]["manufacturer_code"] == "Acme"
    assert rows["vital"]["name"] == "Saw Lead" and rows["vital"]["plugin"] == "Vital"
    assert rows["h2p"]["author"] == "Lee" and rows["h2p"]["comment"] == "Warm pad"
    assert rows["adg"]["plugin"] == "Wavey"
    wavey = next(p for p in data["plugins"] if p["plugin"] == "Wavey")
    assert wavey["presets"] == 2
    only = client.get("/api/preset-library", params={"root": str(lib), "plugin": "Echoes"}).json()
    assert only["total"] == 1
    assert preset_library.index(lib)["updated"] == 0


def test_ucs_grid_editor(client, lib):
    sfx = lib / "sfx"
    sfx.mkdir()
    for name in ("creaky door open.wav", "glass smash big.wav", "DOORWood_Old Door Slam_JD_Yard.wav"):
        with wave.open(str(sfx / name), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(8000)
            w.writeframes(b"\x01\x00" * 800)
    door, glass = str(sfx / "creaky door open.wav"), str(sfx / "glass smash big.wav")
    read = client.post("/api/ucs/read", json={"paths": [door, str(sfx / "DOORWood_Old Door Slam_JD_Yard.wav")],
                                              "suggest": True, "root": str(lib)}).json()
    assert read["rows"][1]["cat_id"] == "DOORWood" and read["rows"][1]["fx_name"] == "Old Door Slam"
    assert read["rows"][0]["suggestions"][0]["cat_id"] == "DOORWood"
    csv_text = "CatID,Category,SubCategory,Explanations,Synonyms - Comma Separated\nGLASSBrk,GLASS,BREAK,Breaking,smash,shatter\n"
    assert client.put("/api/ucs/categories", json={"csv": csv_text}).json() == {"categories": 1}
    hint = client.post("/api/ucs/read", json={"paths": [glass], "suggest": True}).json()["rows"][0]["suggestions"]
    assert hint[0] == {"cat_id": "GLASSBrk", "score": 2, "label": "GLASS / BREAK"}
    body = {"paths": [door, glass], "creator_id": "CZ", "source_id": "Field",
            "rows": {door: {"cat_id": "DOORWood", "fx_name": "Creaky Open", "description": "Old barn door",
                            "keywords": "creak, hinge"},
                     glass: {"cat_id": "GLASSBrk", "microphone": "MKH416"}}}
    plan = client.post("/api/ucs/plan", json=body).json()
    names = [r["new_name"] for r in plan["rows"]]
    assert names == ["DOORWood_Creaky Open_CZ_Field.wav", "GLASSBrk_Glass Smash Big_CZ_Field.wav"], plan
    done = client.post("/api/ucs/apply", json={**body, "metadata": True, "confirm_live": True}).json()
    assert done["rename"]["renamed"] == 2 and done["metadata"]["written"] == 2
    again = client.post("/api/ucs/read", json={"paths": [str(sfx / "DOORWood_Creaky Open_CZ_Field.wav")]}).json()
    row = again["rows"][0]
    assert row["from"] == "ixml" and row["description"] == "Old barn door" and row["keywords"] == "creak, hinge"
