/**
 * Plays the clip launcher: starts slots on the quantize grid, loops them,
 * runs their follow actions and stops them, scheduling a little ahead of the
 * audio clock like the arrangement does.
 */
import type { LaunchHandle } from "./engine";
import type { LaunchSlot, LaunchTake, Launcher } from "./launcher";
import { followTarget, nextBoundary } from "./launcher";
import type { Clip, Session } from "./model";
import { sectionAt } from "./model";

export type LaunchHost = {
  readonly context: BaseAudioContext;
  /** The mix graph for the session (it can change when the arrangement stops or the tracks change). */
  launchGraph(session: Session): LaunchGraph;
  /** Where the arrangement is, while it plays, so launches line up with its bars. */
  readonly playing: boolean;
  readonly cursor: number;
};

export type LaunchGraph = {
  launchSpan(trackId: string, c: Clip, from: number, to: number, when: number): LaunchHandle[];
  /** Mutes the track's arrangement clips while one of its slots plays. */
  muteArrangement?(trackId: string, at: number, muted: boolean): void;
};

type Recording = { origin: number; cursor: number; takes: LaunchTake[]; done: (takes: LaunchTake[]) => void };

type Playing = { slot: LaunchSlot; started: number; nextLoop: number; handles: LaunchHandle[]; followAt?: number; graph: object | null };
export type LaunchState = {
  playing: { track: string; slot: string; started: number; length: number }[];
  queued: { track: string; slot: string | null; at: number }[];
  now: number;
  recording: boolean;
};

const LOOKAHEAD = 0.25;

export class LaunchRuntime {
  private playing = new Map<string, Playing>();
  private queued = new Map<string, { slot: LaunchSlot | null; at: number }>();
  private origin: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private session: Session | null = null;
  private random: () => number;
  private recording: Recording | null = null;

  constructor(private host: LaunchHost, random: () => number = Math.random) {
    this.random = random;
  }

  private get launcher(): Launcher | undefined {
    return this.session?.launcher;
  }

  private barSeconds() {
    return this.session ? sectionAt(this.session, 0).barLen : 2;
  }

  /** When a launch asked for now would start. */
  private launchTime(now: number) {
    const l = this.launcher;
    if (this.origin === null) {
      // The launcher clock follows the arrangement's bars while it plays; otherwise it starts with the first launch.
      this.origin = this.host.playing ? now - this.host.cursor : now + 0.03;
    }
    return Math.max(now + 0.03, nextBoundary(now + 0.03, this.origin, this.barSeconds(), l?.quantize ?? 1));
  }

  update(session: Session) {
    this.session = session;
  }

  launch(session: Session, slotId: string) {
    this.session = session;
    const slot = session.launcher?.slots.find((s) => s.id === slotId);
    if (!slot) return;
    this.queued.set(slot.track, { slot, at: this.launchTime(this.host.context.currentTime) });
    this.run();
  }

  /** Launches every slot in a scene row; tracks with an empty slot in the row keep playing. */
  launchScene(session: Session, scene: number) {
    this.session = session;
    const at = this.launchTime(this.host.context.currentTime);
    for (const slot of session.launcher?.slots ?? []) if (slot.scene === scene) this.queued.set(slot.track, { slot, at });
    this.run();
  }

  stopTrack(session: Session, track: string, now = false) {
    this.session = session;
    if (!this.playing.has(track) && !this.queued.has(track)) return;
    const t = this.host.context.currentTime;
    this.queued.set(track, { slot: null, at: now ? t + 0.01 : this.launchTime(t) });
    this.run();
  }

  stopAll(now = false) {
    const t = this.host.context.currentTime;
    for (const track of new Set([...this.playing.keys(), ...this.queued.keys()])) this.queued.set(track, { slot: null, at: now ? t + 0.01 : this.launchTime(t) });
    this.run();
  }

  state(): LaunchState {
    return {
      playing: [...this.playing.entries()].map(([track, p]) => ({ track, slot: p.slot.id, started: p.started, length: p.slot.clip.length })),
      queued: [...this.queued.entries()].map(([track, q]) => ({ track, slot: q.slot?.id ?? null, at: q.at })),
      now: this.host.context.currentTime,
      recording: this.recording !== null,
    };
  }

  get active() {
    return this.playing.size > 0 || this.queued.size > 0 || this.recording !== null;
  }

  /**
   * Starts writing what the launcher plays into the arrangement, from the
   * playhead on. The arrangement must be playing; `done` gets the takes when
   * recording stops (by stopRecording or when the arrangement stops).
   */
  startRecording(done: (takes: LaunchTake[]) => void): boolean {
    if (!this.host.playing || this.recording) return false;
    const now = this.host.context.currentTime;
    this.recording = { origin: now, cursor: this.host.cursor, takes: [], done };
    // Slots already playing are picked up from where they are now.
    for (const [track, p] of this.playing) {
      const length = Math.max(0.01, p.slot.clip.length);
      // Passes already scheduled run from p.started up to p.nextLoop.
      for (let pass = p.nextLoop - length; pass >= p.started - 1e-6; pass -= length) {
        if (pass + length <= now) break;
        if (pass >= now) this.record(track, p.slot.clip, 0, length, pass);
        else this.recording.takes.push({ track, clip: p.slot.clip, from: now - pass, to: length, at: this.recording.cursor });
      }
    }
    this.run();
    return true;
  }

