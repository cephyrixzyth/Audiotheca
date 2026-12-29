# Audiotheca

**Audio library dedupe & routing engine** — scan, classify, peek inside archives, deduplicate, and reorganize large VST, sample, and installer libraries on local disks or network shares. Includes **Studio**, a multitrack DAW with DJ decks and walkable 3D rooms.

**Website:** [chrisjrovira.com/Audiotheca](https://chrisjrovira.com/Audiotheca/) · **Releases:** [latest](https://github.com/cephyrixzyth/Audiotheca/releases/latest) · **Unraid:** search *Audiotheca* in Community Apps

| | |
|---|---|
| **Engine** | 11.0.0 |
| **Web UI / API** | 1.13.0 |
| **Platforms** | Windows, macOS and Linux desktop (Tauri), Docker / Unraid (HTTPS web UI), CLI |

---

## Table of contents

- [What Audiotheca does](#what-audiotheca-does)
- [Capabilities overview](#capabilities-overview)
- [Who should read what](#who-should-read-what)
- [Quick start (Windows)](#quick-start-windows)
- [First scan walkthrough](#first-scan-walkthrough)
- [Web UI tour](#web-ui-tour)
- [Screenshots](#screenshots)
- [Video walkthroughs](#video-walkthroughs)
- [Documentation index](#documentation-index)
- [Local project hub](#local-project-hub)
- [Project layout](#project-layout)
- [Other commands](#other-commands)
- [Staged live rollout](#staged-live-rollout)
- [Safety defaults](#safety-defaults)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## What Audiotheca does

Audiotheca is built for **large, messy audio-software libraries** — often on slow SMB network shares — where manual cleanup does not scale.

In plain language, it:

1. **Walks your library** under configurable category bins (`a/`, `b/`, `=`, and similar).
2. **Identifies vendors and products** using filenames, PE headers, NFO/readme text, archive listings, and (when needed) **AI-assisted lookup** for stubborn unknowns.
3. **Lists archive contents without extracting** — scene-hash folders, sibling archive+extracted pairs, multipart sets.
4. **Finds duplicate products** with strict matching (not naive name-only dedupe).
5. **Plans vendor-folder routing** and flags items that need human review.
6. **Produces detailed CSV/JSON reports** before anything moves — dry-run is the default everywhere.

When you are ready, live runs support **per-section or per-item approval** with ETA progress in the terminal and a **browser dashboard** for triage, keeper selection, restructure preview, malware heuristics, disk recovery, and more.

> **Nothing is permanently deleted.** Suspected duplicates go to `_delete-canidates` for you to review. With dry-run enabled, **no files move at all**.

---

## Capabilities overview

The Web UI ships the full **91-code architecture spec catalog** (waves A–R), the review-hardening from 1.0.12 (domain **API routers**, short-lived **access tickets** for WebSocket/media URLs, **logical path keys** across feedback stores, stamp-scoped scene/archive overrides, dedupe **VERSION_COEXIST** grouping), since 1.1 the **Studio** DAW with DJ mode and 3D rooms, since 1.4 VST3/CLAP/LV2/AU plugin hosting in the desktop app, a DAW sidecar VST3/AU and acoustic near-duplicate matching, since 1.4.1 an HTTPS web UI in the Docker images, since 1.5 optional user accounts for the web UI, since 1.6 Library marks and smart playlists, stem separation, DJ layouts with up to eight decks, gear skins and the Eidolarium and Noctiflux bridges, and since 1.7 automatic Noctiflux sends and a hardened sign-in. See [Spec catalog](docs/SPEC_CATALOG.md), [Studio](docs/STUDIO.md) and [Changelog](docs/CHANGELOG.md).

| Area | What you get in the UI |
|------|-------------------------|
| **Scan & identify** | Processing flow presets, skippable phases, live WebSocket progress, **AI lookup** confirm/reject queue |
| **Review** | Investigation inbox, duplicates, restructure, archives, scene renames, scan audit, skipped-files hub |
| **Library** | In-app explorer with **Pop out**, dual-pane compare, **audio preview** (waveform, LUFS/BPM/key badges), **DropZone** drag-drop routing |
| **Investigation lookup** | WEB-SPDR / TAG-GEN / NFO-PARSE panel with STRIP-DATA anonymization gate and CONF-CAT tier badges |
| **Security** | Malware heuristics, ClamAV deep scan, quarantine/shred, SHA-256 hash lookup, MEM-SCAN, CTX-PROF elevation gate |
| **Environment** | Toolchain health & repairs, **theme studio**, mount watcher, **cloud cache / S3** telemetry, **orchestration tools**, **spec catalog** registry, virtual paths, preview session (tempo/pitch/mix) |
| **System ops** | Space recovery (underscore whitelist, hardlink/bloat plans), Vendors (gaps, harvest, keywords) |
| **Studio** | Multitrack DAW (audio + MIDI, 14 built-in effects, automation, comping, bounce to WAV/FLAC), DJ decks with club mixer and MIDI learn, 3D/WebXR venues, DAW project import, desktop plugin hosting (VST3, CLAP, LV2, AU) |
| **Layout** | Reorderable panels, named layout presets, 22 illustrated built-in themes, dashboard before first scan, **⌘K** command palette, hash deep-links, `?run=` persistence |

Primary navigation is grouped: **Dashboard** · **Scan** · **Review** · **Library** · **System** · **Help** (not a flat 14-tab row).

---

## Who should read what

| You are… | Start here |
|----------|------------|
| **Trying Audiotheca on your PC for the first time** | [Testing guide](docs/TESTING.md) — clone, paths, smoke test, checklist |
| **Using it day to day** | [User guide](docs/USER_GUIDE.md) |
| **Installing Python, 7-Zip, Node, or Tauri** | [Install guide](docs/INSTALL.md) |
| **Configuring paths and env vars** | [Configuration](docs/CONFIGURATION.md) · copy [.env.example](.env.example) |
| **Understanding scan phases and reports** | [Feature guide](docs/FEATURE_GUIDE.md) |
| **91-code spec catalog (waves A–R)** | [Spec catalog](docs/SPEC_CATALOG.md) |
| **Fixing a failed or hung scan** | [Debug runbook](docs/DEBUG_RUNBOOK.md) · [FAQ](docs/FAQ.md) |
| **Adding screenshots/videos to docs** | [docs/assets/README.md](docs/assets/README.md) |

Set `AUDIOTHECA_LIBRARY_ROOT` to **your** library path before scanning — never rely on repo defaults.

---

## Quick start (Windows)

**Local installation from source.** Install the Python requirements and the locked UI dependencies using the source setup below. The desktop packaging scripts build platform-specific installers. Check for an asset matching your system before choosing the [release channel](https://github.com/cephyrixzyth/Audiotheca/releases).

**Portable Windows build:** see the [portable ZIP build and launch steps](docs/INSTALL.md#windows-portable-zip).

**Developer / CLI path:**

### 1. Prerequisites

| Tool | Required for | Get it |
|------|----------------|--------|
| **Python 3.11+** (3.13 recommended) | Engine + API | [python.org](https://www.python.org/downloads/) |
| **7-Zip** | Archive peek (`.rar`, `.7z`, `.iso`) | [7-zip.org](https://www.7-zip.org/) |
| **Node.js 24+ LTS** | Browser UI only | [nodejs.org](https://nodejs.org/) |
| **Rust** | Tauri desktop builds only | [rustup.rs](https://rustup.rs/) |

### 2. Engine (CLI)

```powershell
cd "C:\path\to\audiotheca"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

$env:AUDIOTHECA_LIBRARY_ROOT = "D:\YourLibrary\_software\_audio"
$env:PYTHONUNBUFFERED = "1"
python main.py --dry-run
```

Reports appear in `dedupe_reports/`. **Always dry-run first.**

### 3. Browser UI (recommended)

```powershell
$env:AUDIOTHECA_LIBRARY_ROOT = "D:\YourLibrary\_software\_audio"
.\start-ui.ps1
```

Opens **http://localhost:5173** (API on port **8787**).

| Script | Purpose |
|--------|---------|
| `start-ui.ps1` | API + Vite dev server (browser UI) |
| `start-api.ps1` | API only — no Node.js required |
| `start-tauri.ps1` | Tauri desktop dev window |

### 4. Desktop app (Tauri)

For end users who should not install Python separately:

```powershell
python scripts/build_sidecars.py
cd ui && npm run tauri:build
```

See [Tauri build guide](docs/TAURI_BUILD.md).

### 5. Verify install

```powershell
python -m pytest tests/ -q
```

---

## First scan walkthrough

A typical first session:

```
1. Set AUDIOTHECA_LIBRARY_ROOT to your audio software root
2. Launch .\start-ui.ps1  (or python main.py --dry-run)
3. Scan tab → choose a processing flow preset (start with "Fast identify" or full dry-run)
4. Wait for completion — watch live progress and phase ETAs
5. Dashboard → pick the new run stamp; review route-ready % and report links
6. Investigation → fix unknown vendors/buckets
7. Duplicates / Restructure / Archives → review plans (still dry-run)
8. Only then consider staged live rollout (see below)
```

Decisions you make in the UI save under `dedupe_reports/decisions/` and `dedupe_reports/feedback/` for the next engine run.

> **Underscore folders** like `_8Dio` are skipped by default. Use **Space recovery** to whitelist them, then run another dry scan.

---

## Web UI tour

Use the workspace directory at the left to open Dashboard, Library, Scan, Review, Studio, System or Help. On a phone, open the workspace menu at the top left. Review and System have a second row for their individual tools. The search button opens the command palette, and the appearance menu previews each theme.

### Primary sections

| Section | What you do there |
|---------|-------------------|
| **Dashboard** | Open the library or studio, revisit scans and review queues, or choose Run analysis for gauges, comparison and configurable panels |
| **Scan** | Start jobs, processing flow editor, skippable phases, live WebSocket log, **AI lookup** analyzer |
| **Library** | Browse or compare folders, search across pages, audition an asset and carry its selected source range into a mix |
| **Studio** | A multitrack DAW: record and arrange audio and MIDI clips on a bar/beat timeline, write notes in a piano roll for the built-in synth and drum kit, comp takes, time-stretch clips, score to video, edit with split, fades and crossfades, mix with busses, sends and fourteen built-in effects (plus VST3, CLAP, LV2 and AU plugins in the desktop app), draw or record automation, place sources in a 3D room (desktop or WebXR), and bounce the mix or stems to WAV or FLAC with a loudness report. See [Studio](docs/STUDIO.md) |
| **Help** | Searchable offline task guides with screenshots and seekable walkthroughs |

### Review (sub-tabs)

| Tab | What you do there |
|-----|-------------------|
| **Investigation** | Triage unknown items — bucket filter, bulk correct, export feedback; **Investigation lookup** panel (WEB-SPDR, TAG-GEN, NFO-PARSE, STRIP-DATA) |
| **Duplicates** | Pick keepers, reject bad groups, stage deletes |
| **Restructure** | Preview vendor moves; execute approved sections (live, confirmed) |
| **Archives** | Archive peek verdicts, redundant archive candidates, **Diff** wizard vs extracted folder |
| **Scene renames** | Approve hash-folder → product name renames |
| **Scan audit** | Full per-item identification audit table |
| **Skipped files** | Failures, coverage gaps, cache hits, coexistence, run compare, targeted rescan |

### System (sub-tabs)

| Tab | What you do there |
|-----|-------------------|
| **Space recovery** | Underscore whitelist, coexistence summary, hardlink/bloat plan links |
| **Security** | Malware scan, quarantine/delete/shred, hash lookup URLs, MEM-SCAN, QRNT-RPR |
| **Environment** | Dependency health & repairs, **theme studio**, mount watcher (MNT-LSTN), **cloud & S3 telemetry**, **orchestration tools** (NET-SAFE, CLN-SWEEP, XFER-BNDL, …), **91-code spec catalog** panel, virtual paths, preview session, audit log |
| **Vendors** | Vendor gaps, web harvest inbox, keyword export |

**Cross-cutting UI features:**

- **Hash routes** — every tab/sub-tab is a shareable URL (`#/dashboard`, `#/review/duplicates`, …); back/forward works.
- **Command palette** — ⌘K / Ctrl+K or top-bar **Search**; jumps to tabs, library explorer, and all 91 spec codes.
- **Selected run** — `?run=<stamp>` in the URL; survives reloads and tab switches.
- **Virtualized tables** — review, scan-audit, skipped, archives, vendors, security, space recovery, execute results, and the library explorer window large result sets.
- **In-app file explorer** — top-bar **Library**, or **Browse** on path links; list folders or archive contents without extracting.
- **Audio preview (AUTO-AUD)** — hover/select WAV/MP3/FLAC in the explorer; waveform, LUFS/BPM/key badges; tempo sync and pitch from **Environment → Preview session**.
- **DropZone (DRP-ZONE)** — drag files onto the explorer to route paths through the API.
- **Reorderable sections** — drag panel headers or ⠿ handles; save named layouts on Dashboard, Scan, and Environment.
- **Themes** — appearance menu in the top bar; full **theme studio** under **Environment**.
- **Context sidebar** — search/filter on most data tabs.
- **Spec catalog API** — `GET /api/spec/catalog` lists every code; browse status in **Environment → Architecture spec catalog**.

Built-in help text also lives in the **Help** tab; full prose docs are in [`docs/`](docs/README.md).

---

## Screenshots

The media comes from a disposable local library. Reproduce all screenshots and walkthroughs with the capture command after installing the API dependencies, UI dependencies, Playwright Chromium and FFmpeg. [Capture guide](docs/assets/README.md) · [Media index](docs/assets/ASSETS.md)

```sh
python scripts/capture_doc_assets.py
```

### Dashboard & overview

![Audiotheca web UI overview](docs/assets/screenshots/ui-overview.png)

*Workspace stations, recent scans and review queues.*

![Dashboard route-ready gauges](docs/assets/screenshots/dashboard-gauges.png)

*Route-ready / identification gauges, throughput tiles, and reorderable dash widgets.*

### Scan & processing

![Scan tab with processing flow editor](docs/assets/screenshots/scan-panel.png)

*Processing flow presets, skippable phases, live WebSocket log, and AI lookup analyzer.*

### Triage & review

![Investigation inbox with bucket filter](docs/assets/screenshots/investigation-inbox.png)

*Investigation inbox with bucket chips and bucket filter.*

![Investigation lookup panel](docs/assets/screenshots/investigation-lookup.png)

*Investigation lookup — WEB-SPDR / TAG-GEN / NFO-PARSE queries and STRIP-DATA anonymization preview.*

![Duplicate keeper review](docs/assets/screenshots/duplicates-review.png)

*Duplicate group with keeper selection and stage-delete preview.*

![Restructure route preview](docs/assets/screenshots/restructure-preview.png)

*Planned vendor-folder moves with destination preview before live execute.*

![Scene rename proposals](docs/assets/screenshots/scene-renames.png)

*Hash-folder → product name rename plan with per-item approval.*

![Scan audit table](docs/assets/screenshots/scan-audit.png)

*Per-item identification method, confidence tier, and quick corrections.*

![Skipped files hub](docs/assets/screenshots/skipped-files.png)

*Scan failures, coverage gaps, cache hits, coexistence, and targeted rescan.*

### Library tools

![In-app file explorer browsing a library path](docs/assets/screenshots/file-explorer.png)

*Library explorer — folder tree, inline archive listing, **audio preview** strip on WAV rows, **DropZone** overlay when dragging files.*

![Archive peek verdicts](docs/assets/screenshots/archives-verdicts.png)

*Archives tab — peek verdicts and redundant archive size summary.*

![Archive diff wizard — side-by-side archive vs folder](docs/assets/screenshots/archive-diff-wizard.png)

*Diff wizard comparing archive contents to an extracted sibling folder.*

### Security & environment

![Security / malware panel](docs/assets/screenshots/security-malware.png)

*Security scan setup for the local library.*

![Environment tab theme studio](docs/assets/screenshots/environment-themes.png)

*Environment tab — theme studio and toolchain panels.*

![Architecture spec catalog](docs/assets/screenshots/environment-spec-catalog.png)

*Architecture spec catalog — 91-code registry with done / partial / mvp status.*

![Orchestration tools](docs/assets/screenshots/environment-orchestration.png)

*Orchestration tools — NET-SAFE, CLN-SWEEP, XFER-BNDL, PATH-RLOC, and related controls.*

![Cloud and storage telemetry](docs/assets/screenshots/environment-cloud-storage.png)

*Cloud & storage telemetry — CLD-CACHE + S3-CONN live status and sparklines.*

![DropZone overlay](docs/assets/screenshots/dropzone-overlay.png)

*The results of dropping a folder and archive into the library.*

![Audio preview strip](docs/assets/screenshots/audio-preview.png)

*The library inspector while auditioning a selected WAV.*

![Audiotheca field guide](docs/assets/screenshots/help-panel.png)

*The offline field guide with a task selected. Open its screenshot or play a walkthrough when needed.*

---

## Video walkthroughs

The twelve walkthroughs open locally or from GitHub.

| Topic | Video |
|-------|-------|
| Start a dry scan and read its report | [first-scan-walkthrough.mp4](docs/assets/videos/first-scan-walkthrough.mp4) |
| Scan phases and processing flow presets | [scan-phases-and-flow.mp4](docs/assets/videos/scan-phases-and-flow.mp4) |
| Investigation triage and vendor keywords | [investigation-and-vendors.mp4](docs/assets/videos/investigation-and-vendors.mp4) |
| Investigation lookup (WEB-SPDR / STRIP-DATA) | [investigation-lookup.mp4](docs/assets/videos/investigation-lookup.mp4) |
| Restructure preview and staged live execute | [restructure-live-staging.mp4](docs/assets/videos/restructure-live-staging.mp4) |
| File explorer and archive peek | [file-explorer-and-archives.mp4](docs/assets/videos/file-explorer-and-archives.mp4) |
| Archive diff wizard | [archive-diff-wizard.mp4](docs/assets/videos/archive-diff-wizard.mp4) |
| Environment orchestration, cloud, spec catalog | [environment-and-spec-catalog.mp4](docs/assets/videos/environment-and-spec-catalog.mp4) |
| Audition a library recording | [audio-preview-library.mp4](docs/assets/videos/audio-preview-library.mp4) |
| Review a local identification suggestion | [ai-lookup-review.mp4](docs/assets/videos/ai-lookup-review.mp4) |
| Security scan and space recovery | [security-and-space-recovery.mp4](docs/assets/videos/security-and-space-recovery.mp4) |
| Trim and solo a take in Spatial studio | [spatial-studio-mix.mp4](docs/assets/videos/spatial-studio-mix.mp4) |

Each animated preview links to the corresponding higher-resolution video.

### Start a dry scan and read its report

![First scan walkthrough](docs/assets/gifs/first-scan-walkthrough.gif)

*Inspect a saved run, start a dry scan and open its completed report.*

[Download full video](docs/assets/videos/first-scan-walkthrough.mp4)

### Scan phases and processing flow presets

![Scan phases and flow](docs/assets/gifs/scan-phases-and-flow.gif)

*Inspect the processing flow, skip a phase and open the run controls.*

[Download full video](docs/assets/videos/scan-phases-and-flow.mp4)

### Investigation triage and vendor keywords

![Investigation and vendors](docs/assets/gifs/investigation-and-vendors.gif)

*Inspect an individual unresolved item and open the vendor keyword database.*

[Download full video](docs/assets/videos/investigation-and-vendors.mp4)

### Investigation lookup (WEB-SPDR / STRIP-DATA)

![Investigation lookup](docs/assets/gifs/investigation-lookup.gif)

*Plan a query and generate local tags from release text.*

[Download full video](docs/assets/videos/investigation-lookup.mp4)

### Restructure preview and staged live execute

![Restructure live staging](docs/assets/gifs/restructure-live-staging.gif)

*Preview routes, approve sections, confirm live guardrails.*

[Download full video](docs/assets/videos/restructure-live-staging.mp4)

### File explorer and archive peek

![File explorer and archives](docs/assets/gifs/file-explorer-and-archives.gif)

*Route a mixed drop and list the nested members of a ZIP.*

[Download full video](docs/assets/videos/file-explorer-and-archives.mp4)

### Archive diff wizard

![Archive diff wizard](docs/assets/gifs/archive-diff-wizard.gif)

*Compare nested entries and save the choice to keep the archive.*

[Download full video](docs/assets/videos/archive-diff-wizard.mp4)

### Environment orchestration, cloud, and spec catalog

![Environment and spec catalog](docs/assets/gifs/environment-and-spec-catalog.gif)

*Environment tab — orchestration tools, cloud telemetry, 91-code spec registry.*

[Download full video](docs/assets/videos/environment-and-spec-catalog.mp4)

### Audition a library recording

![Audio preview library](docs/assets/gifs/audio-preview-library.gif)

*Select a library recording and audition it in the inspector.*

[Download full video](docs/assets/videos/audio-preview-library.mp4)

### Review a local identification suggestion

![AI lookup review](docs/assets/gifs/ai-lookup-review.gif)

*Query the local fixture provider and inspect its identification suggestion.*

[Download full video](docs/assets/videos/ai-lookup-review.mp4)

### Security scan and space recovery

![Security and space recovery](docs/assets/gifs/security-and-space-recovery.gif)

*Open security scan controls, then inspect recovery report options.*

[Download full video](docs/assets/videos/security-and-space-recovery.mp4)

### Studio

![Selected take in the listening room](docs/assets/screenshots/spatial-studio.png)

![Trim and solo a take](docs/assets/gifs/spatial-studio-mix.gif)

*Import a take, set its trim, solo the track and export the stereo mix from the desktop room.*

[Download full video](docs/assets/videos/spatial-studio-mix.mp4)

Build GIFs from MP4 sources: `python scripts/build_doc_gifs.py`. Capture instructions: [docs/assets/README.md](docs/assets/README.md).

---

## Local project hub

For an offline, read-only project landing page with roadmap, quality, and docs subpages, run `python start-project-hub.py` (or double-click `start-project-hub.cmd`) and open **http://127.0.0.1:6129/**. See [Project Hub](docs/PROJECT_HUB.md).

## Documentation index

| Guide | Description |
| --- | --- |
| **[Main README](README.md)** | Overview, quick start, UI tour (this file) |
| **[Testing](docs/TESTING.md)** | External testers — setup, checklist, smoke tests |
| **[User guide](docs/USER_GUIDE.md)** | Daily workflow, tabs, staged rollout |
| **[Studio](docs/STUDIO.md)** | The built-in DAW: timeline, MIDI and piano roll, editing, comping, time and pitch, mixer, effects, automation, recording, video, bounce |
| **[Listening](docs/LISTENING.md)** | The music player, player apps (Subsonic API), share links, podcasts, speakers and rooms, room correction, events and webhooks, control surfaces, AI models |
| **[Install](docs/INSTALL.md)** | Requirements, 7-Zip, performance tuning |
| **[Configuration](docs/CONFIGURATION.md)** | Environment variables, paths, scan options |
| **[Feature guide](docs/FEATURE_GUIDE.md)** | Phases, archive peek, reports, API |
| **[FAQ](docs/FAQ.md)** | Common questions |
| **[Security](docs/SECURITY.md)** | Sessions, proxy secret, access tickets, path allowlist, live-run guards |
| **[Sources](docs/SOURCES.md)** | External products/libraries/standards — considered vs remaining deepeners |
| **[Debug runbook](docs/DEBUG_RUNBOOK.md)** | Troubleshooting, hung scans |
| **[Changelog](docs/CHANGELOG.md)** | Version history |
| **[Tauri build](docs/TAURI_BUILD.md)** | Desktop app packaging |
| **[Architecture roadmap](docs/ARCHITECTURE_AND_UI_ROADMAP.md)** | How the stack fits together |
| **[Noctiflux](docs/NOCTIFLUX.md)** | Send files to a Noctiflux server for lossless compression, archive repacking, loudness, tags and more, with routing rules and result checks |
| **[Spec catalog (91 codes)](docs/SPEC_CATALOG.md)** | Feature catalog (read-only list) |
| **[Doc media assets](docs/assets/README.md)** | Screenshot/video capture guide |
| **[Unraid deploy](deploy/unraid/README.md)** | Docker compose for NAS |
| **[SearXNG (optional)](docker/searxng/README.md)** | Private web search for vendor research |

Full index: [docs/README.md](docs/README.md).

---

## Project layout

```
audiotheca/
├── main.py                      # Engine entry point
├── api/                         # FastAPI app (server.py + domain routers/)
├── ui/                          # React + Vite + Tauri shell
├── audiotheca/                  # Engine and feature modules (config, routing, scan, archive_peek, ai_lookup, …)
├── cli.py                       # Same commands as python -m audiotheca
├── peek_archives.py             # Re-peek archives from the last report
├── gen_archive_delete_candidates.py  # Redundant archive cleanup script
├── space_recovery.py            # Hardlink dedup + bloat finder
├── scripts/                     # Helpers (searx_search, library_probe, …)
├── docker/searxng/              # Optional private web search
├── audiotheca/spec/             # 91-code architecture spec catalog
├── deploy/unraid/               # NAS Docker + start-local.ps1
├── docs/                        # Documentation + assets/
├── tests/                       # pytest suite
├── dedupe_reports/              # Generated reports (gitignored)
└── .env.example                 # Template for library paths and API port
```

---

## Other commands

```powershell
python peek_archives.py                              # Re-peek archives from last CSV
python gen_archive_delete_candidates.py <peek.csv>   # Redundant archive cleanup script
python space_recovery.py --help                      # Disk reclaim planning
python scripts/searx_search.py --list-presets        # Optional vendor research search
python scripts/library_probe.py                      # Lightweight library stats
```

---

## Docker (Unraid / Linux / Docker Desktop)

Engine **11.0.0** · Web UI / API **1.13.0**

### Pull from GitHub Container Registry

Release tags (`v*`) publish three images to GHCR (replace `1.13.0` with your release version):

| Image | Use |
| --- | --- |
| `ghcr.io/cephyrixzyth/audiotheca:1.13.0` | All-in-one — API + nginx UI (Unraid Add Container) |
| `ghcr.io/cephyrixzyth/audiotheca-api:1.13.0` | API / engine only (Docker Compose `api` service) |
| `ghcr.io/cephyrixzyth/audiotheca-ui:1.13.0` | Static UI only (Docker Compose `ui` service) |

Each release tag also publishes `:latest` on the all-in-one, API, and UI images.

The all-in-one image is public, so no login is needed:

```bash
docker pull ghcr.io/cephyrixzyth/audiotheca:1.13.0
```

**All-in-one** — API + nginx UI in a single container (Unraid Add Container template):

```bash
docker run -d --name audiotheca \
  -e AUDIOTHECA_PROXY_SECRET="$(openssl rand -hex 32)" \
  -e PUID=99 -e PGID=100 -e UMASK=000 \
  -e AUDIOTHECA_TLS_HOSTNAMES=192.168.1.10 \
  -p 4211:443 -p 4210:80 \
  -v /path/to/appdata:/data \
  -v /path/to/library:/library:ro \
  ghcr.io/cephyrixzyth/audiotheca:1.13.0
```

Open `https://localhost:4211` (self-signed certificate, created in `/data/tls` on first start; accept it once) or
`http://localhost:4210`. Studio recording, MIDI, audio-output choice, VR and the DJ key lock need the HTTPS address;
see [HTTPS in deploy/unraid/README.md](deploy/unraid/README.md#https) for your own certificate and the redirect.
Appdata holds reports, scan cache, and the API token (`AUDIOTHECA_HOME=/data`).
The API listens on loopback inside the container; nginx (ports 443 and 80) is the only entry point. `PUID`/`PGID`/`UMASK`
set the owner of files Audiotheca writes or moves (Unraid default `nobody:users`); set `PUID=0` to run as root.

**Docker Compose** — API + UI + SearXNG (optional ClamAV / VPN profiles):

```bash
cd deploy/unraid
cp .env.example .env   # set LIBRARY_HOST_PATH to your library on the host
# Optional: set image: ghcr.io/cephyrixzyth/audiotheca-api:1.13.0 in compose overrides
docker compose up -d --build
```

Build locally instead: `bash deploy/unraid/build-image.sh` (tags `audiotheca/unraid:<UI version>` and `:latest`).

**Windows Docker Desktop:** `.\deploy\unraid\start-local.ps1` after copying `.env.example` → `.env`.

Full NAS volume mappings, profiles, and smoke tests: **[deploy/unraid/README.md](deploy/unraid/README.md)**.

---

## Staged live rollout

Use a **four-stage rollout** so you never move everything at once:

| Stage | What runs | Typical settings |
| --- | --- | --- |
| **1** | Restructure + investigation | `DRY_RUN=False`, `ACTION_MODE=section`, `SCENE_AUTO_RENAME=False` |
| **2** | Scene renames | `SCENE_AUTO_RENAME=True`, `ACTION_MODE=item` |
| **3** | Delete redundant archives | `move_redundant_archives_{stamp}.ps1` with `$Execute=$true` |
| **4** | Duplicate staging | UI keeper export → live stage |

Details: [User guide — Staged rollout](docs/USER_GUIDE.md#staged-live-rollout).

---

## Safety defaults

- Review dry-run reports before `--live` or UI live execute
- Duplicate deletes go to **`_delete-canidates`**, not permanent deletion
- Scene auto-rename is opt-in via `SCENE_AUTO_RENAME`
- Network share scans use depth limits to avoid SMB timeouts
- API is localhost-only by default — see [Security](docs/SECURITY.md)
- Live API calls require `confirm_live: true` in addition to `dry_run: false`

---

## Troubleshooting

| Problem | Likely fix |
|---------|------------|
| Scans wrong or empty library | Set `AUDIOTHECA_LIBRARY_ROOT` to your path |
| `npm` not recognized | Install Node.js 24+; reopen terminal |
| API 401 in UI | Restart API; UI re-fetches token from localhost |
| Port already in use | `$env:AUDIOTHECA_API_PORT=8790` and `$env:VITE_API_PORT=8790` |
| No terminal progress | `$env:PYTHONUNBUFFERED=1` |
| `NEEDS_7ZIP` in reports | Install 7-Zip; verify with `where.exe 7z` |
| UI shows stale data | Match `VITE_API_PORT` to running API; refresh run list |
| Scan appears hung on SMB | Lower `MAX_WORKERS` (4–8); see [Debug runbook](docs/DEBUG_RUNBOOK.md) |

More: [FAQ](docs/FAQ.md) · [Debug runbook](docs/DEBUG_RUNBOOK.md) · [Testing guide](docs/TESTING.md).

---

## License

Audiotheca-authored code is licensed under the GNU Affero General Public License, version 3 or any later version (AGPL-3.0-or-later). See [LICENSE](LICENSE). Bundled third-party components retain their own licenses.

The app's Help page links to the corresponding source. Published desktop releases include the matching source archive, and published container images record the source revision in their OCI metadata.
