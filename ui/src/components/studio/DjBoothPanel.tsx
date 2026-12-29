import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "../../contexts/ThemeContext";
import { StudioRoom } from "../../studio/room";
import { resolveGear } from "../../themes/gear";
import type { BoothActions, BoothState } from "../../studio/dj/booth";
import { Button } from "../../ui";
import "../SpatialStudio.css";

import { t } from "../../i18n";
export default function DjBoothPanel({ state, actions }: { state: BoothState; actions: BoothActions }) {
  const { activeTheme, gearOverrides } = useTheme();
  const gearSkins = useMemo(() => resolveGear(activeTheme.gear, gearOverrides), [activeTheme, gearOverrides]);
  const host = useRef<HTMLDivElement>(null);
  const room = useRef<StudioRoom | null>(null);
  const latest = useRef(actions);
  latest.current = actions;
  const [inHeadset, setInHeadset] = useState(false);
  const [canEnter, setCanEnter] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!host.current) return;
    let disposed = false;
    try {
      room.current = new StudioRoom(host.current, {
        select: () => {}, drag: () => {}, buffer: () => undefined, level: () => 0,
        command: () => {}, listener: () => {}, immersive: setInHeadset,
        dj: {
          dispatch: (command) => latest.current.dispatch(command),
          record: () => latest.current.record(),
          libraryStep: (step) => latest.current.libraryStep(step),
          libraryLoad: (deck) => latest.current.libraryLoad(deck),
        },
      });
      if (window.isSecureContext) void navigator.xr?.isSessionSupported("immersive-vr")
        .then((supported) => { if (!disposed) setCanEnter(supported); }).catch(() => undefined);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
    return () => {
      disposed = true;
      room.current?.dispose();
      room.current = null;
    };
  }, []);

  useEffect(() => room.current?.setTheme(activeTheme.id, activeTheme.tokens), [activeTheme]);
  useEffect(() => room.current?.setGearSkins(gearSkins), [gearSkins]);
  useEffect(() => room.current?.setBooth(state), [state]);
  return (
    <section className="studio-room-panel" aria-label={t("DJ booth")}>
      <div className="studio-room-top">
        <Button disabled={!canEnter || inHeadset} onClick={() => {
          setProblem("");
          void room.current?.enter().catch((error) => setProblem(String(error)));
        }}>{inHeadset ? t("DJ booth in headset") : t("Enter DJ booth in VR")}</Button>
      </div>
      <div className="studio-scene" ref={host} />
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}
