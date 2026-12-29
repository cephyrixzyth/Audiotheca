import { WorkScope, WorkIssue } from "./ReviewWorkbench";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addUnderscoreVendors,
  bulkWhitelistAllUnderscore,
  fetchCoexistence,
  fetchSpaceRecoverySummary,
  fetchUnderscoreVendors,
  removeUnderscoreVendors,
  rescanUnderscorePaths,
  seedKnownUnderscoreVendors,
  spaceRecoveryReportDownload,
} from "../api/client";
import type { CoexistenceItem, JobSnapshot } from "../types";
import { Button, Kpi, LabeledSelect, Tabs, VirtualTable } from "../ui";
import { PathLink } from "./PathLink";
import { CloneSupportBadges, SpaceTreemap } from "./SpaceTreemap";
import { count } from "../utils/format";

import { t } from "../i18n";
interface Props {
  stamp: string;
}

interface UnderscoreRow {
  name: string;
  path: string;
  section: string;
  source: string;
  whitelisted: boolean;
}

export function SpaceRecovery({ stamp }: Props) {
  const [view, setView] = useState("findings");
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null);
  const [underscore, setUnderscore] = useState<UnderscoreRow[]>([]);
  const [whitelistCount, setWhitelistCount] = useState(0);
  const [coexistence, setCoexistence] = useState<CoexistenceItem[]>([]);
  const [coexistenceTotal, setCoexistenceTotal] = useState(0);
  const [issueFilter, setIssueFilter] = useState("DEEP_INSTALLER");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [reportLinks, setReportLinks] = useState<Array<{ label: string; filename: string }>>([]);

  const reloadRequest = useRef(0);
  const reload = useCallback(() => {
    // Only the newest reload may write: a slow reply for an earlier run or filter is dropped.
    const request = ++reloadRequest.current;
    const current = () => reloadRequest.current === request;
    setError(null);
    fetchSpaceRecoverySummary(stamp)
      .then((res) => { if (current()) setSummary(res); })
      .catch((err: Error) => { if (current()) setError(err.message); });
    fetchUnderscoreVendors(stamp)
      .then((res) => {
        if (!current()) return;
        setUnderscore(res.items);
        setWhitelistCount(res.whitelisted_count);
      })
      .catch((err: Error) => { if (current()) { setUnderscore([]); setError(err.message); } });
    fetchCoexistence(stamp, { issue_type: issueFilter, limit: 100 })
      .then((res) => {
        if (!current()) return;
        setCoexistence(res.items);
        setCoexistenceTotal(res.total);
      })
      .catch((err: Error) => {
        if (!current()) return;
        setError(err.message); setCoexistence([]);
        setCoexistenceTotal(0);
      });
  }, [stamp, issueFilter]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    const offline = (summary?.offline_reports as {
      hardlink?: Array<{ stamp: string; csv: string }>;
      clone?: Array<{ stamp: string; csv: string; scripts?: string[] }>;
      bloat?: Array<{ stamp: string; csv: string }>;
    }) || { hardlink: [], clone: [], bloat: [] };
    const links: Array<{ label: string; filename: string }> = [];
    for (const row of offline.bloat?.slice(0, 3) || []) {
      links.push({ label: `Bloat report ${row.stamp}`, filename: row.csv });
    }
    for (const row of offline.clone?.slice(0, 3) || []) {
      links.push({ label: `Clone plan ${row.stamp}`, filename: row.csv });
      for (const script of row.scripts || []) {
        links.push({ label: `Clone script ${script.endsWith(".sh") ? "(sh)" : "(ps1)"} ${row.stamp}`, filename: script });
      }
    }
    for (const row of offline.hardlink?.slice(0, 3) || []) {
      links.push({ label: `Hardlink plan ${row.stamp}`, filename: row.csv });
    }
    setReportLinks(links);
  }, [summary]);

  const byIssue = useMemo(() => {
    const raw = (summary?.by_issue_type as Record<string, number>) || {};
    return Object.entries(raw).sort((a, b) => b[1] - a[1]);
  }, [summary]);

  async function toggleWhitelist(row: UnderscoreRow) {
    setBusy(true);
    setMsg(null);
    setError(null);
    try {
      if (row.whitelisted) {
        await removeUnderscoreVendors({ folders: [row.name], paths: [row.path] });
        setMsg(`Removed "${row.name}" from whitelist`);
      } else {
        await addUnderscoreVendors({ folders: [row.name], paths: [row.path] });
        setMsg(`Whitelisted "${row.name}" — rescan to include in target discovery`);
      }
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function bulkWhitelistAndRescan() {
    const paths = [...selected];
    if (!paths.length) return;
    setBusy(true);
    setMsg(null);
    setError(null);
    try {
      const res = await rescanUnderscorePaths(stamp, {
        paths,
        invalidate_cache: true,
        dry_run: true,
        full_library: true,
      });
      setJob(res.job);
      setMsg(
        `Whitelisted ${count(paths.length, "folder")} and started full-library dry scan — job ${res.job.job_id}. Check Dashboard when complete.`,
      );
      setSelected(new Set());
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSeedKnown() {
    setBusy(true);
    setMsg(null);
    setError(null);
    try {
      const res = await seedKnownUnderscoreVendors();
      setMsg(`Seeded ${count(res.added_folders.length, "known vendor folder name")} (${res.total_folders ?? "?"} total whitelisted)`);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleWhitelistAllAndScan() {
    setBusy(true);
    setMsg(null);
    setError(null);
    try {
      const res = await bulkWhitelistAllUnderscore(stamp, { dry_run: true, invalidate_cache: true });
      setJob(res.job);
      setMsg(
        `Whitelisted all ${count(res.count, "discovered folder")} and started full-library dry scan — job ${res.job.job_id}`,
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function selectAllNonWhitelisted() {
    setSelected(new Set(underscore.filter((row) => !row.whitelisted).map((row) => row.path)));
  }

  function toggleSelect(path: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  return (
    <div className="review-workspace">
      <Tabs value={view} onValueChange={setView} aria-label={t("Recovery tasks")} items={[
        {value: "findings", label: "Review findings"}, {value: "map", label: "Space map"}, {value: "reports", label: "Recovery reports"}, {value: "coverage", label: "Scan exclusions"},
      ]}/>
      {error && <WorkIssue message={error} retry={reload} />}
      {msg && <div className="banner dry u-mb-3" role="status" >{msg}</div>}
      {job && (
        <div className="count-muted u-mb-3" >
          {t("Rescan job")}{" "}{job.job_id} · {job.status}
          {job.stamp ? ` · stamp ${job.stamp}` : ""}
        </div>
      )}

      {view === "map" && <SpaceTreemap stamp={stamp} />}

      {view === "reports" && <section>
        <WorkScope title={t("Estimate recovery opportunities")} detail={t("Counts describe findings in the selected run. Download the generated reports to inspect clone plans and potential space savings.")} />
        <div className="kpi-grid u-mb-4" >
          <Kpi label={t("Total findings")} value={Number(summary?.total ?? 0).toLocaleString()} />
          <Kpi
            label={t("Deep installers")}
            value={Number(summary?.deep_installer_count ?? 0).toLocaleString()}
          />
          <Kpi
            label={t("Archive + extract sibling")}
            value={Number(summary?.archive_sibling_count ?? 0).toLocaleString()}
          />
          <Kpi label={t("Merge routes")} value={Number(summary?.merge_route_count ?? 0).toLocaleString()} />
        </div>
        {byIssue.length > 0 && (
          <div className="bar-chart">
            {byIssue.map(([label, value]) => (
              <div key={label} className="bar-row">
                <span className="bar-label">{label}</span>
                <div className="bar-track">
                  <div
                    className="bar-fill"
                    style={{
                      width: `${Math.min(100, (value / Math.max(1, Number(summary?.total ?? 1))) * 100)}%`,
                    }}
                  />
                </div>
                <span className="bar-value">{value.toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}
        <p className="count-muted u-mt-3" >
          {t("Full clone / bloat analysis: run")}{" "}
          <code>{"python space_recovery.py --root <library>"}</code>{" "}{t("from the project root (slow on network shares). Duplicates are replaced with copy-on-write clones, so editing or shredding one copy never touches the other. Hardlinks need")}{" "}<code>{"--method hardlink --allow-hardlinks"}</code>.
        </p>
        <CloneSupportBadges />
        {reportLinks.length > 0 && (
          <div className="toolbar u-mt-2" >
            {reportLinks.map((link) => (
              <Button
                key={link.filename}
                variant="primary"
                onClick={() => void spaceRecoveryReportDownload(link.filename)}
              >
                {link.label}
              </Button>
            ))}
          </div>
        )}
      </section>}

      {view === "coverage" && <section>
        <div className="toolbar">
          <h3 style={{ margin: 0 }}>{t("Underscore vendor folders")}</h3>
          <span className="count-muted">
            {whitelistCount}{" "}{t("whitelisted ·")}{" "}{underscore.length} discovered
          </span>
        </div>
        <p className="count-muted">
          {t("Folders like")}{" "}<code>{t("_8Dio")}</code>{" "}{t("are skipped during target discovery unless whitelisted. After whitelisting, run a")}{" "}<strong>full-library</strong>{" "}{t("dry scan so route-ready metrics update.")}
        </p>
        <div className="toolbar">
          <Button variant="primary" disabled={busy} onClick={() => void handleSeedKnown()}>
            {t("Seed known vendors")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || underscore.length === 0}
            onClick={() => void handleWhitelistAllAndScan()}
          >
            {t("Whitelist all & full dry scan")}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={selectAllNonWhitelisted}>
            {t("Select non-whitelisted")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || selected.size === 0}
            onClick={() => void bulkWhitelistAndRescan()}
          >
            {t("Whitelist selected & full dry scan (")}{selected.size})
          </Button>
        </div>
        <VirtualTable
          items={underscore}
          colCount={7}
          estimateSize={40}
          tableClassName="data-table compact"
          emptyMessage="No `_`-prefixed vendor folders found for this run."
          header={
            <tr>
              <th />
              <th>{t("Folder")}</th>
              <th>{t("Section")}</th>
              <th>{t("Source")}</th>
              <th>{t("Status")}</th>
              <th>{t("Path")}</th>
              <th />
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={row.path} className={row.whitelisted ? "row-ok" : ""} {...rowAttrs}>
              <td>
                <input
                  type="checkbox"
                  checked={selected.has(row.path)}
                  onChange={() => toggleSelect(row.path)}
                  aria-label={`Select ${row.name}`}
                />
              </td>
              <td>{row.name}</td>
              <td>{row.section}</td>
              <td>{row.source}</td>
              <td>{row.whitelisted ? t("Whitelisted") : t("Skipped")}</td>
              <td>
                <PathLink path={row.path} />
              </td>
              <td>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void toggleWhitelist(row)}>
                  {row.whitelisted ? t("Remove") : t("Whitelist")}
                </Button>
              </td>
            </tr>
          )}
        />
      </section>}

      {view === "findings" && <section>
        <WorkScope title={t("Inspect files that coexist")} detail={t("Review the installer, archive or extracted folder and its suggested action. Open a path to inspect the files.")} />
        <div className="toolbar">
          <LabeledSelect
            label={t("Issue type")}
            value={issueFilter}
            onChange={(e) => setIssueFilter(e.target.value)}
          >
            <option value="DEEP_INSTALLER">{t("Installer inside a product folder")}</option>
            <option value="ARCHIVE_EXTRACTED_SIBLING">{t("Archive next to its extracted folder")}</option>
            <option value="">{t("All types")}</option>
          </LabeledSelect>
        </div>
        <p className="count-muted">
          {t("Showing")}{" "}{coexistence.length} of {coexistenceTotal.toLocaleString()}
        </p>
        <VirtualTable
          items={coexistence}
          colCount={6}
          estimateSize={40}
          tableClassName="data-table compact"
          emptyMessage="No rows for this filter."
          header={
            <tr>
              <th>{t("Item")}</th>
              <th>{t("Section")}</th>
              <th>{t("Archive / installer")}</th>
              <th>{t("Extracted")}</th>
              <th>{t("Suggested action")}</th>
              <th>{t("Path")}</th>
            </tr>
          }
          renderRow={(row, _index, rowAttrs) => (
            <tr key={`${row.item_path}-${row.archive_or_installer}`} {...rowAttrs}>
              <td>{row.item_name}</td>
              <td>{row.section}</td>
              <td>{row.archive_or_installer.split(/[/\\]/).pop()}</td>
              <td>{row.extracted_folder || "—"}</td>
              <td className="truncate" title={row.suggested_action}>
                {row.suggested_action}
              </td>
              <td>
                <PathLink path={row.item_path} />
              </td>
            </tr>
          )}
        />
      </section>}
    </div>
  );
}
