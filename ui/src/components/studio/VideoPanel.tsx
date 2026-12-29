import { useEffect, useRef } from "react";
import { formatClock } from "../../studio/model";
import type { Session } from "../../studio/model";
import { Button } from "../../ui";

import { t } from "../../i18n";
/** How far the picture may drift from the playhead before it is corrected, in seconds. */
const DRIFT = 0.08;

/**
 * Shows the session's video in sync with the playhead. The video element is
 * muted: its sound, when it has any, was imported as an audio track so it
 * goes through the mixer like everything else.
 */
export function VideoPanel({
  session,
  url,
  cursor,
  playing,
  remove,
}: {
  session: Session;
  url: string;
  cursor: number;
  playing: boolean;
  remove: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const v = session.video;
  const source = v && session.sources.find((x) => x.id === v.sourceId);
  const local = v ? cursor - v.start : 0;
  const inside = !!source && local >= 0 && local < source.duration;

  useEffect(() => {
    const el = ref.current;
    if (!el || !v) return;
    if (!inside) {
      if (!el.paused) el.pause();
      const rest = local < 0 ? 0 : Math.max(0, el.duration - 0.05);
      if (el.readyState > 0 && !el.seeking && Math.abs(el.currentTime - rest) > 0.01) el.currentTime = rest;
      return;
    }
    if (playing) {
      // While a seek is still landing, asking again would restart it on every tick.
      if (!el.seeking && Math.abs(el.currentTime - local) > DRIFT) el.currentTime = local;
      if (el.paused) void el.play().catch(() => undefined);
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - local) > 0.01) el.currentTime = local;
    }
  }, [playing, local, inside, v]);

  if (!v || !source) return null;
  return (
    <section className="daw-video" aria-label={t("Video")}>
      <div className="studio-current-clip">
        <i />
        {t("Video")}
      </div>
      <div className={"daw-video-frame" + (inside ? "" : " is-outside")}>
        <video ref={ref} src={url} muted playsInline preload="auto" aria-label={"Video " + source.name} />
        {!inside && <span>{local < 0 ? "Video starts at " + formatClock(v.start) : t("Video ended")}</span>}
      </div>
      <p className="daw-hint">
        {source.name}{" "}{t("· starts at")}{" "}{formatClock(v.start)}{t(". Drag the video bar on the timeline to line it up.")}
      </p>
      <Button size="sm" variant="ghost" onClick={remove}>
        {t("Remove video")}
      </Button>
    </section>
  );
}
