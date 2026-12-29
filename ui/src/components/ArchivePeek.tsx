import { useReviewDecision, WorkScope, WorkIssue } from "./ReviewWorkbench";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  confirmArchiveDelete,
  executeArchiveStaging,
  fetchArchiveFeedback,
  fetchArchivePeek,
  rejectArchiveVerdict,
  setArchiveKeeper,
} from "../api/client";
import type { ArchivePeekItem } from "../types";
import { Badge, Button, Kpi, VirtualTable } from "../ui";
import { useLibraryRoot } from "../hooks/useLibraryRoot";
import { pathKey } from "../utils/pathKey";
import { ArchiveDiffWizard } from "./ArchiveDiffWizard";
import {
  archiveExecuteRows,
  ExecuteResultsPanel,
  type ExecuteResultRow,
} from "./ExecuteResultsPanel";
import { PathLink } from "./PathLink";
import { useContextSidebar } from "./ContextSidebar";
import { count } from "../utils/format";
import { engineLabel } from "../utils/labels";

import { t } from "../i18n";
const VERDICT_LABELS: Record<string, string> = {
  MATCHES_EXTRACTED_FOLDER: "Matches extracted folder",
  NO_TOP_LEVEL_ARCHIVE: "No top-level archive",
  LOOKS_LIKE_PRODUCT: "Looks like product",
  NEEDS_7ZIP: "Needs 7-Zip",
  DISK_IMAGE_ISO: "ISO disk image",
  NO_MULTIPART_ARCHIVES: "Not multipart RAR",
  SINGLE_ARCHIVE_ONLY: "Single archive only",
  SCENE_CRACK_JUNK: "Scene / crack junk",
  UNKNOWN_CONTENT: "Unknown content",
};

function archiveKey(path: string) {
  return path.startsWith("/") && !path.startsWith("//") ? path : pathKey(path);
}

function verdictLabel(code: string): string {
  return VERDICT_LABELS[code] ?? engineLabel(code);
}

interface Props {
  stamp: string;
}

const PAGE_SIZE = 200;

