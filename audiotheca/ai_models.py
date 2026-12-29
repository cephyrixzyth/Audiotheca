"""Local AI models: see what is installed, download or delete models, pick defaults.

Audiotheca's optional AI features run on this computer. They need a Python
package (installed by the admin) plus model weights, which the package
downloads into its own cache the first time. This module shows both, how much
disk the weights take, whether a GPU is usable, and can fetch or remove a
model's weights ahead of time so the first separation doesn't stall.

It never installs Python packages; it shows the command instead.
"""

from __future__ import annotations

import importlib.metadata
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

from api.paths import report_dir

# Demucs checkpoints are named "<signature>-<hash>.th"; a model is one or more signatures.
_DEMUCS_SIGS = {
    "htdemucs": ["955717e8"],
    "htdemucs_ft": ["f7e0c4bc", "d12395a8", "92cfc3b6", "04573f0d"],
    "htdemucs_6s": ["5c90dfd2"],
    "hdemucs_mmi": ["75fc33f5"],
    "mdx_extra": ["e51eebcc", "a1d90b5c", "5d2d6c55", "cfa93e08"],
    "mdx_extra_q": ["83fc094f", "464b36d7", "14fc6a69", "7fd6ef75"],
}

MODELS: list[dict[str, Any]] = [
    {"id": "demucs:htdemucs", "family": "demucs", "name": "htdemucs", "label": "Demucs (default)", "size_mb": 80,
     "use": "Stem separation", "note": "Four stems, good quality, the usual choice."},
    {"id": "demucs:htdemucs_ft", "family": "demucs", "name": "htdemucs_ft", "label": "Demucs fine-tuned", "size_mb": 320,
     "use": "Stem separation", "note": "Best quality, about four times slower."},
    {"id": "demucs:htdemucs_6s", "family": "demucs", "name": "htdemucs_6s", "label": "Demucs six stems", "size_mb": 55,
     "use": "Stem separation", "note": "Adds guitar and piano stems (piano is rough)."},
    {"id": "demucs:mdx_extra", "family": "demucs", "name": "mdx_extra", "label": "Demucs MDX extra", "size_mb": 520,
     "use": "Stem separation", "note": "Older model, strong on some material."},
    {"id": "demucs:mdx_extra_q", "family": "demucs", "name": "mdx_extra_q", "label": "Demucs MDX extra (small)", "size_mb": 140,
     "use": "Stem separation", "note": "Quantised MDX extra: smaller download, slightly lower quality."},
    {"id": "whisper:base", "family": "whisper", "name": "base", "label": "Whisper base", "size_mb": 140,
     "use": "Speech to text", "note": "Fast, fine for clear speech."},
    {"id": "whisper:small", "family": "whisper", "name": "small", "label": "Whisper small", "size_mb": 460,
     "use": "Speech to text", "note": "Better accuracy, slower on CPU."},
    {"id": "whisper:medium", "family": "whisper", "name": "medium", "label": "Whisper medium", "size_mb": 1500,
     "use": "Speech to text", "note": "High accuracy; a GPU helps a lot."},
    {"id": "whisper:large-v3", "family": "whisper", "name": "large-v3", "label": "Whisper large v3", "size_mb": 2900,
     "use": "Speech to text", "note": "Most accurate; needs a GPU with about 10 GB."},
    {"id": "faster-whisper:base", "family": "faster-whisper", "name": "base", "label": "Faster Whisper base", "size_mb": 145,
     "use": "Speech to text", "note": "Same model, faster engine with less memory."},
    {"id": "faster-whisper:small", "family": "faster-whisper", "name": "small", "label": "Faster Whisper small", "size_mb": 480,
     "use": "Speech to text", "note": "Good balance on CPU."},
    {"id": "faster-whisper:large-v3", "family": "faster-whisper", "name": "large-v3", "label": "Faster Whisper large v3", "size_mb": 3000,
     "use": "Speech to text", "note": "Most accurate; GPU recommended."},
]

FAMILIES = {
    "demucs": {"package": "demucs", "install": "pip install demucs", "label": "Demucs"},
    "whisper": {"package": "whisper", "dist": "openai-whisper", "install": "pip install openai-whisper", "label": "Whisper"},
    "faster-whisper": {"package": "faster_whisper", "dist": "faster-whisper", "install": "pip install faster-whisper",
                       "label": "Faster Whisper"},
}
_EXTRA_PACKAGES = {"torch": "torch", "torchaudio": "torchaudio", "onnxruntime": "onnxruntime", "ctranslate2": "ctranslate2"}


