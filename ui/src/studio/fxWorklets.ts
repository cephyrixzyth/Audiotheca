/** Loads the Studio effect worklets (pitch, formant, reverse) once per audio context. */
import workletUrl from "./fxWorklet.ts?worker&url";
import { WORKLET_TYPES } from "./effects";
import type { Effect } from "./effects";
import type { Session } from "./model";

const pending = new WeakMap<BaseAudioContext, Promise<boolean>>();
const loaded = new WeakSet<BaseAudioContext>();

export function loadStudioWorklets(ctx: BaseAudioContext): Promise<boolean> {
  let p = pending.get(ctx);
  if (!p) {
    p = (async () => {
      try {
        if (!ctx.audioWorklet) return false;
        await ctx.audioWorklet.addModule(workletUrl);
        loaded.add(ctx);
        return true;
      } catch {
        return false;
      }
    })();
    pending.set(ctx, p);
  }
  return p;
}

export const studioWorkletsReady = (ctx: BaseAudioContext) => loaded.has(ctx);

/** Whether any insert or send in the session runs in a worklet. */
export function needsWorklets(s: Session) {
  const strips = [s.master, ...s.tracks];
  // Effect builder inserts hold whole chains of inserts in their lanes.
  const uses = (e: Effect): boolean => WORKLET_TYPES.has(e.type) || !!e.graph?.lanes.some((l) => l.effects.some(uses));
  return strips.some((t) => t.inserts.some(uses)) ||
    s.tracks.some((t) => t.sends.some((x) => x.reverse)) ||
    (s.blocks?.fx ?? []).some((b) => WORKLET_TYPES.has(b.effect.type)) ||
    (s.blocks?.sends ?? []).some((b) => b.offset < 0);
}
