# Audiotheca — Install Guide

Engine version: **11.0.0** · Web UI **1.13.0**

For overview and first-run walkthrough, see the [main README](../README.md).

For a step-by-step **first run on another machine**, see **[Testing Guide](TESTING.md)**.

---

## Pre-built installers

End users do **not** need Python, Node, or Rust when using release installers — the Tauri app bundles API + engine sidecars.

**Local builds.** Build the platform you need from the source checkout, or use a package whose version and platform you have independently verified. The local Audiotheca studio build was qualified on Apple Silicon. Windows, Linux, Intel macOS and Docker qualification are tracked separately.

**No GitHub Actions quota?** Build locally:

| Platform | Command |
| --- | --- |
| Windows | `.\scripts\package-local-release.ps1 -Tag v1.13.0` |
| Linux (Docker on Windows) | `.\scripts\build-linux-docker.ps1` |
| macOS (M4 / Intel Mac) | `./scripts/build-release-mac.sh --both` |
| Stage all | `.\scripts\stage-local-release.ps1 -Tag v1.13.0 -Merge` |

Artifacts land in `dist/releases/<tag>/` (see `dist/releases/README.md`).

| Platform | Build script (maintainers) | Output folder | Artifacts |
| --- | --- | --- | --- |
| **Windows** | `.\scripts\build-installers.ps1` or `.\scripts\package-local-release.ps1` | `dist/installers/windows/` and `dist/releases/<tag>/` | `.msi`, NSIS `-setup.exe` |
| **Windows portable** | `.\scripts\build-portable.ps1` | `dist/installers/windows/` | `Audiotheca-Portable-<version>-win64.zip` |
| **macOS** | `./scripts/build-installers.sh` | `dist/installers/mac/` | `.dmg` |
| **Linux** | `./scripts/build-installers.sh` | `dist/installers/linux/` | `.AppImage`, `.deb`, `.rpm` |

Each GitHub release is published only after every platform above builds from the tagged commit: Windows `.msi`, NSIS `-setup.exe` and portable ZIP; macOS Apple Silicon and Intel `.dmg`; Linux `.AppImage`, `.deb` and `.rpm`. The release also carries `SHA256SUMS.txt`; check a download with `Get-FileHash <file> -Algorithm SHA256` (Windows) or `shasum -a 256 <file>` (macOS/Linux). Maintainers can run the **Release** workflow manually to build and verify a candidate without publishing it.

### Windows installer

