import { WorkScope, WorkIssue, useReviewDecision } from "./ReviewWorkbench";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { correctInvestigation, fetchInvestigationFeedback, fetchScanAudit, fetchScanInsights } from "../api/client";
import type { ScanAuditItem } from "../types";
import { Badge, Button, VirtualTable } from "../ui";
import { PathLink } from "./PathLink";
import { useContextSidebar, useSidebarFilters } from "./ContextSidebar";
import { engineLabel } from "../utils/labels";

import { t } from "../i18n";
const STATUS_FILTER_DEFS = [
  {
    key: "status",
    label: "Status",
    title: "Route status from the scan audit CSV",
    options: [
      { value: "", label: "All statuses" },
      { value: "READY", label: "READY" },
      { value: "NEEDS REVIEW", label: "NEEDS REVIEW" },
      { value: "DEST EXISTS (merge)", label: "DEST EXISTS (merge)" },
      { value: "SCAN_FAILED", label: "SCAN_FAILED" },
    ],
  },
];

interface Props {
  stamp: string;
}

const QUICK_FILTERS = [
  { id: "unknown", label: "Unknown vendor", flags: "unknown_vendor", title: "Rows flagged unknown_vendor — need vendor ID or feedback" },
  { id: "tentative", label: "Tentative ID", flags: "tentative_id", title: "Identification confidence is tentative — review before live run" },
  { id: "not_ready", label: "Not ready", status: "NEEDS REVIEW", title: "Routes blocked until investigation or override" },
  { id: "failed", label: "Scan failed", status: "SCAN_FAILED", title: "Engine could not complete scan for this path" },
];

