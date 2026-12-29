/**
 * Surround, ambisonic and binaural renders. Tracks are either part of the bed
 * (a fixed channel set: front pair, centre, rears or LFE) or objects placed by
 * their 3D position, panned across the speakers of the chosen layout.
 */
import type { AudioBank } from "./engine";
import { renderSession } from "./engine";
import { MASTER } from "./model";
import type { Point, Session, Track } from "./model";

export type SpatialFormat = "stereo" | "binaural" | "5.1" | "7.1" | "7.1.4" | "ambix";
export type BedRole = "front" | "center" | "rear" | "wide" | "lfe";
export type SpatialRole = { role: "bed"; bed: BedRole } | { role: "object" };

export type Speaker = { name: string; az: number; el: number; lfe?: boolean };

/** Speakers in WAVE channel order, azimuth in degrees (positive to the left), elevation up. */
export const LAYOUTS: Record<"5.1" | "7.1" | "7.1.4", { speakers: Speaker[]; mask: number; label: string }> = {
  "5.1": {
    label: "5.1 surround",
    mask: 0x60f,
    speakers: [
      { name: "L", az: 30, el: 0 }, { name: "R", az: -30, el: 0 }, { name: "C", az: 0, el: 0 }, { name: "LFE", az: 0, el: 0, lfe: true },
      { name: "Ls", az: 110, el: 0 }, { name: "Rs", az: -110, el: 0 },
    ],
  },
  "7.1": {
    label: "7.1 surround",
    mask: 0x63f,
    speakers: [
      { name: "L", az: 30, el: 0 }, { name: "R", az: -30, el: 0 }, { name: "C", az: 0, el: 0 }, { name: "LFE", az: 0, el: 0, lfe: true },
      { name: "Lrs", az: 145, el: 0 }, { name: "Rrs", az: -145, el: 0 }, { name: "Lss", az: 95, el: 0 }, { name: "Rss", az: -95, el: 0 },
    ],
  },
  "7.1.4": {
    label: "7.1.4 immersive (bed with height)",
    mask: 0x2d63f,
    speakers: [
      { name: "L", az: 30, el: 0 }, { name: "R", az: -30, el: 0 }, { name: "C", az: 0, el: 0 }, { name: "LFE", az: 0, el: 0, lfe: true },
      { name: "Lrs", az: 145, el: 0 }, { name: "Rrs", az: -145, el: 0 }, { name: "Lss", az: 95, el: 0 }, { name: "Rss", az: -95, el: 0 },
      { name: "Ltf", az: 45, el: 45 }, { name: "Rtf", az: -45, el: 45 }, { name: "Ltr", az: 135, el: 45 }, { name: "Rtr", az: -135, el: 45 },
    ],
  },
};

export const SPATIAL_FORMATS: { id: SpatialFormat; label: string; channels: number }[] = [
  { id: "stereo", label: "Stereo", channels: 2 },
  { id: "binaural", label: "Binaural (headphones, HRTF)", channels: 2 },
  { id: "5.1", label: "5.1 surround (6 channels)", channels: 6 },
  { id: "7.1", label: "7.1 surround (8 channels)", channels: 8 },
  { id: "7.1.4", label: "7.1.4 immersive (12 channels)", channels: 12 },
  { id: "ambix", label: "Ambisonics, first order AmbiX (4 channels)", channels: 4 },
];

/** Tracks set to 3D are objects; the rest sit in the front pair of the bed. */
export function spatialRole(t: Pick<Track, "panMode"> & { spatial?: SpatialRole }): SpatialRole {
  return t.spatial ?? (t.panMode === "3d" ? { role: "object" } : { role: "bed", bed: "front" });
}

const EAR_HEIGHT = 1.2;
const rad = (d: number) => (d * Math.PI) / 180;

/** Direction of a room position as seen from the listener (front is -z, left is -x). */
export function direction(p: Point): { az: number; el: number } {
  const [x, y, z] = p;
  const az = (Math.atan2(-x, -z) * 180) / Math.PI;
  const el = (Math.atan2(y - EAR_HEIGHT, Math.hypot(x, z)) * 180) / Math.PI;
  return { az, el };
}

const unit = (az: number, el: number) => [Math.cos(rad(el)) * Math.cos(rad(az)), Math.cos(rad(el)) * Math.sin(rad(az)), Math.sin(rad(el))];

