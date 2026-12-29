/**
 * Baking timeline effect blocks: a block's effect is rendered once, per track
 * it covers, into audio that plays alongside the track while the block's effect
 * is not built at all, which saves its processing. The baked audio is what the
 * block adds: the track rendered with the block minus the track rendered
 * without it (both pre-fader, from a few seconds before the block so every
 * effect is settled, through the effect's tail). Played next to the track's
 * own chain it gives back the same sound, even at the block's edges. Changing
 * anything the bake was rendered from (the block, the track's clips, inserts
 * or instrument, other blocks over it, its modulators, the tempo) makes it
 * stale, and the block goes back to running live by itself.
 */
import { blockTracks } from "./blocks";
import type { FxBlock } from "./blocks";
import type { Session, Track } from "./model";

/** Audio a block was baked into, per track, and what it was rendered from. */
export type BlockBake = { key: string; tracks: Record<string, { sourceId: string; start: number }> };

/** Baked audio that plays in place of a block on one track. */
export type BakedPlay = { block: string; track: string; start: number; end: number; sourceId: string; at: number };

/** FNV-1a over a string, as hex (two 32-bit lanes). */
function hash(text: string) {
  let a = 0x811c9dc5,
    b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (a >>> 7), 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** JSON with object keys sorted, so a saved and reopened session gives the same key. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(o[k])).join(",") + "}";
  }
  return JSON.stringify(v) ?? "null";
}

const plain = <B extends { name?: string; bake?: BlockBake }>(b: B) => {
  const rest = { ...b };
  delete rest.name;
  delete rest.bake;
  return rest;
};

/** What a block's bake is rendered from. */
export function bakeKey(s: Session, block: FxBlock): string {
  const tracks = blockTracks(s, block);
  const ids = new Set(tracks.map((t) => t.id));
  const sound = (t: Track) => [t.id, t.kind, t.clips, t.inserts, t.instrument ?? null, t.choke ?? 0, t.phase, t.automation.filter((l) => l.param.startsWith("fx:")), t.automationMode, t.tempo ?? 0];
  const blocks = s.blocks;
  return hash(
    canonical([
      plain(block),
      tracks.map(sound),
      (blocks?.fx ?? []).filter((b) => b.id !== block.id && blockTracks(s, b).some((t) => ids.has(t.id))).map(plain),
      (blocks?.automation ?? []).filter((b) => b.param.startsWith("fx:") && blockTracks(s, b).some((t) => ids.has(t.id))).map(plain),
      (s.modulators ?? []).filter((m) => m.targets.some((x) => ids.has(x.strip))),
      s.tempo,
      s.meter,
      s.tempoMap ?? [],
    ]),
  );
}

/** Whether a block's bake still matches what it was rendered from. */
export function bakeState(s: Session, block: FxBlock): "none" | "baked" | "stale" {
  const b = block.bake;
  if (!b) return "none";
  if (b.key !== bakeKey(s, block)) return "stale";
  const ok = blockTracks(s, block).every((t) => {
    const x = b.tracks[t.id];
    return !!x && s.sources.some((src) => src.id === x.sourceId);
  });
  return ok ? "baked" : "stale";
}

/** Blocks that can't be baked, and why. */
export function bakeBlocked(s: Session, block: FxBlock): string | null {
  if (block.effect.sidechain) return "An effect that listens to another track can't be baked.";
  if (!blockTracks(s, block).length) return "The block covers no tracks.";
  if (blockTracks(s, block).some((t) => t.kind === "bus")) return "A block over a bus can't be baked; bake it over the tracks that feed the bus.";
  if (block.end <= block.start) return "The block is empty.";
  // Each bake holds what its block adds with the other live; two baked together would miss how they combine.
  const mine = new Set(blockTracks(s, block).map((t) => t.id));
  const clash = (s.blocks?.fx ?? []).some(
    (b) => b.id !== block.id && b.bake && b.start < block.end && block.start < b.end && blockTracks(s, b).some((t) => mine.has(t.id)),
  );
  if (clash) return "Another baked block overlaps this one on the same track. Unbake it first.";
  return null;
}

