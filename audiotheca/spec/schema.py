"""Audiotheca architecture spec registry — 91 codes across 5 sections."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Literal

SpecStatus = Literal["done", "partial", "mvp"]


@dataclass(frozen=True)
class SpecEntry:
    code: str
    section: str
    title: str
    description: str
    status: SpecStatus
    module: str

    def to_dict(self) -> dict[str, str | None]:
        return asdict(self)


def _e(
    code: str,
    section: str,
    title: str,
    description: str,
    status: SpecStatus,
    module: str,
) -> SpecEntry:
    return SpecEntry(code, section, title, description, status, module)


SPEC_ENTRIES: tuple[SpecEntry, ...] = (
    # ── SYS-ING (16) ──
    _e("ISO-ENV", "SYS-ING", "Isolated engine environment", "Local site-packages loop before global imports", "done", "audiotheca/environment.py"),
    _e("NAT-BIN", "SYS-ING", "Native binaries", "Tauri + PyInstaller sidecars for Win/macOS/Linux", "done", "scripts/build_sidecars.py"),
    _e("DKR-TUN", "SYS-ING", "Docker VPN sidecar", "Gluetun compose profile and live compose probe", "done", "audiotheca/dkr_tun.py"),
    _e("PTH-MSK", "SYS-ING", "Path masking", "Template user path redaction for logs and API", "done", "audiotheca/path_mask.py"),
    _e("SYN-GEN", "SYS-ING", "Synthetic demo assets", "Mock library and seeded reports for walkthroughs", "done", "docs/demo"),
    _e("AIR-GAP", "SYS-ING", "Air-gap runtime", "Block outbound telemetry and remote sync", "done", "audiotheca/runtime_policy.py"),
    _e("TLM-PERF", "SYS-ING", "Host telemetry", "CPU, RAM, disk IOPS, thread count", "done", "audiotheca/system_metrics.py"),
    _e("TLM-STRG", "SYS-ING", "NAS storage telemetry", "Network mount latency and dual metrics", "done", "audiotheca/system_metrics.py"),
    _e("AUD-LOG", "SYS-ING", "Audit transaction ledger", "Immutable move/quarantine/override log", "done", "audiotheca/transaction_ledger.py"),
    _e("IO-THROT", "SYS-ING", "Scan I/O throttle", "Background scan worker and delay limits", "done", "audiotheca/scan_options.py"),
    _e("MNT-LSTN", "SYS-ING", "Library mount watcher", "Hot-swap and filesystem change listener", "done", "audiotheca/watcher.py"),
    _e("CTX-PROF", "SYS-ING", "Admin permission profile", "Elevation check for destructive operations", "done", "audiotheca/ctx_prof.py"),
    _e("SYM-AGG", "SYS-ING", "Virtual path aggregation", "Unified directory tree with persisted mappings", "done", "audiotheca/sym_agg.py"),
    _e("PTH-NRM", "SYS-ING", "Long path normalization", "Windows extended-length path prefix and safe open", "done", "audiotheca/pth_nrm.py"),
    _e("MMAP-ENG", "SYS-ING", "Lazy tree mapper", "Instant browse via scandir lazy iterator", "done", "audiotheca/mmap_eng.py"),
    _e("DRV-COOLDWN", "SYS-ING", "Drive spin-up cooldown", "Scan request queue wired to job runner", "done", "audiotheca/drv_cooldwn.py"),
    # ── AUD-PIP (23) ──
    _e("BWF-EXT", "AUD-PIP", "BWF metadata extract", "axml, bext, iXML header parsing", "done", "audiotheca/bwf_metadata.py"),
    _e("MTRK-COLLAPSE", "AUD-PIP", "Multitrack collapse", "Stem/session object grouping", "done", "audiotheca/multitrack_group.py"),
    _e("NST-ARC", "AUD-PIP", "Nested archive index", "In-memory layered archive listing", "done", "audiotheca/archive_nest.py"),
    _e("SCN-CLS", "AUD-PIP", "Scene class scanner", "Release group footprint heuristics", "done", "audiotheca/archive_peek.py"),
    _e("BTQ-FPT", "AUD-PIP", "Boutique fingerprints", "Independent developer auth pattern matching", "done", "audiotheca/btq_fpt.py"),
    _e("SFX-MAP", "AUD-PIP", "Studio BWF map", "Major sound library signature hints", "done", "audiotheca/bwf_metadata.py"),
    _e("ML-SIM", "AUD-PIP", "Spectral classifier", "Sonic category heuristics from name and WAV metadata", "done", "audiotheca/ml_sim.py"),
    _e("ACU-DEDUP", "AUD-PIP", "Acoustic dedupe", "Content-hash duplicate detection", "done", "audiotheca/reference_dedupe_engine.py"),
    _e("SIG-CAP", "AUD-PIP", "Signal capture", "Audio input device discovery bridge", "done", "audiotheca/sig_cap.py"),
    _e("SURR-DMUX", "AUD-PIP", "Surround demux", "5.1/7.1 layout from channel count and filename", "done", "audiotheca/surround_demux.py"),
    _e("WAV-CCH", "AUD-PIP", "Waveform cache", "Micro-waveform peak cache for preview UI", "done", "audiotheca/wav_cch.py"),
    _e("PKG-HRVST", "AUD-PIP", "Installer harvest", "MSI/EXE/PKG payload inspect and carve", "done", "audiotheca/pkg_hrvst.py"),
    _e("DAW-VAL", "AUD-PIP", "Plugin validator", "VST3/AAX/AU bundle structure validation", "done", "audiotheca/daw_val.py"),
    _e("DRP-ZONE", "AUD-PIP", "Drag-drop targets", "Cross-UI drop framework", "done", "ui/src/components"),
    _e("CARVE-STR", "AUD-PIP", "Binary string carve", "Extract URLs and version tokens from binaries", "done", "audiotheca/carve_str.py"),
    _e("CRC-DIAG", "AUD-PIP", "Archive CRC diagnose", "Zip/RAR/7z structural integrity check", "done", "audiotheca/archive_crc.py"),
    _e("HASH-EXT", "AUD-PIP", "Multi-hash verify", "MD5/SHA-256 file hashing", "done", "audiotheca/hash_ext.py"),
    _e("PROP-INJ", "AUD-PIP", "Property injection", "Sidecar .audiotheca.json tag metadata", "done", "audiotheca/prop_inj.py"),
    _e("UCS-MAP", "AUD-PIP", "UCS filename map", "Universal Category System alignment with labels", "done", "audiotheca/ucs_map.py"),
    _e("SIL-TRUNC", "AUD-PIP", "Silence trim", "Leading/trailing silence analysis on WAV files", "done", "audiotheca/sil_trunc.py"),
    _e("LUFS-NORM", "AUD-PIP", "LUFS normalize", "Integrated loudness measurement and gain suggestion", "done", "audiotheca/lufs_norm.py"),
    _e("BPM-DET", "AUD-PIP", "BPM detection", "Tempo from filename and duration heuristics", "done", "audiotheca/bpm_det.py"),
    _e("K-DET", "AUD-PIP", "Key detection", "Root pitch from filename patterns", "done", "audiotheca/k_det.py"),
    # ── AI-SEC (13) ──
    _e("MCP-LOOP", "AI-SEC", "MCP lookup loop", "Offline/online hybrid AI disambiguation", "done", "audiotheca/ai_lookup/mcp_loop.py"),
    _e("WEB-SPDR", "AI-SEC", "Web spider agent", "SearXNG-backed wiki/scene lookup", "done", "audiotheca/web_spdr.py"),
    _e("TAG-GEN", "AI-SEC", "AI tag generator", "NFO and release text tag extraction", "done", "audiotheca/tag_gen.py"),
    _e("NFO-PARSE", "AI-SEC", "NFO/readme parse", "Release detail text ingestion", "done", "audiotheca/ai_lookup/nfo_reader.py"),
    _e("CONF-CAT", "AI-SEC", "Confidence category", "Pending verification tier tagging", "done", "audiotheca/verification.py"),
    _e("STRIP-DATA", "AI-SEC", "Data anonymization", "Strip PII before external AI calls", "done", "audiotheca/ai_lookup/telemetry.py"),
    _e("LKP-CACHE", "AI-SEC", "Lookup cache", "Local metadata match cache", "done", "audiotheca/ai_lookup/cache.py"),
    _e("MAL-QRNT", "AI-SEC", "Malware quarantine", "Flagged payload isolation", "done", "audiotheca/malware_scanner.py"),
    _e("QRNT-RPR", "AI-SEC", "Quarantine repair", "Malicious block repair analysis via heuristics", "done", "audiotheca/qrnt_rpr.py"),
    _e("EXE-INTRCPT", "AI-SEC", "Execution interceptor", "Block unauthorized launch policy engine", "done", "audiotheca/exe_intrcpt.py"),
    _e("SHRED-ERASE", "AI-SEC", "Secure erase", "Multi-pass permanent file destruction", "done", "audiotheca/shred_erase.py"),
    _e("MEM-SCAN", "AI-SEC", "Memory scan", "Process allocation inspection via psutil", "done", "audiotheca/mem_scan.py"),
    _e("ANTI-PHONE", "AI-SEC", "Phone-home block", "Hosts file generator with vendor domains", "done", "audiotheca/anti_phone.py"),
    # ── LFC-ORCH (18) ──
    _e("SEMVER-SCN", "LFC-ORCH", "Semver scanner", "PE/plist version attribute read", "done", "audiotheca/version_verify.py"),
    _e("ASYM-UPD", "LFC-ORCH", "Asymmetric update check", "Manifest compare without host disclosure", "done", "audiotheca/version_verify.py"),
    _e("VNDR-LNK", "LFC-ORCH", "Vendor links", "Product page and docs URLs in registry", "done", "audiotheca/installation_registry.py"),
    _e("ARCH-ALRT", "LFC-ORCH", "Architecture alert", "Legacy Intel/Rosetta/ARM translation warnings", "done", "audiotheca/version_verify.py"),
    _e("DEP-EXT", "LFC-ORCH", "Dependency extract", "Session file missing asset catalog", "done", "audiotheca/session_parse.py"),
    _e("CLN-SWEEP", "LFC-ORCH", "Cleanup sweeper", "Orphaned sidecar and junk file scan", "done", "audiotheca/cln_sweep.py"),
    _e("ENV-YAML", "LFC-ORCH", "Environment YAML", "Multi-machine config blueprint export", "done", "audiotheca/environment.py"),
    _e("STG-ISOL", "LFC-ORCH", "Staging isolation", "Alternate staging root for trials", "done", "audiotheca/scan_options.py"),
    _e("NODE-SYNC", "LFC-ORCH", "Node sync", "Multi-workstation peer sync manifest", "done", "audiotheca/node_sync.py"),
    _e("DIST-SCAN", "LFC-ORCH", "Distributed scan", "Network worker hash shard assignment", "done", "audiotheca/dist_scan.py"),
    _e("CLD-CACHE", "LFC-ORCH", "Cloud cache", "Dropbox/Drive metadata cache on disk", "done", "audiotheca/cld_cache.py"),
    _e("STRG-TIER", "LFC-ORCH", "Storage tiering", "Hot/cold migration from mtime and size", "done", "audiotheca/strg_tier.py"),
    _e("S3-CONN", "LFC-ORCH", "S3 connector", "Object storage bucket list via boto3", "done", "audiotheca/s3_conn.py"),
    _e("NET-SAFE", "LFC-ORCH", "Network safe pause", "Pause/resume on link interruption", "done", "audiotheca/net_safe.py"),
    _e("XFER-BNDL", "LFC-ORCH", "Transfer bundle", "Self-contained workspace deployment zip export", "done", "audiotheca/xfer_bndl.py"),
    _e("PATH-RLOC", "LFC-ORCH", "Path relocation", "Win/mac project path translation with custom maps", "done", "audiotheca/path_rloc.py"),
    _e("CUE-LOG", "LFC-ORCH", "Cue log export", "Preview timestamp EDL/CSV export", "done", "audiotheca/cue_log.py"),
    _e("DAW-SIDE", "LFC-ORCH", "DAW sidecar plugin", "Plugin manifest and JUCE blueprint export", "done", "audiotheca/daw_side.py"),
    # ── UI-LOG (21) ──
    _e("CANVAS-DRG", "UI-LOG", "Canvas drag layout", "Free-form dashboard widget blocks", "done", "ui/src/components/ReorderableSections.tsx"),
    _e("REFLOW-DYN", "UI-LOG", "Dynamic reflow", "Dense grid reflow when sections toggle", "done", "ui/src/components/DashboardHome.tsx"),
    _e("AXIS-RESIZE", "UI-LOG", "Axis resize", "Canvas widget col/row span resize handles", "done", "ui/src/components/ReorderableSections.tsx"),
    _e("CLR-CLUS", "UI-LOG", "Clear placeholders", "Hide empty canvas gap cells until drag", "done", "ui/src/components/ReorderableSections.tsx"),
    _e("LBL-STD", "UI-LOG", "Label standard", "Unified phase and loop marker labels", "done", "ui/src/utils/scanDisplay.ts"),
    _e("ICON-BTN", "UI-LOG", "Icon buttons", "Minimal icon-only controls with focus", "done", "ui/src/App.css"),
    _e("HVR-HL", "UI-LOG", "Hover highlight", "Global low-latency hover states on controls", "done", "ui/src/App.css"),
    _e("WYSIWYG-THM", "UI-LOG", "Theme studio", "Visual contrast and accent customizer", "done", "ui/src/components/ThemeSwitcher.tsx"),
    _e("LOG-FIXED", "UI-LOG", "Fixed log height", "Internal scroll log wrapper", "done", "ui/src/components/ScanPanel.tsx"),
    _e("PHS-IND", "UI-LOG", "Phase indicators", "Active micro-phase loading animations", "done", "ui/src/components/PhaseProgressBar.tsx"),
    _e("LOG-FLTR", "UI-LOG", "Log level filter", "ALL/ERROR/WARNING/SCANNER toggles", "done", "ui/src/components/ScanPanel.tsx"),
    _e("LOG-SRCH", "UI-LOG", "Log search", "Live console line search", "done", "ui/src/components/ScanPanel.tsx"),
    _e("ETA-HUM", "UI-LOG", "Human ETA", "Duration formatting as 1h 23m 32s", "done", "ui/src/utils/scanDisplay.ts"),
    _e("MIX-MATX", "UI-LOG", "Output mixer matrix", "Multi-channel preview routing controls", "done", "ui/src/components/PreviewSessionPanel.tsx"),
    _e("WAV-TRIM", "UI-LOG", "Waveform trimmer", "In-UI non-destructive boundary trim", "done", "ui/src/components/AudioPreviewStrip.tsx"),
    _e("TMP-SYNC", "UI-LOG", "Tempo sync", "Preview BPM match to DAW project", "done", "ui/src/hooks/usePreviewSession.ts"),
    _e("KEY-PITCH", "UI-LOG", "Key pitch shift", "Real-time transposition during audition", "done", "ui/src/hooks/usePreviewSession.ts"),
    _e("AUTO-AUD", "UI-LOG", "Auto audition", "Playback on row focus/hover", "done", "ui/src/components/AudioPreviewStrip.tsx"),
    _e("BPRNT-SAVE", "UI-LOG", "Layout blueprint", "Save/load grid coordinate presets", "done", "ui/src/hooks/useLayoutPresets.ts"),
    _e("LOG-DEDUP", "UI-LOG", "Log deduplication", "Drop duplicate progress strings", "done", "ui/src/utils/scanDisplay.ts"),
    _e("TAG-PROP", "UI-LOG", "Tag propagation", "Background meta-tag batch sidecar writes", "done", "audiotheca/tag_prop.py"),
)

SPEC_BY_CODE: dict[str, SpecEntry] = {entry.code: entry for entry in SPEC_ENTRIES}


def list_entries(*, section: str | None = None) -> list[dict[str, str | None]]:
    rows = SPEC_ENTRIES if section is None else [e for e in SPEC_ENTRIES if e.section == section]
    return [entry.to_dict() for entry in rows]


def get_entry(code: str) -> SpecEntry | None:
    return SPEC_BY_CODE.get(code.upper())


def catalog_summary() -> dict[str, int | dict[str, int]]:
    by_status: dict[str, int] = {"done": 0, "partial": 0, "mvp": 0}
    by_section: dict[str, int] = {}
    for entry in SPEC_ENTRIES:
        by_status[entry.status] = by_status.get(entry.status, 0) + 1
        by_section[entry.section] = by_section.get(entry.section, 0) + 1
    return {
        "total": len(SPEC_ENTRIES),
        "by_status": by_status,
        "by_section": by_section,
    }
