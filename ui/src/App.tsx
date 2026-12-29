import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import "./App.css";
import "./workspace.css";
import { LoadingStatus } from "./ui/LoadingStatus";
import { fetchRun, fetchRuns, fetchHealth, fetchLibraryRoots } from "./api/client";
import { useActiveJob } from "./hooks/useJobs";
import { ContextSidebar, ContextSidebarProvider } from "./components/ContextSidebar";
import { TabEmptyState } from "./components/TabEmptyState";
import { FirstRunWizard, shouldShowFirstRunWizard } from "./components/FirstRunWizard";
import { Walkthrough } from "./components/walkthrough/Walkthrough";
import { OPEN_WALKTHROUGH_EVENT, shouldOfferWalkthrough, walkthroughSteps } from "./components/walkthrough/steps";
import { useAccount } from "./account/AccountContext";
import { CloseConfirmDialog } from "./components/CloseConfirmDialog";
import { ProcessBanner } from "./components/ProcessBanner";
import { ReadOnlyLibraryBanner } from "./components/ReadOnlyLibraryBanner";
import { SectionTabs, REVIEW_TAB_IDS } from "./components/NavTabs";
import { WorkspaceBoundary } from "./components/WorkspaceBoundary";
import { WorkspaceFrame, pageTitle } from "./components/WorkspaceFrame";
import { WorkspaceIcon } from "./ui/WorkspaceIcon";
import { scanLabel } from "./utils/scanDisplay";
import { primaryNavId } from "./utils/navTabs";
import { CommandPalette } from "./components/CommandPalette";
import { Button, LabeledSelect } from "./ui";
import { addressLocation, pathForTab, readRunParam, setRunParam, tabForPath, workspaceLocation } from "./routes";
import { FileExplorerProvider } from "./contexts/FileExplorerContext";
import { useTheme } from "./contexts/ThemeContext";
import { themeArtwork } from "./themes/presets";
import { useLibraryRoot } from "./hooks/useLibraryRoot";
import { useDesktopCloseHandler } from "./hooks/useDesktopCloseHandler";
import { watchDesktopOpens } from "./studio/desktopOpen";
import type { RunListItem, RunSummary, TabId } from "./types";
import { formatEngineLabel, formatEngineVersion } from "./utils/scanDisplay";
import { webUiHeaderLabel } from "./utils/uiVersion";
import { isTauri } from "./platform";

import { t } from "./i18n";
const WorkspaceHome = lazy(() => import("./components/WorkspaceHome").then(module => ({ default: module.WorkspaceHome })));
const LibraryWorkspace = lazy(() => import("./components/FileExplorer").then(module => ({ default: module.LibraryWorkspace })));
const ScanPanel = lazy(() => import("./components/ScanPanel").then(module => ({ default: module.ScanPanel })));
const HelpPanel = lazy(() => import("./components/HelpPanel").then(module => ({ default: module.HelpPanel })));
const EnvironmentPanel = lazy(() => import("./components/EnvironmentPanel").then(module => ({ default: module.EnvironmentPanel })));
const VendorTools = lazy(() => import("./components/VendorTools").then(module => ({ default: module.VendorTools })));
const UiKitGallery = lazy(() => import("./components/UiKitGallery").then(module => ({ default: module.UiKitGallery })));
const DuplicateReview = lazy(() => import("./components/DuplicateReview").then(module => ({ default: module.DuplicateReview })));
const InvestigationInbox = lazy(() => import("./components/InvestigationInbox").then(module => ({ default: module.InvestigationInbox })));
const RestructurePlan = lazy(() => import("./components/RestructurePlan").then(module => ({ default: module.RestructurePlan })));
const ScanAudit = lazy(() => import("./components/ScanAudit").then(module => ({ default: module.ScanAudit })));
const SceneRenames = lazy(() => import("./components/SceneRenames").then(module => ({ default: module.SceneRenames })));
const DeepIdentifyReview = lazy(() => import("./components/DeepIdentifyReview").then(module => ({ default: module.DeepIdentifyReview })));
const PluginLedgerPanel = lazy(() => import("./components/PluginLedgerPanel").then(module => ({ default: module.PluginLedgerPanel })));
const AutomationPanel = lazy(() => import("./components/AutomationPanel").then(module => ({ default: module.AutomationPanel })));
const RecoveryDialog = lazy(() => import("./components/RecoveryDialog").then(module => ({ default: module.RecoveryDialog })));
const LibraryToolsPanel = lazy(() => import("./components/LibraryToolsPanel").then(module => ({ default: module.LibraryToolsPanel })));
const LibraryHealthPanel = lazy(() => import("./components/LibraryHealthPanel").then(module => ({ default: module.LibraryHealthPanel })));
const SpaceRecovery = lazy(() => import("./components/SpaceRecovery").then(module => ({ default: module.SpaceRecovery })));
const MalwarePanel = lazy(() => import("./components/MalwarePanel").then(module => ({ default: module.MalwarePanel })));
const ArchivePeek = lazy(() => import("./components/ArchivePeek").then(module => ({ default: module.ArchivePeek })));
const SkippedFiles = lazy(() => import("./components/SkippedFiles").then(module => ({ default: module.SkippedFiles })));
const ListenWorkspace = lazy(() => import("./components/listen/ListenWorkspace"));
const StudioWorkspace = lazy(() => import("./components/studio/StudioWorkspace"));