/**
 * Speaker gains for a direction: each speaker's share grows with how closely it
 * faces the source (a sharpened cosine), normalised to constant power. The
 * nearest two or three speakers end up carrying almost all of it.
 */
export function panGains(speakers: Speaker[], az: number, el: number, focus = 6): number[] {
  const s = unit(az, el);
  const raw = speakers.map((sp) => {
    if (sp.lfe) return 0;
    const u = unit(sp.az, sp.el);
    const dot = s[0] * u[0] + s[1] * u[1] + s[2] * u[2];
    return dot > 0 ? dot ** focus : 0;
  });
  let power = raw.reduce((a, g) => a + g * g, 0);
  if (power <= 1e-12) {
    // Straight above or behind every speaker's cone: share evenly.
    const n = speakers.filter((sp) => !sp.lfe).length;
    return speakers.map((sp) => (sp.lfe ? 0 : 1 / Math.sqrt(n)));
  }
  power = Math.sqrt(power);
  return raw.map((g) => g / power);
}

/** Channel gains for a stereo pair in the bed: [left gains, right gains]. */
export function bedGains(speakers: Speaker[], bed: BedRole): [number[], number[]] {
  const pick = (names: string[]) => speakers.map((sp) => (names.includes(sp.name) ? 1 : 0));
  const pair = (l: string[], r: string[]): [number[], number[]] => [pick(l), pick(r)];
  if (bed === "center") {
    const c = pick(["C"]).map((g) => g * Math.SQRT1_2);
    return [c, c];
  }
  if (bed === "lfe") {
    const c = pick(["LFE"]).map((g) => g * Math.SQRT1_2);
    return [c, c];
  }
  if (bed === "rear") {
    const has = speakers.some((s) => s.name === "Lrs");
    return has ? pair(["Lrs"], ["Rrs"]) : pair(["Ls"], ["Rs"]);
  }
  if (bed === "wide") {
    const has = speakers.some((s) => s.name === "Lss");
    return has ? pair(["Lss"], ["Rss"]) : pair(["Ls"], ["Rs"]);
  }
  return pair(["L"], ["R"]);
}

