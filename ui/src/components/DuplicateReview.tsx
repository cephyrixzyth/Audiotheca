import { useReviewDecision, WorkScope, WorkIssue } from "./ReviewWorkbench";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useEffect, useRef, useState } from "react";
import {
  addManualDuplicate,
  downloadDecisionsDownload,
  executeDuplicateStaging,
  fetchDecisions,
  fetchDuplicates,
  fetchLibraryRoots,
  fetchReferenceConfig,
  fetchReferenceExtras,
  feedbackExportDownload,
  rejectDuplicateGroup,
  runAcousticNearDupes,
  runReferenceDedupeEngine,
  saveReferenceConfig,
  runFuzzyPackDupes,
  saveDecisions,
  type DuplicateRejection,
  type DuplicateExecuteResponse,
  type ManualDuplicateFinding,
} from "../api/client";
import type { DuplicateGroup } from "../types";
import { Badge, Button, LabeledSelect, useToast } from "../ui";
import type { BadgeTone } from "../ui";
import { useLibraryRoot } from "../hooks/useLibraryRoot";
import { PathLink } from "./PathLink";
import { useContextSidebar } from "./ContextSidebar";
import { HoverMenu } from "./HoverMenu";
import {
  ExecuteResultsPanel,
  duplicateExecuteRows,
  type ExecuteResultRow,
} from "./ExecuteResultsPanel";
import { nearLaneHint, nearLaneTitle, type NearLane } from "../utils/nearLane";
import { dawUsageForPaths, type DawPathUsage } from "../api/features";
import { projectUsageLabel } from "../utils/projectUsage";
import { count } from "../utils/format";
import { engineLabel } from "../utils/labels";
import { KeeperRulesDialog } from "./review/KeeperRulesDialog";

import { t } from "../i18n";
interface Props {
  stamp: string;
}

const REJECT_LABELS: Record<string, string> = {
  bad_match: "Bad match",
  different_products: "Different products",
  wrong_vendor: "Wrong vendor",
  version_not_duplicate: "Version upgrade (not dupe)",
  other: "Other",
};

function dedupKeyFingerprint(dedupKey: string): string {
  const pipe = dedupKey.indexOf("|");
  return pipe >= 0 ? dedupKey.slice(pipe + 1) : dedupKey;
}

const CONFIDENCE_TONE: Record<string, BadgeTone> = {
  high: "high",
  medium: "medium",
  low: "review",
};

function confidenceTone(confidence: string): BadgeTone {
  return CONFIDENCE_TONE[confidence.toLowerCase()] ?? "neutral";
}

/** Human-readable names for the engine's duplicate group kinds. */
const GROUP_KIND_LABELS: Record<string, string> = {
  SAME_VERSION: "same product",
  VERSION_COEXIST: "different versions",
  IDENTICAL_CONTENT: "same files, renamed",
  NEAR_DUPLICATE: "nearly the same files",
  PARTIAL_COPY: "partial copy",
  ARCHIVE_EXTRACTED: "archive + extracted",
  SIZE_BLOCKED: "identical file",
  RENAMED_COPY: "identical file, renamed",
  REPACKED_ARCHIVE: "same pack, re-archived",
  reference_extra: "extra copy of reference",
};

const CONTENT_CHECK_LABELS: Record<string, string> = {
  MATCH: "bytes match",
  SAMPLED_MATCH: "sampled files match",
  LISTING_MATCH: "archive listing matches",
  NEAR_MATCH: "mostly the same",
  SUBSET: "one copy is incomplete",
  PARTIAL: "partly overlapping",
  DIFFERS: "contents differ",
  SKIPPED: "not verified",
};

