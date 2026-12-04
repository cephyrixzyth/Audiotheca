import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { LoadingStatus } from "../../ui/LoadingStatus";
import "./workspace.css";

const SpatialStudio = lazy(() => import("../SpatialStudio"));
const DjMode = lazy(() => import("./DjMode"));

export default function StudioWorkspace({ active }: { active: boolean }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const showDj = params.get("studioMode") === "dj";
  const djActive = active && showDj;
  const workstationActive = active && !showDj;
  const [djOpened, setDjOpened] = useState(showDj);
  const [workstationOpened, setWorkstationOpened] = useState(!showDj);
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

  return (
    <div className="studio-workspace">
      <nav className="studio-mode-nav" aria-label="Studio modes">
        <Link to={target(false)} aria-current={showDj ? undefined : "page"}>Workstation</Link>
        <Link to={target(true)} aria-current={showDj ? "page" : undefined}>DJ mode</Link>
      </nav>
      {(workstationActive || workstationOpened) && (
        <div hidden={!workstationActive}>
          <Suspense fallback={<LoadingStatus>Opening workstation…</LoadingStatus>}>
            <SpatialStudio active={workstationActive} libraryPath={workstationActive ? params.get("path") || undefined : undefined} />
          </Suspense>
        </div>
      )}
      {(djActive || djOpened) && (
        <div hidden={!djActive}>
          <Suspense fallback={<LoadingStatus>Opening DJ mode…</LoadingStatus>}>
            <DjMode active={djActive} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