export function ScanAudit({ stamp }: Props) {
  const { ask, dialog } = useReviewDecision();
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState("");
  const { query, setQuery } = useContextSidebar();
  const { filters, setFilter } = useSidebarFilters(STATUS_FILTER_DEFS);
  const status = filters.status ?? "";
  const [items, setItems] = useState<ScanAuditItem[]>([]);
  const [total, setTotal] = useState(0);
  const [flags, setFlags] = useState("");
  const hasFilters = Boolean(status || flags || query.trim());
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [bucketOptions, setBucketOptions] = useState<string[]>([]);
  const [insights, setInsights] = useState<Record<string, unknown> | null>(null);
  const [insightsStatus, setInsightsStatus] = useState<"loading" | "ready" | "empty" | "error">(
    "loading",
  );

  useEffect(() => {
    let current = true;
    setInsightsStatus("loading");
    void fetchScanInsights(stamp)
      .then((payload) => {
        if (!current) return;
        setInsights(payload);
        const recs = payload.recommendations;
        setInsightsStatus(Array.isArray(recs) && recs.length > 0 ? "ready" : "empty");
      })
      .catch(() => {
        if (!current) return;
        setInsights(null);
        setInsightsStatus("error");
      });
    return () => { current = false; };
  }, [stamp]);

  useEffect(() => {
    let current = true;
    fetchInvestigationFeedback(stamp)
      .then((state) => { if (current) setBucketOptions(state.bucket_options ?? []); })
      .catch(() => { if (current) setBucketOptions([]); });
    return () => { current = false; };
  }, [stamp]);

  useEffect(() => {
    let current = true;
    setLoadError(""); setLoading(true);
    const timer = setTimeout(() => {
      fetchScanAudit(stamp, {
        status: status || undefined,
        flags: flags || undefined,
        q: query || undefined,
        limit: 500,
      })
        .then((res) => {
          if (!current) return;
          setItems(res.items);
          setTotal(res.total);
        })
        .catch((err: Error) => { if (current) { setLoadError(err.message); setItems([]); } })
        .finally(() => { if (current) setLoading(false); });
    }, query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [stamp, status, flags, query, revision]);

  async function handleSetVendor(row: ScanAuditItem) {
    ask({title: "Correct vendor", detail: row.current_path, action: "Save vendor", fields: [{ label: "Company name", value: row.vendor === "UNKNOWN" ? "" : row.vendor }], accept: async ([vendor]) => {
    await correctInvestigation(stamp, {
      path: row.current_path,
      action: "set_vendor",
      value: vendor,
      item_name: row.item_name,
      old_bucket: row.investigation_bucket,
    });
    setMsg(`Vendor override saved for ${row.item_name}`);
    }});
  }

  function clearRowFilters() {
    setFilter("status", "");
    setFlags("");
  }

  return (
    <div className="review-workspace">
      {dialog}
      <WorkScope title={t("Find routes that need attention")} detail={t("Filter the scan by its outcome, inspect the path and vendor evidence, and save corrections for the next scan.")} />
      {loadError && <WorkIssue message={loadError} retry={() => setRevision(v => v + 1)} />}
      {insightsStatus === "loading" && (
        <div className="count-muted u-mb-4" >
          <LoadingStatus>{t("Loading scan insights…")}</LoadingStatus>
        </div>
      )}
      {insightsStatus === "error" && (
        <div className="banner warn u-mb-4" >
          {t("Scan insights could not be loaded for this run.")}
        </div>
      )}
      {insightsStatus === "empty" && (
        <div className="count-muted u-mb-4" >
          {t("This run recorded no tuning suggestions.")}
        </div>
      )}
      {insightsStatus === "ready" &&
        insights &&
        Array.isArray(insights.recommendations) &&
        insights.recommendations.length > 0 && (
        <details className="log-panel u-mb-4" >
          <summary>
            {t("Scan insights (")}{insights.recommendations.length} recommendation
            {insights.recommendations.length === 1 ? "" : "s"})
          </summary>
          <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.25rem" }}>
            {(insights.recommendations as Array<{ priority?: string; action?: string; detail?: string }>).map(
              (rec) => (
                <li key={`${rec.action}-${rec.detail}`}>
                  <strong>{rec.priority ?? "info"}:</strong> {rec.action}
                  {rec.detail ? ` — ${rec.detail}` : ""}
                </li>
              ),
            )}
          </ul>
        </details>
      )}

      <div className="toolbar" style={{ flexWrap: "wrap", gap: "0.5rem" }}>
        {QUICK_FILTERS.map((filter) => (
          <Button
            key={filter.id}
            variant={
              (filter.status && status === filter.status) ||
              (filter.flags && flags === filter.flags)
                ? "primary"
                : "secondary"
            }
            aria-pressed={Boolean((filter.status && status === filter.status) || (filter.flags && flags === filter.flags))}
            title={filter.title ?? filter.label}
            onClick={() => {
              setFilter("status", filter.status ?? "");
              setFlags(filter.flags ?? "");
            }}
          >
            {filter.label}
          </Button>
        ))}
        <Button
          variant="secondary"
          title={t("Clear status and flag filters")}
          onClick={clearRowFilters}
        >
          {t("All rows")}
        </Button>
        <Button
          variant="secondary"
          title={t("Show only routes ready to move on next live run")}
          onClick={() => { setFilter("status", "READY"); setFlags(""); }}
        >
          {t("Ready only")}
        </Button>
      </div>

      <div className="toolbar">
        <span className="count-muted">
          {loading ? <LoadingStatus /> : `${total.toLocaleString()} audit rows`}
        </span>
      </div>

      {msg && <div className="banner dry" role="status">{msg}</div>}

      {!loading && !loadError && items.length === 0 && (
        hasFilters ? (
          <WorkScope title={t("No matching audit rows")} detail={t("Clear the search and filters to see all audit rows from this scan.")}>
            <Button variant="secondary" size="sm" onClick={() => { clearRowFilters(); setQuery(""); }}>{t("Clear filters")}</Button>
          </WorkScope>
        ) : (
          <WorkScope title={t("No audit rows in this scan")} detail={t("Choose another run above, or open Scan to check your library again.")}>
            <Button asChild variant="secondary" size="sm">
              <Link to={{ pathname: "/scan", search: new URLSearchParams({ run: stamp }).toString() }}>{t("Open Scan")}</Link>
            </Button>
          </WorkScope>
        )
      )}

      {!loading && !loadError && items.length > 0 && (
        <VirtualTable
          items={items}
          colCount={7}
          estimateSize={72}
          header={
            <tr>
              <th>{t("Section")}</th>
              <th>{t("Item")}</th>
              <th>{t("Vendor / ID")}</th>
              <th>{t("Status")}</th>
              <th>{t("Flags")}</th>
              <th>{t("Destination")}</th>
              <th>{t("Actions")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={row.current_path} {...rowAttrs}>
              <td><code>{row.section}</code></td>
              <td>
                <div>{row.item_name}</div>
                <PathLink path={row.current_path} />
                <div className="count-muted">
                  {row.fingerprint}
                  {row.version_key ? ` · v${row.version_key}` : ""}
                  {row.size_mb != null ? ` · ${row.size_mb} MB` : ""}
                </div>
              </td>
              <td>
                <div>{row.vendor}</div>
                <div className="path">{row.id_method} · {row.id_confidence || "—"}</div>
              </td>
              <td>
                <Badge tone={row.status === "READY" ? "ready" : "accent"}>{row.status}</Badge>
                {row.investigation_bucket && (
                  <div className="count-muted" title={row.investigation_bucket}>{engineLabel(row.investigation_bucket)}</div>
                )}
              </td>
              <td><code style={{ fontSize: "0.75rem" }}>{row.flags || "—"}</code></td>
              <td><PathLink path={row.planned_destination} /></td>
              <td>
                <Button
                  variant="secondary"
                  size="sm"
                  title={t("Override vendor for this path on the next scan")}
                  onClick={() => void handleSetVendor(row)}
                >
                  {t("Set vendor")}
                </Button>
              </td>
            </tr>
          )}
        />
      )}

      {bucketOptions.length > 0 && (
        <p className="count-muted u-mt-4" >
          {t("Tip: use Investigation tab for bucket reassignment and parent links.")}
        </p>
      )}
    </div>
  );
}
