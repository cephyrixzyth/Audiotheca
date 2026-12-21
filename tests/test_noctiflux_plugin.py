"""The Audiotheca element plugin for Noctiflux and the read-only ask endpoint it calls."""

from __future__ import annotations

import importlib.util
import json
import struct
import wave
from pathlib import Path

import pytest

from audiotheca import noctiflux, noctiflux_ask

PLUGIN_DIR = Path(__file__).resolve().parents[1] / "plugins" / "noctiflux" / "audiotheca"


def _load_plugin():
    spec = importlib.util.spec_from_file_location("noctiflux_plugin_audiotheca_test", PLUGIN_DIR / "plugin.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Step:
    """The same surface Noctiflux gives a plugin function."""

    def __init__(self, file, settings=None, variables=None):
        self.file = str(file)
        self.settings = settings or {}
        self.variables = variables or {}
        self.lines: list[str] = []

    def log(self, message):
        self.lines.append(str(message))


def _wav(path: Path, seconds: float = 0.4, rate: int = 8000, seed: int = 37) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"".join(struct.pack("<h", (i * seed) % 2000 - 1000) for i in range(int(seconds * rate))))
    return path


@pytest.fixture
def env(monkeypatch, tmp_path, client):
    from api import security

    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setenv("AUDIOTHECA_MARKS_DB", str(tmp_path / "marks.sqlite3"))
    monkeypatch.setenv("AUDIOTHECA_URL", "http://audiotheca.test")
    monkeypatch.setenv("AUDIOTHECA_TOKEN", security.get_api_token())
    noctiflux_ask.forget_sizes()
    plugin = _load_plugin()
    seen: list[dict] = []

    def through_client(url, body, headers, verify_tls):
        assert url == "http://audiotheca.test" + plugin.ASK_PATH
        assert headers["Authorization"].startswith("Bearer ")
        seen.append(json.loads(body))
        res = client.post(plugin.ASK_PATH, content=body, headers=headers)
        if res.status_code >= 400:
            raise RuntimeError(f"Audiotheca refused the question: {res.json().get('detail')}")
        return res.json()

    monkeypatch.setattr(plugin, "_request", through_client)
    return {"library": library, "plugin": plugin, "seen": seen, "client": client}


def test_manifest_matches_the_functions():
    manifest = json.loads((PLUGIN_DIR / "plugin.json").read_text(encoding="utf-8"))
    plugin = _load_plugin()
    assert manifest["id"] == "audiotheca"
    for element in manifest["elements"]:
        assert element["id"].startswith("audiotheca.")
        assert callable(getattr(plugin, element["id"].split(".", 1)[1].replace(".", "_")))
        assert 1 <= len(element["outcomes"]) <= 10 and len(set(element["outcomes"])) == len(element["outcomes"])
        kinds = {"text", "flag", "integer", "decimal", "choice", "list"}
        for field in element["fields"]:
            assert field["kind"] in kinds
            if field["kind"] == "choice":
                assert field["default"] in field["options"]


def test_duplicate_finds_identical_files_only(env):
    lib = env["library"]
    original = _wav(lib / "Kits" / "kick.wav")
    copy = lib / "Other" / "kick copy.wav"
    copy.parent.mkdir()
    copy.write_bytes(original.read_bytes())
    _wav(lib / "Kits" / "snare.wav", seed=41)
    step = Step(original)
    assert env["plugin"].duplicate(step) == "Duplicate"
    assert step.variables["audiotheca.DuplicateOf"] == str(copy)
    unique = _wav(lib / "Kits" / "hat.wav", seconds=0.3)
    noctiflux_ask.forget_sizes()
    assert env["plugin"].duplicate(Step(unique)) == "Unique"


def test_asks_about_the_original_by_default(env):
    lib = env["library"]
    original = _wav(lib / "pad.wav")
    step = Step("/tmp/noctiflux-work/pad.flac", variables={"file.original.path": str(original)})
    env["plugin"].duplicate(step)
    assert env["seen"][-1]["path"] == str(original)
    working = Step(original, settings={"AskAbout": "Working file"}, variables={"file.original.path": "/elsewhere"})
    env["plugin"].duplicate(working)
    assert env["seen"][-1]["path"] == str(original)


def test_keep_check_follows_marks(env):
    from api import library_marks

    lib = env["library"]
    loved = _wav(lib / "loved.wav")
    tagged = _wav(lib / "tagged.wav", seed=11)
    plain = _wav(lib / "plain.wav", seed=13)
    library_marks.update_marks("local", [str(loved)], {"rating": 5})
    library_marks.update_marks("local", [str(tagged)], {"add_tags": ["Keep"]})
    plugin = env["plugin"]
    assert plugin.keep_check(Step(loved, settings={"Rating": 4, "Tags": ["keep"]})) == "Keep as is"
    assert plugin.keep_check(Step(tagged, settings={"Rating": 4, "Tags": ["keep"]})) == "Keep as is"
    assert plugin.keep_check(Step(plain, settings={"Rating": 4, "Tags": ["keep"]})) == "Free to change"
    assert plugin.keep_check(Step(loved, settings={"Rating": 0, "Tags": []})) == "Free to change"


def test_identify_reports_vendor_and_sound(env):
    step = Step(_wav(env["library"] / "Serum Bass 01.wav"), settings={"MinimumConfidence": 0.8})
    outcome = env["plugin"].identify(step)
    assert outcome in {"Known", "Unknown"}
    assert "audiotheca.Vendor" in step.variables and "audiotheca.SoundType" in step.variables


def test_paths_are_mapped_back_and_checked(env, monkeypatch):
    lib = env["library"]
    sample = _wav(lib / "Drums" / "tom.wav")
    client = env["client"]
    monkeypatch.setattr(noctiflux, "load_config", lambda: {"mappings": [{"local": str(lib), "remote": "/mnt/audio"}]})
    res = client.post("/api/integrations/noctiflux/ask", json={"path": "/mnt/audio/Drums/tom.wav", "checks": ["duplicate"]})
    assert res.status_code == 200, res.text
    assert res.json()["path"] == str(sample)
    assert client.post("/api/integrations/noctiflux/ask", json={"path": "/etc/passwd"}).status_code == 403
    assert client.post("/api/integrations/noctiflux/ask", json={"path": str(sample), "checks": ["delete"]}).status_code == 400


def test_unreachable_audiotheca_fails_or_falls_back(env, monkeypatch):
    plugin = env["plugin"]

    def down(*_args):
        raise plugin.Unreachable("Could not reach Audiotheca: refused")

    monkeypatch.setattr(plugin, "_request", down)
    with pytest.raises(plugin.Unreachable):
        plugin.duplicate(Step("/x.wav"))
    step = Step("/x.wav", settings={"ContinueIfUnreachable": True})
    assert plugin.keep_check(step) == "Keep as is" and "taking Keep as is" in step.lines[-1]
    assert plugin.identify(Step("/x.wav", settings={"ContinueIfUnreachable": True})) == "Unknown"
    monkeypatch.delenv("AUDIOTHECA_TOKEN")
    with pytest.raises(plugin.Unreachable):
        plugin.identify(Step("/x.wav"))
