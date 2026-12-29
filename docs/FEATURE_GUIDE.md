# Audiotheca — Feature Guide

Engine version: **11.0.0** · Web UI **1.13.0**

See also the [main README](../README.md) and [User Guide](USER_GUIDE.md) for launch commands and tab workflows.

## Overview

Audiotheca is a batch processor for large audio-software libraries on **high-latency SMB shares**. It avoids naive duplicate matching and unbounded recursion that cause timeouts and false positives on million-file trees.

It does **not** permanently delete duplicates. Suspected copies move to **`_delete-canidates`** for manual review.

---

## Run phases (with ETA)

Each phase prints progress as `current / total (%) · elapsed · ETA` in the terminal. Phase 1b also uses a **tqdm** bar when `tqdm` is installed.

| Phase | Name | What happens |
| --- | --- | --- |
| **1a** | Resolve targets | Walk each category bin (`a/`, `b/`, `=`, …); count targets per section |
| **1b** | Parallel scan | Depth-limited tree scan + vendor ID per target |
| **1b-fallback** | AI lookup | Contextual lookup for targets still unknown after heuristics (skippable) |
| **1.5** | Reconciliation | Cross-folder fingerprint vendor inheritance |
| **1.6** | Scene archive peek | List archives inside scene-hash folders (≥ `SCENE_PEEK_MIN_SIZE_MB`) |
| **1.6b** | Scene auto-rename | Rename hash folders to inferred product names (if enabled) |
| **1.8** | Archive peek | List archive+extracted-folder sibling pairs |
| **2** | Duplicate review | Strict dedupe groups + sparse content hash |
| **3** | Restructure plan | Vendor routing + investigation buckets |
| **3 live** | Restructure moves | Section / item / auto approval |
| **4** | Empty-dir purge | Optional wrapper cleanup (live only) |

---

## Core capabilities

### 1. Target discovery & scene wrappers

- Scans category bins under `ROOT_DIR`.
- Resolves nested scene wrappers via `resolve_wrapper()`.
- Explodes vendor-grouping folders (many products under one vendor name).
- Skips internal bins (`_dedupe_reports`, `_requiresinvestigation`, …).

**Safety:** Wrappers with real sibling files are never flattened.

### 2. Depth-limited tree scan

Single-pass `os.scandir` walk per target:

| Collected | Purpose |
| --- | --- |
| Total size | Duplicate size-ratio checks |
| OS markers | Windows / Mac / Linux |
| Nested same-name issues | Wrapper reports |
| PE / NFO candidates | Vendor ID |
| Archive & installer files | Coexistence + archive peek |
| Largest files (relative path) | Sparse content hash |

`MAX_WALK_DEPTH` — sizing/OS. `PROBE_DEPTH` — archives, installers, PE, NFO.

### 3. Vendor identification

Tiered ID: `NAME_STRONG` → `NAME_PRODUCT` → `NAME_CONTENT` (9.8+) → `PE_HEADER` → `NFO` → `NAME_SPLIT` → `RECONCILED` → `ARCHIVE_PEEK` (scene backfill).

- **NAME_CONTENT** — matches vendor keywords against child file/dir names already collected by the scan (no extra I/O).
- **Scene vendor backfill** — after Phase 1.6 peek, hash folders inherit vendor from inferred product name.
- **PE normalization** — legal suffixes (GmbH, Inc, LLC…) stripped before vendor DB lookup.

Vendor-stripped fingerprints and cross-folder reconciliation after scan.

### 3b. AI lookup fallback (10.0+)

When local heuristics leave a target unknown, Phase **1b-fallback** can queue **contextual AI lookup**:

- Reads release metadata (NFO/readme) already collected during scan — no extra tree walk.
- Results cache under `dedupe_reports/ai_lookup_cache/`; confirmed hits feed vendor identification.
- Skippable via scan options / processing flow (`ai_lookup` phase).
- **Scan tab → AI analyzer** shows live progress; API endpoints support query and confirm.

Provider plug-in architecture exists; default stub runs offline until you configure a real provider.

### 4. Archive peek (9.7+)

