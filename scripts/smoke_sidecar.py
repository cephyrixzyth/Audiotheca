"""Start a built API sidecar the way the desktop app does and wait for /api/health.

    python scripts/smoke_sidecar.py ui/src-tauri/binaries/api-server-<triple>[.exe] [--timeout 90]

Uses a throwaway AUDIOTHECA_HOME and a free loopback port, then stops the sidecar.
Exits non-zero if it does not answer, or exits early.
"""

from __future__ import annotations

import argparse
import os
import shutil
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
    args = parser.parse_args(argv)
    if not args.sidecar.is_file():
        print(f"::error::sidecar not found: {args.sidecar}", file=sys.stderr)
        return 1
    home = Path(tempfile.mkdtemp(prefix="audiotheca-sidecar-"))
    port = free_port()
    env = {**os.environ, "AUDIOTHECA_HOME": str(home), "AUDIOTHECA_NO_RELOAD": "1",
           "AUDIOTHECA_API_PORT": str(port), "AUDIOTHECA_API_HOST": "127.0.0.1"}
    proc = subprocess.Popen([str(args.sidecar)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    url = f"http://127.0.0.1:{port}/api/health"
    try:
        deadline = time.time() + args.timeout
        while time.time() < deadline:
            if proc.poll() is not None:
                output = proc.stdout.read().decode(errors="replace")[-3000:] if proc.stdout else ""
                print(f"::error::sidecar exited with {proc.returncode} before answering\n{output}", file=sys.stderr)
                return 1
            try:
                with urllib.request.urlopen(url, timeout=3) as response:
                    if response.status == 200:
                        print(f"sidecar healthy on port {port}: {response.read(200).decode(errors='replace')}")
                        return 0
            except OSError:
                pass
            time.sleep(1)
        print(f"::error::sidecar did not answer {url} within {args.timeout:.0f}s", file=sys.stderr)
        return 1
    finally:
        stop_tree(proc)
        shutil.rmtree(home, ignore_errors=True)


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