export function DuplicateReview({ stamp }: Props) {
  const { ask, dialog } = useReviewDecision();
  const toast = useToast();
  const [revision, setRevision] = useState(0);
  /** Reloads the group list only, so a retry after a failed page keeps unsaved keeper picks. */
  const [listRevision, setListRevision] = useState(0);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [loadError, setLoadError] = useState("");
  const libraryRoot = useLibraryRoot();
  const { queue, updateQueue } = useContextSidebar();
  const { query, offset, confidence, hideRejected, showReferenceExtras } = queue;
  const previousQuery = useRef(query);
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [keepers, setKeepers] = useState<Record<string, string>>({});
  const [rejections, setRejections] = useState<DuplicateRejection[]>([]);
  const [manualFindings, setManualFindings] = useState<ManualDuplicateFinding[]>([]);
  const [rejectReasons, setRejectReasons] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [decisionsReady, setDecisionsReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [manualA, setManualA] = useState("");
  const [manualB, setManualB] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [referenceExtraKeys, setReferenceExtraKeys] = useState<Set<string>>(new Set());
  const [referenceExtraGroups, setReferenceExtraGroups] = useState(0);
  const [referenceRoots, setReferenceRoots] = useState<string[]>([]);
  const [referenceSaved, setReferenceSaved] = useState(false);
  const [referenceDraft, setReferenceDraft] = useState("");
  const [referenceRevision, setReferenceRevision] = useState(0);
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [referenceMsg, setReferenceMsg] = useState<string | null>(null);
  const [referenceScan, setReferenceScan] = useState<
    { count: number; truncated: boolean; extras: Array<{ full_path: string; reference_matches: string[] }> } | null
  >(null);
  const [executeResults, setExecuteResults] = useState<ExecuteResultRow[]>([]);
  const [executeDryRun, setExecuteDryRun] = useState(true);
  const [executeSummary, setExecuteSummary] = useState<{ staged: number; failed: number } | null>(
    null,
  );
  const [nearBusy, setNearBusy] = useState(false);
  const [nearMsg, setNearMsg] = useState<string | null>(null);
  const [nearLane, setNearLane] = useState<NearLane>("acoustic");
  const [nearGroups, setNearGroups] = useState<
    Array<{
      kind: string;
      similarity: number;
      paths: string[];
      count: number;
      cross_format?: boolean;
      exts?: string[];
      mode?: string;
    }>
  >([]);

  const [projectUsage, setProjectUsage] = useState<DawPathUsage["usage"]>({});

  const rejectedKeys = new Set(rejections.map((row) => row.dedup_key));

  // Flag copies that a DAW project still uses, so the keeper choice can avoid
  // breaking a session. Needs a project index (Plugin Ledger > DAW projects).
  useEffect(() => {
    const paths = Array.from(new Set(groups.flatMap((group) => group.members.map((member) => member.full_path)).filter(Boolean)));
    if (!paths.length) {
      setProjectUsage({});
      return;
    }
    let cancelled = false;
    dawUsageForPaths(paths)
      .then((res) => { if (!cancelled) setProjectUsage(res.usage ?? {}); })
      .catch(() => { if (!cancelled) setProjectUsage({}); });
    return () => { cancelled = true; };
  }, [groups]);

  useEffect(() => {
    if (!showReferenceExtras) {
      setReferenceExtraKeys(new Set());
      setReferenceExtraGroups(0);
      return;
    }
    const engineExtras = groups.filter(
      (group) => group.group_kind.toLowerCase() === "reference_extra",
    );
    if (engineExtras.length > 0) {
      setReferenceExtraKeys(new Set(engineExtras.map((group) => group.dedup_key)));
      setReferenceExtraGroups(engineExtras.length);
      return;
    }
    let cancelled = false;
    fetchReferenceConfig(stamp)
      .then((config) => {
        if (config.configured && config.reference_roots.length) {
          return fetchReferenceExtras(stamp, config.reference_roots);
        }
        return fetchLibraryRoots().then((res) => {
          const roots = res.roots?.length ? res.roots : libraryRoot ? [libraryRoot] : [];
          if (!roots.length) return null;
          return fetchReferenceExtras(stamp, roots);
        });
      })
      .then((res) => {
        if (cancelled || !res) return;
        setReferenceExtraKeys(new Set(res.items.map((item) => item.dedup_key)));
        setReferenceExtraGroups(res.reference_extra_groups);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [stamp, showReferenceExtras, libraryRoot, groups, referenceRevision]);

  // The reference folder editor shows the saved list, or the library roots until one is saved.
  useEffect(() => {
    if (!showReferenceExtras) return;
    let cancelled = false;
    fetchReferenceConfig(stamp)
      .then(async (config) => {
        const saved = config.configured && config.reference_roots.length > 0;
        const roots = saved
          ? config.reference_roots
          : await fetchLibraryRoots().then((res) => (res.roots?.length ? res.roots : libraryRoot ? [libraryRoot] : []));
        if (cancelled) return;
        setReferenceRoots(roots);
        setReferenceSaved(saved);
        setReferenceDraft(roots.join("\n"));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [stamp, showReferenceExtras, libraryRoot, referenceRevision]);

  const draftRoots = () => [...new Set(referenceDraft.split("\n").map((line) => line.trim()).filter(Boolean))];

  async function handleSaveReferenceRoots() {
    const roots = draftRoots();
    if (!roots.length) {
      setReferenceMsg("Enter at least one reference folder.");
      return;
    }
    setReferenceBusy(true);
    setReferenceMsg(null);
    try {
      const saved = await saveReferenceConfig(stamp, { reference_roots: roots, reference_mode: "keep_reference" });
      setReferenceRoots(saved.reference_roots);
      setReferenceSaved(true);
      setReferenceMsg(`Saved ${count(saved.reference_roots.length, "reference folder")} for this run.`);
      setReferenceRevision((value) => value + 1);
    } catch (err) {
      setReferenceMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setReferenceBusy(false);
    }
  }

  async function handleCheckReferenceFolders() {
    const references = draftRoots();
    if (!references.length) {
      setReferenceMsg("Enter at least one reference folder.");
      return;
    }
    setReferenceBusy(true);
    setReferenceMsg(null);
    try {
      const library = await fetchLibraryRoots();
      const scanRoots = library.roots?.length ? library.roots : libraryRoot ? [libraryRoot] : [];
      if (!scanRoots.length) throw new Error("Set a library root before checking reference folders.");
      const res = await runReferenceDedupeEngine({ reference_roots: references, scan_roots: scanRoots });
      setReferenceScan({ count: res.extra_count, truncated: !!res.truncated, extras: res.extras.slice(0, 50) });
    } catch (err) {
      setReferenceMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setReferenceBusy(false);
    }
  }

  useEffect(() => {
    let current = true;
    setDecisionsReady(false); setDirty(false);
    fetchDecisions(stamp).then((res) => {
      if (!current) return;
      const chosen = res.keepers ?? res.decisions ?? {};
      setKeepers(chosen);
      setSavedCount(Object.keys(chosen).length);
      setDecisionsReady(true);
      setRejections(res.rejections ?? []);
      setManualFindings(res.manual_findings ?? []);
      setRejectReasons(res.reject_reasons ?? Object.keys(REJECT_LABELS));
    }).catch((e: Error) => { if (current) setLoadError(e.message); });
    return () => { current = false; };
  }, [stamp, revision]);

  useEffect(() => {
    let current = true;
    setLoadError(""); setLoading(true);
    const queryChanged = previousQuery.current !== query;
    previousQuery.current = query;
    const timer = setTimeout(() => {
      fetchDuplicates(stamp, {
        confidence: confidence || undefined,
        q: query || undefined,
        limit: 100, offset,
      })
        .then((res) => {
          if (!current) return;
          if (offset && offset >= res.total) {
            updateQueue({ offset: Math.max(0, Math.floor((res.total - 1) / 100) * 100) });
          }
          setGroups(res.groups);
          setTotal(res.total);
        })
        .catch((err: Error) => {
          if (current) {
            setGroups([]);
            setTotal(0);
            setLoadError(err.message);
          }
        })
        .finally(() => { if (current) setLoading(false); });
    }, query && queryChanged ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [stamp, confidence, query, offset, updateQueue, revision, listRevision]);

  // Results from another run's previews and near-duplicate passes do not describe this one.
  useEffect(() => {
    setNearGroups([]);
    setNearMsg(null);
    setExecuteResults([]);
    setExecuteSummary(null);
    setActionMsg(null);
    setSaveMsg(null);
  }, [stamp]);

  function pickKeeper(dedupKey: string, path: string) {
    setKeepers((prev) => {
      const next = { ...prev };
      if (next[dedupKey] === path) delete next[dedupKey];
      else next[dedupKey] = path;
      return next;
    });
    setDirty(true);
    setSaveMsg(null);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const res = await saveDecisions(stamp, keepers);
      setSavedCount(res.count);
      setDirty(Boolean(res.unresolved?.length));
      setSaveMsg(res.unresolved?.length
        ? `Saved ${res.count}. Review missing or changed groups: ${res.unresolved.join(", ")}`
        : `Saved ${count(res.count, "keeper decision")}`);
      toast({ message: `Saved ${count(res.count, "keeper decision")}.`, tone: "success" });
    } catch (err) {
      setSaveMsg(err instanceof Error ? err.message : "Could not save decisions");
    } finally {
      setSaving(false);
    }
  }

  async function handleReject(group: DuplicateGroup, reason: string) {
    ask({ title: REJECT_LABELS[reason] ?? reason, detail: group.dedup_key, action: "Save rejection", fields: [{ label: "Review note (optional)", optional: true }], accept: async ([note]) => {
    const fingerprint = dedupKeyFingerprint(group.dedup_key);
    await rejectDuplicateGroup(stamp, {
      dedup_key: group.dedup_key,
      paths: group.members.map((member) => member.full_path),
      fingerprint,
      reason,
      note,
    });
    setRejections((prev) => [
      ...prev.filter((row) => row.dedup_key !== group.dedup_key),
      {
        dedup_key: group.dedup_key,
        paths: group.members.map((member) => member.full_path),
        fingerprint,
        reason,
        note,
      },
    ]);
    // Only a dropped keeper changes the saved plan; a group without one needs no new save.
    if (keepers[group.dedup_key]) {
      setKeepers((prev) => {
        const next = { ...prev };
        delete next[group.dedup_key];
        return next;
      });
      setDirty(true);
    }
    setActionMsg(`Marked "${group.dedup_key}" as bad match — engine will skip on next scan`);
    }});
  }

  async function handlePreviewDeletes() {
    const res: DuplicateExecuteResponse = await executeDuplicateStaging(stamp, {
      dry_run: true,
      root: libraryRoot,
    });
    if (!res.ok && !res.results?.length) {
      setExecuteResults([]);
      setExecuteSummary(null);
      setActionMsg(res.error ?? "Save keeper decisions first, then preview staging");
      return;
    }
    setExecuteDryRun(true);
    setExecuteResults(duplicateExecuteRows(res.results ?? [], true));
    setExecuteSummary({ staged: res.staged, failed: res.failed });
    setActionMsg(
      `Preview: ${res.staged} copies would move to staging` +
        (res.failed ? ` (${res.failed} failed)` : "") +
        (res.in_projects ? `. ${res.in_projects} of them are used by DAW projects` : ""),
    );
    return res;
  }

  async function confirmStageDeletes() {
    // A dry run first, so the confirmation can name copies that projects still use,
    // including groups outside the loaded page.
    let inProjects = 0;
    let examples: string[] = [];
    try {
      const preview = await executeDuplicateStaging(stamp, { dry_run: true, root: libraryRoot });
      const used = (preview.results ?? []).filter((row) => row.ok && row.used_by_projects);
      inProjects = preview.in_projects ?? used.length;
      examples = Array.from(new Set(used.flatMap((row) => row.projects ?? []))).slice(0, 5);
    } catch {
      // The live request reports its own errors; the warning is best effort.
    }
    ask({title: "Stage duplicate copies?", detail: `Saved decisions for ${count(savedCount, "group")} in run ${stamp} apply, including groups outside this page. Their chosen keepers stay in place.`,
      scope: <><strong>{t("Library")}</strong><p>{libraryRoot || t("Configured library root")}</p>
        {inProjects > 0
          ? <p role="alert" className="work-dialog-warning">{inProjects} {inProjects === 1 ? t("copy is") : t("copies are")}{" "}{t("used by DAW projects")}{examples.length ? ` (${examples.join(", ")})` : ""}{t(". Those projects will report missing files until you point them at the keeper or restore the copy.")}</p>
          : <p>{t("Preview staging to inspect the destination for each copy.")}</p>}</>,
      writesFiles: true, action: "Stage copies", accept: handleStageDeletes});
  }

  async function handleStageDeletes() {
    const res: DuplicateExecuteResponse = await executeDuplicateStaging(stamp, {
      dry_run: false,
      confirm_live: true,
      root: libraryRoot,
    });
    if (!res.ok && !res.results?.length) {
      setExecuteResults([]);
      setExecuteSummary(null);
      setActionMsg(res.error ?? `Staging failed (${res.failed} errors)`);
      return;
    }
    setExecuteDryRun(false);
    setExecuteResults(duplicateExecuteRows(res.results ?? [], false));
    setExecuteSummary({ staged: res.staged, failed: res.failed });
    const firstError = res.results?.find((row) => !row.ok)?.error;
    setActionMsg(
      `Staged ${res.staged} copies in ${res.delete_dir ?? "the staging folder"}` +
        (res.failed ? `. ${res.failed} failed${firstError ? `: ${firstError}` : ""}` : ""),
    );
  }

  async function handleManualSubmit() {
    if (!manualA.trim() || !manualB.trim()) return;
    await addManualDuplicate(stamp, {
      path_a: manualA.trim(),
      path_b: manualB.trim(),
      note: manualNote.trim(),
    });
    setManualFindings((prev) => [
      ...prev,
      { path_a: manualA.trim(), path_b: manualB.trim(), note: manualNote.trim() },
    ]);
    setManualA("");
    setManualB("");
    setManualNote("");
    setShowManual(false);
    setActionMsg("Manual duplicate finding recorded for backend refinement");
  }

  async function handleAcousticNearDupes() {
    const paths = Array.from(
      new Set(
        groups.flatMap((group) => group.members.map((member) => member.full_path)).filter(Boolean),
      ),
    ).slice(0, 500);
    if (paths.length < 2) {
      setNearMsg("Need at least two member paths from loaded duplicate groups");
      setNearGroups([]);
      return;
    }
    setNearBusy(true);
    setNearMsg(null);
    setNearLane("acoustic");
    try {
      const res = await runAcousticNearDupes(paths);
      setNearGroups(res.groups ?? []);
      setNearMsg(
        `Acoustic near-dupes: ${count(res.group_count, "group")} from ${res.fingerprinted}/${res.scanned} fingerprinted`,
      );
    } catch (err) {
      setNearGroups([]);
      setNearMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setNearBusy(false);
    }
  }

  async function handleFuzzyPackDupes() {
    const paths = Array.from(
      new Set(
        groups.flatMap((group) => group.members.map((member) => member.full_path)).filter(Boolean),
      ),
    ).slice(0, 200);
    if (paths.length < 2) {
      setNearMsg("Need at least two member paths for fuzzy pack compare");
      setNearGroups([]);
      return;
    }
    setNearBusy(true);
    setNearMsg(null);
    setNearLane("fuzzy");
    try {
      const res = await runFuzzyPackDupes(paths, 70);
      const mapped = (res.groups ?? []).map((group) => ({
        kind: "fuzzy",
        similarity: Number(group.fuzzy_score ?? 70) / 100,
        paths: (group.paths as string[]) ?? [],
        count: Number(group.count ?? (group.paths as string[] | undefined)?.length ?? 0),
        mode: String(group.fuzzy_engine ?? "fuzzy"),
        cross_format: false,
      }));
      setNearGroups(mapped);
      setNearMsg(`Fuzzy pack dupes: ${count(res.group_count, "group")} from ${res.scanned} files`);
    } catch (err) {
      setNearGroups([]);
      setNearMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setNearBusy(false);
    }
  }

  const visibleGroups = hideRejected
    ? groups.filter((group) => !rejectedKeys.has(group.dedup_key))
    : groups;
  const filteredGroups = showReferenceExtras
    ? visibleGroups.filter(
        (group) =>
          group.group_kind.toLowerCase() === "reference_extra" ||
          referenceExtraKeys.has(group.dedup_key),
      )
    : visibleGroups;
  const decidedCount = Object.keys(keepers).length;

  return (
    <div className="review-workspace">
      {dialog}
      <KeeperRulesDialog
        stamp={stamp}
        open={rulesOpen}
        onClose={() => setRulesOpen(false)}
        onApplied={(res) => {
          setRevision((v) => v + 1);
          const previous = res.previous ?? {};
          toast({
            tone: "success",
            message: `Chose keepers in ${count(res.summary.chosen, "group")} by rule.`,
            undo: async () => {
              await saveDecisions(stamp, previous);
              setRevision((v) => v + 1);
            },
          });
        }}
      />
      <WorkScope title={t("Choose which copy to keep")} detail={t("Compare each group and save one keeper. Preview the saved plan to see the other copies that would move to staging.")}>
        <Button
          variant="primary"
          disabled={!dirty || !decisionsReady || saving}
          title={t("Persist keeper choices to approved.json for staging")}
          onClick={() => void handleSave()}
        >
          {t("Save decisions")}
        </Button>
        <Button
          variant="secondary"
          disabled={!decisionsReady || dirty || saving}
          title={dirty ? t("Save or undo your manual choices first") : t("Pick a keeper in every group from an ordered list of rules")}
          onClick={() => setRulesOpen(true)}
        >
          {t("Choose keepers by rule…")}
        </Button>
        <Button
          variant="secondary"
          disabled={!decisionsReady || dirty || savedCount === 0 || saving}
          title={t("Simulate moving non-keeper copies to _delete-canidates")}
          onClick={() => void handlePreviewDeletes().catch((err: Error) => setActionMsg(err.message))}
        >
          {t("Dry run")}
        </Button>
        <Button
          variant="danger"
          disabled={!decisionsReady || dirty || savedCount === 0 || saving}
          title={t("Move non-keeper duplicates to _delete-canidates on disk")}
          onClick={() => void confirmStageDeletes().catch((err: Error) => setActionMsg(err.message))}
        >
          {t("Stage deletes")}
        </Button>
      </WorkScope>
      {loadError && <WorkIssue message={loadError} retry={() => {
        setListRevision((v) => v + 1);
        // Decisions are only fetched again when they never loaded; reloading them would drop unsaved picks.
        if (!decisionsReady) setRevision((v) => v + 1);
      }} />}
      {total > 100 && <nav className="toolbar" aria-label={t("Duplicate group pages")}>
        <Button variant="secondary" disabled={!offset} onClick={() => updateQueue({ offset: offset - 100 })}>{t("Previous")}</Button>
        <span>{offset + 1}–{Math.min(offset + 100, total)} of {count(total, "group")}</span>
        <Button variant="secondary" disabled={offset + 100 >= total} onClick={() => updateQueue({ offset: offset + 100 })}>{t("Next")}</Button>
      </nav>}
      <div className="toolbar">
        <LabeledSelect
          label={t("Confidence")}
          labelTitle="Filter duplicate groups by engine confidence score"
          value={confidence}
          onChange={(e) => updateQueue({ confidence: e.target.value, offset: 0 })}
        >
          <option value="">{t("All")}</option>
          <option value="HIGH">{t("High")}</option>
          <option value="MEDIUM">{t("Medium")}</option>
          <option value="LOW">{t("Low")}</option>
        </LabeledSelect>
        <label className="checkbox-label" title={t("Hide groups you marked as bad matches")}>
          <input
            type="checkbox"
            checked={hideRejected}
            onChange={(e) => updateQueue({ hideRejected: e.target.checked })}
          />
          {t("Hide bad matches")}
        </label>
        <button
          type="button"
          className={`bucket-chip ${showReferenceExtras ? "active" : ""}`.trim()}
          title={t("Show duplicate groups that also exist under configured reference library roots")}
          aria-pressed={showReferenceExtras}
          onClick={() => updateQueue({ showReferenceExtras: !showReferenceExtras })}
        >
          {t("Reference extras")}
          {showReferenceExtras && referenceExtraGroups > 0 ? ` (${referenceExtraGroups})` : ""}
        </button>
        <span className="count-muted">
          {loading
            ? <LoadingStatus />
            : `${count(total, "group")} · ${count(decidedCount, "keeper")} · ${rejections.length} rejected · ${manualFindings.length} manual`}
        </span>
      </div>
      <details className="work-disclosure"><summary>{t("Find similar items and export feedback")}</summary><div className="toolbar">
        <Button
          variant="ghost"
          title={t("Report a duplicate pair the engine missed — feeds next-scan tuning")}
          onClick={() => setShowManual((v) => !v)}
        >
          {t("Report manual dupe")}
        </Button>
        <Button
          variant="ghost"
          disabled={nearBusy || groups.length === 0}
          title={t("Chromaprint / heuristic near-dupe pass across loaded group members (cross-format)")}
          onClick={() => void handleAcousticNearDupes()}
        >
          {nearBusy ? t("Near-dupes…") : t("Acoustic near-dupes")}
        </Button>
        <Button
          variant="ghost"
          disabled={nearBusy || groups.length === 0}
          title={t("ssdeep/TLSH/rolling fuzzy similarity for installer/pack near-dupes")}
          onClick={() => void handleFuzzyPackDupes()}
        >
          {nearBusy ? t("Fuzzy…") : t("Fuzzy pack dupes")}
        </Button>
        <Button variant="ghost" onClick={() => void feedbackExportDownload(stamp)}>
          {t("Export feedback CSV")}
        </Button>
        {savedCount > 0 && (
          <Button variant="ghost" onClick={() => void downloadDecisionsDownload(stamp)}>
            approved.json
          </Button>
        )}
      </div></details>

      {showReferenceExtras && (
        <section className="reference-roots-panel" aria-label={t("Reference libraries")}>
          <p className="count-muted">
            {referenceSaved
              ? `Reference folders saved for this run: ${referenceRoots.length}.`
              : t("No reference folders saved for this run. The library roots are used until you save a list.")}
            {" "}{t("Files outside these folders that match a reference file by name, size and date count as reference extras.")}
          </p>
          <label className="reference-roots-field">
            <span>{t("Reference folders, one per line")}</span>
            <textarea rows={Math.min(6, Math.max(2, draftRoots().length + 1))} value={referenceDraft}
              onChange={(event) => setReferenceDraft(event.target.value)} spellCheck={false} />
          </label>
          <div className="toolbar">
            <Button variant="primary" size="sm" disabled={referenceBusy} onClick={() => void handleSaveReferenceRoots()}>
              {t("Save for this run")}
            </Button>
            <Button variant="ghost" size="sm" disabled={referenceBusy}
              title={t("Walk the library now and list files that duplicate a file in the reference folders, without a new scan")}
              onClick={() => void handleCheckReferenceFolders()}>
              {referenceBusy ? t("Checking…") : t("Check library now")}
            </Button>
          </div>
          {referenceMsg && <div className="banner dry" role="status">{referenceMsg}</div>}
          {referenceScan && (
            <div className="reference-scan-results" role="status">
              <p>
                {referenceScan.count === 0
                  ? t("No library files outside the reference folders duplicate a reference file.")
                  : `${referenceScan.count}${referenceScan.truncated ? "+" : ""} ${referenceScan.count === 1 && !referenceScan.truncated ? "library file duplicates" : "library files duplicate"} a reference file${referenceScan.count > referenceScan.extras.length ? `. Showing the first ${referenceScan.extras.length}` : ""}.`}
              </p>
              {referenceScan.extras.length > 0 && (
                <ul>
                  {referenceScan.extras.map((row) => (
                    <li key={row.full_path}>
                      <PathLink path={row.full_path} />
                      {row.reference_matches[0] && <span className="count-muted"> matches <PathLink path={row.reference_matches[0]} /></span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {saveMsg && <div className="banner dry" role="status">{saveMsg}</div>}
      {actionMsg && <div className="banner review" role="status">{actionMsg}</div>}
      {nearMsg && <div className="banner dry">{nearMsg}</div>}

      {nearGroups.length > 0 && (
        <section className="near-dupe-lane" aria-label={nearLaneTitle(nearLane)}>
          <h3>{nearLaneTitle(nearLane)}</h3>
          <p className="count-muted">{nearLaneHint(nearLane)}</p>
          {nearGroups.map((group, index) => (
            <article key={`${group.kind}-${index}-${group.paths[0]}`} className="dupe-card">
              <header>
                <h3>
                  {group.kind} · {(group.similarity * 100).toFixed(0)}%
                </h3>
                <Badge>{group.mode ?? "acoustic"}</Badge>
                {group.cross_format ? <Badge tone="ready">cross-format</Badge> : null}
                {group.exts?.length ? (
                  <span className="count-muted">{group.exts.join(", ")}</span>
                ) : null}
              </header>
              {group.paths.map((path) => (
                <div key={path} className="member-row">
                  <PathLink path={path} />
                </div>
              ))}
            </article>
          ))}
        </section>
      )}

      {executeResults.length > 0 && (
        <ExecuteResultsPanel
          title={t("Duplicate staging results")}
          dryRun={executeDryRun}
          results={executeResults}
          staged={executeSummary?.staged}
          failed={executeSummary?.failed}
        />
      )}

      {showManual && (
        <div className="manual-panel">
          <h3>{t("Report a duplicate the engine missed")}</h3>
          <p className="count-muted">
            {t("Exported to feedback CSV / engine hints for next scan tuning.")}
          </p>
          <label>
            {t("Path A")}
            <input value={manualA} onChange={(e) => setManualA(e.target.value)} placeholder={t("Z:\\...\\ProductA")} />
          </label>
          <label>
            {t("Path B")}
            <input value={manualB} onChange={(e) => setManualB(e.target.value)} placeholder={t("Z:\\...\\ProductB")} />
          </label>
          <label>
            {t("Note")}
            <input value={manualNote} onChange={(e) => setManualNote(e.target.value)} placeholder={t("Why these are dupes")} />
          </label>
          <Button variant="primary" disabled={!manualA.trim() || !manualB.trim()} onClick={() => void handleManualSubmit().catch((err: Error) => setActionMsg(err.message))}>
            {t("Submit finding")}
          </Button>
        </div>
      )}

      {!loadError && !loading && filteredGroups.length === 0 && (
        <div className="empty">
          {showReferenceExtras
            ? t("No reference-extra duplicate groups for configured library roots.")
            : t("No duplicate groups match your filters.")}
        </div>
      )}

      {filteredGroups.map((group) => {
        const rejected = rejectedKeys.has(group.dedup_key);
        return (
          <article
            key={group.dedup_key}
            className={`dupe-card ${rejected ? "rejected-card" : ""}`}
          >
            <header>
              <h3>{group.dedup_key}</h3>
              <Badge tone={confidenceTone(group.confidence)}>{group.confidence}</Badge>
              <Badge tone="accent" title={group.group_kind}>
                {GROUP_KIND_LABELS[group.group_kind] ?? engineLabel(group.group_kind)}
              </Badge>
              {group.content_check && (
                <span className="count-muted" title={t("Content verification result")}>
                  {t("Check:")}{" "}{CONTENT_CHECK_LABELS[group.content_check] ?? engineLabel(group.content_check).toLowerCase()}
                </span>
              )}
              {keepers[group.dedup_key] && <Badge tone="ready">{t("keeper set")}</Badge>}
              {rejected && <Badge tone="review">{t("bad match")}</Badge>}
              <HoverMenu
                actions={rejectReasons.map((reason) => ({
                  id: reason,
                  label: REJECT_LABELS[reason] ?? reason,
                  tone: reason === "bad_match" ? "danger" : undefined,
                  onClick: () => void handleReject(group, reason),
                }))}
              >
                <button type="button" className="row-actions-trigger" aria-label={t("Mark bad match")}>
                  ⋮
                </button>
              </HoverMenu>
            </header>
            {group.evidence && <p className="dupe-evidence count-muted">{group.evidence}</p>}
            {group.members.map((member) => {
              const isKeeper = keepers[group.dedup_key] === member.full_path;
              const isSuggested = member.recommendation === "KEEP";
              const usage = projectUsage[member.full_path];
              const discarding = Boolean(keepers[group.dedup_key]) && !isKeeper;
              return (
                <div
                  key={member.full_path}
                  className={`member-row ${isKeeper ? "keeper-selected" : ""}`}
                >
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!decisionsReady || saving || rejected}
                    active={isKeeper} aria-pressed={isKeeper} aria-label={`${isKeeper ? "Clear keeper" : "Keep"} ${member.item_name} at ${member.full_path}`}
                    onClick={() => pickKeeper(group.dedup_key, member.full_path)}
                    title={isKeeper ? t("Clear keeper choice") : t("Mark as keeper")}
                  >
                    {isKeeper ? t("Keeper") : t("Keep copy")}
                  </Button>
                  <div>
                    <div>
                      <strong>{member.item_name}</strong>{" "}
                      <span className="count-muted">({member.section})</span>
                      {isSuggested && !isKeeper && (
                        <span className="rec">{t("engine pick")}</span>
                      )}
                      {usage && (
                        <>
                          {" "}
                          <Badge
                            tone={discarding ? "review" : "neutral"}
                            title={projectUsageLabel(usage.count, usage.projects)}
                          >
                            in {usage.count} project{usage.count === 1 ? "" : "s"}
                          </Badge>
                        </>
                      )}
                    </div>
                    <PathLink path={member.full_path} />
                  </div>
                  <span>{member.size_mb != null ? `${member.size_mb} MB` : "—"}</span>
                </div>
              );
            })}
          </article>
        );
      })}
    </div>
  );
}
