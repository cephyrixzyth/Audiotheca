"""Start a built API sidecar the way the desktop app does and wait for /api/health.

    python scripts/smoke_sidecar.py ui/src-tauri/binaries/api-server-<triple>[.exe] [--timeout 90]

Uses a throwaway AUDIOTHECA_HOME and a free loopback port, then stops the sidecar.
Exits non-zero if it does not answer, or exits early.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sidecar", type=Path)
    parser.add_argument("--timeout", type=float, default=90)
    parser.add_argument("--version")
    args = parser.parse_args(argv)
    if not args.sidecar.is_file():
        print(f"::error::sidecar not found: {args.sidecar}", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory(prefix="audiotheca-sidecar-") as folder:
        home = Path(folder)
        library = home / "library"
        library.mkdir()
        port = free_port()
        env = {
            **os.environ,
            "AUDIOTHECA_HOME": str(home),
            "AUDIOTHECA_LIBRARY_ROOT": str(library),
            "AUDIOTHECA_LIBRARY_ROOTS": str(library),
            "AUDIOTHECA_NO_RELOAD": "1",
            "AUDIOTHECA_API_PORT": str(port),
            "AUDIOTHECA_API_HOST": "127.0.0.1",
            "PYTHONUNBUFFERED": "1",
        }
        url = f"http://127.0.0.1:{port}/api/health"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        startup_log = home / "stdout.log"
        problem = "No response received."
        with startup_log.open("wb") as log:
            proc = subprocess.Popen(
                [str(args.sidecar.resolve())], cwd=home, env=env, stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                deadline = time.monotonic() + args.timeout
                while time.monotonic() < deadline:
                    if proc.poll() is not None:
                        problem = f"Sidecar exited with {proc.returncode}."
                        break
                    try:
                        with opener.open(url, timeout=3) as response:
                            health = json.load(response)
                        if health.get("status") not in {"ok", "degraded"}:
                            problem = f"Unexpected health status: {health.get('status')}"
                            break
                        if args.version and (health.get("api_version") != args.version or health.get("ui_version") != args.version):
                            problem = f"Expected API and UI version {args.version}; got {health.get('api_version')} and {health.get('ui_version')}."
                            break
                        print(f"sidecar healthy on port {port}: {json.dumps(health)}")
                        return 0
                    except (OSError, ValueError) as exc:
                        problem = str(exc)
                    time.sleep(1)
            finally:
                stop_tree(proc)
        with startup_log.open("rb") as log:
            log.seek(max(0, startup_log.stat().st_size - 6000))
            output = log.read().decode(errors="replace")
        print(f"::error::sidecar health check failed for {url}: {problem}\n{output}", file=sys.stderr)
        return 1


def stop_tree(proc: subprocess.Popen) -> None:
    """Stop the sidecar and its children (PyInstaller one-file builds run a child process)."""
    try:
        import psutil

        children = psutil.Process(proc.pid).children(recursive=True)
    except Exception:  # noqa: BLE001 - psutil missing or process gone
        children = []
    proc.terminate()
    for child in children:
        try:
            child.terminate()
        except Exception:  # noqa: BLE001
            pass
    try:
        proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        proc.kill()
    for child in children:
        try:
            child.wait(timeout=10)
        except Exception:  # noqa: BLE001
            try:
                child.kill()
            except Exception:  # noqa: BLE001
                pass


if __name__ == "__main__":
    raise SystemExit(main())