**Requires 7-Zip** (`7z.exe`) for `.rar`/`.7z`/`.iso`. `.zip` uses stdlib.

Two peek paths:

1. **Sibling pairs** — archive next to extracted folder (`ARCHIVE_EXTRACTED_SIBLING` in coexistence CSV).
2. **Scene-hash folders** — numeric release IDs (`287901`, `7935P`, …) peeked to infer real product names.

Verdicts in `Archive_Peek_*.csv`:

| Verdict | Meaning |
| --- | --- |
| `MATCHES_EXTRACTED_FOLDER` | Archive contents match sibling folder — redundant copy |
| `LOOKS_LIKE_PRODUCT` | Installer/ISO inside archive |
| `MULTIPART_SECONDARY` | part2+ skipped (part1 already listed) |
| `SCENE_CRACK_JUNK` | NFO/keygen-heavy |
| `LIST_FAILED` | 7-Zip could not open (often missing part01) |

Standalone re-peek: `python peek_archives.py [Archive_Coexistence_*.csv]`

### 5. Scene-hash rename & multipart diagnostic

For folders matching scene-release patterns:

- **`Scene_Archive_Peek_*.csv`** — inferred product name from archive listing.
- **`Multipart_Archive_Diagnostic_*.csv`** — per-folder diagnosis:

| Diagnosis | Meaning |
| --- | --- |
| `MISSING_PART01` | Only part110+ present (e.g. `287901`) — incomplete set |
| `GAP_IN_SEQUENCE` | Missing intermediate parts |
| `CORRUPT_OR_UNREADABLE_PART01` | part01 exists but 7-Zip cannot list |
| `OK` | part01 lists successfully |

When `SCENE_AUTO_RENAME = True` and `DRY_RUN = False`, folders ≥ `SCENE_RENAME_MIN_SIZE_MB` with a confident inferred name are renamed in place. Paths update for the rest of the run.

### 6. Duplicate detection

Same vendor + fingerprint + name similarity ≥ 82%. HIGH groups get sparse hash on **correct nested largest file path**. LOW groups excluded from prompts.

**Content manifests.** The scan walk records each folder's files (name + size from the directory listing, no extra reads; OS litter and `.nfo`/`.sfv` ignored) as an exact-layout signature, a layout-independent signature, and a 128-value MinHash sketch. These drive:

| Group kind | Found by | Confidence |
| --- | --- | --- |
| `IDENTICAL_CONTENT` | Same files under a different folder name, any or unknown vendor; split by a hash of the 3 largest files | HIGH (bytes match) |
| `PARTIAL_COPY` / `NEAR_DUPLICATE` | ≥ 95% of the smaller folder's files inside the larger, or ≥ 90% shared | MEDIUM, review only |
| `REPACKED_ARCHIVE` | Two or more archives of different sizes with the same listing (zip vs rar, re-compressed) | HIGH on listing, never auto-staged |
| `ARCHIVE_EXTRACTED` | Archive listing (zip natively, rar/7z via 7-Zip) compared with the folder; also matches a renamed archive whose listing equals a folder | HIGH on listing match, dropped on mismatch |

Vendor + name groups are checked against the manifests too: a half-copied pack that shares its name is demoted to MEDIUM / `SUBSET`, and a copy that is only *mostly* the same gets `NEAR_MATCH`, so auto mode never stages a copy holding files the keeper lacks. The same pair found by several checks is reported once, with the other checks listed in the group's **Evidence** (new last column of `Duplicate_Review_*.csv`, shown on each card in the Duplicates screen).

Opt-in extra lanes (do not replace engine groups): **Acoustic near-dupes** (`POST /api/audio/near-dupes`, Chromaprint / heuristic) and **Fuzzy pack dupes** (`POST /api/tools/fuzzy-hash`, ssdeep/TLSH or rolling fallback). Optional AcoustID/MusicBrainz lookup: `POST /api/audio/acoustid-lookup` when `ACOUSTID_CLIENT_KEY` is set.

### 7. Investigation buckets

Under `_requiresinvestigation/` — see `Investigation_Breakdown_*.csv`.