  get isRecording() {
    return this.recording !== null;
  }

  /** Stops recording and hands the takes over (cut off at this moment). */
  stopRecording() {
    const rec = this.recording;
    if (!rec) return;
    this.recording = null;
    const end = rec.cursor + (this.host.context.currentTime - rec.origin);
    rec.done(cutTakes(rec.takes, () => true, end));
  }

  private record(track: string, clip: Clip, from: number, to: number, when: number) {
    const rec = this.recording;
    if (!rec || when < rec.origin - 1e-6) return;
    rec.takes.push({ track, clip, from, to, at: rec.cursor + (when - rec.origin) });
  }

  private run() {
    this.tick();
    if (!this.timer) this.timer = setInterval(() => this.tick(), 25);
  }

  /** Stops what a track plays at `at` (sounds that would start later are cancelled). */
  private halt(track: string, at: number, restart = false) {
    const p = this.playing.get(track);
    if (!p) return;
    for (const h of p.handles) h.stop(at);
    this.playing.delete(track);
    if (!restart && this.session) this.host.launchGraph(this.session).muteArrangement?.(track, at, false);
    const rec = this.recording;
    if (rec) rec.takes = cutTakes(rec.takes, (t) => t.track === track, rec.cursor + (at - rec.origin));
  }

  private start(track: string, slot: LaunchSlot, at: number) {
    if (this.session) this.host.launchGraph(this.session).muteArrangement?.(track, at, true);
    const f = slot.follow;
    const bars = f && (f.a !== "none" || f.b !== "none") ? f.bars : 0;
    this.playing.set(track, {
      slot,
      started: at,
      nextLoop: at,
      handles: [],
      followAt: bars > 0 ? at + bars * this.barSeconds() : undefined,
      graph: null,
    });
  }

  tick() {
    const session = this.session;
    if (!session) return;
    const now = this.host.context.currentTime;
    const horizon = now + LOOKAHEAD;
    if (this.recording && !this.host.playing) this.stopRecording();
    for (const [track, q] of [...this.queued]) {
      if (q.at > horizon) continue;
      this.queued.delete(track);
      // A slot removed or moved since it was queued is not started.
      const slot = q.slot && session.launcher?.slots.find((s) => s.id === q.slot!.id);
      this.halt(track, q.at, !!slot);
      if (slot) this.start(track, slot, q.at);
    }
    for (const [track, p] of [...this.playing]) {
      // Follow actions run on their own beat, handing over at that moment.
      if (p.followAt !== undefined && p.followAt <= horizon) {
        const at = p.followAt;
        const target = this.launcher ? followTarget(this.launcher, p.slot, this.random(), this.random()) : "keep";
        if (target === "keep") p.followAt = at + (p.slot.follow?.bars ?? 4) * this.barSeconds();
        else {
          this.halt(track, at, !!target);
          if (target) this.start(track, target, at);
          continue;
        }
      }
      const graph = this.host.launchGraph(session);
      const length = Math.max(0.01, p.slot.clip.length);
      if (p.graph && graph !== p.graph) {
        // The mix was rebuilt (the arrangement stopped or tracks changed): pick the loop up where it is.
        if (p.started >= now + 0.03) p.nextLoop = p.started;
        else {
          const into = (now + 0.03 - p.started) % length;
          p.handles = graph.launchSpan(track, p.slot.clip, into, length, now + 0.03);
          const rec = this.recording;
          if (rec) rec.takes = cutTakes(rec.takes, (t) => t.track === track, rec.cursor + (now + 0.03 - rec.origin));
          this.record(track, p.slot.clip, into, length, now + 0.03);
          p.nextLoop = now + 0.03 + (length - into);
        }
        graph.muteArrangement?.(track, now, true);
      }
      p.graph = graph;
      while (p.nextLoop < horizon) {
        p.handles = p.handles.filter((h) => h.at > now - 60);
        p.handles.push(...graph.launchSpan(track, p.slot.clip, 0, length, p.nextLoop));
        this.record(track, p.slot.clip, 0, length, p.nextLoop);
        p.nextLoop += length;
      }
    }
    if (!this.active) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.origin = null;
    }
  }

  dispose() {
    this.stopRecording();
    this.stopAll(true);
    this.tick();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Shortens the matching takes so none runs past `end` (timeline seconds); takes starting after it go. */
function cutTakes(takes: LaunchTake[], match: (t: LaunchTake) => boolean, end: number): LaunchTake[] {
  return takes.flatMap((t) => {
    if (!match(t) || t.at + (t.to - t.from) <= end) return [t];
    if (t.at >= end - 1e-6) return [];
    return [{ ...t, to: t.from + (end - t.at) }];
  });
}