const SUBTREE_TABS: TabId[] = [
  ...REVIEW_TAB_IDS.filter((id) => id !== "skipped"),
];

/** System pages that work on files or settings, not on a scan run: no Run picker there. */
const RUNLESS_PAGES = new Set<TabId>(["library-health", "library-tools", "environment"]);

export default function App() {
  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const { activeTheme } = useTheme();
  const room = themeArtwork(activeTheme);
  const location = useLocation();
  const navigate = useNavigate();
  const tab = tabForPath(location.pathname);
  const [studioOpened, setStudioOpened] = useState(tab === "studio");
  useEffect(() => {
    if (tab === "studio") setStudioOpened(true);
  }, [tab]);
  const showUiKit = location.pathname === "/ui-kit";
  // The selected run is deep-linkable via the `?run=` query param, so it
  // survives reloads, back/forward, and can be shared as a URL.
  const stamp = readRunParam(location.search);
  const setTab = useCallback(
    (id: TabId) => navigate(workspaceLocation(pathForTab(id), location.search)),
    [navigate, location.search],
  );
  const setStamp = useCallback(
    (next: string) =>
      navigate(
        { pathname: location.pathname, search: setRunParam(location.search, next) },
        { replace: true },
      ),
    [navigate, location.pathname, location.search],
  );
  const [error, setError] = useState<string | null>(null);
  const scanActive = useActiveJob() !== null;
  const [engineVersion, setEngineVersion] = useState<string | null>(null);
  const [uiVersion, setUiVersion] = useState<string | null>(null);
  const [showFirstRun, setShowFirstRun] = useState(false);
  // False until the setup check answers, so the tour never opens underneath the setup wizard.
  const [setupChecked, setSetupChecked] = useState(false);
  const [showTour, setShowTour] = useState(false);
  const [tourOffered, setTourOffered] = useState(false);
  const account = useAccount();
  const libraryRoot = useLibraryRoot();
  const explorerSubtree = SUBTREE_TABS.includes(tab) ? libraryRoot : null;
  const desktopClose = useDesktopCloseHandler();
  // Desktop: a Studio project opened from the file manager switches to Studio.
  useEffect(() => watchDesktopOpens(() => navigate(pathForTab("studio"))), [navigate]);

  useEffect(() => {
    if (location.pathname === "/") {
      navigate(pathForTab("dashboard"), { replace: true });
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    fetchHealth()
      .then((h) => {
        setEngineVersion(h.engine_version);
        setUiVersion(h.ui_version ?? null);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    fetchLibraryRoots()
      .then((data) => {
        if (shouldShowFirstRunWizard(data.configured === true)) {
          setShowFirstRun(true);
        }
      })
      .catch(() => undefined)
      .finally(() => setSetupChecked(true));
  }, []);

  // First load: offer the walkthrough once setup is out of the way. It can be skipped and replayed from Help.
  useEffect(() => {
    if (!setupChecked || showFirstRun || tourOffered) return;
    setTourOffered(true);
    if (shouldOfferWalkthrough()) setShowTour(true);
  }, [setupChecked, showFirstRun, tourOffered]);

  useEffect(() => {
    const open = () => { setShowFirstRun(false); setShowTour(true); };
    window.addEventListener(OPEN_WALKTHROUGH_EVENT, open);
    return () => window.removeEventListener(OPEN_WALKTHROUGH_EVENT, open);
  }, []);

  const reloadRuns = useCallback(() => {
    const attempt = (retriesLeft: number) => {
      fetchRuns()
        .then((list) => {
          setRuns(list);
          setError(null);
        })
        .catch((err: Error) => {
          if (retriesLeft > 0) {
            window.setTimeout(() => attempt(retriesLeft - 1), 2000);
          } else {
            setError(err.message);
          }
        });
    };
    attempt(3);
  }, []);

  useEffect(() => {
    reloadRuns();
  }, [reloadRuns]);

  // Default the deep-linked run to the latest available when none is selected.
  // The run list can land while a navigation is still on its way to the screen,
  // so this starts from the address itself: starting from the route this render
  // holds would send the person back to the page they just left.
  useEffect(() => {
    if (stamp || runs.length === 0) return;
    const current = addressLocation();
    if (readRunParam(current.search)) return;
    navigate(
      { pathname: current.pathname, search: setRunParam(current.search, runs[0].stamp) },
      { replace: true },
    );
  }, [stamp, runs, navigate]);

  useEffect(() => {
    if (!stamp) {
      setSummary(null);
      setSummaryLoading(false);
      return;
    }
    let cancelled = false;
    setSummary(null);
    setSummaryLoading(true);
    setError(null);
    fetchRun(stamp)
      .then((next) => {
        if (!cancelled) setSummary(next);
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setSummary(null);
          setError(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setSummaryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stamp]);

  const onScanComplete = useCallback(
    (newStamp: string) => {
      reloadRuns();
      navigate({
        pathname: pathForTab("scan-audit"),
        search: setRunParam(location.search, newStamp),
      });
    },
    [reloadRuns, navigate, location.search],
  );

  return (
    <FileExplorerProvider stamp={stamp || undefined} subtreeRoot={explorerSubtree}>
      <ContextSidebarProvider tab={tab} stamp={stamp}>
        <WorkspaceFrame tab={tab} scanActive={scanActive} root={libraryRoot}
          version={`${formatEngineLabel(engineVersion ?? summary?.engine_version)} · ${webUiHeaderLabel(uiVersion)}`}>
          <main className="main workspace-content" id="workspace-content" tabIndex={-1} data-page={tab}>
              <ReadOnlyLibraryBanner />
              <ProcessBanner />
              {!showUiKit && (tab === "dashboard" ? (
                <section className="workspace-masthead overview-cover" aria-labelledby="workspace-title">
                  <img src={`${import.meta.env.BASE_URL}rooms/${room}.webp`} alt="" />
                  <div className="cover-copy">
                    <h2 id="workspace-title">{t("Dashboard")}</h2>
                    <p>{runs.length ? t("Saved scans: {count}", { count: runs.length.toLocaleString() }) + (summary ? " · " + t("{count} items in selected scan", { count: summary.scanned.toLocaleString() }) : "") : t("Scan your first audio library or open a mix session.")}</p>
                    <div className="workspace-actions"><Button variant="primary" onClick={() => setTab("scan")}><WorkspaceIcon name="scan" size={17} />{t("Scan library")}</Button></div>
                  </div>
                </section>
              ) : (
                <div className={["review", "system"].includes(primaryNavId(tab)) ? "page-heading compact" : "page-heading"}>
                  <h2>{pageTitle(tab)}</h2>
                  <img alt="" src={`${import.meta.env.BASE_URL}rooms/${({review: "review", system: "system", dashboard: "library", listen: "vinyl-lounge"} as Record<string, string>)[primaryNavId(tab)] ?? primaryNavId(tab)}.webp`} />
                </div>
              ))}
              {!showUiKit && <SectionTabs tab={tab} />}
              {showUiKit && <Suspense fallback={<LoadingStatus />}><UiKitGallery /></Suspense>}
              {["dashboard", "review", "system"].includes(primaryNavId(tab)) && !RUNLESS_PAGES.has(tab) && !showUiKit && runs.length > 0 && (
                <div className="toolbar compact-toolbar run-strip">
                  <LabeledSelect
                    className="field-input"
                    wrapperClassName="field-label-inline"
                    label={t("Run")}
                    value={stamp}
                    onChange={(e) => setStamp(e.target.value)}
                  >
                    {runs.map((run) => (
                      <option key={run.stamp} value={run.stamp} title={run.stamp}>
                        {scanLabel(run.stamp)}
                        {run.engine_version ? ` · ${formatEngineVersion(run.engine_version)}` : ""}
                        {run.dry_run === false ? t(" · LIVE") : ""}
                      </option>
                    ))}
                  </LabeledSelect>
                  {summary && (
                    <span className="count-muted" title={summary.stamp}>
                      {summary.dry_run ? t("Dry run") : t("Live run")}
                    </span>
                  )}
                </div>
              )}

              {!showUiKit && <ContextSidebar />}
              {error && <div className="error">{error}</div>}

              <WorkspaceBoundary route={tab + stamp}><Suspense fallback={<LoadingStatus>{t("Opening workspace…")}</LoadingStatus>}>
              {(tab === "scan" || scanActive) && (
                <div
                  className={tab !== "scan" ? "scan-panel-hidden" : undefined}
                  aria-hidden={tab !== "scan"}
                  inert={tab !== "scan"}
                >
                  <ScanPanel onRunComplete={onScanComplete} />
                </div>
              )}

              {tab === "library" && <LibraryWorkspace stamp={stamp || null} />}
              {(tab === "studio" || studioOpened) && (
                <div hidden={tab !== "studio"}>
                  <Suspense fallback={<LoadingStatus>{t("Opening studio…")}</LoadingStatus>}>
                    <StudioWorkspace active={tab === "studio"} />
                  </Suspense>
                </div>
              )}
              {tab === "dashboard" && !showUiKit && (
                <WorkspaceHome stamp={stamp} selectRun={setStamp}
                  summary={summary}
                  summaryLoading={summaryLoading}
                  runs={runs}
                  onNavigate={setTab}
                />
              )}
              {tab === "investigation" &&
                (stamp ? (
                  <InvestigationInbox key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="investigation" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "duplicates" &&
                (stamp ? (
                  <DuplicateReview key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="duplicates" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "restructure" &&
                (stamp ? (
                  <RestructurePlan key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="restructure" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "archives" &&
                (stamp ? (
                  <ArchivePeek key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="archives" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "scene-renames" &&
                (stamp ? (
                  <SceneRenames key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="scene-renames" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "deep-identify" &&
                (stamp ? (
                  <DeepIdentifyReview key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="deep-identify" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "scan-audit" &&
                (stamp ? (
                  <ScanAudit key={stamp} stamp={stamp} />
                ) : (
                  <TabEmptyState tab="scan-audit" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "skipped" &&
                (stamp ? (
                  <SkippedFiles key={stamp} stamp={stamp} runs={runs} />
                ) : (
                  <TabEmptyState tab="skipped" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "space-recovery" &&
                (stamp ? (
                  <SpaceRecovery stamp={stamp} />
                ) : (
                  <TabEmptyState tab="space-recovery" onStartScan={() => setTab("scan")} />
                ))}
              {tab === "listen" && <ListenWorkspace />}
              {tab === "library-health" && <LibraryHealthPanel />}
              {tab === "library-tools" && <LibraryToolsPanel />}
              {tab === "plugins" && <PluginLedgerPanel stamp={stamp || undefined} />}
              {tab === "automation" && <AutomationPanel stamp={stamp || undefined} />}
              {tab === "security" && <MalwarePanel stamp={stamp || undefined} />}
              {tab === "environment" && <EnvironmentPanel />}
              {tab === "help" && <HelpPanel />}
              {tab === "vendors" && <VendorTools key={stamp} stamp={stamp || undefined} />}
              </Suspense></WorkspaceBoundary>
            </main>
        </WorkspaceFrame>
        <CommandPalette />
        <Suspense fallback={null}><RecoveryDialog /></Suspense>
        {showFirstRun && (
          <FirstRunWizard onNavigate={setTab} onComplete={() => setShowFirstRun(false)} />
        )}
        {showTour && (
          <Walkthrough
            steps={walkthroughSteps({
              role: account.state.user?.role === "member" ? "member" : "admin",
              accounts: account.web && account.state.accounts_enabled && account.state.user?.kind === "user",
              canSetUpSignIn: account.web && !account.state.accounts_enabled && account.state.setup_allowed,
              desktop: isTauri(),
            })}
            onNavigate={setTab}
            onClose={() => setShowTour(false)}
          />
        )}
        {isTauri() && (
          <CloseConfirmDialog
            open={desktopClose.dialogOpen}
            initialAction={desktopClose.dialogAction}
            onConfirm={desktopClose.onDialogConfirm}
            onCancel={desktopClose.onDialogCancel}
          />
        )}
      </ContextSidebarProvider>
    </FileExplorerProvider>
  );
}
