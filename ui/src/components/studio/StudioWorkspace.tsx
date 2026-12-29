import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { StudioMixImport } from "../SpatialStudio";
import { LoadingStatus } from "../../ui/LoadingStatus";
import "./workspace.css";

import { t } from "../../i18n";
const SpatialStudio = lazy(() => import("../SpatialStudio"));
const DjMode = lazy(() => import("./DjMode"));

export default function StudioWorkspace({ active }: { active: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const showDj = params.get("studioMode") === "dj";
  const djActive = active && showDj;
  const workstationActive = active && !showDj;
  const [djOpened, setDjOpened] = useState(showDj);
  const [workstationOpened, setWorkstationOpened] = useState(!showDj);
  const [mixImport, setMixImport] = useState<StudioMixImport>();
  useEffect(() => {
    if (djActive) setDjOpened(true);
    if (workstationActive) setWorkstationOpened(true);
  }, [djActive, workstationActive]);

  function target(dj: boolean) {
    const next = new URLSearchParams(location.search);
    if (dj) next.set("studioMode", "dj");
    else next.delete("studioMode");
    return { pathname: location.pathname, search: next.toString() };
  }

  function addMix(file: File, markers?: { time: number; name: string }[]) {
    setMixImport((current) => current ?? { file, markers, settled: () => setMixImport(undefined) });
    navigate(target(false));
  }

  return (
    <div className="studio-workspace">
      <nav className="studio-mode-nav" aria-label={t("Studio modes")}>
        <Link to={target(false)} aria-current={showDj ? undefined : "page"}>{t("Workstation")}</Link>
        <Link to={target(true)} aria-current={showDj ? "page" : undefined}>{t("DJ mode")}</Link>
      </nav>
      {(workstationActive || workstationOpened) && (
        <div hidden={!workstationActive}>
          <Suspense fallback={<LoadingStatus>{t("Opening workstation…")}</LoadingStatus>}>
            <SpatialStudio active={workstationActive} mixImport={mixImport}
              libraryPath={workstationActive ? params.get("path") || undefined : undefined} />
          </Suspense>
        </div>
      )}
      {(djActive || djOpened) && (
        <div hidden={!djActive}>
          <Suspense fallback={<LoadingStatus>{t("Opening DJ mode…")}</LoadingStatus>}>
            <DjMode active={djActive} onAddMix={addMix} mixImportPending={!!mixImport} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