# --------------------------------------------------------------------------- settings


def _settings_path() -> Path:
    return report_dir() / "ai_models.json"


_DEFAULTS = {"demucs_model": "htdemucs", "device": "auto", "whisper_model": "base"}


def load_settings() -> dict[str, Any]:
    try:
        data = json.loads(_settings_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    out = dict(_DEFAULTS)
    out.update({k: data[k] for k in _DEFAULTS if isinstance(data.get(k), str)})
    return out


def save_settings(values: dict[str, Any]) -> dict[str, Any]:
    data = load_settings()
    if "demucs_model" in values:
        if values["demucs_model"] not in _DEMUCS_SIGS:
            raise ValueError("Unknown Demucs model")
        data["demucs_model"] = values["demucs_model"]
    if "whisper_model" in values:
        if not any(m["family"] != "demucs" and m["name"] == values["whisper_model"] for m in MODELS):
            raise ValueError("Unknown Whisper model")
        data["whisper_model"] = values["whisper_model"]
    if "device" in values:
        if values["device"] not in {"auto", "cpu", "cuda", "mps"}:
            raise ValueError("Device is auto, cpu, cuda or mps")
        data["device"] = values["device"]
    path = _settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return data


# --------------------------------------------------------------------------- caches


def _home_cache() -> Path:
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")


def cache_dirs() -> dict[str, Path]:
    torch_home = Path(os.environ.get("TORCH_HOME") or _home_cache() / "torch")
    hf_home = Path(os.environ.get("HF_HOME") or _home_cache() / "huggingface")
    return {
        "demucs": torch_home / "hub" / "checkpoints",
        "whisper": Path(os.environ.get("AUDIOTHECA_WHISPER_DIR") or _home_cache() / "whisper"),
        "faster-whisper": Path(os.environ.get("HF_HUB_CACHE") or hf_home / "hub"),
    }


def _size(path: Path) -> int:
    if path.is_file():
        return path.stat().st_size
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += (Path(root) / name).stat().st_size
            except OSError:
                pass
    return total


def model_files(model: dict[str, Any]) -> list[Path]:
    """The cached files that make up a model (empty when it isn't downloaded)."""
    folder = cache_dirs()[model["family"]]
    if not folder.is_dir():
        return []
    if model["family"] == "demucs":
        sigs = _DEMUCS_SIGS.get(model["name"], [])
        found = [p for p in folder.glob("*.th") if p.name.split("-")[0] in sigs]
        return found if len({p.name.split("-")[0] for p in found}) == len(sigs) else []
    if model["family"] == "whisper":
        path = folder / f"{model['name']}.pt"
        return [path] if path.is_file() else []
    path = folder / f"models--Systran--faster-whisper-{model['name']}"
    return [path] if path.is_dir() else []


# --------------------------------------------------------------------------- environment


_gpu_cache: dict[str, Any] = {"at": 0.0, "value": None}


def _package_version(dist: str) -> str | None:
    try:
        return importlib.metadata.version(dist)
    except importlib.metadata.PackageNotFoundError:
        return None


def gpu_info(refresh: bool = False) -> dict[str, Any]:
    """What PyTorch can use. Runs in a child process: importing torch is slow and large."""
    if not refresh and _gpu_cache["value"] is not None and time.time() - _gpu_cache["at"] < 600:
        return _gpu_cache["value"]
    if importlib.util.find_spec("torch") is None:
        value = {"torch": False, "cuda": False, "mps": False, "devices": []}
    else:
        code = (
            "import json, torch\n"
            "d=[]\n"
            "c=torch.cuda.is_available()\n"
            "if c:\n"
            "  for i in range(torch.cuda.device_count()):\n"
            "    p=torch.cuda.get_device_properties(i); d.append({'name':p.name,'memory_mb':p.total_memory//1048576})\n"
            "m=bool(getattr(torch.backends,'mps',None) and torch.backends.mps.is_available())\n"
            "print(json.dumps({'torch':True,'version':torch.__version__,'cuda':c,'mps':m,'devices':d}))\n"
        )
        try:
            proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60, check=False)
            value = json.loads(proc.stdout.strip().splitlines()[-1]) if proc.returncode == 0 else {
                "torch": True, "cuda": False, "mps": False, "devices": [], "error": (proc.stderr or "")[-300:]}
        except (subprocess.TimeoutExpired, ValueError, IndexError) as exc:
            value = {"torch": True, "cuda": False, "mps": False, "devices": [], "error": str(exc)[:300]}
    _gpu_cache.update({"at": time.time(), "value": value})
    return value


