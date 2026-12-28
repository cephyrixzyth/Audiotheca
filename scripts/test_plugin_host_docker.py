"""Build and test the Linux plugin host from a source checkout with Docker.

Run python scripts/test_plugin_host_docker.py [--jobs 4]. Only build steps need
network access. No user plugin folders, display, appdata or library are mounted.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, default=4, help="Parallel compiler processes")
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs must be positive")

    # Pytest's conftest imports the API, which imports the engine and routers.
    sources = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "api/*.py", "audiotheca/*.py", "plugins/plugin_host/CMakeLists.txt",
         "plugins/plugin_host/Source/*.cpp", "plugins/plugin_host/Source/*.h", "plugins/plugin_host/Tests/*.cpp",
         "requirements.txt", "tests/conftest.py", "tests/test_plugin_host.py"],
        cwd=ROOT, text=True, encoding="utf-8",
    )
    with TemporaryDirectory(prefix="audiotheca-host-tests-") as folder:
        context = Path(folder) / "context"
        for path in sources.rstrip("\0").split("\0"):
            source = ROOT / path
            if source.is_symlink() or not source.resolve().is_relative_to(ROOT):
                raise ValueError(f"Test source must be local: {path}")
            (context / path).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(source, context / path)
        shutil.copyfile(ROOT / "scripts/docker/Dockerfile.plugin-host", context / "Dockerfile")
        image = Path(folder) / "image.id"
        subprocess.run(["docker", "build", "--iidfile", str(image), "--build-arg", f"JOBS={args.jobs}", str(context)],
                       check=True)
        return subprocess.call(["docker", "run", "--rm", "--network", "none", "--pull=never",
                                "-e", "AUDIOTHECA_API_TOKEN=test-token-for-pytest-only", image.read_text().strip()])


if __name__ == "__main__":
    raise SystemExit(main())