Scene-hash folders (`_scene_release_id`) are prime candidates for **Phase 1.6 peek** before manual rename.

### 8. Restructuring

`{ROOT}/{section}/{Vendor}/{ItemName}/` with TONEX, quarantine, and investigation exceptions.

### 9. Scan cache

`scan_cache.json` keyed by directory mtime + `CACHE_SCHEMA`. Identification-only engine bumps no longer force a full rescan.

### 10. Space recovery tools (9.8+)

**`space_recovery.py`** — optional post-dry-run cleanup:

| Mode | Output | Purpose |
| --- | --- | --- |
| Hardlink dedup | `Hardlink_Plan_*.csv`, `make_hardlinks_*.ps1` | Byte-identical files across libraries (SHA-256 verified) |
| Bloat finder | `Bloat_Report_*.csv`, `move_bloat_*.ps1` | Redistributables, promo junk, OS metadata files |

### 11. Archive delete candidates (9.7.1+)

**`gen_archive_delete_candidates.py`** reads `Archive_Peek_*.csv` and emits:

- `Archive_Delete_Candidates_{stamp}.csv`
- `move_redundant_archives_{stamp}.ps1` — preview by default; set `$Execute = $true` for Stage 3

### 12. Web UI & API (v1.0 / engine 10.0)

FastAPI on `http://127.0.0.1:8787` serves dry-run reports and runs scan jobs. Routes are split across `api/routers/` (see [Architecture](ARCHITECTURE_AND_UI_ROADMAP.md)). Local/dev uses bearer bootstrap; Docker/LAN uses an HttpOnly session cookie via nginx proxy secret; WebSocket/media/downloads use short-lived scoped tickets — see [Security](SECURITY.md).

#### Tabs

Every tab is a hash route (`#/dashboard`, `#/review/scan-audit`, …). **⌘K** / **Ctrl+K** opens the command palette. The selected run is `?run=<stamp>`. Large data tables virtualize past ~80 rows.

| Tab | Purpose |
| --- | --- |
| Dashboard | Run stats, gauges, run compare, reorderable panels |
| Scan | Job trigger, processing flow presets, WebSocket progress, AI analyzer |
| Investigation | Bucket triage, bulk correct, feedback export |
| Duplicates | Keeper selection, staging, rejections; acoustic near-dupes + fuzzy pack lanes |
| Restructure | Route preview, live section execute |
| Archives | Archive peek verdicts |
| Scene renames | Hash rename plan |
| Scan audit | Per-item identification table |
| Skipped files | Coverage gaps, cache, coexistence, rescan |
| Space recovery | Underscore whitelist, coexistence queue |
| Security | Malware heuristics, PE capability hints (scan + explorer), quarantine, hash lookup |
| Environment | Toolchain probe, repairs, theme editor, license reconcile, orchestration (SIG-CAP / cooldown / tags / tier) |
| Vendors | Gaps, harvest, user keywords |
| Help | Built-in guides *(last tab)* |

#### Key API areas

| Endpoint area | Purpose |
| --- | --- |
| `/api/runs/{stamp}/*` | Reports: investigation, duplicates, restructure, archives, … |
| `/api/jobs` + WebSocket | Scan jobs + phase progress |
| `/api/browse`, `/api/browse/search`, `/api/browse/facets`, `/api/archive/list` | In-app file explorer, library search, sample facets, archive listing (10.0+) |
| `/api/ai-lookup/*` | AI lookup cache, query, confirm |
| `/api/underscore-vendors` | Underscore whitelist CRUD |
| `/api/runs/{stamp}/underscore/*` | Bulk whitelist + full rescan |
| `/api/runs/{stamp}/space-recovery/summary` | Coexistence aggregates |
| `/api/decisions` | Duplicate keeper → `approved_{stamp}.json` |
| `/api/explorer` | Open path in OS file manager (Windows) |
| `/api/security/library-roots` | Configured library allowlist |
| `/api/audio/near-dupes`, `/api/audio/acoustid-lookup`, `/api/tools/fuzzy-hash` | Chromaprint near-dupes, optional AcoustID, fuzzy pack hashes |
| `/api/installations/license-reconcile`, `/api/security/pe-hints` | Licensed vs orphaned installs; PE capability hints |

