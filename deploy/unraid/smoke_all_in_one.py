"""Container smoke for the all-in-one image's process supervision.

    python deploy/unraid/smoke_all_in_one.py [--image audiotheca:smoke] [--build]

Runs disposable containers (temporary appdata and library folders, throwaway secrets)
and checks: valid startup serves UI and API health; an API that cannot start makes the
container exit non-zero; losing the API or nginx after startup stops the container with
a non-zero status (so the restart policy recovers it); `docker stop` exits cleanly; and
the restart policy brings a failed container back.
"""

from __future__ import annotations

import argparse
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(["docker", *args], capture_output=True, text=True)
    if check and result.returncode:
        raise RuntimeError(f"docker {' '.join(args)} failed: {result.stderr.strip()}")
    return result


ENTRYPOINT_OVERRIDE: list[str] = []


def kill_inside(name: str, pattern: str) -> None:
    """Kill processes whose command line contains ``pattern`` (the slim image has no pkill)."""
    script = (r'for p in /proc/[0-9]*; do tr "\000" " " < $p/cmdline 2>/dev/null | grep -q "' + pattern + '" '
              '&& [ "${p#/proc/}" != "$$" ] && kill "${p#/proc/}"; done; true')
    docker("exec", name, "sh", "-c", script, check=False)


def run(image: str, name: str, port: int, appdata: Path, library: Path, *extra: str) -> None:
    docker("rm", "-f", name, check=False)
    docker("run", "-d", "--name", name, "-p", f"127.0.0.1:{port}:80", *ENTRYPOINT_OVERRIDE,
           "-v", f"{appdata}:/data", "-v", f"{library}:/library:ro",
           "-e", f"AUDIOTHECA_API_TOKEN={secrets.token_hex(16)}",
           "-e", f"AUDIOTHECA_PROXY_SECRET={secrets.token_hex(16)}",
           "-e", "AUDIOTHECA_READY_TIMEOUT_S=60", *extra, image)


def state(name: str) -> tuple[str, int, int]:
    out = docker("inspect", "-f", "{{.State.Status}} {{.State.ExitCode}} {{.RestartCount}}", name).stdout.split()
    return out[0], int(out[1]), int(out[2])


def wait_for(predicate, timeout: float, what: str):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(1)
    print(f"  (timed out after {timeout:.0f}s waiting for {what})", flush=True)
    return None


def healthy(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=3) as response:
            ui = urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=3)
            return response.status == 200 and ui.status == 200
    except OSError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", default="audiotheca:smoke")
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--port", type=int, default=48210)
    parser.add_argument("--entrypoint-file", type=Path,
                        help="bind-mount this entrypoint instead of the image's (to compare versions)")
    args = parser.parse_args()
    if args.entrypoint_file:
        ENTRYPOINT_OVERRIDE.extend(["-v", f"{args.entrypoint_file.resolve()}:/entrypoint.sh:ro"])
    if args.build:
        subprocess.run(["docker", "build", "-f", str(ROOT / "deploy/unraid/Dockerfile"), "-t", args.image, str(ROOT)],
                       check=True)
    name, port = "audiotheca-smoke", args.port
    results: list[tuple[str, bool, str]] = []

    def record(label: str, ok: bool, detail: str = "") -> None:
        results.append((label, ok, detail))
        print(f"[{'OK' if ok else 'FAIL'}] {label}{(' - ' + detail) if detail else ''}", flush=True)

    with tempfile.TemporaryDirectory() as folder:
        appdata, library = Path(folder) / "appdata", Path(folder) / "library"
        appdata.mkdir()
        (library / "Pack").mkdir(parents=True)
        (library / "Pack" / "kick.wav").write_bytes(b"RIFF")
        try:
            # 1. Valid startup.
            run(args.image, name, port, appdata, library)
            ok = bool(wait_for(lambda: healthy(port) or state(name)[0] != "running", 120, "startup"))
            record("valid startup serves UI and API", healthy(port), str(state(name)))

            # 2. Losing the API after startup stops the container non-zero.
            kill_inside(name, "api.server")
            status = wait_for(lambda: state(name) if state(name)[0] == "exited" else None, 60, "exit after API loss")
            record("API loss stops the container with a failure status", bool(status) and status[1] != 0, str(status))

            # 3. Losing nginx after startup stops the container non-zero.
            run(args.image, name, port, appdata, library)
            wait_for(lambda: healthy(port), 120, "startup")
            kill_inside(name, "nginx: master")
            status = wait_for(lambda: state(name) if state(name)[0] == "exited" else None, 60, "exit after nginx loss")
            record("nginx loss stops the container with a failure status", bool(status) and status[1] != 0, str(status))

            # 4. Graceful stop exits cleanly.
            run(args.image, name, port, appdata, library)
            wait_for(lambda: healthy(port), 120, "startup")
            docker("stop", "-t", "20", name)
            status = state(name)
            record("docker stop exits cleanly", status[1] == 0, str(status))

            # 5. API that cannot start: the container fails instead of serving a dead UI.
            run(args.image, name, port, appdata, library, "-e", "AUDIOTHECA_API_PORT=not-a-port")
            status = wait_for(lambda: state(name) if state(name)[0] == "exited" else None, 120, "startup failure")
            record("API startup failure exits non-zero", bool(status) and status[1] != 0, str(status))
            logs = docker("logs", name, check=False)
            record("startup failure is explained in the log",
                   "exited during startup" in logs.stdout + logs.stderr)

            # 6. Restart policy recovers an unexpected API failure.
            run(args.image, name, port, appdata, library, "--restart", "unless-stopped")
            wait_for(lambda: healthy(port), 120, "startup")
            kill_inside(name, "api.server")
            wait_for(lambda: state(name)[2] >= 1, 90, "restart")
            wait_for(lambda: healthy(port), 120, "recovery")
            record("restart policy recovers after API loss", healthy(port), str(state(name)))
            # Appdata survived the restart (token file and reports folder are reused).
            record("appdata persisted", any(appdata.iterdir()))
        finally:
            docker("rm", "-f", name, check=False)
            # Files the container wrote as PUID may need removal from inside a container.
            docker("run", "--rm", "-v", f"{appdata}:/data", "--entrypoint", "sh", args.image, "-c",
                   "rm -rf /data/* /data/.[!.]*", check=False)
    failed = [label for label, ok, _ in results if not ok]
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
