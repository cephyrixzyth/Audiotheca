import { useReviewDecision, WorkIssue, WorkScope } from "./ReviewWorkbench";
import { lookupByPath } from "../utils/pathKey";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useEffect, useMemo, useState } from "react";
import {
  approveRestructureSection,
  executeRestructure,
  fetchRestructure,
  fetchRestructureFeedback,
  overrideRestructureDest,
  type RestructureExecuteResponse,
} from "../api/client";
import type { RestructureItem } from "../types";
import { Badge, Button, LabeledSelect, VirtualTable } from "../ui";
import { useLibraryRoot } from "../hooks/useLibraryRoot";
import { PathLink } from "./PathLink";
import { useContextSidebar } from "./ContextSidebar";
import {
  ExecuteResultsPanel,
  restructureExecuteRows,
  type ExecuteResultRow,
} from "./ExecuteResultsPanel";
import { count } from "../utils/format";

import { t } from "../i18n";
interface Props {
  stamp: string;
}

export function RestructurePlan({ stamp }: Props) {
  const libraryRoot = useLibraryRoot();
  const { ask, dialog } = useReviewDecision();
  const [readError, setReadError] = useState("");
  const [revision, setRevision] = useState(0);
  const { query } = useContextSidebar();
  const [items, setItems] = useState<RestructureItem[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState("READY");
  const [loading, setLoading] = useState(true);
  const [approvedSections, setApprovedSections] = useState<string[]>([]);
  const [destOverrides, setDestOverrides] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [executeResults, setExecuteResults] = useState<ExecuteResultRow[]>([]);
  const [executeDryRun, setExecuteDryRun] = useState(true);
  const [executeSummary, setExecuteSummary] = useState<{ staged: number; failed: number } | null>(
    null,
  );

  useEffect(() => {
    // Approvals are saved back per run, so another run's reply must never land here.
    let current = true;
    fetchRestructureFeedback(stamp)
      .then((state) => {
        if (!current) return;
        setApprovedSections(state.section_approvals ?? []);
        setDestOverrides(state.path_dest_overrides ?? {});
      })
      .catch(() => {
        if (!current) return;
        setApprovedSections([]);
        setDestOverrides({});
      });
    return () => { current = false; };
  }, [stamp]);

  useEffect(() => {
    let current = true;
    setReadError(""); setLoading(true);
    const timer = setTimeout(() => {
      fetchRestructure(stamp, {
        status: status || undefined,
        q: query || undefined,
        limit: 500,
      })
        .then((res) => {
          if (!current) return;
          setItems(res.items);
          setTotal(res.total);
        })
        .catch((err: Error) => { if (current) { setReadError(err.message); setItems([]); } })
        .finally(() => { if (current) setLoading(false); });
    }, query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [stamp, status, query, revision]);

  const sections = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const row of items) {
      counts[row.section] = (counts[row.section] ?? 0) + 1;
    }
    return Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  }, [items]);

  async function handleApproveSection(section: string) {
    const res = await approveRestructureSection(stamp, section);
    setApprovedSections(res.state.section_approvals ?? []);
    setMsg(`Section '${section}' approved. Run a dry run to check the files and destinations.`);
  }

  async function handleOverride(row: RestructureItem) {
    ask({ title: "Edit destination", detail: row.current_path, action: "Save destination", fields: [{ label: "Relative destination", value: lookupByPath(destOverrides, row.current_path) ?? row.planned_destination }], accept: async ([dest]) => {
    const res = await overrideRestructureDest(stamp, {
      path: row.current_path,
      destination: dest,
      item_name: row.item_name,
      old_destination: row.planned_destination,
    });
    setDestOverrides(res.state.path_dest_overrides ?? {});
    setMsg(`Destination saved for ${row.item_name}. Review and approve the section again before moving.`);
    }});
  }

  async function handleExecute(dryRun: boolean, confirmLive = false) {
    const res: RestructureExecuteResponse = await executeRestructure(stamp, {
      dry_run: dryRun,
      confirm_live: confirmLive || undefined,
      root: libraryRoot || undefined,
    });
    if (!res.ok && !res.results?.length) {
      setExecuteResults([]);
      setExecuteSummary(null);
      setMsg(res.error ?? "Approve sections with READY items first");
      return;
    }
    setExecuteDryRun(dryRun);
    setExecuteResults(restructureExecuteRows(res.results ?? [], dryRun));
    setExecuteSummary({ staged: res.moved, failed: res.failed });
    setMsg(
      dryRun
        ? `Dry run: ${count(res.moved, "move")} in sections ${res.approved_sections?.join(", ")} (${res.failed} failed)`
        : `Live: ${count(res.moved, "move")} applied (${res.failed} failed)` +
            (res.failed ? `: ${res.results?.find((row) => !row.ok)?.error ?? "see the rows below"}` : ""),
    );
  }

  return (
    <div className="review-workspace">
      {dialog}
      <WorkScope title={t("Move approved sections")} detail={t("Review the source and planned destination below. Section approval covers every READY route in that section of this run, including rows outside the current filter.")}>
        <Button
          variant="secondary"
          title={t("Simulate moves for approved sections without changing disk")}
          onClick={() => void handleExecute(true).catch((err: Error) => setMsg(err.message))}
        >
          {t("Dry run")}
        </Button>
        <Button
          variant="danger"
          title={t("Apply READY moves in approved sections on the library share")}
          onClick={() => ask({title: "Move approved sections?", detail: "This applies the saved approvals for run " + stamp + " on disk.", scope: <pre>{approvedSections.join(", ")}</pre>, writesFiles: true, action: "Move approved sections", accept: () => handleExecute(false, true)})}
          disabled={approvedSections.length === 0}
        >
          {t("Move approved (")}{count(approvedSections.length, "section")})
        </Button>
      </WorkScope>
      {readError && <WorkIssue message={readError} retry={() => setRevision(v => v + 1)} />}
      {sections.length > 0 && (
        <div className="toolbar" style={{ flexWrap: "wrap", gap: "0.5rem" }}>
          {sections.map(([section, count]) => {
            const approved = approvedSections.includes(section);
            return (
              <Button
                key={section}
                variant={approved ? "primary" : "secondary"}
                title={
                  approved
                    ? `Approve the current files and destinations in section ${section} again`
                    : `Approve all READY routes in section ${section}`
                }
                onClick={() => approved
                  ? ask({ title: "Replace section approval?", detail: "Review all current files and destinations before replacing the previous approval, including rows outside the filter.", action: "Approve again", accept: () => handleApproveSection(section) })
                  : void handleApproveSection(section).catch((err: Error) => setMsg(err.message))}
              >
                {approved ? "✓ " : ""}{t("Section")}{" "}{section} ({count})
              </Button>
            );
          })}
        </div>
      )}

      <div className="toolbar">
        <LabeledSelect
          label={t("Status")}
          labelTitle="Filter by route readiness — READY items can move when section is approved"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t("All")}</option>
          <option value="READY">{t("Ready")}</option>
          <option value="NEEDS REVIEW">{t("Needs review")}</option>
          <option value="DEST EXISTS (merge)">{t("Destination exists (merge)")}</option>
        </LabeledSelect>
        <span className="count-muted">
          {loading ? <LoadingStatus /> : count(total.toLocaleString(), "route")}
          {approvedSections.length ? ` · ${count(approvedSections.length, "section")} approved` : ""}
        </span>
      </div>

      {msg && <div className="banner dry">{msg}</div>}

      {executeResults.length > 0 && (
        <ExecuteResultsPanel
          title={t("Restructure execute results")}
          dryRun={executeDryRun}
          results={executeResults}
          staged={executeSummary?.staged}
          failed={executeSummary?.failed}
        />
      )}

      {!loading && !readError && items.length === 0 && (
        <div className="empty">{t("No restructure routes match your filters.")}</div>
      )}

      {items.length > 0 && (
        <VirtualTable
          items={items}
          colCount={7}
          estimateSize={72}
          header={
            <tr>
              <th>{t("Section")}</th>
              <th>{t("Item")}</th>
              <th>{t("Vendor")}</th>
              <th>ID</th>
              <th>{t("Status")}</th>
              <th>{t("Destination")}</th>
              <th>{t("Actions")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => {
            const override = lookupByPath(destOverrides, row.current_path);
            return (
              <tr key={`${row.current_path}-${row.item_name}`} {...rowAttrs}>
                <td>
                  <code>{row.section}</code>
                  {approvedSections.includes(row.section) && (
                    <Badge tone="ready">approved</Badge>
                  )}
                </td>
                <td>
                  <div>{row.item_name}</div>
                  <PathLink
                    path={row.current_path}
                    secondaryPath={override ?? row.planned_destination}
                    dualPane
                  />
                </td>
                <td>{row.vendor}</td>
                <td>
                  {row.id_method}
                  <div className="path">{row.id_confidence}</div>
                </td>
                <td>
                  <Badge tone={row.status === "READY" ? "ready" : "review"}>{row.status}</Badge>
                </td>
                <td>
                  <PathLink path={override ?? row.planned_destination} />
                  {override && <div className="count-muted">override</div>}
                </td>
                <td>
                  <Button
                    variant="secondary"
                    size="sm"
                    title={t("Override planned destination relative to library root (e.g. a/Vendor/Product)")}
                    onClick={() => void handleOverride(row)}
                  >
                    {t("Edit dest")}
                  </Button>
                </td>
              </tr>
            );
          }}
        />
      )}
    </div>
  );
}
