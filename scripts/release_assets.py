"""Release gate for the desktop builds.

Every promised platform must produce its required assets from the candidate commit
before anything is published. Used by .github/workflows/release.yml:

  collect   copy one platform's required assets out of a tauri bundle folder, with a
            manifest of names, SHA-256 digests, version and source commit
  verify    check all platform manifests against the expected asset list and the
            candidate commit, re-hash every file, and write SHA256SUMS.txt
  portable  check the Windows portable ZIP holds the app and its sidecars
  notes     print the CHANGELOG section for a version (release body)
  expected  print the expected asset names as JSON
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

PORTABLE_REQUIRED = ("Audiotheca.exe", "api-server.exe", "audiotheca-engine.exe", "Run Audiotheca.bat",
                     "portable.json")


class ReleaseGateError(RuntimeError):
    """A required asset, platform or check is missing; do not publish."""


def expected_assets(version: str) -> dict[str, list[str]]:
    return {
        "windows-x64": [f"Audiotheca_{version}_x64_en-US.msi", f"Audiotheca_{version}_x64-setup.exe",
                        f"Audiotheca-Portable-{version}-win64.zip"],
        "macos-aarch64": [f"Audiotheca_{version}_aarch64.dmg"],
        "macos-x64": [f"Audiotheca_{version}_x64.dmg"],
        "linux-x64": [f"Audiotheca_{version}_amd64.AppImage", f"Audiotheca_{version}_amd64.deb",
                      f"Audiotheca-{version}-1.x86_64.rpm"],
    }


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def collect(platform: str, version: str, source: Path, out: Path, source_sha: str) -> Path:
    expected = expected_assets(version)
    if platform not in expected:
        raise ReleaseGateError(f"Unknown platform {platform}")
    found: dict[str, Path] = {}
    for name in expected[platform]:
        matches = [p for p in Path(source).rglob(name) if p.is_file()]
        if len(matches) != 1:
            state = "missing" if not matches else f"ambiguous ({len(matches)} copies)"
            raise ReleaseGateError(f"{platform}: required asset {name} is {state} under {source}")
        found[name] = matches[0]
    out.mkdir(parents=True, exist_ok=True)
    files = {}
    for name, path in found.items():
        if name.endswith(".zip") and "Portable" in name:
            validate_portable(path)
        shutil.copy2(path, out / name)
        files[name] = _sha256(out / name)
    manifest = out / f"manifest-{platform}.json"
    manifest.write_text(json.dumps({"platform": platform, "version": version, "source_sha": source_sha,
                                    "files": files}, indent=2), encoding="utf-8")
    return manifest


def verify(version: str, source_sha: str, artifacts: Path, publish: Path) -> list[Path]:
    expected = expected_assets(version)
    manifests = {}
    for path in Path(artifacts).rglob("manifest-*.json"):
        data = json.loads(path.read_text(encoding="utf-8"))
        manifests[data.get("platform")] = (path.parent, data)
    problems = []
    for platform, names in expected.items():
        if platform not in manifests:
            problems.append(f"{platform}: no build output (job failed or was skipped)")
            continue
        folder, data = manifests[platform]
        if data.get("version") != version:
            problems.append(f"{platform}: built version {data.get('version')}, expected {version}")
        if data.get("source_sha") != source_sha:
            problems.append(f"{platform}: built from source {data.get('source_sha')}, expected {source_sha}")
        if sorted(data.get("files", {})) != sorted(names):
            problems.append(f"{platform}: assets {sorted(data.get('files', {}))}, expected {sorted(names)}")
        for name, digest in data.get("files", {}).items():
            path = folder / name
            if not path.is_file():
                problems.append(f"{platform}: {name} is missing from the artifact")
            elif _sha256(path) != digest:
                problems.append(f"{platform}: {name} checksum does not match its build manifest")
    unknown = set(manifests) - set(expected)
    if unknown:
        problems.append(f"unexpected platforms: {sorted(unknown)}")
    if problems:
        raise ReleaseGateError("Release gate failed:\n  " + "\n  ".join(problems))
    publish.mkdir(parents=True, exist_ok=True)
    out = []
    lines = []
    for platform, names in expected.items():
        folder, data = manifests[platform]
        for name in names:
            shutil.copy2(folder / name, publish / name)
            out.append(publish / name)
            lines.append(f"{data['files'][name]}  {name}")
    sums = publish / "SHA256SUMS.txt"
    sums.write_text("\n".join(lines) + "\n", encoding="utf-8")
    out.append(sums)
    return out


def validate_portable(path: Path) -> None:
    try:
        with zipfile.ZipFile(path) as archive:
            if archive.testzip() is not None:
                raise ReleaseGateError(f"{path.name}: corrupt entry")
            names = {name.split("/", 1)[-1] for name in archive.namelist()
                     if name.startswith("Audiotheca-Portable/")}
    except zipfile.BadZipFile as exc:
        raise ReleaseGateError(f"{path.name}: not a valid ZIP") from exc
    missing = [name for name in PORTABLE_REQUIRED if name not in names]
    if missing:
        raise ReleaseGateError(f"{path.name}: missing {', '.join(missing)}")


def release_notes(version: str, changelog: Path) -> str:
    text = Path(changelog).read_text(encoding="utf-8")
    match = re.search(rf"^## v{re.escape(version)}\b.*?$(.*?)(?=^## |\Z)", text, re.M | re.S)
    if not match or not match.group(1).strip():
        raise ReleaseGateError(f"docs/CHANGELOG.md has no section for v{version}")
    return match.group(1).strip() + "\n\nVerify downloads with SHA256SUMS.txt.\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("collect")
    p.add_argument("--platform", required=True)
    p.add_argument("--version", required=True)
    p.add_argument("--source", type=Path, required=True, action="append")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--sha", required=True)
    p = sub.add_parser("verify")
    p.add_argument("--version", required=True)
    p.add_argument("--sha", required=True)
    p.add_argument("--artifacts", type=Path, required=True)
    p.add_argument("--publish", type=Path, required=True)
    p = sub.add_parser("portable")
    p.add_argument("zip", type=Path)
    p = sub.add_parser("notes")
    p.add_argument("--version", required=True)
    p.add_argument("--changelog", type=Path, default=Path("docs/CHANGELOG.md"))
    p = sub.add_parser("expected")
    p.add_argument("--version", required=True)
    args = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")  # release notes contain non-ASCII text
    try:
        if args.command == "collect":
            staging = args.out.parent / f".collect-{args.platform}"
            if len(args.source) > 1:
                # Several build folders (tauri bundle + portable ZIP): link them under one root.
                shutil.rmtree(staging, ignore_errors=True)
                staging.mkdir(parents=True)
                for index, folder in enumerate(args.source):
                    shutil.copytree(folder, staging / str(index))
                source = staging
            else:
                source = args.source[0]
            print(collect(args.platform, args.version, source, args.out, args.sha))
            shutil.rmtree(staging, ignore_errors=True)
        elif args.command == "verify":
            for path in verify(args.version, args.sha, args.artifacts, args.publish):
                print(path.name)
        elif args.command == "portable":
            validate_portable(args.zip)
            print(f"{args.zip.name}: OK")
        elif args.command == "notes":
            print(release_notes(args.version, args.changelog))
        else:
            print(json.dumps(expected_assets(args.version), indent=2))
    except ReleaseGateError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