/** First-order AmbiX (ACN order W, Y, Z, X; SN3D) gains for a direction. */
export function ambixGains(az: number, el: number): number[] {
  const a = rad(az), e = rad(el);
  return [1, Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
}

function lowpass(x: Float32Array, rate: number, freq: number) {
  const y = new Float32Array(x.length);
  const k = 1 - Math.exp((-2 * Math.PI * freq) / rate);
  let a = 0, b = 0;
  for (let i = 0; i < x.length; i++) {
    a += k * (x[i] - a);
    b += k * (a - b);
    y[i] = b;
  }
  return y;
}

export type SurroundOptions = {
  format: Exclude<SpatialFormat, "stereo" | "binaural">;
  from: number;
  to: number;
  rate: number;
  /** Fraction of every object and bed track also sent to the LFE (low-passed at 120 Hz). */
  lfe: number;
  /** Spread the stereo front bed into the centre and surrounds. */
  upmix: boolean;
  onProgress?: (done: number, total: number, label: string) => void;
};

export type SurroundRender = { channels: Float32Array[]; mask?: number; names: string[] };

/** Renders a multichannel mix: the bed groups once each, every object on its own. */
export async function renderSurround(session: Session, bank: AudioBank, o: SurroundOptions): Promise<SurroundRender> {
  const ambix = o.format === "ambix";
  const layout = o.format === "ambix" ? null : LAYOUTS[o.format];
  const names = ambix ? ["W", "Y", "Z", "X"] : layout!.speakers.map((s) => s.name);
  const frames = Math.max(1, Math.ceil((o.to - o.from) * o.rate));
  const out = names.map(() => new Float32Array(frames));
  const playing = session.tracks.filter((t) => t.kind !== "bus" && t.clips.length);
  const groups = new Map<string, Track[]>();
  for (const t of playing) {
    const r = spatialRole(t as Track & { spatial?: SpatialRole });
    const key = r.role === "object" ? "object:" + t.id : "bed:" + r.bed;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const lfeIndex = names.indexOf("LFE");
  let done = 0;
  for (const [key, tracks] of groups) {
    o.onProgress?.(done++, groups.size, key.startsWith("object:") ? tracks[0].name : "Bed: " + key.slice(4));
    const only = new Set(tracks.map((t) => t.id));
    // Objects render without their stereo pan so position alone places them.
    const flat: Session = {
      ...session,
      tracks: session.tracks.map((t) => (only.has(t.id) && key.startsWith("object:") ? { ...t, panMode: "stereo", pan: 0 } : t)),
    };
    const audio = await renderSession(flat, bank, { from: o.from, to: o.to, sampleRate: o.rate, only, bypassMaster: true });
    const l = audio.getChannelData(0), r = audio.numberOfChannels > 1 ? audio.getChannelData(1) : l;
    const add = (src: Float32Array, gains: number[]) => {
      gains.forEach((g, ch) => {
        if (!g) return;
        const dst = out[ch];
        const n = Math.min(frames, src.length);
        for (let i = 0; i < n; i++) dst[i] += src[i] * g;
      });
    };
    if (key.startsWith("object:")) {
      const mono = new Float32Array(l.length);
      for (let i = 0; i < l.length; i++) mono[i] = (l[i] + r[i]) * 0.5;
      const { az, el } = direction(tracks[0].position);
      add(mono, ambix ? ambixGains(az, el) : panGains(layout!.speakers, az, el));
      if (lfeIndex >= 0 && o.lfe > 0) add(lowpass(mono, o.rate, 120), names.map((_, i) => (i === lfeIndex ? o.lfe : 0)));
      continue;
    }
    const bed = key.slice(4) as BedRole;
    if (ambix) {
      const az = bed === "rear" ? 135 : bed === "wide" ? 90 : bed === "center" || bed === "lfe" ? 0 : 30;
      add(l, ambixGains(bed === "center" || bed === "lfe" ? 0 : az, 0).map((g) => g * (bed === "center" || bed === "lfe" ? Math.SQRT1_2 : 1)));
      add(r, ambixGains(bed === "center" || bed === "lfe" ? 0 : -az, 0).map((g) => g * (bed === "center" || bed === "lfe" ? Math.SQRT1_2 : 1)));
      continue;
    }
    const [gl, gr] = bedGains(layout!.speakers, bed);
    if (bed === "front" && o.upmix) {
      // Centre takes the shared part, surrounds the difference (delayed so it reads as space).
      const c = new Float32Array(l.length), sl = new Float32Array(l.length), sr = new Float32Array(l.length);
      const delay = Math.round(o.rate * 0.012);
      for (let i = 0; i < l.length; i++) {
        c[i] = (l[i] + r[i]) * 0.5 * 0.5;
        const j = i - delay;
        const side = j >= 0 ? (l[j] - r[j]) * 0.5 : 0;
        sl[i] = side * 0.6;
        sr[i] = -side * 0.6;
      }
      const lp = (x: Float32Array) => lowpass(x, o.rate, 7000);
      add(l.map((x, i) => x - c[i] * 0.5), gl);
      add(r.map((x, i) => x - c[i] * 0.5), gr);
      add(c, bedGains(layout!.speakers, "center")[0].map((g) => g * Math.SQRT2));
      const [rl, rr] = bedGains(layout!.speakers, layout!.speakers.some((s) => s.name === "Lss") ? "wide" : "rear");
      add(lp(sl), rl);
      add(lp(sr), rr);
    } else {
      add(l, gl);
      add(r, gr);
    }
    if (lfeIndex >= 0 && o.lfe > 0 && bed !== "lfe") add(lowpass(l.map((x, i) => (x + r[i]) * 0.5), o.rate, 120), names.map((_, i) => (i === lfeIndex ? o.lfe : 0)));
  }
  o.onProgress?.(groups.size, groups.size, "Done");
  return { channels: out, mask: layout?.mask, names };
}

/** Binaural: the normal stereo mix, but every 3D track goes through the HRTF panner. */
export async function renderBinaural(session: Session, bank: AudioBank, from: number, to: number, rate: number, tail: number) {
  return renderSession(session, bank, { from, to, sampleRate: rate, tail, panningModel: "HRTF" });
}

export const masterIgnored = (s: Session) => s.master.inserts.some((e) => !e.bypass) || s.tracks.some((t) => t.output !== MASTER);