1. Download or build `Audiotheca_1.0.12_x64_en-US.msi` or `Audiotheca_1.0.12_x64-setup.exe` from [GitHub Releases](https://github.com/cephyrixzyth/Audiotheca/releases/latest).
2. **Close Audiotheca completely** before upgrading (including any background API sidecar).
3. Run the installer as Administrator — WebView2 bootstrapper is included when needed.
4. Launch **Audiotheca** from the Start menu; use the first-run wizard to set your library root.

### Upgrading on Windows (fix “error opening file for writing”)

The desktop app spawns **api-server** and **audiotheca-engine** sidecars. If they stay running, the NSIS/MSI installer cannot overwrite files under `Program Files`.

1. Quit **Audiotheca** from the taskbar (not only the window — exit the app).
2. Open Task Manager → end any **`Audiotheca`**, **`api-server`**, or **`audiotheca-engine`** processes.
3. Or run: `powershell -ExecutionPolicy Bypass -File scripts\kill-audiotheca.ps1`
4. Re-run the installer **as Administrator**.

Installers built from 1.0.5+ include NSIS hooks that terminate these processes automatically before copying files.

### Windows portable zip

Releases after v1.1.0 include `Audiotheca-Portable-<version>-win64.zip` beside the MSI and NSIS installers. The v1.1.0 release has no portable ZIP; build that one from source after setting up the Windows desktop build prerequisites.

1. Download the ZIP from the release, or in PowerShell run `.\scripts\build-portable.ps1` from the repository root (output: `dist/installers/windows/Audiotheca-Portable-<version>-win64.zip`).
2. Extract the ZIP to a writable folder.
3. Double-click **`Run Audiotheca.bat`**. Reports and cache are saved in `data/` beside the executable.


### macOS (Apple Silicon M1–M4 and Intel)

The v1.1.0 release includes an Apple Silicon DMG. Its Intel build failed, and the build fix is on `main`.

1. Choose a DMG for your Mac from [GitHub Releases](https://github.com/cephyrixzyth/Audiotheca/releases):
   - **Apple Silicon:** `*_aarch64.dmg` or `*_arm64.dmg`
   - **Intel Mac:** `*_x64.dmg` or `*_x86_64.dmg` when available
2. Open the DMG and drag **Audiotheca** into **Applications**.
3. **First launch:** right-click **Audiotheca** in Applications → **Open** → confirm **Open** (unsigned download from GitHub).
4. If **nothing happens** when double-clicking (no window, no dialog):
   ```bash
   cd /path/to/audiotheca   # optional: repo checkout
   ./scripts/macos_fixup_app.sh /Applications/Audiotheca.app
   ```
   Or manually:
   ```bash
   xattr -dr com.apple.quarantine /Applications/Audiotheca.app
   codesign --force --deep --sign - /Applications/Audiotheca.app
   ```
   Then right-click → **Open** again.
5. **Diagnostics:** startup log at  
   `~/Library/Application Support/com.audiotheca.desktop/audiotheca-desktop.log`  
   Crash reports: **Console.app** → search `Audiotheca`.

App data (reports, cache) is stored under `~/Library/Application Support/com.audiotheca.desktop/` — not inside the read-only `.app` bundle.

### Linux

- **Linux AppImage:** `chmod +x Audiotheca_*.AppImage && ./Audiotheca_*.AppImage`
- **Linux deb:** `sudo dpkg -i audiotheca_*.deb`

For portable-style data on macOS/Linux, set `AUDIOTHECA_HOME` to a writable folder before launch.

---

## Requirements (manual / CLI path)

| Requirement | Notes |
| --- | --- |
| **Python** | 3.11+ (3.13 recommended) |
| **OS** | Windows (primary); Linux possible for engine/API with path adjustments |
| **Storage** | Local disk or SMB/CIFS mapped drive |
| **7-Zip** | **Required for archive peek** (`.rar`, `.7z`, `.iso`) — [7-zip.org](https://www.7-zip.org/) |
| **Node.js 24+** | Browser UI only — [nodejs.org](https://nodejs.org/) (Active LTS) |
| **Rust** | Tauri desktop builds only — [rustup.rs](https://rustup.rs/) |
| **Write access** | Live runs only (`DRY_RUN = False` or `--live`) |

### Python packages

```powershell
pip install -r requirements.txt
```

| Package | Purpose |
| --- | --- |
| `pefile` | PE `CompanyName` vendor ID + capability hints |
| `rapidfuzz` | Fuzzy duplicate name matching |
| `mutagen` | WAV/FLAC/AIFF/MP3 tag I/O (Phase M3) |
| `numpy` / `pyloudnorm` | ITU-R BS.1770 integrated loudness (RMS proxy if missing) |
| `tqdm` | Scan progress bar with ETA |
| `psutil` | CPU/RAM metrics in Dashboard (optional) |
| `fastapi` / `uvicorn` | Local API for web UI |
| `pytest` / `httpx` | Unit tests |
| `pyinstaller` | Sidecar builds (maintainers) |

---

## Installation

```powershell
cd "C:\path\to\audiotheca"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Verify:

```powershell
python -c "import pefile; import rapidfuzz; import tqdm; import mutagen; import pyloudnorm; print('OK')"
where.exe 7z
python -c "from archive_peek import find_7z; print(find_7z())"
python -m pytest tests/ -q
```

Optional — Node.js for UI:

```powershell
node --version
cd ui && npm install
```

---

## Configuration

**Do not use the author's default path.** Set your library root before scanning:

```powershell
$env:AUDIOTHECA_LIBRARY_ROOT = "D:\YourLibrary\_software\_audio"
$env:AUDIOTHECA_LIBRARY_ROOTS = $env:AUDIOTHECA_LIBRARY_ROOT
```

Or copy [.env.example](../.env.example) → `.env` and edit paths.

Full reference: **[Configuration](CONFIGURATION.md)**

### Engine (code or CLI)

```powershell
python main.py --dry-run --root "D:\YourLibrary\_software\_audio"
python main.py --live --root "D:\YourLibrary\_software\_audio"
```

Key settings in `audiotheca/config.py`:

| Setting | Default | Notes |
| --- | --- | --- |
| `DRY_RUN` | `True` | Safe default |
| `MAX_WORKERS` | `8` | Use 4–8 on SMB |
| `MAX_WALK_DEPTH` / `PROBE_DEPTH` | `8` | Lower if hangs |
| `ENABLE_ARCHIVE_PEEK` | `True` | Needs 7-Zip |
| `SCENE_AUTO_RENAME` | `False` | Stage 2 |
| `ACTION_MODE` | `section` | Live approval granularity |

### Staged live rollout

| Stage | Settings | Action |
| --- | --- | --- |
| **1** | `DRY_RUN=False`, `ACTION_MODE=section`, `SCENE_AUTO_RENAME=False` | Restructure + investigation routing |
| **2** | `SCENE_AUTO_RENAME=True`, `ACTION_MODE=item` | Scene-hash renames |
| **3** | — | `move_redundant_archives_{stamp}.ps1` |
| **4** | — | Duplicate staging via UI |

Bump `CACHE_SCHEMA` only when scan tree output format changes.

---

## Running

### Engine

```powershell
$env:PYTHONUNBUFFERED = "1"
$env:AUDIOTHECA_LIBRARY_ROOT = "D:\YourLibrary\_software\_audio"
python main.py --dry-run
```

Reports: `dedupe_reports/` (or `$AUDIOTHECA_HOME/dedupe_reports/`).

### Web UI

```powershell
$env:AUDIOTHECA_LIBRARY_ROOT = "D:\YourLibrary\_software\_audio"
.\start-ui.ps1          # API + browser
.\start-api.ps1         # API only
```

Manual:

```powershell
python -m api.server
# separate terminal:
cd ui && npm run dev
```

UI: http://localhost:5173 · API health: http://127.0.0.1:8787/api/health

**In-app dependency install:** open the **Environment** tab → **Install missing dependencies** (pip packages; bundled 7-Zip on Windows). Live install requires confirmation (`confirm_live: true`). Manual fallback: `pip install -r requirements.txt` and install 7-Zip from [7-zip.org](https://www.7-zip.org/).

Non-default API port:

```powershell
$env:AUDIOTHECA_API_PORT = "8790"
$env:VITE_API_PORT = "8790"
```

### Utilities

```powershell
python peek_archives.py
python gen_archive_delete_candidates.py dedupe_reports\Archive_Peek_*.csv
python space_recovery.py --root "D:\YourLibrary\_software\_audio" --no-links
python scripts/library_probe.py
```

---

## Reviewing file moves

Restructure and Scene Renames approvals cover the current file contents, including all
children of a folder, and the displayed destination. Review and approve again after an
edit, a destination change, or an upgrade from approvals without file identities.
Undoing a scene rename returns the plan row for review. An undone import stays pending
until you choose an action. Import processes at most 500 decisions per page.

For duplicate staging, `execute --plan FILE --dry-run` previews a candidate in memory.
`--plan FILE --live` uses it for that execution only. To replace the saved plan after
validation, run `python -m audiotheca execute --stamp RUN_ID --root LIBRARY --import-plan FILE`.
The import command leaves library files in place.

## Optional: Rust native sidecars

Rolling-hash and parallel-walk accelerators live under `sidecars/`. Binaries are **not** committed — build locally when needed:

```powershell
python scripts/build_native_sidecars.py --release
```

Output: `sidecars/bin/audiotheca-rolling-hash.exe` and `audiotheca-parallel-walk.exe` (no extension on Linux/macOS).

The engine auto-discovers these paths, or set:

- `AUDIOTHECA_ROLLING_HASH_PATH`
- `AUDIOTHECA_PARALLEL_WALK_PATH`

The rolling hash helper supports MD5. SHA-256 requests use Python. For directory walks,
the root has depth 0 and files directly inside it have depth 1. A depth limit of 0
returns no files. Tool responses include `backend` and, when Python takes over,
`fallback_reason`. Environment → Health & repairs shows the latest fallback in the API process.

Requires [Rust](https://rustup.rs/) (`cargo` on PATH). Tauri desktop builds use a separate PyInstaller sidecar pipeline (`scripts/build_sidecars.py`).

---

## Optional: DAW sidecar plugin (JUCE)

**Audiotheca Sidecar** is a VST3/AU effect you put on any DAW track. It passes the track's audio through untouched and adds a library browser:

- **Search** the Audiotheca library by name or path (the same search as the Library explorer).
- **Preview** a hit through the track's output with a double-click or Enter, and stop it with **Stop preview**.
- **Drag** one or more hits onto the DAW's timeline. Files are offered as copies, never moved.
- **Closest to song tempo first** sorts hits by the tempo in their names (`120bpm`, `128 BPM`, `drums-95`), counting half and double time as matches for the host's tempo.

**Connecting.** With Audiotheca on the same computer, press **Connect** and the plugin fetches the API token itself. For a NAS or Docker server, set **Server** (for example `http://nas:8787`) and paste the API token. The token stays in memory and is never saved in the DAW project. If the server sees the library at another path (Docker's `/library`), set **Library path** to that prefix and **is on this computer at** to where the share is mounted, for example `Z:\Library` or `/Volumes/Library`.

**Building.** You need CMake 3.22+, a C++17 compiler and JUCE 7 (set `JUCE_PATH`, or CMake fetches it).

1. Export the blueprint from **Environment → DAW sidecar plugin** (or `POST /api/tools/daw-side/blueprint`), or use the repo template in `plugins/daw_side/template`.
2. Build with the generated `build.ps1` / `build.sh`, or from the repo:
   - Windows: `.\scripts\build_daw_sidecar.ps1`
   - Linux/macOS: `./scripts/build_daw_sidecar.sh`
3. Copy the VST3 from `build/AudiothecaSidecar_artefacts/Release/VST3/` (or the AU on macOS) into your plugin folder and rescan.

Helper tests: configure with `-DSIDECAR_TESTS=ON`, build `AudiothecaSidecarTests` and run it. Set `SIDECAR_API=http://127.0.0.1:8787` to include a live search against a running server. After changing the template, run `python scripts/embed_daw_sidecar_template.py` so packaged installs export the same sources.

## Optional: plugin host for Studio (JUCE)

The desktop installers include `audiotheca-plugin-host`, which runs VST3, CLAP, LV2 and (on macOS) Audio Unit plugins for Studio. The app looks for it beside its executable, in its resources (`plugin-host/`), or at the path in `AUDIOTHECA_PLUGIN_HOST`. Without it, Studio works as before and the Plugins panel says the host is not installed.

**Building.** You need CMake 3.22+ and a C++17 compiler. JUCE 7 and the CLAP headers are fetched by CMake (or set `JUCE_PATH` and `CLAP_PATH_SOURCE` to local checkouts). On Linux, install the ALSA, X11, freetype and fontconfig development packages first.

```bash
cmake -S plugins/plugin_host -B build/plugin-host -DCMAKE_BUILD_TYPE=Release
cmake --build build/plugin-host --config Release --target AudiothecaPluginHost
```

Put the binary from `build/plugin-host/AudiothecaPluginHost_artefacts/Release/` beside the Audiotheca executable (on macOS, `audiotheca-plugin-host.app` into `Audiotheca.app/Contents/Resources/plugin-host/`), or point `AUDIOTHECA_PLUGIN_HOST` at it.

Tests: configure with `-DPLUGIN_HOST_TESTS=ON` to also build a gain plugin and a synth in VST3, LV2 and CLAP, plus a set of CLAP plugins with mono, sidechain and multi-output ports, then run `AUDIOTHECA_PLUGIN_HOST_BUILD=build/plugin-host python -m pytest tests/test_plugin_host.py` (on a Linux server without a display, install `xvfb`; the tests use `xvfb-run`). The host keeps its plugin list and scan state in the app's data folder under `plugin-host/cache/` and writes plugin messages to `plugin-host/host.log`.

---

## Performance (network shares)

| Setting | Recommendation |
| --- | --- |
| `MAX_WORKERS` | 4–8 |
| `MAX_WALK_DEPTH` | 5–8 if scans hang |
| `PYTHONUNBUFFERED` | Always `1` |
| Cache | Keep `scan_cache.json` between runs; delete after `CACHE_SCHEMA` bump |

---

## Backups of Audiotheca's data

Audiotheca backs up its own data (accounts, settings, schedules, library marks, decisions, Studio projects, job history and scan reports) every night at 03:30 by default. An admin changes the schedule, folder and how many to keep under **System → Automation → Backups**, where backups can also be made, verified, downloaded and deleted. Times follow the server clock. Backups skip library roots but can contain embedded project audio and UCS undo copies of original WAV files. Before restoring a trusted archive, rehearse with `python -m audiotheca.backups verify <backup.zip>`. The default folder is `backups` next to the data folder; `AUDIOTHECA_BACKUP_DIR` changes it. To restore, stop Audiotheca and run `python -m audiotheca.backups restore <backup.zip>` (Docker: see [deploy/unraid/README.md](../deploy/unraid/README.md#backups)).

## Live-run approval

| `ACTION_MODE` | Behavior |
| --- | --- |
| `ask` | Prompt at start |
| `section` | Approve each category bin |
| `item` | Confirm every action |
| `auto` | No prompts (use with care) |

---

## First live run checklist

1. Successful dry run with 10.0.0 header
2. Review `Scene_Rename_Plan_*.csv` and `Archive_Peek_*.csv`
3. Check `Multipart_Archive_Diagnostic_*.csv` for `MISSING_PART01`
4. **Backup library**
5. Stage 1: `ACTION_MODE = "section"`
6. `python main.py --live` or UI execute with confirmation

See [Quick User Guide](USER_GUIDE.md) and [Testing Guide](TESTING.md).