/** The current bakes in a session: what plays in place of each baked block. */
export function bakedPlays(s: Session): BakedPlay[] {
  const out: BakedPlay[] = [];
  for (const b of s.blocks?.fx ?? []) {
    if (bakeState(s, b) !== "baked") continue;
    for (const t of blockTracks(s, b)) {
      const x = b.bake!.tracks[t.id];
      out.push({ block: b.id, track: t.id, start: b.start, end: b.end, sourceId: x.sourceId, at: x.start });
    }
  }
  return out;
}

/** Seconds rendered before a block so the effects are settled when it starts. */
export const BAKE_PREROLL = 5;

/**
 * The session a bake for one track is rendered from: the track alone,
 * pre-fader and centred, with every other effect block and effect automation
 * over it live, with or without the block, and nothing that acts after its
 * inserts (fader, pan, mute and send blocks).
 */
export function bakeRenderSession(s: Session, trackId: string, blockId: string, withBlock: boolean): Session {
  const blocks = s.blocks;
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      if (t.id !== trackId) return { ...t, solo: false };
      return {
        ...t,
        volume: 1,
        pan: 0,
        panMode: "stereo",
        mute: false,
        solo: false,
        sends: [],
        output: "master",
        automation: t.automation.filter((l) => l.param.startsWith("fx:")),
      };
    }),
    ...(blocks
      ? {
          blocks: {
            fx: blocks.fx
              .filter((b) => withBlock || b.id !== blockId)
              .map((b) => {
                const rest = { ...b };
                delete rest.bake;
                return rest;
              }),
            automation: blocks.automation.filter((b) => b.param.startsWith("fx:")),
            sends: [],
          },
        }
      : {}),
    modulators: (s.modulators ?? []).map((m) => ({ ...m, targets: m.targets.filter((x) => x.param.startsWith("fx:")) })),
  };
}

type Render = (s: Session, o: { from: number; to: number; tail: number; only: Set<string>; bypassMaster: true }) => Promise<AudioBuffer>;

/** Renders what a block adds to one track, from the block's start through `tail` seconds after it. */
export async function renderBake(s: Session, block: FxBlock, trackId: string, render: Render, tail: number): Promise<AudioBuffer> {
  const from = Math.max(0, block.start - BAKE_PREROLL);
  const o = { from, to: block.end, tail, only: new Set([trackId]), bypassMaster: true as const };
  const wet = await render(bakeRenderSession(s, trackId, block.id, true), o);
  const dry = await render(bakeRenderSession(s, trackId, block.id, false), o);
  const rate = wet.sampleRate;
  const skip = Math.round((block.start - from) * rate);
  const length = Math.max(1, Math.min(wet.length, dry.length) - skip);
  const out = new AudioBuffer({ numberOfChannels: wet.numberOfChannels, length, sampleRate: rate });
  for (let c = 0; c < wet.numberOfChannels; c++) {
    const a = wet.getChannelData(c),
      b = dry.getChannelData(c),
      d = out.getChannelData(c);
    for (let i = 0; i < length; i++) d[i] = a[i + skip] - b[i + skip];
  }
  return out;
}

/** Drops a block's bake (unbake). */
export function unbake(s: Session, blockId: string): Session {
  if (!s.blocks) return s;
  return {
    ...s,
    blocks: {
      ...s.blocks,
      fx: s.blocks.fx.map((b) => {
        if (b.id !== blockId || !b.bake) return b;
        const rest = { ...b };
        delete rest.bake;
        return rest;
      }),
    },
  };
}

/** Source ids that baked blocks play. */
export function bakeSources(s: Session): string[] {
  return (s.blocks?.fx ?? []).flatMap((b) => Object.values(b.bake?.tracks ?? {}).map((x) => x.sourceId));
}