Launch: `.\start-ui.ps1` or `python -m api.server` + `cd ui && npm run dev`.

External tester checklist: [Testing Guide](TESTING.md).

---

## Library management tools (added 2026-11)

- **Plugin Ledger** (System → Plugins): compares installed plugins with installers in the library, flags older installers and missing installers, and builds a reinstall checklist. Plugin folders can be extended or ignored, and the inventory can be exported from one machine and imported on another. The Licenses view keeps serials and license files encrypted; the DAW projects view indexes Ableton and REAPER projects to show which projects use each plugin.
- **Automation** (System → Automation): scheduled dry-run scans, notification targets, the import pipeline for an incoming folder (with an auto-apply threshold, the server files confident new items and newer versions every five minutes and sends a notification; duplicates and older versions always wait for review), naming templates, the vendor release wanted list, UCS rename and metadata write-back, the sample finder, the shared catalog, and extensions (`EXTENSIONS.md`).
- **Sample finder**: index sample folders once, then pick any sound (or select it in the Library and press "Find similar sounds") to list the closest-sounding samples in other packs. Analysis runs locally; matches below 15% similarity are hidden.
- **Shared catalog**: vendor keyword rules and release feeds can be exported as a signed catalog file, published on any HTTPS host, and subscribed to by others. A subscription pins the publisher's key on first fetch and refuses files signed by another key. Nothing is applied until you tick the entries you want.
- **DAW projects**: Ableton Live, REAPER, Studio One and FL Studio projects are parsed; Bitwig, Cubase and Logic projects are read on a best-effort basis (plugin binaries named in the file, Cubase plugin records, names that match the Plugin Ledger inventory, and absolute audio paths). Run a Plugin Ledger scan first for the best results with those three. Once projects are indexed, Duplicate review marks copies a project uses ("in 2 projects") and names those projects before you stage them.
- **Space Recovery**: the Space map treemap, and copy-on-write clone plans (`Clone_Plan_*.csv`, `make_clones_*.ps1/.sh`). Each library root shows whether it supports clones.
- **Startup recovery**: if Audiotheca stopped during a move, a dialog lists each interrupted move as found on disk and offers to keep it, put it back, or dismiss it.

## Library health

**Library → Library health** reads files and never changes audio. It has four views.

- **Health checks** play every audio file from start to end (WAV, AIFF, FLAC, Ogg, Opus and MP3 with the bundled decoder; M4A/AAC/ALAC, WavPack and APE through ffmpeg, which the Docker images include; on other installs, install ffmpeg for these) and report:
  - *Damage*: the decoder stops or reports errors, the file is shorter than its header says, a FLAC file's audio no longer matches the MD5 stored in it, or the file holds no audio.
  - *QC*: clipped runs (three or more samples in a row at full scale by default), inter-sample overs above 0 dBTP, DC offset, a silent file, long silence at the start, end or inside, mono saved as stereo, one silent channel, and channels out of phase or with one inverted.
  - *Loudness*: integrated loudness (ITU-R BS.1770 / EBU R128), loudness range, maximum momentary and short-term loudness, sample and true peak (4x oversampled), PLR and the DR value.
  - *Source*: lossless files whose spectrum stops dead like an MP3 or AAC encode, with an estimate of the source bitrate; audio upsampled to 88.2 kHz or more from 44.1/48 kHz; 24-bit files that only use 16 bits; lossy files re-encoded at a higher bitrate than their source.
  Thresholds can be changed per run. Results are kept, and files that have not changed are skipped next time. Filter by status or finding, and export CSV or JSON.
