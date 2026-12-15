"""Fail when a call does not match the signature of the function it calls.

Runs mypy over the Python sources and reports only its argument errors (wrong,
missing or unexpected arguments). The code base is not fully typed, so the other
mypy findings are ignored here.

Usage: python scripts/check_call_signatures.py
"""

from __future__ import annotations

import glob
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CODES = ("[call-arg]",)


def main() -> int:
    targets = ["api", "audiotheca", *sorted(glob.glob("*.py", root_dir=ROOT))]
    proc = subprocess.run(
        [sys.executable, "-m", "mypy", *targets, "--ignore-missing-imports", "--follow-imports=silent",
         "--no-error-summary", "--no-color-output"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode not in (0, 1):
        print(proc.stdout, proc.stderr, sep="\n", file=sys.stderr)
        return proc.returncode
    found = [line for line in proc.stdout.splitlines() if line.rstrip().endswith(CODES)]
    for line in found:
        print(line)
    if found:
        print(f"\n{len(found)} call(s) do not match the function they call.", file=sys.stderr)
        return 1
    print("Call signatures: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