export function ArchivePeek({ stamp }: Props) {
  const { ask, dialog } = useReviewDecision();
  const [loadError, setLoadError] = useState("");
  const [revision, setRevision] = useState(0);
  const libraryRoot = useLibraryRoot();
  const { query } = useContextSidebar();
  const [items, setItems] = useState<ArchivePeekItem[]>([]);
  const [total, setTotal] = useState(0);
  const [verdictCounts, setVerdictCounts] = useState<Record<string, number>>({});
  const [deleteFiles, setDeleteFiles] = useState(0);
  const [deleteMb, setDeleteMb] = useState(0);
  const [verdict, setVerdict] = useState("");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [rejected, setRejected] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Record<string, string>>({});
  const [keepers, setKeepers] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [diffRow, setDiffRow] = useState<ArchivePeekItem | null>(null);
  const [executeResults, setExecuteResults] = useState<ExecuteResultRow[]>([]);
  const [executeDryRun, setExecuteDryRun] = useState(true);
  const [executeSummary, setExecuteSummary] = useState<{ staged: number; failed: number } | null>(
    null,
  );

  // Approvals belong to one run: a response for a run the user has left is ignored.
  const feedbackStamp = useRef(stamp);
  feedbackStamp.current = stamp;
  const refreshFeedback = useCallback(async () => {
    const forStamp = stamp;
    const state = await fetchArchiveFeedback(forStamp);
    if (feedbackStamp.current !== forStamp) return;
    setRejected(state.rejected_archives ?? {});
    setConfirmed(state.confirmed_deletes ?? {});
    setKeepers(state.keeper_choice ?? {});
  }, [stamp]);

  useEffect(() => {
    setRejected({});
    setConfirmed({});
    setKeepers({});
    refreshFeedback().catch(() => undefined);
  }, [refreshFeedback]);

  // A new run, verdict or search starts at the first page.
  useEffect(() => setOffset(0), [stamp, verdict, query]);

  useEffect(() => {
    let current = true;
    setLoadError(""); setLoading(true);
    const timer = setTimeout(() => {
      fetchArchivePeek(stamp, {
        verdict: verdict || undefined,
        q: query || undefined,
        limit: PAGE_SIZE,
        offset,
      })
        .then((res) => {
          if (!current) return;
          if (offset > 0 && offset >= res.total) {
            // The result shrank under this page: step back to the last page that has rows.
            setOffset(Math.max(0, Math.floor((res.total - 1) / PAGE_SIZE) * PAGE_SIZE));
            return;
          }
          setItems(res.items);
          setTotal(res.total);
          setVerdictCounts(res.verdict_counts);
          setDeleteFiles(res.delete_candidate_files);
          setDeleteMb(res.delete_candidate_mb);
        })
        .catch((err: Error) => { if (current) { setLoadError(err.message); setItems([]); } })
        .finally(() => { if (current) setLoading(false); });
    }, query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [stamp, verdict, query, revision, offset]);

  async function handleReject(row: ArchivePeekItem) {
    try {
      await rejectArchiveVerdict(stamp, {
        archive_path: row.archive_path,
        archive_name: row.archive_name,
        item_name: row.item_name,
        reason: "not_redundant",
      });
      await refreshFeedback();
      setMsg(`Marked ${row.archive_name} as not redundant`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Reject failed");
    }
  }

  async function handleConfirm(row: ArchivePeekItem) {
    try {
      await confirmArchiveDelete(stamp, {
        archive_path: row.archive_path,
        archive_name: row.archive_name,
        item_name: row.item_name,
      });
      await refreshFeedback();
      setMsg(`Confirmed delete for ${row.archive_name}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Confirm failed");
    }
  }

  async function handleKeeper(row: ArchivePeekItem, keeper: "archive" | "folder") {
    try {
      await setArchiveKeeper(stamp, {
        archive_path: row.archive_path,
        keeper,
        archive_name: row.archive_name,
        item_name: row.item_name,
      });
      await refreshFeedback();
      setMsg(`Keeper set to ${keeper} for ${row.archive_name}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Keeper update failed");
    }
  }

  async function handleExecute(dryRun: boolean, confirmLive = false) {
    try {
      const res = await executeArchiveStaging(stamp, {
        dry_run: dryRun,
        confirm_live: confirmLive || undefined,
        root: libraryRoot || undefined,
      });
      if (!res.ok && !(res as { partial?: boolean }).partial && !res.results?.length) {
        setExecuteResults([]);
        setExecuteSummary(null);
        setMsg(res.error ?? "Confirm archive rows first, then preview staging");
        return;
      }
      setExecuteDryRun(dryRun);
      setExecuteResults(
        archiveExecuteRows(
          (res.results ?? []) as Array<{
            path: string;
            ok: boolean;
            dry_run?: boolean;
            staged_to?: string;
            multipart?: boolean;
            error?: string;
          }>,
          dryRun,
        ),
      );
      setExecuteSummary({ staged: res.staged, failed: res.failed });
      const partial = Boolean((res as { partial?: boolean }).partial);
      const outcome = partial ? "partial" : res.ok ? "ok" : "failed";
      setMsg(
        dryRun
          ? `Dry run (${outcome}): ${count(res.staged, "archive")} would stage to _delete-canidates`
          : `Live (${outcome}): ${count(res.staged, "archive")} staged (${res.failed} failed)`,
      );
      if (!dryRun) {
        await refreshFeedback();
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Execute failed");
    }
  }

  const confirmedCount = Object.keys(confirmed).length;

  return (
    <div className="review-workspace">
      {dialog}
      {loadError && <WorkIssue message={loadError} retry={() => setRevision(v => v + 1)} />}
      {diffRow && diffRow.extracted_folder && (
        <ArchiveDiffWizard
          stamp={stamp}
          row={diffRow}
          archivePath={diffRow.archive_path}
          folderPath={diffRow.extracted_folder}
          onDecision={() => refreshFeedback()} onClose={() => setDiffRow(null)}
        />
      )}
      <div className="kpi-grid u-mb-4" >
        <Kpi label={t("Report candidates")} value={deleteFiles} />
        <Kpi label={t("Potential space")} value={`${(deleteMb / 1024).toFixed(1)} GB`} />
        <Kpi label={t("Approved for staging")} value={confirmedCount} />
      </div>

      <WorkScope title={t("Stage approved archives")} detail={t("Compare an archive with its extracted folder before approving it. Staging moves approved archives into the configured staging folder. Multipart archives include their companion files.")}>
        <Button
          variant="secondary"
          title={t("Simulate staging approved archives to _delete-canidates without moving files")}
          onClick={() => void handleExecute(true)}
        >
          {t("Dry run")}
        </Button>
        <Button
          variant="danger"
          title={t("Move approved redundant archives to _delete-canidates on the library share")}
          onClick={() => ask({title: "Stage approved archives?", detail: `Move all ${confirmedCount} approved archive selections for run ${stamp}, including matches outside the current view.`,
            scope: <><strong>{t("Library")}</strong><p>{libraryRoot || t("Configured library root")}</p><ul>{Object.keys(confirmed).map(path => <li key={path}>{path}</li>)}</ul></>,
            writesFiles: true, action: "Stage approved archives", accept: () => handleExecute(false, true)})}
          disabled={confirmedCount === 0}
        >
          {t("Stage approved (")}{confirmedCount})
        </Button>
      </WorkScope>
      {msg && <p role="status" className="banner dry">{msg}</p>}

      {executeResults.length > 0 && (
        <ExecuteResultsPanel
          title={t("Archive staging results")}
          dryRun={executeDryRun}
          results={executeResults}
          staged={executeSummary?.staged}
          failed={executeSummary?.failed}
        />
      )}

      <div className="bucket-grid u-mb-4" >
        {Object.entries(verdictCounts).map(([name, count]) => (
          <button
            key={name}
            type="button"
            className={`bucket-chip ${verdict === name ? "active-chip" : ""}`}
            title={`Filter rows with verdict ${verdictLabel(name)}`}
            aria-pressed={verdict === name}
            onClick={() => setVerdict(name)}
          >
            {verdictLabel(name)}
            <strong>{count}</strong>
          </button>
        ))}
        <button
          type="button"
          className={`bucket-chip ${verdict === "" ? "active-chip" : ""}`}
          title={t("Show all archive verdicts")}
          aria-pressed={verdict === ""}
          onClick={() => setVerdict("")}
        >
          {t("All")}
        </button>
      </div>

      <div className="toolbar">
        <span className="count-muted">
          {loading ? <LoadingStatus /> : `${total} archive rows`}
        </span>
      </div>
      {total > PAGE_SIZE && (
        <nav className="toolbar" aria-label={t("Archive row pages")}>
          <Button variant="secondary" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
            {t("Previous")}
          </Button>
          <span>
            {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total} rows
          </span>
          <Button variant="secondary" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset(offset + PAGE_SIZE)}>
            {t("Next")}
          </Button>
        </nav>
      )}

      {items.length === 0 && !loading && !loadError && (
        <div className="empty">{t("No archive peek rows for this filter.")}</div>
      )}

      {items.length > 0 && (
        <VirtualTable
          items={items}
          colCount={6}
          estimateSize={80}
          header={
            <tr>
              <th>{t("Verdict")}</th>
              <th>{t("Item")}</th>
              <th>{t("Archive")}</th>
              <th>{t("Size")}</th>
              <th>{t("Extracted folder")}</th>
              <th>{t("Actions")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => {
            const isRejected = rejected[archiveKey(row.archive_path)] != null;
            const isConfirmed = confirmed[archiveKey(row.archive_path)] != null;
            const keeper = keepers[archiveKey(row.archive_path)];
            return (
              <tr key={archiveKey(row.archive_path)} {...rowAttrs}>
                <td>
                  <Badge
                    tone={row.verdict === "MATCHES_EXTRACTED_FOLDER" ? "ready" : "accent"}
                    title={row.verdict}
                  >
                    {verdictLabel(row.verdict)}
                  </Badge>
                  {isRejected && <Badge tone="accent">rejected</Badge>}
                  {isConfirmed && <Badge tone="ready">approved</Badge>}
                  {keeper && <Badge tone="accent">keep {keeper}</Badge>}
                </td>
                <td>
                  <div>{row.item_name}</div>
                  <PathLink path={row.item_path} secondaryPath={row.archive_path} dualPane />
                </td>
                <td>
                  <div>{row.archive_name}</div>
                  <PathLink path={row.archive_path} />
                </td>
                <td>{row.archive_size_mb != null ? `${row.archive_size_mb} MB` : "—"}</td>
                <td>{row.extracted_folder}</td>
                <td>
                  {row.extracted_folder ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      title={t("Compare archive listing vs extracted folder side by side")}
                      onClick={() => setDiffRow(row)}
                    >
                      {t("Compare contents")}
                    </Button>
                  ) : (
                    <span className="count-muted">—</span>
                  )}{" "}
                  {row.verdict === "MATCHES_EXTRACTED_FOLDER" && !isRejected && (
                    <details className="work-row-options"><summary>{t("File decisions")}</summary><div>
                      <Button
                        variant="secondary"
                        size="sm"
                        title={t("Mark this archive safe to delete — extracted folder is a match")}
                        disabled={isConfirmed || keeper === "archive"} onClick={() => void handleConfirm(row)}
                      >
                        {t("Approve staging")}
                      </Button>{" "}
                      <Button
                        variant="secondary"
                        size="sm"
                        title={t("Archive is not redundant — engine will skip it on future scans")}
                        onClick={() => void handleReject(row)}
                      >
                        {t("Not redundant")}
                      </Button>{" "}
                      <Button
                        variant="secondary"
                        size="sm"
                        title={t("Keep the extracted folder and prefer deleting the archive later")}
                        onClick={() => void handleKeeper(row, "folder")}
                      >
                        {t("Keep folder")}
                      </Button>{" "}
                      <Button
                        variant="secondary"
                        size="sm"
                        title={t("Protect this archive from staging")}
                        onClick={() => void handleKeeper(row, "archive")}
                      >
                        {t("Keep archive")}
                      </Button>
                    </div></details>
                  )}
                  {isRejected && <span className="count-muted">{t("Skipped next run")}</span>}
                </td>
              </tr>
            );
          }}
        />
      )}
    </div>
  );
}