- **Loudness report**: one row per folder with album loudness, quietest and loudest track, widest loudness range, highest true peak, DR and problem counts. **Download DR log** writes a plain-text dynamic range log per folder.
- **Volume tags**: writes ReplayGain 2 tags (track and album gain and peak, reference loudness) to FLAC, Ogg, MP3, WAV, AIFF, M4A, WavPack and APE, and R128 gains to Opus. Targets: ReplayGain 2 (-18 LUFS), EBU R128 (-23), streaming (-14), podcast (-16) or your own. An album is a folder, or files sharing an album tag. Options lower gains that would clip, skip tagged files, or remove volume tags. Each write is a batch that can be undone.
- **Checksum watch** (admins): remembers SHA-256, MD5 and CRC32 for every library file and checks them again on a schedule (default Sundays at 04:00, off until you turn it on). A file whose bytes changed while its size and date did not is reported as changed without an edit, the signature of disk or copy damage. Edited files are re-baselined (or flagged), moved files are recognised by checksum, and missing files are listed. A GB-per-run limit spreads a big library over several nights, and a speed limit keeps the NAS responsive. MD5 chunks stored inside WAV files are checked too. Export `sha256sum`, `md5sum` or SFV files for a folder, or verify an existing `.sha256`, `.sha1`, `.md5` or `.sfv` file. Damaged or missing files send a notification.

## Library tools

**Library → Library tools** changes tags, names and files only after a preview, and every write can be undone from **Recent changes** in its view.

- **Album lookup**: choose an album folder. Artist and album are read from its tags or name; a barcode, catalogue number or a fingerprint of one track (AcoustID) also work. Search MusicBrainz, Discogs or both, pick a release, and see each file matched to a track by number, then title and length. Choose the fields to write, whether to keep tags that already have a value, and whether to embed the cover from the Cover Art Archive or Discogs. Tags go into the files (FLAC, Ogg, Opus, MP3, M4A, WAV, AIFF), into a sidecar, or both. Discogs needs a personal access token (from your Discogs developer settings), set in the view or as `DISCOGS_TOKEN`. MusicBrainz is asked at most once a second.
- **Tempo and key**: analyse one file or a folder. Loops get a tempo snapped to a whole number of bars; songs get a beat grid, chords per beat, sections (A, B, C…, repeats share a letter) and a description. One-shots get no tempo, and a key only when it is clear. Drums, bass and vocals are a spectral guess unless the song has separated stems or an extension answers. Batch runs write BPM and key tags only where they are empty. Results are cached, and the Library inspector shows them under **Key, chords and sections**.
- **Rename from tags**: build a template from fields (`{artist}`, `{album}`, `{track}`, `{title}`, `{bpm}`, `{key}`, `{camelot}`, `{name}` and more). Text in square brackets is dropped when a field inside it is empty. The preview shows new names, missing fields and collisions; sidecars with the same name (`.cue`, `.lrc`, `.asd`, `.nfo`…) move along. Undo moves everything back and removes folders it created.
- **CUE sheets**: lists sheets in a folder, including ones embedded in FLAC files. Splits to FLAC or WAV at the exact sample, tagged from the sheet. Gaps can go at the end of the track before (like a CD player), at the start of their own track, or be dropped; audio before track one is kept as track 0.
- **UCS editor**: a grid of the sound effects in a folder with CatID, FX name, creator, source, user data and iXML metadata (description, keywords, designer, library, microphone, location and more). Suggestions come from files already named the UCS way and from the official category list, which you can import from its CSV export (admins).
- **Sample packs**: choose the folder that holds your packs and whether packs sit one, two or three levels down. Licence files and readmes are read for the licence (royalty free, CC0, CC BY variants, personal use, demo or custom) and restrictions; edit vendor, store, order number, date, price and credit line by hand. With DAW projects indexed (Automation → Project index), each pack lists the projects using it; tick unused packs to move them to `_Unused` beside them. Export a CSV, or a credit list for one project.
- **MIDI files**: indexes a folder and filters by text, kind, key, BPM and bars. Select a file for its piano roll and **Play** it with a simple built-in synth. MIDI files in the Library show the same piano roll.
- **Presets**: indexes preset files and groups them by plugin, from the file itself or its folder name, with author, category, tags and comments where the format stores them.
- **Listening**: play counts and recently played per user. A play counts after half the track or four minutes, for tracks over 30 seconds. Connect ListenBrainz with your user token, or Last.fm with your own free API key and secret; listens that fail are queued and sent later. Tokens are encrypted at rest (needs the `cryptography` package).
- **Plugin updates**: for each product in the Plugin ledger, set where its newest version is published (GitHub releases, a page with an optional pattern, an RSS/Atom feed, or by hand). **Check now** or a weekly check compares it with the installed version. Known open-source plugins come with a suggested source.
- **Offsite copies** (admins): needs rclone (included in the Docker images, or set `AUDIOTHECA_RCLONE` to its path) and remotes set up with `rclone config`. Each target copies or mirrors a library folder on a cron schedule, with an optional bandwidth limit and excludes, then checks sizes, checksums or every file read back. In mirror mode, deleted and replaced files are kept in `.audiotheca-deleted/<date>` at the destination. **Dry run** shows what would happen; a failed run sends a notification.

