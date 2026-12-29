import { WorkIssue, WorkScope } from "./ReviewWorkbench";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useEffect, useState } from "react";
import {
  compareRuns,
  fetchCacheHits,
  fetchCoexistence,
  fetchCoverageGaps,
  fetchInventory,
  fetchNestedIssues,
  fetchProbeTruncations,
  fetchScanFailures,
  fetchSkipImpact,
  fetchSkippedItems,
  invalidateCache,
  queueSkippedInvestigation,
  rescanPaths,
} from "../api/client";
import type {
  CacheHitItem,
  CoexistenceItem,
  CoverageGapItem,
  InventoryItem,
  NestedIssueItem,
  ProbeTruncationItem,
  RunComparison,
  RunListItem,
  ScanFailureItem,
  SkipPhaseImpact,
  SkippedItem,
} from "../types";
import { Button, LabeledSelect, Tabs, VirtualTable } from "../ui";
import { PathLink } from "./PathLink";
import { useContextSidebar } from "./ContextSidebar";
import { count } from "../utils/format";
import { engineLabel } from "../utils/labels";

import { t } from "../i18n";
interface Props {
  stamp: string;
  runs: RunListItem[];
}

type SubView =
  | "hub"
  | "failures"
  | "coverage"
  | "cache"
  | "nested"
  | "coexistence"
  | "inventory"
  | "truncations"
  | "compare";

const REASON_LABELS: Record<string, string> = {
  SCAN_FAILED: "Scan failed",
  CACHE_HIT: "Cache hit",
  LOOSE_FILE: "Loose file",
  LOOSE_ARCHIVE: "Loose archive",
  NOT_A_TARGET: "Not a target",
  NESTED_NOT_TARGET: "Nested not target",
  CONTENT_CHECK_SKIPPED: "Content check skipped",
  FEEDBACK_SKIPPED: "Feedback skipped",
  SKIPPED_BY_USER: "Skipped by user",
};

