import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Dialog,
  DropdownMenu,
  Kpi,
  Tabs,
  Tooltip,
} from "../ui";
import type { BadgeTone } from "../ui";
import styles from "./UiKitGallery.module.css";

import { t } from "../i18n";
const BADGE_TONES: BadgeTone[] = [
  "neutral",
  "accent",
  "ready",
  "review",
  "high",
  "medium",
  "success",
];

/**
 * Living gallery of the shared UI-kit primitives (reachable at #/ui-kit).
 *
 * Renders every primitive and variant so they can be visually verified against
 * any active theme. This is the in-app, air-gap-friendly analogue of a
 * Storybook canvas and doubles as documentation for the design system.
 */
export function UiKitGallery() {
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <div className={styles.page}>
      <div className={styles.intro}>
        <h2>{t("Audiotheca UI kit")}</h2>
        <p>
          {t("Radix-backed, token-driven primitives that re-theme with every built-in and custom theme. This gallery is the adoption target for migrating existing screens without changing any Audiotheca functionality.")}
        </p>
      </div>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t("Buttons")}</h3>
        <div className={styles.row}>
          <Button variant="primary">{t("Primary")}</Button>
          <Button variant="secondary">{t("Secondary")}</Button>
          <Button variant="ghost">{t("Ghost")}</Button>
          <Button variant="danger">{t("Danger")}</Button>
          <Button variant="secondary" active>
            {t("Active")}
          </Button>
          <Button variant="icon" aria-label={t("Icon button")}>
            ◐
          </Button>
          <Button variant="primary" disabled>
            {t("Disabled")}
          </Button>
        </div>
        <div className={styles.row}>
          <Button size="sm" variant="primary">
            {t("Small primary")}
          </Button>
          <Button size="sm" variant="secondary">
            {t("Small secondary")}
          </Button>
          <Button size="sm" variant="danger">
            {t("Small danger")}
          </Button>
        </div>
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t("Badges")}</h3>
        <div className={styles.row}>
          {BADGE_TONES.map((tone) => (
            <Badge key={tone} tone={tone}>
              {tone}
            </Badge>
          ))}
        </div>
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t("KPIs")}</h3>
        <div className={styles.grid}>
          <Kpi label={t("Scanned")} value={(1284).toLocaleString()} hint={t("items this run")} />
          <Kpi label={t("Route ready")} value="58%" tone="ready" />
          <Kpi label={t("Needs review")} value="12" tone="review" />
          <Kpi label={t("Scan failures")} value="1" tone="danger" />
        </div>
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t("Cards")}</h3>
        <div className={styles.grid}>
          <Card>
            <CardHeader title={t("Duplicates & archives")} subtitle={t("dedupe + coexistence")} />
            <CardBody>
              <div className={styles.row}>
                <Badge tone="high">{t("3 groups")}</Badge>
                <Badge tone="ready">{t("keeper set")}</Badge>
              </div>
            </CardBody>
          </Card>
          <Card elevated>
            <CardHeader
              title={t("Elevated card")}
              subtitle={t("with actions")}
              actions={
                <Button size="sm" variant="secondary">
                  {t("Action")}
                </Button>
              }
            />
            <CardBody>{t("Panels, KPIs and review rows can be composed from these.")}</CardBody>
          </Card>
        </div>
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t("Tabs")}</h3>
        <Tabs
          aria-label={t("Sample tabs")}
          items={[
            { value: "overview", label: "Overview", content: <p>{t("Overview content.")}</p> },
            { value: "details", label: "Details", content: <p>{t("Details content.")}</p> },
            { value: "audit", label: "Audit", content: <p>{t("Audit content.")}</p> },
          ]}
        />
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>{t("Overlays")}</h3>
        <div className={styles.row}>
          <Tooltip content="Radix-powered tooltip, themed via tokens.">
            <Button variant="secondary">{t("Hover for tooltip")}</Button>
          </Tooltip>
          <Button variant="primary" onClick={() => setDialogOpen(true)}>
            {t("Open dialog")}
          </Button>
          <Dialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            title={t("Confirm live action")}
            description={t("Radix Dialog with focus trap, escape-to-close and overlay.")}
            footer={
              <div className={styles.row}>
                <Button variant="secondary" onClick={() => setDialogOpen(false)}>
                  {t("Cancel")}
                </Button>
                <Button variant="danger" onClick={() => setDialogOpen(false)}>
                  {t("Proceed")}
                </Button>
              </div>
            }
          >
            <p style={{ color: "var(--ui-fg-muted)", fontSize: "var(--ui-fs-sm)" }}>
              {t("Dialogs replace the ad-hoc modal markup with an accessible primitive.")}
            </p>
          </Dialog>
          <DropdownMenu
            align="start"
            ariaLabel={t("Sample actions")}
            trigger={<Button variant="secondary">{t("Open menu")}</Button>}
            items={[
              { id: "keep", label: "Keep", onSelect: () => undefined },
              { id: "review", label: "Send to review", tone: "accent", onSelect: () => undefined },
              { id: "reject", label: "Reject", tone: "danger", onSelect: () => undefined },
            ]}
          />
        </div>
      </section>
    </div>
  );
}
