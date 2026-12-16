"""Generate desktop, mobile, container and browser icons from Audiotheca's master artwork."""
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "ui"

def main():
    icons = UI / "src-tauri/icons"
    cli = UI / "node_modules/@tauri-apps/cli/tauri.js"
    if not cli.is_file():
        raise SystemExit("Run npm ci in ui to install the Tauri icon generator.")
    subprocess.run(["node", str(cli), "icon", str(UI / "brand/audiotheca.png"), "--output", str(icons)], cwd=UI, check=True)
    for name, target in (
        ("128x128@2x.png", ROOT / "deploy/unraid/icon.png"),
        ("128x128@2x.png", UI / "public/logo.png"),
    ):
        shutil.copyfile(icons / name, target)
    # Browser favicons use a simplified master (fewer ticks, thicker needle) that stays legible at 16-32 px.
    small = UI / "brand/audiotheca-favicon.png"
    with tempfile.TemporaryDirectory() as tmp:
        if small.is_file():
            subprocess.run(["node", str(cli), "icon", str(small), "--output", tmp], cwd=UI, check=True)
            source = Path(tmp)
        else:
            source = icons
        for name, target in (
            ("32x32.png", UI / "public/favicon.png"),
            ("32x32.png", ROOT / "project_hub/site/favicon.png"),
            ("icon.ico", UI / "public/favicon.ico"),
        ):
            shutil.copyfile(source / name, target)

if __name__ == "__main__":
    main()
