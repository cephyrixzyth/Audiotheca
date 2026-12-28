"""Test the real restore entrypoints against disposable Docker volumes, with no host ports or bind mounts.

python deploy/unraid/smoke_backup_restore.py --all-in-one audiotheca:smoke --api audiotheca-api:smoke
"""

from __future__ import annotations

import argparse
import secrets
import subprocess
import time

# Each helper runs with the same permissions and storage layout as the app.
PREPARE = """
import sqlite3
from pathlib import Path
from audiotheca import backups

root = backups.report_dir()
root.mkdir()
marker = root / "restore-marker"
marker.write_text("snapshot")
db = sqlite3.connect(root / "fixture.sqlite3")
db.execute("create table fixture as select 42 as answer")
db.commit()
db.close()
archive = backups.backup_path(backups.create_backup()["name"])
assert backups.verify_backup(archive)["sqlite_checked"] == 1
marker.write_text("current")
backups.queue_restore(archive)
"""

CHECK_HEALTH = """
import json, sqlite3, sys, urllib.request
from pathlib import Path

try:
    with urllib.request.urlopen("http://127.0.0.1:8787/api/health", timeout=2) as response:
        assert response.status == 200
except OSError:
    sys.exit(2)
# Fail immediately if even the first successful health response has the wrong tree.
root = Path("/data")
assert (root / "dedupe_reports/restore-marker").read_text() == "snapshot"
assert not (root / "restore-pending.json").exists()
result = json.loads((root / "restore-result.json").read_text())
assert result["outcome"] == "ok" and result["sqlite_checked"] == 1
assert (Path(result["moved_aside"]["/data/dedupe_reports"]) / "restore-marker").read_text() == "current"
db = sqlite3.connect("file:/data/dedupe_reports/fixture.sqlite3?mode=ro", uri=True)
assert db.execute("select answer from fixture").fetchone() == (42,)
db.close()
"""

DAMAGE = """
from pathlib import Path
from audiotheca import backups
archive = backups.backup_folder() / backups.list_backups()[0]["name"]
backups.queue_restore(archive)
archive.write_bytes(b"interrupted copy")
"""

CHECK_FAILED = """
import json
from pathlib import Path
root = Path("/data")
assert (root / "restore-pending.json").is_file()
assert json.loads((root / "restore-result.json").read_text())["outcome"] == "error"
assert (root / "dedupe_reports/restore-marker").read_text() == "snapshot"
assert len(list(root.glob("dedupe_reports.before-restore-*"))) == 1
"""


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(["docker", *args], text=True, capture_output=True, timeout=60)
    if check and result.returncode:
        raise RuntimeError(f"docker {args[0]} failed: {result.stderr or result.stdout}")
    return result


def smoke(image: str, timeout: int) -> None:
    print(f"Checking backup and startup recovery for {image}", flush=True)
    volume = docker("volume", "create").stdout.strip()
    opts = ["--pull=never", "--network", "none", "-v", f"{volume}:/data",
            "-e", f"AUDIOTHECA_PROXY_SECRET={secrets.token_hex(24)}",
            "-e", f"AUDIOTHECA_API_TOKEN={secrets.token_hex(24)}", "-e", "AUDIOTHECA_SCHEDULER=0"]

    def helper(script: str) -> None:
        docker("run", "--rm", *opts, "--entrypoint", "/usr/local/bin/run-as-user", image, "python", "-c", script)

    try:
        for damaged in (False, True):
            helper(DAMAGE if damaged else PREPARE)
            container = docker("run", "-d", *opts, image).stdout.strip()
            try:
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    status = docker("inspect", "-f", "{{.State.Status}} {{.State.ExitCode}}", container).stdout.split()
                    if status[0] == "exited":
                        if not damaged or status[1] == "0":
                            raise RuntimeError(f"Unexpected container exit {status[1]}")
                        helper(CHECK_FAILED)
                        break
                    if not damaged:
                        check = docker("exec", container, "python", "-c", CHECK_HEALTH, check=False)
                        if check.returncode == 0:
                            docker("stop", "-t", "20", container)
                            break
                        if check.returncode != 2:
                            raise RuntimeError(check.stderr or check.stdout)
                    time.sleep(0.5)
                else:
                    raise RuntimeError("Timed out waiting for expected startup or rejection")
            except Exception:
                logs = docker("logs", "--tail", "25", container, check=False)
                print(logs.stdout, logs.stderr, flush=True)
                raise
            finally:
                docker("rm", "-f", container)
    finally:
        docker("volume", "rm", volume)
    print(f"[OK] {image} restored before health and rejected a damaged queue", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all-in-one", help="Local all-in-one image tag")
    parser.add_argument("--api", help="Local split API image tag")
    parser.add_argument("--timeout", type=int, default=120, help="Seconds per container startup")
    args = parser.parse_args()
    if not args.api and not args.all_in_one:
        parser.error("Supply --api, --all-in-one, or both")
    for image in (args.api, args.all_in_one):
        if image:
            smoke(image, args.timeout)


if __name__ == "__main__":
    main()
