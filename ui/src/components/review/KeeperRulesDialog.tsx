import { useState } from "react";
import { runKeeperRules, type KeeperRule, type KeeperRuleKind, type KeeperRulesResponse } from "../../api/client";
import { Button, Dialog } from "../../ui";
import { count } from "../../utils/format";

import { t } from "../../i18n";
export const RULE_LABELS: Record<KeeperRuleKind, string> = {
  prefer_folder: "Keep the copy in a preferred folder",
  avoid_words: "Avoid copies with backup or copy markers in the path",
  highest_quality: "Keep the highest quality audio (bit depth, sample rate)",
  newest: "Keep the newest copy",
  oldest: "Keep the oldest copy",
  largest: "Keep the largest file",
  shortest_path: "Keep the copy with the shortest path",
  engine: "Keep the scan's recommended copy",
};

const DEFAULT_RULES: KeeperRule[] = [
  { kind: "avoid_words" },
  { kind: "highest_quality" },
  { kind: "engine" },
  { kind: "shortest_path" },
];

const STORAGE_KEY = "audiotheca.duplicates.keeperRules";

function loadRules(): KeeperRule[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (Array.isArray(raw) && raw.every((r) => r && typeof r.kind === "string" && r.kind in RULE_LABELS)) {
      return raw as KeeperRule[];
    }
  } catch {
    /* fall back to defaults */
  }
  return DEFAULT_RULES;
}

function splitList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function baseName(path: string | null): string {
  if (!path) return "—";
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

interface Props {
  stamp: string;
  open: boolean;
  onClose: () => void;
  /** Called after rules were saved; `previous` restores the earlier keepers. */
  onApplied: (result: KeeperRulesResponse) => void;
}

/** Pick a keeper in every duplicate group from an ordered list of rules. */
export function KeeperRulesDialog({ stamp, open, onClose, onApplied }: Props) {
  const [rules, setRules] = useState<KeeperRule[]>(loadRules);
  const [overwrite, setOverwrite] = useState(false);
  const [preview, setPreview] = useState<KeeperRulesResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const unused = (Object.keys(RULE_LABELS) as KeeperRuleKind[]).filter(
    (kind) => !rules.some((rule) => rule.kind === kind),
  );

  function update(next: KeeperRule[]) {
    setRules(next);
    setPreview(null);
    setError("");
  }

  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    [next[index], next[target]] = [next[target], next[index]];
    update(next);
  }

  async function run(apply: boolean) {
    setBusy(true);
    setError("");
    try {
      const res = await runKeeperRules(stamp, rules, { overwrite, apply });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rules));
      if (apply) {
        onApplied(res);
        setPreview(null);
        onClose();
      } else {
        setPreview(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const changedRows = preview?.rows.filter((row) => row.changed) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t("Choose keepers by rule")}
      description={t("Rules run in order. The first rule that picks a single copy decides; when copies tie, the next rule breaks the tie. Preview first, nothing is saved until you choose Apply.")}
      footer={
        <>
          <span className="count-muted" role="status">
            {preview
              ? `${count(preview.summary.chosen, "group")} will get a keeper`
              : t("Preview to see what would change")}
          </span>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button variant="secondary" disabled={busy || !rules.length} onClick={() => void run(false)}>
            {busy && !preview ? t("Checking…") : t("Preview")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || !preview || !preview.summary.chosen}
            onClick={() => void run(true)}
          >
            {t("Apply")}
          </Button>
        </>
      }
    >
      <ol className="keeper-rules">
        {rules.map((rule, index) => (
          <li key={rule.kind}>
            <div className="keeper-rule-row">
              <span className="keeper-rule-label">{RULE_LABELS[rule.kind]}</span>
              <Button size="sm" variant="ghost" aria-label={`Move "${RULE_LABELS[rule.kind]}" up`} disabled={index === 0} onClick={() => move(index, -1)}>
                ↑
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Move "${RULE_LABELS[rule.kind]}" down`} disabled={index === rules.length - 1} onClick={() => move(index, 1)}>
                ↓
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Remove "${RULE_LABELS[rule.kind]}"`} onClick={() => update(rules.filter((_, i) => i !== index))}>
                {t("Remove")}
              </Button>
            </div>
            {rule.kind === "prefer_folder" && (
              <label className="keeper-rule-detail">
                <span>{t("Preferred folders, best first (one per line)")}</span>
                <textarea
                  rows={2}
                  value={(rule.folders ?? []).join("\n")}
                  placeholder={t("D:\\Samples\\Main")}
                  onChange={(e) =>
                    update(rules.map((r, i) => (i === index ? { ...r, folders: e.target.value.split("\n") } : r)))
                  }
                  onBlur={() =>
                    update(rules.map((r, i) => (i === index ? { ...r, folders: splitList((r.folders ?? []).join("\n")) } : r)))
                  }
                />
              </label>
            )}
            {rule.kind === "avoid_words" && (
              <label className="keeper-rule-detail">
                <span>{t("Words that mark a copy (comma separated, blank for the defaults)")}</span>
                <input
                  value={(rule.words ?? []).join(", ")}
                  placeholder={t("backup, copy, (1), old")}
                  onChange={(e) =>
                    update(rules.map((r, i) => (i === index ? { ...r, words: e.target.value.split(",").map((w) => w.trimStart()) } : r)))
                  }
                />
              </label>
            )}
          </li>
        ))}
      </ol>
      <div className="keeper-rules-add">
        <label>
          <span>{t("Add a rule")}</span>
          <select
            value=""
            disabled={!unused.length}
            onChange={(e) => {
              const kind = e.target.value as KeeperRuleKind;
              if (kind) update([...rules, kind === "prefer_folder" ? { kind, folders: [] } : { kind }]);
            }}
          >
            <option value="">{t("Choose…")}</option>
            {unused.map((kind) => (
              <option key={kind} value={kind}>
                {RULE_LABELS[kind]}
              </option>
            ))}
          </select>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={overwrite}
            onChange={(e) => {
              setOverwrite(e.target.checked);
              setPreview(null);
            }}
          />
          {t("Also replace keepers I already chose")}
        </label>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {preview && (
        <div className="keeper-rules-preview">
          <p>
            {count(preview.summary.groups, "group")}: {count(preview.summary.chosen, "new keeper")},{" "}
            {preview.summary.already_decided}{" "}{t("already decided,")}{" "}{preview.summary.undecided}{" "}{t("left for you to pick")}
            {preview.summary.rejected_skipped ? `, ${count(preview.summary.rejected_skipped, "bad match", "bad matches")} skipped` : ""}.
          </p>
          {changedRows.length > 0 && (
            <div className="tag-grid-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t("Keeper")}</th>
                    <th>{t("Copies")}</th>
                    <th>{t("Why")}</th>
                  </tr>
                </thead>
                <tbody>
                  {changedRows.slice(0, 100).map((row) => (
                    <tr key={row.dedup_key}>
                      <td title={row.keeper ?? ""}>{baseName(row.keeper)}</td>
                      <td>{row.copies}</td>
                      <td>{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