def overview(*, refresh_gpu: bool = False) -> dict[str, Any]:
    dirs = cache_dirs()
    families = {}
    for key, fam in FAMILIES.items():
        version = _package_version(fam.get("dist", fam["package"]))
        families[key] = {
            "label": fam["label"],
            "installed": version is not None or importlib.util.find_spec(fam["package"]) is not None,
            "version": version,
            "install": fam["install"],
            "cache": str(dirs[key]),
        }
    models = []
    for model in MODELS:
        files = model_files(model)
        job = _jobs.get(model["id"])
        models.append({**model, "downloaded": bool(files), "disk_bytes": sum(_size(p) for p in files),
                       "job": dict(job) if job else None})
    free = {}
    for key, folder in dirs.items():
        probe = folder
        while not probe.exists() and probe != probe.parent:
            probe = probe.parent
        try:
            free[key] = shutil.disk_usage(probe).free
        except OSError:
            free[key] = None
    return {
        "families": families,
        "packages": {name: _package_version(dist) for name, dist in _EXTRA_PACKAGES.items()},
        "models": models,
        "gpu": gpu_info(refresh_gpu),
        "settings": load_settings(),
        "free_bytes": free,
        "python": sys.version.split()[0],
    }


# --------------------------------------------------------------------------- download and delete

_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.Lock()


def _find(model_id: str) -> dict[str, Any]:
    for model in MODELS:
        if model["id"] == model_id:
            return model
    raise KeyError(model_id)


def _download_code(model: dict[str, Any]) -> str:
    name = json.dumps(model["name"])
    if model["family"] == "demucs":
        return f"from demucs.pretrained import get_model\nget_model({name})\n"
    if model["family"] == "whisper":
        return f"import whisper\nwhisper.load_model({name}, device='cpu')\n"
    return f"from faster_whisper import WhisperModel\nWhisperModel({name}, device='cpu', compute_type='int8')\n"


def download(model_id: str) -> dict[str, Any]:
    from audiotheca.runtime_policy import is_air_gap

    model = _find(model_id)
    if is_air_gap():
        raise PermissionError("Air-gap mode is on, so models can't be downloaded.")
    fam = FAMILIES[model["family"]]
    if importlib.util.find_spec(fam["package"]) is None:
        raise LookupError(f"Install {fam['label']} first: {fam['install']}")
    with _jobs_lock:
        job = _jobs.get(model_id)
        if job and job["state"] == "running":
            return dict(job)
        job = _jobs[model_id] = {"state": "running", "started": time.time(), "error": ""}

    def run() -> None:
        try:
            proc = subprocess.run([sys.executable, "-c", _download_code(model)], capture_output=True, text=True,
                                  timeout=3 * 3600, check=False)
            if proc.returncode != 0:
                tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-2:]
                job.update({"state": "error", "error": " ".join(tail)[:300]})
            else:
                job.update({"state": "done", "finished": time.time()})
        except subprocess.TimeoutExpired:
            job.update({"state": "error", "error": "The download took too long."})

    threading.Thread(target=run, name=f"model-{model_id}", daemon=True).start()
    return dict(job)


def delete(model_id: str) -> int:
    model = _find(model_id)
    folder = cache_dirs()[model["family"]].resolve()
    freed = 0
    for path in model_files(model):
        real = path.resolve()
        if folder not in real.parents:
            continue
        freed += _size(real)
        if real.is_dir():
            shutil.rmtree(real)
        else:
            real.unlink()
    _jobs.pop(model_id, None)
    return freed


def demucs_args(mode: str = "four") -> list[str]:
    """Model and device flags for the Demucs command line, from the settings.

    Six stems always use the six-stem model; the other modes never do.
    """
    settings = load_settings()
    model = settings["demucs_model"]
    if mode == "six":
        model = "htdemucs_6s"
    elif model == "htdemucs_6s":
        model = "htdemucs"
    args = ["-n", model]
    if settings["device"] != "auto":
        args += ["-d", settings["device"]]
    return args
