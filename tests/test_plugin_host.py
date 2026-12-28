"""Native plugin host round trips. Runs only when AUDIOTHECA_PLUGIN_HOST_BUILD names a CMake
build of plugins/plugin_host configured with -DPLUGIN_HOST_TESTS=ON (host + test plugins)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import wave
from pathlib import Path

import numpy as np
import pytest

BUILD = os.environ.get("AUDIOTHECA_PLUGIN_HOST_BUILD", "")
if BUILD:
    BUILD = str(Path(BUILD).resolve())  # the host only scans absolute folders
pytestmark = pytest.mark.skipif(not BUILD, reason="set AUDIOTHECA_PLUGIN_HOST_BUILD to a plugin host build")


def _host_binary() -> Path:
    hits = [p for p in Path(BUILD).glob("AudiothecaPluginHost_artefacts/**/audiotheca-plugin-host*") if p.is_file()]
    hits += [p for p in Path(BUILD).glob("AudiothecaPluginHost_artefacts/**/MacOS/audiotheca-plugin-host")]
    assert hits, "host binary not found in the build"
    return hits[0]


class Host:
    def __init__(self, cache: Path):
        cmd = [str(_host_binary()), str(cache)]
        if os.name != "nt" and not os.environ.get("DISPLAY") and shutil.which("xvfb-run") and os.uname().sysname == "Linux":
            # xvfb-run merges the command's stderr into stdout; keep the protocol stream clean.
            cmd = ["xvfb-run", "-a", "sh", "-c", 'exec "$0" "$@" 2>>"${TMPDIR:-/tmp}/audiotheca-plugin-host.log"', *cmd]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self.next = 0
        self.events: list[dict] = []

    def send(self, cmd: str, **args) -> int:
        self.next += 1
        self.proc.stdin.write(json.dumps({"id": self.next, "cmd": cmd, **args}) + "\n")
        self.proc.stdin.flush()
        return self.next

    def wait(self, request: int) -> dict:
        for i, msg in enumerate(self.events):
            if msg.get("id") == request:
                return self.events.pop(i)
        while True:
            line = self.proc.stdout.readline()
            assert line, "host exited"
            msg = json.loads(line)
            if msg.get("id") == request:
                return msg
            self.events.append(msg)

    def call(self, cmd: str, **args):
        return self.wait(self.send(cmd, **args))

    def close(self):
        try:
            self.call("quit")
        finally:
            # Drain any final events and close both protocol pipes.
            try:
                self.proc.communicate(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.communicate()
                raise


def _plugin_dirs() -> list[str]:
    root = Path(BUILD)
    return sorted({str(p.parent) for ext in ("vst3", "lv2", "clap") for p in root.glob(f"HostTest*_artefacts/**/*.{ext}")})


def _write(path: Path, data: np.ndarray, rate: int) -> None:
    """16-bit stereo WAV; a one-dimensional signal goes to both sides."""
    pcm = (np.clip(data, -1, 1) * 32767).astype("<i2")
    if pcm.ndim == 1:
        pcm = np.repeat(pcm[:, None], 2, axis=1)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())


def _read_float_wav(path: Path) -> tuple[np.ndarray, int]:
    raw = path.read_bytes()
    pos, rate, channels = 12, 0, 0
    while pos + 8 <= len(raw):
        tag, size = raw[pos : pos + 4], int.from_bytes(raw[pos + 4 : pos + 8], "little")
        body = raw[pos + 8 : pos + 8 + size]
        if tag == b"fmt ":
            channels = int.from_bytes(body[2:4], "little")
            rate = int.from_bytes(body[4:8], "little")
        elif tag == b"data":
            return np.frombuffer(body, dtype="<f4").reshape(-1, channels), rate
        pos += 8 + size + (size & 1)
    raise AssertionError("no data chunk")


@pytest.fixture(scope="module")
def host(tmp_path_factory):
    h = Host(tmp_path_factory.mktemp("host-cache"))
    yield h
    h.close()


@pytest.fixture(scope="module")
def plugins(host):
    found = host.call("scan", rescan=True, paths=_plugin_dirs())
    assert found["ok"], found
    by = {}
    for p in found["plugins"]:
        by[(p["name"], p["format"])] = p
    return by


def test_ping_lists_formats(host):
    pong = host.call("ping")
    assert pong["ok"] and "VST3" in pong["formats"] and "CLAP" in pong["formats"]


def test_scan_finds_test_plugins_in_each_format(plugins):
    for fmt in ("VST3", "LV2", "CLAP"):
        assert ("Host Test Gain", fmt) in plugins, sorted(plugins)
        synth = plugins[("Host Test Synth", fmt)]
        assert synth["instrument"] is True


@pytest.mark.parametrize("fmt", ["VST3", "LV2", "CLAP"])
def test_effect_render_halves_the_input(host, plugins, tmp_path, fmt):
    rate = 48_000
    t = np.arange(rate) / rate
    source = tmp_path / "in.wav"
    _write(source, 0.8 * np.sin(2 * np.pi * 440 * t), rate)
    out = tmp_path / f"out-{fmt}.wav"
    gain = plugins[("Host Test Gain", fmt)]
    result = host.call("render", chain=[{"id": gain["id"], "format": fmt, "path": gain["path"], "name": gain["name"]}],
                       input=str(source), output=str(out), tail=0.5)
    assert result["ok"], result
    data, out_rate = _read_float_wav(out)
    assert out_rate == rate
    assert abs(len(data) / rate - 1.5) < 0.02
    peak = np.abs(data[: rate]).max()
    assert 0.38 < peak < 0.42  # 0.8 x default gain 0.5


def test_bypassed_plugin_leaves_audio_alone(host, plugins, tmp_path):
    rate = 44_100
    source = tmp_path / "in.wav"
    _write(source, 0.5 * np.sin(2 * np.pi * 220 * np.arange(rate // 2) / rate), rate)
    gain = plugins[("Host Test Gain", "VST3")]
    out = tmp_path / "bypass.wav"
    result = host.call("render", chain=[{"id": gain["id"], "bypass": True}], input=str(source), output=str(out), tail=0)
    assert result["ok"], result
    data, _ = _read_float_wav(out)
    assert 0.48 < np.abs(data).max() < 0.52


@pytest.mark.parametrize("fmt", ["VST3", "CLAP"])
def test_instrument_renders_notes_into_a_chain(host, plugins, tmp_path, fmt):
    synth = plugins[("Host Test Synth", fmt)]
    gain = plugins[("Host Test Gain", "LV2")]
    out = tmp_path / f"synth-{fmt}.wav"
    notes = [{"pitch": 69, "velocity": 1.0, "time": 0.25, "length": 0.5}]
    result = host.call("render", chain=[{"id": synth["id"]}, {"id": gain["id"]}], input=None, output=str(out),
                       sampleRate=48_000, length=1.0, tail=0, notes=notes, bpm=128)
    assert result["ok"], result
    data, rate = _read_float_wav(out)
    left = data[:, 0]
    assert np.abs(left[: int(0.2 * rate)]).max() < 1e-4  # silent before the note
    held = left[int(0.3 * rate) : int(0.7 * rate)]
    assert 0.45 < np.abs(held).max() < 0.55  # synth level 1.0 x 0.5 x 2 inside, then the gain plugin's 0.5
    spectrum = np.abs(np.fft.rfft(held))
    assert abs(np.argmax(spectrum) * rate / len(held) - 440) < 5
    assert np.abs(left[int(0.8 * rate) :]).max() < 1e-4  # note off


def test_missing_plugin_is_a_clear_error(host, tmp_path):
    result = host.call("render", chain=[{"id": "VST3-Nothing-0-0", "name": "Nothing"}], input=None,
                       output=str(tmp_path / "x.wav"), length=0.1)
    assert result["ok"] is False
    assert "Nothing" in result["error"]


@pytest.mark.parametrize("fmt", ["VST3", "CLAP"])
def test_editor_window_returns_the_plugin_state(host, plugins, tmp_path, fmt):
    gain = plugins[("Host Test Gain", fmt)]
    ref = {"id": gain["id"], "name": gain["name"]}
    edit = host.send("edit", plugin=ref, title="Gain on Vocals")
    closed = host.call("close-editor", edit=str(edit))
    assert closed["ok"], closed
    result = host.wait(edit)
    assert result["ok"] and result["state"], result
    # The state loads back into a render.
    out = tmp_path / "state.wav"
    rate = 48_000
    source = tmp_path / "in.wav"
    _write(source, 0.8 * np.sin(2 * np.pi * 440 * np.arange(rate // 4) / rate), rate)
    rendered = host.call("render", chain=[{**ref, "state": result["state"]}], input=str(source), output=str(out), tail=0)
    assert rendered["ok"], rendered
    data, _ = _read_float_wav(out)
    assert 0.38 < np.abs(data).max() < 0.42  # the saved default gain of 0.5


# ---- CLAP port layouts: mono, sidechain and extra outputs (Tests/ClapPortPlugins.cpp) ----
# Each of these plugins fails the block, which renders as silence, when the host passes buffers
# that do not match the ports it declared. Main output = main input x 0.5.

PORT_LAYOUTS = {
    "Host Test Mono": (1, 1),
    "Host Test Mono To Stereo": (1, 2),
    "Host Test Sidechain": (2, 2),
    "Host Test Multi Out": (2, 2),
    "Host Test Mono Synth": (0, 1),
}


def _two_tones(rate: int, seconds: float = 0.5) -> np.ndarray:
    """Left 440 Hz at 0.8, right 660 Hz at 0.4: the sides differ in level and pitch."""
    t = np.arange(int(rate * seconds)) / rate
    return np.stack([0.8 * np.sin(2 * np.pi * 440 * t), 0.4 * np.sin(2 * np.pi * 660 * t)], axis=1)


def _render_ports(host, plugins, tmp_path, names: list[str], source_data: np.ndarray, rate: int = 48_000) -> np.ndarray:
    source = tmp_path / "ports-in.wav"
    _write(source, source_data, rate)
    out = tmp_path / "ports-out.wav"
    chain = [{"id": plugins[key]["id"]} for key in ((n, "CLAP") if isinstance(n, str) else n for n in names)]
    result = host.call("render", chain=chain, input=str(source), output=str(out), tail=0)
    assert result["ok"], result
    data, out_rate = _read_float_wav(out)
    assert out_rate == rate and data.shape == (len(source_data), 2)
    return data


def test_scan_reports_the_main_port_of_each_clap_layout(plugins):
    for name, (inputs, outputs) in PORT_LAYOUTS.items():
        found = plugins[(name, "CLAP")]
        assert (found["inputs"], found["outputs"]) == (inputs, outputs), found
        assert found["instrument"] is (name == "Host Test Mono Synth")
    # All five come from one file.
    assert len({plugins[(name, "CLAP")]["path"] for name in PORT_LAYOUTS}) == 1


def test_clap_mono_effect_hears_both_sides_and_fills_both(host, plugins, tmp_path):
    source = _two_tones(48_000)
    data = _render_ports(host, plugins, tmp_path, ["Host Test Mono"], source)
    expected = 0.5 * source.mean(axis=1)
    assert np.abs(data[:, 0] - expected).max() < 1e-3
    assert np.abs(data[:, 1] - expected).max() < 1e-3


def test_clap_mono_to_stereo_keeps_its_two_outputs_apart(host, plugins, tmp_path):
    source = _two_tones(48_000)
    data = _render_ports(host, plugins, tmp_path, ["Host Test Mono To Stereo"], source)
    expected = 0.5 * source.mean(axis=1)
    assert np.abs(data[:, 0] - expected).max() < 1e-3
    assert np.abs(data[:, 1] + expected).max() < 1e-3  # the plugin inverts its right output


def test_clap_sidechain_input_is_silent(host, plugins, tmp_path):
    source = _two_tones(48_000)
    data = _render_ports(host, plugins, tmp_path, ["Host Test Sidechain"], source)
    # The plugin adds its sidechain at full level; only the halved main input may come out.
    assert np.abs(data - 0.5 * source).max() < 1e-3


def test_clap_extra_outputs_stay_out_of_the_render(host, plugins, tmp_path):
    source = _two_tones(48_000)
    data = _render_ports(host, plugins, tmp_path, ["Host Test Multi Out"], source)
    # The extra outputs carry a constant 1.0, so any leak is far outside the tolerance.
    assert np.abs(data - 0.5 * source).max() < 1e-3


def test_clap_layouts_chain_with_each_other_and_other_formats(host, plugins, tmp_path):
    source = _two_tones(48_000)
    names = ["Host Test Multi Out", "Host Test Sidechain", ("Host Test Gain", "VST3"), "Host Test Mono", "Host Test Mono To Stereo"]
    data = _render_ports(host, plugins, tmp_path, names, source)
    # Three stereo stages at 0.5 each, then the mono stage halves the mix of both sides,
    # and the last stage halves again and inverts the right side.
    expected = 0.5**5 * source.mean(axis=1)
    assert np.abs(data[:, 0] - expected).max() < 1e-3
    assert np.abs(data[:, 1] + expected).max() < 1e-3


def test_clap_layouts_render_an_odd_length_in_several_blocks(host, plugins, tmp_path):
    # 1000 samples is one full 512 block and a short one; every layout handles both.
    source = _two_tones(48_000)[:1000]
    for name in ("Host Test Sidechain", "Host Test Multi Out"):
        data = _render_ports(host, plugins, tmp_path, [name], source)
        assert np.abs(data - 0.5 * source).max() < 1e-3, name


def test_clap_mono_instrument_plays_on_both_sides(host, plugins, tmp_path):
    synth = plugins[("Host Test Mono Synth", "CLAP")]
    out = tmp_path / "mono-synth.wav"
    notes = [{"pitch": 69, "velocity": 1.0, "time": 0.25, "length": 0.5}]
    result = host.call("render", chain=[{"id": synth["id"]}, {"id": plugins[("Host Test Multi Out", "CLAP")]["id"]}],
                       input=None, output=str(out), sampleRate=48_000, length=1.0, tail=0, notes=notes)
    assert result["ok"], result
    data, rate = _read_float_wav(out)
    assert np.array_equal(data[:, 0], data[:, 1])
    left = data[:, 0]
    assert np.abs(left[: int(0.2 * rate)]).max() < 1e-4
    held = left[int(0.3 * rate) : int(0.7 * rate)]
    assert 0.24 < np.abs(held).max() < 0.26  # the synth's 0.5 x velocity, halved by the effect after it
    assert abs(np.argmax(np.abs(np.fft.rfft(held))) * rate / len(held) - 440) < 5
    assert np.abs(left[int(0.8 * rate) :]).max() < 1e-4


def test_clap_layout_opens_and_closes_an_editor(host, plugins):
    ref = {"id": plugins[("Host Test Sidechain", "CLAP")]["id"], "name": "Host Test Sidechain"}
    edit = host.send("edit", plugin=ref, title="Sidechain")
    closed = host.call("close-editor", edit=str(edit))
    assert closed["ok"], closed
    assert host.wait(edit)["ok"]