export function SkippedFiles({ stamp, runs }: Props) {
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState("");
  const { query } = useContextSidebar();
  const [view, setView] = useState<SubView>("hub");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [skipped, setSkipped] = useState<SkippedItem[]>([]);
  const [total, setTotal] = useState(0);
  const pageKey = JSON.stringify([view, stamp, query, reason]);
  const [page, setPage] = useState({ key: "", offset: 0 });
  const offset = page.key === pageKey ? page.offset : 0;
  const limit = 500;
  const [counts, setCounts] = useState<Record<string, number>>({});

  const [failures, setFailures] = useState<ScanFailureItem[]>([]);
  const [gaps, setGaps] = useState<CoverageGapItem[]>([]);
  const [cacheHits, setCacheHits] = useState<CacheHitItem[]>([]);
  const [nested, setNested] = useState<NestedIssueItem[]>([]);
  const [coexistence, setCoexistence] = useState<CoexistenceItem[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [truncations, setTruncations] = useState<ProbeTruncationItem[]>([]);
  const [skipImpact, setSkipImpact] = useState<SkipPhaseImpact[]>([]);

  const [compareA, setCompareA] = useState(stamp);
  const [compareB, setCompareB] = useState(runs[1]?.stamp ?? stamp);
  const [comparison, setComparison] = useState<RunComparison | null>(null);

  useEffect(() => {
    let current = true;
    setLoading(view !== "compare"); setLoadError(""); setSelected(new Set()); setMsg(null);
    async function load() {
      const scope = { q: query || undefined, limit, offset };
      if (view === "hub") {
        const [rows, impact] = await Promise.all([fetchSkippedItems(stamp, { ...scope, reason: reason || undefined }), fetchSkipImpact(stamp)]);
        if (current) { setSkipped(rows.items); setTotal(rows.total); setCounts(rows.counts); setSkipImpact(impact.phases); }
      } else if (view === "failures") { const data = await fetchScanFailures(stamp, scope); if (current) { setTotal(data.total); setFailures(data.items); } }
      else if (view === "coverage") { const data = await fetchCoverageGaps(stamp, scope); if (current) { setTotal(data.total); setGaps(data.items); } }
      else if (view === "cache") { const data = await fetchCacheHits(stamp, scope); if (current) { setTotal(data.total); setCacheHits(data.items); } }
      else if (view === "nested") { const data = await fetchNestedIssues(stamp, scope); if (current) { setTotal(data.total); setNested(data.items); } }
      else if (view === "coexistence") { const data = await fetchCoexistence(stamp, scope); if (current) { setTotal(data.total); setCoexistence(data.items); } }
      else if (view === "inventory") { const data = await fetchInventory(stamp, scope); if (current) { setTotal(data.total); setInventory(data.items); } }
      else if (view === "truncations") { const data = await fetchProbeTruncations(stamp, scope); if (current) { setTotal(data.total); setTruncations(data.items); } }
    }
    void load().catch((cause: Error) => { if (current) setLoadError(cause.message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [view, stamp, query, reason, revision, offset]);

  function toggleSelect(path: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function handleRescanSelected() {
    const paths = [...selected].filter(Boolean);
    if (!paths.length) return;
    try {
      await invalidateCache(paths);
      const res = await rescanPaths(stamp, { paths, invalidate_cache: true, dry_run: true });
      setMsg(`Rescan job started: ${res.job.job_id}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Rescan failed");
    }
  }

  async function handleQueueInvestigation() {
    const paths = [...selected].filter(Boolean);
    if (!paths.length) return;
    try {
      const res = await queueSkippedInvestigation(stamp, { paths, bucket: "_manual_rescan" });
      setMsg(`Queued ${count(res.applied, "path")} for investigation`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Queue failed");
    }
  }

  async function handleCompare(start = 0) {
    setMsg(null);
    setComparison(null);
    setLoading(true);
    try {
      const res = await compareRuns(compareA, compareB, 50, start);
      setComparison(res);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Compare failed");
    } finally {
      setLoading(false);
    }
  }

  const subTabs: { id: SubView; label: string; title?: string }[] = [
    { id: "hub", label: "All skipped", title: "Every skipped or deferred path with reason codes" },
    { id: "failures", label: "Scan failures", title: "Paths where the scan phase threw or timed out" },
    { id: "coverage", label: "Coverage gaps", title: "Library areas not reached by the last scan pass" },
    { id: "cache", label: "Cache hits", title: "Items skipped because fingerprint cache said unchanged" },
    { id: "nested", label: "Nested issues", title: "Archives or folders nested inside other products" },
    { id: "coexistence", label: "Coexistence", title: "Archive and extracted folder both present — needs archive peek" },
    { id: "inventory", label: "Inventory", title: "Loose files and unpackaged items outside normal routes" },
    { id: "truncations", label: "Probe limits", title: "Paths cut off by max depth or size probe limits" },
    { id: "compare", label: "Compare runs", title: "Diff skipped sets between two scan stamps" },
  ];

  return (
    <div className="review-workspace">
      <WorkScope title={subTabs.find(tab => tab.id === view)?.label ?? t("Review skipped paths")}
        detail={subTabs.find(tab => tab.id === view)?.title ?? t("Choose a category to inspect scan coverage.")} />
      {loadError && <WorkIssue message={loadError} retry={() => setRevision(v => v + 1)} />}
      <Tabs
        aria-label={t("Skipped file views")}
        value={view}
        onValueChange={(next) => setView(next as SubView)}
        items={subTabs.map((t) => ({
          value: t.id,
          label: t.label,
          title: t.title,
        }))}
      />

      {view !== "compare" && (
        <div className="toolbar">
          {view === "hub" && (
            <select
              className="field-input"
              aria-label={t("Filter by skip reason")}
              value={reason}
              title={t("Filter by why the engine skipped or deferred this path")}
              onChange={(e) => setReason(e.target.value)}
            >
              <option value="">{t("All reasons")}</option>
              {Object.entries(counts).map(([key, n]) => (
                <option key={key} value={key}>
                  {REASON_LABELS[key] ?? engineLabel(key)} ({n})
                </option>
              ))}
            </select>
          )}
          {!loading && !loadError && (
            <span role="status">
              {total > limit ? (offset + 1) + "–" + Math.min(offset + limit, total) + " of " : ""}
              {total.toLocaleString()} items
            </span>
          )}
          {(total > limit || offset > 0) && <>
            <Button disabled={loading || offset === 0} onClick={() => setPage({ key: pageKey, offset: offset - limit })}>{t("Previous")}</Button>
            <Button disabled={loading || offset + limit >= total} onClick={() => setPage({ key: pageKey, offset: offset + limit })}>{t("Next")}</Button>
          </>}
          {selected.size > 0 && (
            <>
              <Button
                variant="primary"
                title={t("Force a targeted rescan of selected paths on the next run")}
                onClick={handleRescanSelected}
              >
                {t("Rescan selected (")}{selected.size})
              </Button>
              <Button
                variant="secondary"
                title={t("Send selected paths to the investigation inbox")}
                onClick={handleQueueInvestigation}
              >
                {t("Queue investigation")}
              </Button>
            </>
          )}
        </div>
      )}

      {msg && (
        <div className="banner u-mb-3" role="status" >
          {msg}
          <Button variant="secondary" size="sm" style={{ marginLeft: "0.5rem" }} onClick={() => setMsg(null)}>
            {t("Dismiss")}
          </Button>
        </div>
      )}

      {skipImpact.length > 0 && view === "hub" && (
        <div className="banner u-mb-3" >
          {t("Phase skip impact:")}{" "}
          {skipImpact.map((p) => (
            <span key={p.phase} style={{ marginRight: "1rem" }}>
              <strong title={p.phase}>{engineLabel(p.phase)}</strong>: {p.count} — {p.detail}
            </span>
          ))}
        </div>
      )}

      {loading && <LoadingStatus>{t("Loading…")}</LoadingStatus>}

      {!loadError && !loading && view === "hub" && (
        <>
          <VirtualTable
            items={skipped}
            colCount={6}
            header={
              <tr>
                <th />
                <th>{t("Reason")}</th>
                <th>{t("Section")}</th>
                <th>{t("Item")}</th>
                <th>{t("Path")}</th>
                <th>{t("Detail")}</th>
              </tr>
            }
            renderRow={(row, _index, rowAttrs) => (
              <tr key={`${row.reason}-${row.path}-${row.item_name}`} {...rowAttrs}>
                <td>
                  {row.path && (
                    <input
                      type="checkbox"
                      checked={selected.has(row.path)}
                      onChange={() => toggleSelect(row.path)}
                      aria-label={`Select ${row.item_name || row.path}`}
                    />
                  )}
                </td>
                <td>
                  <code title={row.reason}>{REASON_LABELS[row.reason] ?? engineLabel(row.reason)}</code>
                </td>
                <td>{row.section}</td>
                <td>{row.item_name}</td>
                <td>{row.path ? <PathLink path={row.path} /> : "—"}</td>
                <td className="count-muted">{row.detail}</td>
              </tr>
            )}
          />
        </>
      )}

      {!loadError && !loading && view === "failures" && (
        <VirtualTable
          items={failures}
          colCount={5}
          header={
            <tr>
              <th />
              <th>{t("Section")}</th>
              <th>{t("Item")}</th>
              <th>{t("Path")}</th>
              <th>{t("Error")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={row.path} {...rowAttrs}>
              <td>
                <input
                  type="checkbox"
                  checked={selected.has(row.path)}
                  onChange={() => toggleSelect(row.path)}
                  aria-label={`Select ${row.item_name || row.path}`}
                />
              </td>
              <td>{row.section}</td>
              <td>{row.item_name}</td>
              <td>
                <PathLink path={row.path} />
              </td>
              <td className="count-muted">{row.error}</td>
            </tr>
          )}
        />
      )}

      {!loadError && !loading && view === "coverage" && (
        <VirtualTable
          items={gaps}
          colCount={6}
          header={
            <tr>
              <th />
              <th>{t("Reason")}</th>
              <th>{t("Section")}</th>
              <th>{t("Name")}</th>
              <th>{t("Path")}</th>
              <th>{t("Detail")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={row.path} {...rowAttrs}>
              <td>
                <input
                  type="checkbox"
                  checked={selected.has(row.path)}
                  onChange={() => toggleSelect(row.path)}
                  aria-label={`Select ${row.name || row.path}`}
                />
              </td>
              <td>
                <code title={row.reason}>{REASON_LABELS[row.reason] ?? engineLabel(row.reason)}</code>
              </td>
              <td>{row.section}</td>
              <td>{row.name}</td>
              <td>
                <PathLink path={row.path} />
              </td>
              <td className="count-muted">{row.detail}</td>
            </tr>
          )}
        />
      )}

      {!loadError && !loading && view === "cache" && (
        <VirtualTable
          items={cacheHits}
          colCount={4}
          header={
            <tr>
              <th />
              <th>{t("Section")}</th>
              <th>{t("Name")}</th>
              <th>{t("Path")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={row.path} {...rowAttrs}>
              <td>
                <input
                  type="checkbox"
                  checked={selected.has(row.path)}
                  onChange={() => toggleSelect(row.path)}
                  aria-label={`Select ${row.name || row.path}`}
                />
              </td>
              <td>{row.section}</td>
              <td>{row.name}</td>
              <td>
                <PathLink path={row.path} />
              </td>
            </tr>
          )}
        />
      )}

      {!loadError && !loading && view === "nested" && (
        <VirtualTable
          items={nested}
          colCount={5}
          header={
            <tr>
              <th>{t("Section")}</th>
              <th>{t("Item")}</th>
              <th>{t("Issue")}</th>
              <th>{t("Nested path")}</th>
              <th>{t("Fix")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={row.nested_path} {...rowAttrs}>
              <td>{row.section}</td>
              <td>{row.item_name}</td>
              <td>
                <code>{row.issue_type}</code>
              </td>
              <td>
                <PathLink path={row.nested_path} />
              </td>
              <td className="count-muted">{row.suggested_fix}</td>
            </tr>
          )}
        />
      )}

      {!loadError && !loading && view === "coexistence" && (
        <VirtualTable
          items={coexistence}
          colCount={6}
          header={
            <tr>
              <th>{t("Section")}</th>
              <th>{t("Item")}</th>
              <th>{t("Issue")}</th>
              <th>{t("Archive")}</th>
              <th>{t("Folder")}</th>
              <th>{t("Similarity")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={`${row.item_path}-${row.archive_or_installer}`} {...rowAttrs}>
              <td>{row.section}</td>
              <td>{row.item_name}</td>
              <td>
                <code>{row.issue_type}</code>
              </td>
              <td>{row.archive_or_installer}</td>
              <td>{row.extracted_folder}</td>
              <td>{row.name_similarity_pct != null ? `${row.name_similarity_pct}%` : "—"}</td>
            </tr>
          )}
        />
      )}

      {!loadError && !loading && view === "inventory" && (
        <VirtualTable
          items={inventory}
          colCount={6}
          header={
            <tr>
              <th>{t("Bin")}</th>
              <th>{t("Item")}</th>
              <th>{t("Vendor")}</th>
              <th>ID</th>
              <th>{t("Fingerprint")}</th>
              <th>{t("Type")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={`${row.root_bin}-${row.item_name}`} {...rowAttrs}>
              <td>{row.root_bin}</td>
              <td>{row.item_name}</td>
              <td>{row.vendor}</td>
              <td title={row.id_method}>{engineLabel(row.id_method)}</td>
              <td>{row.fingerprint}</td>
              <td>{row.item_type}</td>
            </tr>
          )}
        />
      )}

      {!loadError && !loading && view === "truncations" && (
        <VirtualTable
          items={truncations}
          colCount={6}
          header={
            <tr>
              <th>{t("Section")}</th>
              <th>{t("Item")}</th>
              <th>{t("Kind")}</th>
              <th>{t("Truncated path")}</th>
              <th>{t("Depth / limit")}</th>
              <th>{t("Detail")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={`${row.item_path}-${row.truncated_path}`} {...rowAttrs}>
              <td>{row.section}</td>
              <td>{row.item_name}</td>
              <td>
                <code>{row.kind}</code>
              </td>
              <td>{row.truncated_path ? <PathLink path={row.truncated_path} /> : row.relative_path}</td>
              <td>
                {row.depth}/{row.limit}
              </td>
              <td className="count-muted">{row.detail}</td>
            </tr>
          )}
        />
      )}

      {view === "compare" && (
        <div>
          <div className="toolbar">
            <LabeledSelect disabled={loading} label={t("Run A")} value={compareA} onChange={(e) => { setCompareA(e.target.value); setComparison(null); }}>
              {runs.map((r) => (
                <option key={r.stamp} value={r.stamp}>
                  {r.stamp}
                </option>
              ))}
            </LabeledSelect>
            <LabeledSelect disabled={loading} label={t("Run B")} value={compareB} onChange={(e) => { setCompareB(e.target.value); setComparison(null); }}>
              {runs.map((r) => (
                <option key={r.stamp} value={r.stamp}>
                  {r.stamp}
                </option>
              ))}
            </LabeledSelect>
            <Button variant="primary" disabled={loading || !compareA || !compareB || compareA === compareB} onClick={() => void handleCompare()}>
              {t("Compare")}
            </Button>
          </div>
          {comparison && (
            <div className="dash-grid u-mt-4" >
              <section className="dash-panel">
                <header className="dash-panel-header">
                  <h3>{t("Status changes")}</h3>
                </header>
                <div className="dash-panel-body">
                  <p className="count-muted">{count(comparison.totals.deltas, "delta")}</p>
                  {comparison.totals.deltas > 50 && <>
                    <Button disabled={comparison.offset === 0} onClick={() => void handleCompare(comparison.offset - 50)}>{t("Previous changes")}</Button>
                    <Button disabled={comparison.offset + 50 >= comparison.totals.deltas} onClick={() => void handleCompare(comparison.offset + 50)}>{t("Next changes")}</Button>
                  </>}
                  <ul className="compact-list">
                    {comparison.deltas.map((d) => (
                      <li key={`${d.path}-${d.change_type}`}>
                        <code>{d.change_type}</code> {d.path.slice(-60)} — {d.old_value} → {d.new_value}
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
              <section className="dash-panel">
                <header className="dash-panel-header">
                  <h3>{t("Failures & cache")}</h3>
                </header>
                <div className="dash-panel-body">
                  <p>{t("New failures:")}{" "}{comparison.totals.new_failures}</p>
                  <p>{t("Resolved failures:")}{" "}{comparison.totals.resolved_failures}</p>
                  <p>{t("New cache hits:")}{" "}{comparison.totals.new_cache_hits}</p>
                  <p>{t("Fresh scans (was cached):")}{" "}{comparison.totals.fresh_scans}</p>
                </div>
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