**Notes and markers** in the Library inspector are private to each user. Add markers or regions by time, import the cue points stored in a WAV file or an Audacity label file, and export them as CSV, Audacity labels, REAPER regions or a CUE sheet.

## Reports reference

All in `dedupe_reports/` with timestamp `YYYYMMDD_HHMM`. Copied to `{ROOT}/_dedupe_reports/` when writable.

| File | Contents |
| --- | --- |
| `Run_Summary_*.txt` | Counts, 7-Zip path, report index |
| `Restructure_Preview_*.md` | Human-readable plan |
| `Restructure_Plan_*.csv` | Full routing table |
| `Duplicate_Review_*.csv` | Duplicate groups |
| `Nested_Folder_Issues_*.csv` | Wrapper/nest issues |
| `Archive_Coexistence_*.csv` | Archive/installer/sibling findings |
| `Archive_Peek_*.csv` | Archive contents + verdicts |
| `Scene_Archive_Peek_*.csv` | Scene-hash archive identity |
| `Multipart_Archive_Diagnostic_*.csv` | part01 / gap / corrupt analysis |
| `Scene_Rename_Plan_*.csv` | Proposed hash → product renames |
| `Investigation_Breakdown_*.csv` | Investigation buckets |
| `Scan_Failures_*.csv` | Worker exceptions |
| `Library_Organization_Log_*.csv` | Live action log |
| `Library_Inventory_Dump_*.csv` | Full inventory (optional) |
| `Archive_Delete_Candidates_*.csv` | Redundant archives flagged for removal |
| `Hardlink_Plan_*.csv` | Identical-file hardlink candidates (`space_recovery.py`) |
| `Bloat_Report_*.csv` | Promo/redist/OS junk (`space_recovery.py`) |
| `decisions/approved_{stamp}.json` | UI duplicate keeper export |

---

## Configuration (10.0)

```python
ENGINE_VERSION = "10.0.0"
CACHE_SCHEMA = "9.7.1"
# Prefer env: AUDIOTHECA_LIBRARY_ROOT
ROOT_DIR = r"Z:\_software\_audio"   # default only — override for your system
DRY_RUN = True                     # Safe default; use --live when ready
```

CLI: `python main.py --dry-run`, `--live`, `--root PATH`. Environment: [Configuration](CONFIGURATION.md).

Other tunables (`MAX_WORKERS`, `PROBE_DEPTH`, `SCENE_AUTO_RENAME`, `ACTION_MODE`, …): `audiotheca/config.py` and [Install Guide](INSTALL.md).

---

## Typical workflow

```
Dry run → Review in UI or Run_Summary + Archive_Peek + Scene_Archive_Peek
       → Fix audiotheca/vendor_db.py; re-dry-run if needed
       → Stage 1 live: restructure (section approval)
       → Stage 2: scene renames (item approval)
       → Stage 3: move_redundant_archives_*.ps1
       → Stage 4: duplicate keepers via UI → approved.json
       → Review _delete-canidates
```

See [Quick User Guide](USER_GUIDE.md) for launch commands and troubleshooting.

---

## What Audiotheca is not

- Not a cloud marketplace or Soundminer replacement
- Acoustic near-dupes (Chromaprint) and optional AcoustID lookup are opt-in — default dedupe is still metadata fingerprint + sparse hash
- Not a real-time watcher
- Not a replacement for Soundminer UCS tooling (yet)
