# Review remediation status (2026-11-29 plan)

Canonical status for `docs/superpowers/plans/2026-11-29-audiotheca-full-review-remediation.md` (kept outside the repository). Branch `claude/project-thread-6irb2w`, PR cephyrixzyth/Audiotheca#51, based on `main` at `bbfb714`. The published `v1.1.0` tag is unchanged.

## Code: all 14 plan tasks plus follow-ups

| Area | State |
|---|---|
| Tasks 1–14 | Implemented with regression tests |
| Final whole-branch review | 0 critical; 4 important and 8 minor findings fixed with tests |
| Library root folder picker | Browse… on Scan path fields and first-run setup; native dialog in the desktop app |
| DrivePool (file IDs change on rename) | Moves and undo match by device + content there; verified on a real pool |
| Catalog signing key ACL (Windows) | Key now grants only the user, SYSTEM and Administrators; Windows test checks the effective ACL |

## Evidence at candidate `a00c70e`

| Check | Command | Result |
|---|---|---|
| Python suite (Windows 11, Python 3.14) | `python -m pytest tests/ -q` | 829 passed, 6 skipped (baseline at `bbfb714`: 780 passed, 5 skipped; the added skip is a POSIX-only lsof test) |
| UI unit / build / browser (Windows) | `npm test`, `npm run build`, `npm run test:e2e` | 64 passed, build OK, 35 passed |
| Linux CI | `.github/workflows/ci.yml` | Green on `a00c70e` |
| Portable acceptance | `python docs/reviews/2026-11-17/run_review_checks.py --repo .` | 17 passed (at `3a9a0d3`, source digest `a4d6c074…4f31`) |
| Release candidate (no publish) | Release workflow run 46572814344 on `a00c70e` | All four platforms built; sidecar health smoke passed on each; gate verified 8 assets, wrote SHA256SUMS; nothing published |
| Release gate negative case | Same workflow, run 46560014624 | Windows portable ZIP lacked its sidecars → Windows job failed → publish skipped (fixed in `a00c70e`) |
| Windows portable ZIP from the candidate | Extract, launch `Audiotheca.exe`, first dry-run scan, close, reopen | Sidecar healthy; scan `done`; clean shutdown (no processes left); run persisted after reopen |
| Cross-volume move + undo | C: → Z: (SMB NAS) and C: → E: (DrivePool), nested folder with read-only files | Moved, verified, undone; receipts `reversed` |
| Same-volume move + undo on DrivePool | E: → E: | OK |
| All-in-one container | `python deploy/unraid/smoke_all_in_one.py --build` | 8/8 (old entrypoint fails 5) |
| Compose modes | `python deploy/unraid/check_compose_modes.py` | direct, vpn, single OK |
| Cold vs incremental dry run (NAS) | Disposable appdata, `Z:\…\_audio-software-libraries\Audiority` (1,760 entries) | Identical audit (109 rows) and duplicate (14 rows) findings; cold 81 s / 12.3 MB read, incremental 70 s / 13.2 MB |

Candidate asset digests (run 46572814344):

```
b7698e5d96c104c2ca8118650cffd446dc98b57b42504bc812e14c93c05f093a  Audiotheca_1.1.0_x64_en-US.msi
2b67e7b7acf9711eb872c9020e6bb5036f37ab1efe53714871271a261a97deda  Audiotheca_1.1.0_x64-setup.exe
fdabe27af95f274e13efdcafdc74a628cc049b3b9ff78a21a02f4d49f3b3a797  Audiotheca-Portable-1.1.0-win64.zip
6446d1bfcacfeb736368255482780aa4d313b2c17da6bf954f406d6e5a30f4ae  Audiotheca_1.1.0_aarch64.dmg
1353cc28facf1a808a9d02748834051180f29c95febdfe98076b30adb8ab83ee  Audiotheca_1.1.0_x64.dmg
1e13fe213300c953f7628ae7082537f64b638b13955800da193c0914c8cd8b64  Audiotheca_1.1.0_amd64.AppImage
d1af54ad249bab0009f08279ab9dfacbc593bd3e7eca0812e1a62922d12821ee  Audiotheca_1.1.0_amd64.deb
b67b0dcf58431842dc29299148856a895e674061d369d38aa78d2fb0c73ab45a  Audiotheca-1.1.0-1.x86_64.rpm
```

These were built as version 1.1.0 (the app version was not bumped); a real release needs a new version and tag.

## Open release gates

| Gate | Why it is open |
|---|---|
| Version bump and tag | Rename the CHANGELOG `Unreleased` section and bump `ui/src-tauri/tauri.conf.json`, `ui/package.json` and the API version, then tag. Publishing is irreversible and waits for the owner |
| Windows MSI / NSIS install | Not installed on the owner's machine to avoid replacing the working install; the portable build was smoke-tested |
| macOS (Apple Silicon, Intel) and Linux packages | Built and sidecar-smoked in CI only; no hands-on install |
| Unraid test install (direct and VPN modes) | Needs an authorized test install and VPN account |
| Native reflink | No ReFS, APFS or btrfs volume available; unsupported filesystems preserve the original (tested) |
| Large-library incremental scan | The 1.7k-entry run above shows equal findings but little speed-up; a much larger share (`_impulse-responses`) did not finish its first walk within an hour over SMB, so incremental timing on large NAS trees is unmeasured |
