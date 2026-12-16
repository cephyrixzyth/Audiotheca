"""Render each documented Compose mode with placeholder values and check its invariants.

    python deploy/unraid/check_compose_modes.py

Modes:
  direct  docker compose up -d
  vpn     docker compose -f docker-compose.yml -f docker-compose.vpn.yml up -d
  single  docker compose -f docker-compose.yml -f docker-compose.single.yml up -d

Each mode must give every host port one owner, run exactly one API against the appdata
folder, serve the web UI on both HTTP and HTTPS, mount the library read-only at the
configured path and allowlist it, and keep token bootstrap disabled. Exits non-zero and prints the failures otherwise.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODES = {
    "direct": ["docker-compose.yml"],
    "vpn": ["docker-compose.yml", "docker-compose.vpn.yml"],
    "single": ["docker-compose.yml", "docker-compose.single.yml"],
}
PLACEHOLDERS = {
    "LIBRARY_HOST_PATH": "/mnt/user/placeholder-library",
    "LIBRARY_CONTAINER_PATH": "/library",
    "APPDATA_PATH": "/mnt/user/appdata/placeholder-audiotheca",
    "UI_PORT": "4210",
    "UI_HTTPS_PORT": "4211",
    "SEARXNG_PORT": "8081",
    "AUDIOTHECA_API_TOKEN": "placeholder-api-token",
    "AUDIOTHECA_PROXY_SECRET": "placeholder-proxy-secret",
    "VPN_SERVICE_PROVIDER": "placeholder",
}


def render(mode: str, env_file: Path) -> dict:
    files = [arg for name in MODES[mode] for arg in ("-f", str(HERE / name))]
    env = {k: v for k, v in os.environ.items() if not k.startswith(("COMPOSE_", "AUDIOTHECA_", "LIBRARY_"))}
    result = subprocess.run(
        ["docker", "compose", "--project-directory", str(HERE), "--env-file", str(env_file), *files,
         "config", "--format", "json"],
        capture_output=True, text=True, env=env, check=False,
    )
    if result.returncode:
        raise RuntimeError(f"{mode}: docker compose config failed:\n{result.stderr.strip()}")
    return json.loads(result.stdout)


def _env(service: dict) -> dict:
    env = service.get("environment") or {}
    return env if isinstance(env, dict) else dict(item.split("=", 1) for item in env)


def check(mode: str, config: dict) -> list[str]:
    errors: list[str] = []
    services = config.get("services", {})
    owners: dict[str, list[str]] = {}
    for name, service in services.items():
        for port in service.get("ports") or []:
            key = f"{port.get('host_ip') or '0.0.0.0'}:{port.get('published')}/{port.get('protocol', 'tcp')}"
            owners.setdefault(key, []).append(name)
    for key, names in owners.items():
        if len(names) > 1:
            errors.append(f"host port {key} is published by {', '.join(names)}")

    for name, service in services.items():
        published = {(str(p.get("published")), int(p.get("target"))) for p in service.get("ports") or []}
        if (PLACEHOLDERS["UI_PORT"], 80) in published and (PLACEHOLDERS["UI_HTTPS_PORT"], 443) not in published:
            errors.append(f"{name}: serves the web UI on UI_PORT but does not publish HTTPS on UI_HTTPS_PORT")

    appdata = PLACEHOLDERS["APPDATA_PATH"]
    writers = [name for name, service in services.items()
               if any(v.get("source") == appdata and v.get("target") == "/data" and not v.get("read_only")
                      for v in service.get("volumes") or [])
               and name != "space-recovery"]
    apis = [name for name in writers if _env(services[name]).get("AUDIOTHECA_API_TOKEN")]
    if len(apis) != 1:
        errors.append(f"expected one API writing the appdata folder, found {apis or 'none'}")
    for name in apis:
        service, env = services[name], _env(services[name])
        library = [v for v in service.get("volumes") or [] if v.get("target") == PLACEHOLDERS["LIBRARY_CONTAINER_PATH"]]
        if not library or library[0].get("source") != PLACEHOLDERS["LIBRARY_HOST_PATH"] or not library[0].get("read_only"):
            errors.append(f"{name}: library must be mounted read-only from LIBRARY_HOST_PATH")
        if env.get("AUDIOTHECA_LIBRARY_ROOTS") != PLACEHOLDERS["LIBRARY_CONTAINER_PATH"]:
            errors.append(f"{name}: AUDIOTHECA_LIBRARY_ROOTS must allowlist the library mount")
        if env.get("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP") != "1":
            errors.append(f"{name}: token bootstrap must stay disabled")
        for key in ("AUDIOTHECA_HOME", "AUDIOTHECA_API_TOKEN", "AUDIOTHECA_PROXY_SECRET", "PUID", "PGID"):
            if not env.get(key):
                errors.append(f"{name}: missing {key}")
        expected_search = {"direct": "http://searxng:8080", "vpn": "http://127.0.0.1:8080",
                           "single": "http://searxng:8080"}[mode]
        if env.get("SEARXNG_URL") != expected_search:
            errors.append(f"{name}: SEARXNG_URL is {env.get('SEARXNG_URL')!r}, expected {expected_search!r}")
        if mode == "vpn" and service.get("network_mode") != "service:gluetun":
            errors.append(f"{name}: VPN mode must route the API through gluetun")
        if mode != "vpn" and str(service.get("network_mode", "")).startswith("service:"):
            errors.append(f"{name}: only VPN mode shares another container's network")
    if mode == "vpn":
        ui = _env(services.get("ui", {}))
        if ui.get("AUDIOTHECA_API_UPSTREAM") != "gluetun:8787":
            errors.append("vpn: the UI must proxy to gluetun:8787")
        search = services.get("searxng", {})
        if search.get("network_mode") != "service:gluetun":
            errors.append("vpn: SearXNG must share the gluetun network")
    if mode == "single":
        if "ui" in services:
            errors.append("single: the separate UI must not start beside the all-in-one container")
    return errors


def main() -> int:
    if not shutil.which("docker"):
        print("docker is not installed", file=sys.stderr)
        return 2
    failures = 0
    with tempfile.TemporaryDirectory() as folder:
        env_file = Path(folder) / "placeholder.env"
        env_file.write_text("".join(f"{k}={v}\n" for k, v in PLACEHOLDERS.items()), encoding="utf-8")
        for mode in MODES:
            try:
                errors = check(mode, render(mode, env_file))
            except RuntimeError as exc:
                errors = [str(exc)]
            print(f"[{'OK' if not errors else 'FAIL'}] {mode}")
            for error in errors:
                print(f"  - {error}")
            failures += bool(errors)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
