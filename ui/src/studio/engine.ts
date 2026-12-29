/**
 * The mix engine. One graph builder serves realtime playback and offline
 * bounces, so what you hear is what you export. Signal order per strip:
 * clips (clip gain, fades) → input → phase → inserts →
 * pre-fader sends → fader → mute → pan → post-fader sends → output (bus or master).
 */
import { laneActive, lane, valueAt } from "./automation";
import { SOFT_CLIP, SOFT_CLIP_RANGE, createEffect } from "./dsp";
import { reversedBuffer } from "./link";
import { chokeClips, chokeNotes, envelopeCurve } from "./shape";
import type { FxNode, Target } from "./dsp";
import { fadeCurve } from "./edit";
import type { Effect } from "./effects";
import { EFFECTS } from "./effects";
import { MASTER, audibleTracks, faderGroups, groupControls, groupStripId, stripOf, clamp, clipEnd, isMidi, sectionAt, sessionLength } from "./model";
import { clipNotes } from "./midi";
import { RATES, liveArpStep, liveNotes, runMidiFx } from "./midiFx";
import { clickEvents, clickOf, countInEvents, playClick } from "./metronome";
import { playableSession } from "./freeze";
import { regionSession } from "./editTools";
import { defaultInstrument, playNote, releaseTime, startVoice } from "./instrument";
import type { Instrument, Voice } from "./instrument";
import type { AutomationLane, AutomationMode, Clip, NoteExpression, Session, Track } from "./model";
import { NoteExpressionNodes, type ExprKind } from "./expression";
import { LaunchRuntime } from "./launchRuntime";
import { StudioOutputRouter, type StudioBusOutput, type StudioOutputPatch } from "./studioOutput";

export type AudioBank = Map<string, AudioBuffer>;

type Strip = {
  id: string;
  input: GainNode;
  phase: GainNode;
  fx: FxNode[];
  fader: GainNode;
  open: GainNode;
  /** The level and automated mute of the mixer group the strip is in. */
  group: GainNode;
  groupMute: GainNode;
  autoMute: GainNode;
  pan: StereoPannerNode | PannerNode | null;
  out: GainNode;
  sends: Map<string, GainNode>;
  meters: [AnalyserNode, AnalyserNode];
  splitter: ChannelSplitterNode;
  /** MIDI tracks: the instrument's shared pitch (cents) and tone stages, the track's own and the session's shared lane. */
  inst?: InstStage;
};

type InstStage = { pitch: ConstantSourceNode; shared: ConstantSourceNode; tone: [BiquadFilterNode, BiquadFilterNode]; sharedTone: [BiquadFilterNode, BiquadFilterNode] };

/** Tone -1..1: below 0 a low-pass closes down to about 150 Hz; above 0 a high shelf lifts up to 12 dB. */
function toneTargets([lp, hs]: [BiquadFilterNode, BiquadFilterNode], value: number): Target[] {
  return [
    { param: lp.frequency, value: value < 0 ? 20000 * 2 ** (value * 7) : 20000 },
    { param: hs.gain, value: value > 0 ? value * 12 : 0 },
  ];
}

/** A point in the live Studio mix that can be sent outside it. */
export type StudioTapSource = "master" | "monitor" | { readonly track: string; readonly point: "pre" | "post" };

export type GraphOptions = {
  panningModel?: PanningModelType;
  /** Render only these tracks (and the busses their sends feed), for stems. */
  only?: Set<string>;
  /** Skip master inserts and fader (dry stems). */
  bypassMaster?: boolean;
  /** Automation params held at their static value (a live Touch or Latch pass). */
  touched?: Set<string>;
  meters?: boolean;
};

const touchKey = (stripId: string, param: string) => stripId + "\n" + param;

/**
 * Samples a meter looks back over. Meters are read once per display frame (about
 * 17 ms), so the window spans at least 20 ms at any sample rate: a shorter one
 * leaves gaps between reads where a peak or clip would go unseen.
 */
export function meterWindow(sampleRate: number) {
  let size = 512;
  while (size < sampleRate / 50 && size < 32768) size *= 2;
  return size;
}

/** Parts of a session that need a rebuilt graph when they change. */
export function structureKey(s: Session) {
  const fx = (list: Effect[]) => list.map((f) => f.id + ":" + f.type + (f.graph ? ":" + JSON.stringify(f.graph) : "")).join(",");
  return JSON.stringify([
    s.tracks.map((t) => [
      t.id,
      t.kind,
      t.output,
      t.panMode,
      fx(t.inserts),
      t.sends.map((x) => [x.id, x.target, x.pre]),
    ]),
    fx(s.master.inserts),
  ]);
}
/** Parts that need clips rescheduled. */
export function clipKey(s: Session) {
  return JSON.stringify([
    s.tracks.map((t) => clipListKey(t.clips)),
    s.sources.map((x) => x.id),
    // MIDI effects, the chord track, grooves and the tempo map change which notes play.
    s.tracks.map((t) => t.midiFx ?? null),
    s.chords ?? null,
    s.grooves ?? null,
    s.tempo,
    s.meter,
    s.tempoMap ?? null,
  ]);
}
/**
 * Edits replace a track's clip list instead of changing it in place, so the text of
 * a list is worked out once. Moving a fader then compares the saved text rather than
 * turning every clip (and every MIDI note) into text again on each change.
 */
const clipListKeys = new WeakMap<object, string>();
function clipListKey(clips: Track["clips"]) {
  let key = clipListKeys.get(clips);
  if (key === undefined) {
    key = JSON.stringify(clips);
    clipListKeys.set(clips, key);
  }
  return key;
}
/** Parts that need automation rescheduled. */
export function automationKey(s: Session) {
  return JSON.stringify([
    s.tracks.map((t) => [t.automationMode, t.automation]),
    s.master.automationMode,
    s.master.automation,
    faderGroups(s).map((g) => [g.items, g.automationMode, g.automation]),
    s.tempo,
    s.tempoMap,
  ]);
}

type Strippable = Pick<Track, "inserts" | "sends" | "automation" | "automationMode" | "volume"> &
  Partial<Pick<Track, "pan" | "mute" | "tempo">>;

type PendingNote = { track: string; pitch: number; velocity: number; at: number; length: number; expr?: NoteExpression; pan?: number };
/** Something the clip launcher started, with the time it starts and a way to stop it (or cancel it before it starts). */
export type LaunchHandle = { at: number; stop: (at: number) => void };
/** A live note that follows per-note expression (MPE) from the controller. */
export type ExpressiveVoice = Voice & { express?: (kind: ExprKind, value: number) => void };

/** How far ahead realtime playback queues MIDI notes, in seconds. */
export const NOTE_LOOKAHEAD = 1.2;

export class MixGraph {
  readonly strips = new Map<string, Strip>();
  readonly busOutputs = new Map<string, StudioBusOutput>();
  readonly master: Strip;
  private voices: AudioBufferSourceNode[] = [];
  private extra: AudioScheduledSourceNode[] = [];
  private notes: Voice[] = [];
  private pending: PendingNote[] = [];
  private readonly buf: Float32Array<ArrayBuffer>;
  private readonly clipIn: GainNode;
  private readonly clipper: WaveShaperNode;
  readonly key: string;
  session: Session;

  constructor(
    readonly ctx: BaseAudioContext,
    session: Session,
    readonly bank: AudioBank,
    readonly options: GraphOptions = {},
    destination: AudioNode = ctx.destination,
  ) {
    this.session = session;
    this.key = structureKey(session);
    this.buf = new Float32Array(meterWindow(ctx.sampleRate));
    this.master = this.strip(MASTER, session.master.inserts, "none", session.tempo);
    this.clipIn = ctx.createGain();
    this.clipper = new WaveShaperNode(ctx);
    this.master.out.connect(this.clipIn).connect(this.clipper).connect(destination);
    for (const t of session.tracks) {
      const strip = this.strip(t.id, t.inserts, t.panMode, t.tempo ?? session.tempo);
      if (t.kind === "midi") strip.inst = this.instStage(strip);
      this.strips.set(t.id, strip);
    }
    for (const t of session.tracks) {
      const s = this.strips.get(t.id)!;
      const target = this.strips.get(t.output) ?? this.master;
      s.out.connect(target.input);
      if (t.kind === "bus") this.busOutputs.set(t.id, { source: s.out, mixTarget: target.input });
      for (const send of t.sends) {
        const bus = this.strips.get(send.target);
        if (!bus) continue;
        const g = ctx.createGain();
        (send.pre ? s.fx[s.fx.length - 1]?.output ?? s.phase : s.out).connect(g).connect(bus.input);
        s.sends.set(send.id, g);
      }
    }
    this.update(session);
  }

  private strip(id: string, inserts: Effect[], panMode: Track["panMode"] | "none", tempo: number): Strip {
    const ctx = this.ctx;
    const input = ctx.createGain(),
      phase = ctx.createGain(),
      fader = ctx.createGain(),
      open = ctx.createGain(),
      group = ctx.createGain(),
      groupMute = ctx.createGain(),
      autoMute = ctx.createGain(),
      out = ctx.createGain();
    input.connect(phase);
    let tail: AudioNode = phase;
    const fx = inserts.map((e) => {
      const node = createEffect(ctx, e, tempo);
      tail.connect(node.input);
      tail = node.output;
      return node;
    });
    // A group fader and its automated mute scale the strip after its own fader.
    tail.connect(fader).connect(open).connect(group).connect(groupMute).connect(autoMute);
    let pan: Strip["pan"] = null;
    if (panMode === "stereo") pan = new StereoPannerNode(ctx);
    else if (panMode === "3d")
      pan = new PannerNode(ctx, {
        panningModel: this.options.panningModel ?? "HRTF",
        distanceModel: "inverse",
        refDistance: 1,
        rolloffFactor: 0.35,
      });
    (pan ? autoMute.connect(pan) : autoMute).connect(out);
    const splitter = ctx.createChannelSplitter(2);
    const meters: [AnalyserNode, AnalyserNode] = [ctx.createAnalyser(), ctx.createAnalyser()];
    if (this.options.meters !== false) {
      out.connect(splitter);
      meters.forEach((m, i) => {
        m.fftSize = this.buf.length;
        splitter.connect(m, i);
      });
    }
    return { id, input, phase, fx, fader, open, group, groupMute, autoMute, pan, out, sends: new Map(), meters, splitter };
  }

  private instStage(s: Strip): InstStage {
    const ctx = this.ctx;
    const filters = () => [new BiquadFilterNode(ctx, { type: "lowpass", frequency: 20000, Q: 0.5 }), new BiquadFilterNode(ctx, { type: "highshelf", frequency: 3000, gain: 0 })] as [BiquadFilterNode, BiquadFilterNode];
    const tone = filters(), sharedTone = filters();
    s.input.disconnect();
    s.input.connect(tone[0]).connect(tone[1]).connect(sharedTone[0]).connect(sharedTone[1]).connect(s.phase);
    const pitch = new ConstantSourceNode(ctx, { offset: 0 });
    const shared = new ConstantSourceNode(ctx, { offset: 0 });
    pitch.start();
    shared.start();
    return { pitch, shared, tone, sharedTone };
  }

  /** Pitch modulation a note on this strip follows. */
  private modFor(s: Strip, extra?: AudioNode) {
    const detune: AudioNode[] = s.inst ? [s.inst.pitch, s.inst.shared] : [];
    if (extra) detune.push(extra);
    return detune.length ? { detune } : undefined;
  }

  /** Applies static (non-automated) control values. Cheap; call on every edit. */
  update(session: Session) {
    this.session = session;
    const audible = audibleTracks(session);
    const groups = groupControls(session);
    const only = this.options.only;
    const feeds = only ? stemOpen(session, only) : null;
    const now = this.ctx.currentTime;
    const set = (p: AudioParam, v: number) => {
      if (this.ctx instanceof OfflineAudioContext) p.value = v;
      else p.setTargetAtTime(v, now, 0.01);
    };
    for (const t of session.tracks) {
      const s = this.strips.get(t.id);
      if (!s) continue;
      const on = audible.has(t.id) && (!feeds || feeds.has(t.id));
      s.phase.gain.value = t.phase ? -1 : 1;
      set(s.open.gain, on ? 1 : 0);
      // A group fader scales its members after their own (possibly automated) faders.
      const control = groups.get(t.id);
      const lanes = control && stripOf(session, groupStripId(control.id));
      if (!lanes || !this.follows(lanes, "volume", lanes.id)) set(s.group.gain, control?.gain ?? 1);
      if (!lanes || !this.follows(lanes, "mute", lanes.id)) set(s.groupMute.gain, 1);
      if (s.pan instanceof PannerNode) {
        s.pan.positionX.value = t.position[0];
        s.pan.positionY.value = t.position[1];
        s.pan.positionZ.value = t.position[2];
      }
      this.applyStatic(s, t, set);
      if (s.inst) {
        const p = t.instrument?.params ?? {};
        if (!this.follows(t, "inst:pitch", t.id)) set(s.inst.pitch.offset, (p.pitch ?? 0) * 100);
        if (!this.follows(t, "inst:tone", t.id)) for (const x of toneTargets(s.inst.tone, p.tone ?? 0)) set(x.param, x.value);
        const sharedOn = !t.ignoreShared;
        if (!sharedOn || !this.follows(session.master, "shared:pitch", MASTER)) set(s.inst.shared.offset, 0);
        if (!sharedOn || !this.follows(session.master, "shared:tone", MASTER)) for (const x of toneTargets(s.inst.sharedTone, 0)) set(x.param, x.value);
      }
      for (const send of t.sends) {
        const g = s.sends.get(send.id);
        if (!g) continue;
        if (!this.follows(t, "send:" + send.id, t.id)) set(g.gain, send.mute ? 0 : send.level * (on ? 1 : 0));
        else if (!on || send.mute) set(g.gain, 0);
      }
    }
    const m = session.master;
    this.applyStatic(this.master, { ...m, sends: [] }, set);
    const soft = !!m.softClip && !this.options.bypassMaster;
    if (soft !== !!this.clipper.curve) {
      this.clipIn.gain.value = soft ? 1 / SOFT_CLIP_RANGE : 1;
      this.clipper.curve = soft ? (SOFT_CLIP() as Float32Array<ArrayBuffer>) : null;
    }
    if (this.options.bypassMaster) {
      this.master.fader.gain.value = 1;
      this.master.fx.forEach((f) => f.setBypass(true));
    }
  }

  private follows(strip: Pick<Track, "automation" | "automationMode">, param: string, id: string) {
    return laneActive(strip.automationMode, lane(strip, param)) && !this.options.touched?.has(touchKey(id, param));
  }

  private applyStatic(s: Strip, t: Strippable, set: (p: AudioParam, v: number) => void) {
    const id = s.id;
    if (!this.follows(t, "volume", id)) set(s.fader.gain, t.volume);
    if (!this.follows(t, "mute", id)) set(s.autoMute.gain, 1);
    if (s.pan instanceof StereoPannerNode && !this.follows(t, "pan", id)) set(s.pan.pan, t.pan ?? 0);
    t.inserts.forEach((e, i) => {
      const node = s.fx[i];
      if (!node || node.id !== e.id) return;
      node.apply(e, t.tempo ?? this.session.tempo, (key) => this.follows(t, `fx:${e.id}:${key}`, id));
    });
  }

  /** AudioParams an automation lane drives on a strip. */
  private laneTargets(s: Strip, t: Strippable, param: string, value: number): Target[] {
    if (param === "volume") return [{ param: s.fader.gain, value }];
    if (param === "inst:pitch") return s.inst ? [{ param: s.inst.pitch.offset, value: value * 100 }] : [];
    if (param === "inst:tone") return s.inst ? toneTargets(s.inst.tone, value) : [];
    if (param === "shared:pitch" || param === "shared:tone") {
      const out: Target[] = [];
      for (const t of this.session.tracks) {
        const strip = this.strips.get(t.id);
        if (!strip?.inst || t.ignoreShared) continue;
        if (param === "shared:pitch") out.push({ param: strip.inst.shared.offset, value: value * 100 });
        else out.push(...toneTargets(strip.inst.sharedTone, value));
      }
      return out;
    }
    if (param === "mute") return [{ param: s.autoMute.gain, value: value >= 0.5 ? 0 : 1 }];
    if (param === "pan") return s.pan instanceof StereoPannerNode ? [{ param: s.pan.pan, value }] : [];
    if (param.startsWith("send:")) {
      const g = s.sends.get(param.slice(5));
      const open = this.session.tracks.find((x) => x.id === s.id);
      const on = !open || audibleTracks(this.session).has(s.id);
      return g ? [{ param: g.gain, value: on ? value : 0 }] : [];
    }
    if (param.startsWith("fx:")) {
      const [, fxId, key] = param.split(":");
      const i = t.inserts.findIndex((f) => f.id === fxId);
      return i >= 0 && s.fx[i] ? s.fx[i].targets(key, value) : [];
    }
    return [];
  }

  /**
   * Schedules automation for the timeline span [from, to) starting at context
   * time `when`. Points become linear ramps; mute steps.
   */
  scheduleAutomation(from: number, to: number, when: number) {
    const strips: [Strip, Strippable][] = this.options.bypassMaster
      ? []
      : [[this.master, { ...this.session.master, sends: [] }]];
    for (const t of this.session.tracks) {
      const s = this.strips.get(t.id);
      if (s) strips.push([s, t]);
    }
    for (const [s, t] of strips) {
      for (const l of t.automation) {
        if (!this.follows(t, l.param, s.id)) continue;
        // A lane with its own range plays inside it.
        const r = l.range;
        this.rampLane((value) => this.laneTargets(s, t, l.param, r ? clamp(value, r.min, r.max) : value), l, from, to, when, l.param === "mute");
      }
    }
    // A group's lanes play on every member's group stage.
    const groups = groupControls(this.session);
    for (const g of faderGroups(this.session)) {
      const view = stripOf(this.session, groupStripId(g.id));
      const members = g.items.filter((id) => groups.get(id)?.id === g.id).map((id) => this.strips.get(id)).filter((s) => !!s);
      for (const l of view?.automation ?? []) {
        if (!view || !this.follows(view, l.param, view.id)) continue;
        const mute = l.param === "mute";
        this.rampLane((value) => members.map((s) => mute
          ? { param: s.groupMute.gain, value: value >= 0.5 ? 0 : 1 }
          : { param: s.group.gain, value }), l, from, to, when, mute);
      }
    }
  }

  private rampLane(
    targets: (value: number) => Target[],
    l: AutomationLane,
    from: number,
    to: number,
    when: number,
    step: boolean,
  ) {
    const startValue = valueAt(l.points, from, step);
    for (const target of targets(startValue))
      target.param.setValueAtTime(target.value, when);
    for (const p of l.points) {
      if (p.time <= from || p.time > to) continue;
      const at = when + (p.time - from);
      for (const target of targets(p.value)) {
        if (step) target.param.setValueAtTime(target.value, at);
        else target.param.linearRampToValueAtTime(target.value, at);
      }
    }
    // Hold the value at the end of a span so a loop restart does not ramp back.
    const endValue = valueAt(l.points, to, step);
    for (const target of targets(endValue))
      if (!step) target.param.linearRampToValueAtTime(target.value, when + (to - from));
  }

  /** Drops queued automation on every strip from a context time on. */
  cancelAutomation(when: number) {
    const params: AudioParam[] = [];
    for (const s of [this.master, ...this.strips.values()]) {
      params.push(s.fader.gain, s.autoMute.gain, s.group.gain, s.groupMute.gain);
      if (s.pan instanceof StereoPannerNode) params.push(s.pan.pan);
      for (const g of s.sends.values()) params.push(g.gain);
      const inserts = s.id === MASTER ? this.session.master.inserts : this.session.tracks.find((t) => t.id === s.id)?.inserts ?? [];
      inserts.forEach((e, i) => {
        if (s.fx[i]?.id !== e.id) return;
        for (const spec of EFFECTS[e.type].params)
          for (const x of s.fx[i].targets(spec.key, e.params[spec.key] ?? spec.value)) params.push(x.param);
      });
    }
    for (const p of params) p.cancelScheduledValues(when);
  }

  /**
   * Plays the clips that overlap [from, to) starting at context time `when`.
   * Audio is scheduled at once. MIDI notes are queued and handed to the
   * instrument shortly before they sound (see pumpNotes), so instrument edits
   * apply while playing; offline renders schedule every note immediately.
   */
  scheduleClips(from: number, to: number, when: number) {
    const queued: PendingNote[] = [];
    for (const t of this.session.tracks) {
      const s = this.strips.get(t.id);
      if (!s || t.kind === "bus") continue;
      const choked = t.choke !== undefined && t.kind === "audio" ? chokeClips(t.clips, t.choke) : t.clips;
      const notes: PendingNote[] = [];
      const timeline: ReturnType<typeof clipNotes> = [];
      const fx = t.kind === "midi" && t.midiFx?.some((x) => x.on);
      for (const c of choked) {
        if (c.mute) continue;
        if (isMidi(c)) {
          if (t.kind !== "midi") continue;
          // MIDI effects see every note of the track (an arpeggio can start inside a note held from earlier); others only the window.
          if (!fx && (clipEnd(c) <= from || c.start >= to)) continue;
          timeline.push(...clipNotes(c, this.session));
          continue;
        }
        if (clipEnd(c) <= from || c.start >= to) continue;
        if (t.kind !== "audio") continue;
        const buffer = this.bank.get(c.sourceId);
        if (buffer) this.voice(c, buffer, s.input, from, to, when);
      }
      const played = fx ? runMidiFx(timeline, t.midiFx, this.session) : timeline;
      for (const n of played) {
        if (n.start < from - 1e-9 || n.start >= to) continue;
        notes.push({ track: t.id, pitch: n.pitch, velocity: n.velocity, at: when + (n.start - from), length: Math.min(n.length, to - n.start), ...(n.expr ? { expr: n.expr } : {}), ...(n.pan ? { pan: n.pan } : {}) });
      }
      if (notes.length) {
        // A choke MIDI track is monophonic: each note ends where a later one starts.
        if (t.choke !== undefined) queued.push(...chokeNotes(notes.map((n) => ({ ...n, start: n.at }))).map(({ start, ...n }) => ({ ...n, at: start })));
        else queued.push(...notes);
      }
    }
    if (this.ctx instanceof OfflineAudioContext) for (const n of queued) this.sound(n);
    else {
      this.pending.push(...queued);
      this.pending.sort((a, b) => a.at - b.at);
      this.pumpNotes(this.ctx.currentTime + NOTE_LOOKAHEAD);
    }
  }

  /** Hands queued notes that start before `until` to their instruments. */
  pumpNotes(until: number) {
    const now = this.ctx.currentTime;
    let i = 0;
    while (i < this.pending.length && this.pending[i].at < until) {
      const n = this.pending[i++];
      if (n.at < now - 0.05) continue; // missed while the page was busy
      this.sound({ ...n, at: Math.max(n.at, now) });
    }
    if (i) this.pending.splice(0, i);
    if (this.notes.length > 64) this.notes = this.notes.filter((v) => v.end() > now - 0.5);
  }

  private sound(n: PendingNote) {
    const t = this.session.tracks.find((x) => x.id === n.track);
    const s = this.strips.get(n.track);
    if (!t || !s) return;
    const inst = t.instrument ?? defaultInstrument();
    // A clip pan offset puts the clip's notes through their own panner.
    let dest: AudioNode = s.input;
    if (n.pan) {
      dest = new StereoPannerNode(this.ctx, { pan: clamp(n.pan, -1, 1) });
      dest.connect(s.input);
    }
    if (!n.expr) {
      this.notes.push(playNote(this.ctx, inst, n.pitch, n.velocity, n.at, n.length, dest, this.sampleFor(inst), this.modFor(s)));
      return;
    }
    // An expressive note gets its own bend source, level and filter, with its curves laid out up front.
    const ex = new NoteExpressionNodes(this.ctx, dest, n.at);
    ex.schedule(n.expr, n.at);
    const v = playNote(this.ctx, inst, n.pitch, n.velocity, n.at, n.length, ex.input, this.sampleFor(inst), this.modFor(s, ex.bend));
    ex.release(n.at + n.length + releaseTime(inst) + 0.1);
    this.notes.push(v);
  }

  /**
   * Plays an audio clip's window from a keyboard key, pitched from middle C,
   * through the clip's track. Any track kind works: the clip is the sound.
   */
  clipNote(trackId: string, clipId: string, pitch: number, velocity: number): Voice | null {
    const t = this.session.tracks.find((x) => x.id === trackId);
    const s = this.strips.get(trackId);
    const c = t?.clips.find((x) => x.id === clipId);
    if (!t || !s || !c || isMidi(c)) return null;
    const source = this.bank.get(c.sourceId);
    if (!source) return null;
    const buffer = c.reverse ? reversedBuffer(source) : source;
    const from = c.reverse ? Math.max(0, buffer.duration - c.offset - c.length) : c.offset;
    const inst: Instrument = {
      type: "sampler",
      preset: "Clip",
      params: {
        root: 60,
        start: from / buffer.duration,
        end: Math.min(1, (from + c.length) / buffer.duration),
        loop: 0,
        attack: Math.max(0.002, Math.min(0.5, c.fadeIn)),
        release: Math.max(0.02, Math.min(2, c.fadeOut || 0.08)),
        gain: Math.min(1, c.gain * 0.9),
      },
    };
    let dest: AudioNode = s.input;
    if (c.pan) {
      dest = new StereoPannerNode(this.ctx, { pan: clamp(c.pan, -1, 1) });
      dest.connect(s.input);
    }
    const v = startVoice(this.ctx, inst, pitch, velocity, this.ctx.currentTime + 0.005, dest, buffer);
    this.notes.push(v);
    return v;
  }

  /**
   * Plays a launcher clip's content from `from` to `to` seconds (from the clip's
   * window start) at context time `when`, on its track. Returns stoppers; the
   * sound is kept out of the arrangement's voices so the arrangement stopping
   * does not cut it.
   */
  launchSpan(trackId: string, c: Clip, from: number, to: number, when: number): LaunchHandle[] {
    const t = this.session.tracks.find((x) => x.id === trackId);
    const s = this.strips.get(trackId);
    if (!t || !s) return [];
    const clip = { ...c, start: 0 };
    if (!isMidi(clip)) {
      const buffer = this.bank.get(clip.sourceId);
      if (!buffer || t.kind !== "audio") return [];
      const src = this.voice(clip, buffer, s.input, from, to, when);
      if (!src) return [];
      this.voices = this.voices.filter((v) => v !== src);
      return [{ at: when, stop: (at) => { try { src.stop(Math.max(at, this.ctx.currentTime)); } catch { /* already stopped */ } } }];
    }
    if (t.kind !== "midi") return [];
    const inst = t.instrument ?? defaultInstrument();
    const out: LaunchHandle[] = [];
    for (const n of clipNotes(clip, this.session)) {
      if (n.start < from - 1e-9 || n.start >= to) continue;
      const at = when + (n.start - from);
      const v = playNote(this.ctx, inst, n.pitch, n.velocity, at, Math.min(n.length, to - n.start), s.input, this.sampleFor(inst), this.modFor(s));
      out.push({ at, stop: (when2) => (when2 <= at ? v.dispose() : v.stop(when2)) });
    }
    return out;
  }

  private sampleFor(inst: Instrument) {
    return inst.sample ? this.bank.get(inst.sample) : undefined;
  }

  /**
   * Starts a live note (MIDI keyboard or the piano roll) on a MIDI track,
   * through the track's MIDI effects. `timeline` is where the playhead is, for
   * the chord track. With an arpeggiator on, held keys feed the live
   * arpeggiator instead of sounding straight away.
   */
  liveNote(trackId: string, pitch: number, velocity: number, timeline = 0, expressive = false): ExpressiveVoice | null {
    const t = this.session.tracks.find((x) => x.id === trackId);
    const s = this.strips.get(trackId);
    if (!t || !s || t.kind !== "midi") return null;
    const inst = t.instrument ?? defaultInstrument();
    const arp = t.midiFx?.find((fx) => fx.on && fx.type === "arp");
    const before = arp ? t.midiFx!.slice(0, t.midiFx!.indexOf(arp)) : t.midiFx;
    const shaped = liveNotes(pitch, velocity, timeline, before, this.session);
    if (arp) return this.arpHold(t.id, arp.id, shaped);
    const at = this.ctx.currentTime + 0.005;
    if (expressive && shaped.length === 1) {
      // One note from an expressive controller: its own bend, level and filter, moved live by the controller.
      const ex = new NoteExpressionNodes(this.ctx, s.input, at);
      const v = startVoice(this.ctx, inst, shaped[0].pitch, shaped[0].velocity, at + Math.max(0, shaped[0].start - timeline), ex.input, this.sampleFor(inst), this.modFor(s, ex.bend));
      this.notes.push(v);
      const voice: ExpressiveVoice = {
        stop: (when) => {
          v.stop(when);
          ex.release(when + releaseTime(inst) + 0.1);
        },
        end: () => v.end(),
        dispose: () => v.dispose(),
        express: (kind, value) => ex.set(kind, value),
      };
      return voice;
    }
    const voices = shaped.map((n) => startVoice(this.ctx, inst, n.pitch, n.velocity, at + Math.max(0, n.start - timeline), s.input, this.sampleFor(inst), this.modFor(s)));
    this.notes.push(...voices);
    if (!voices.length) return null;
    return voices.length === 1 ? voices[0] : {
      stop: (when) => voices.forEach((v) => v.stop(when)),
      end: () => Math.max(...voices.map((v) => v.end())),
      dispose: () => voices.forEach((v) => v.dispose()),
    };
  }

  /** Live arpeggiators, one per track, running while keys are held. */
  private arps = new Map<string, { fx: string; held: Map<number, { velocity: number; order: number }>; step: number; next: number; walk: { pos: number }; timer: ReturnType<typeof setInterval> | null; order: number }>();

  private arpHold(trackId: string, fxId: string, notes: { pitch: number; velocity: number }[]): Voice {
    let a = this.arps.get(trackId);
    if (!a || a.fx !== fxId) {
      if (a?.timer) clearInterval(a.timer);
      a = { fx: fxId, held: new Map(), step: 0, next: 0, walk: { pos: 0 }, timer: null, order: 0 };
      this.arps.set(trackId, a);
    }
    const arp = a;
    if (!arp.held.size) {
      arp.step = 0;
      arp.walk.pos = 0;
      arp.next = this.ctx.currentTime + 0.01;
    }
    for (const n of notes) arp.held.set(n.pitch, { velocity: n.velocity, order: arp.order++ });
    if (!arp.timer) arp.timer = setInterval(() => this.arpTick(trackId), 15);
    this.arpTick(trackId);
    let released = false;
    return {
      stop: () => {
        if (released) return;
        released = true;
        for (const n of notes) arp.held.delete(n.pitch);
      },
      end: () => this.ctx.currentTime,
      dispose: () => {
        for (const n of notes) arp.held.delete(n.pitch);
      },
    };
  }

  private arpTick(trackId: string) {
    const a = this.arps.get(trackId);
    const t = this.session.tracks.find((x) => x.id === trackId);
    const fx = t?.midiFx?.find((x) => x.id === a?.fx && x.on);
    const s = this.strips.get(trackId);
    if (!a || !t || !fx || !s || !a.held.size) {
      if (a?.timer) clearInterval(a.timer);
      if (a) a.timer = null;
      return;
    }
    const inst = t.instrument ?? defaultInstrument();
    const rateQ = RATES[Math.round(fx.params.rate)]?.quarters ?? 0.25;
    const step = (rateQ * 60) / this.session.tempo;
    const horizon = this.ctx.currentTime + 0.08;
    while (a.next < horizon) {
      const swing = a.step % 2 === 1 ? (fx.params.swing ?? 0) * step : 0;
      const at = Math.max(this.ctx.currentTime + 0.002, a.next + swing);
      const held = [...a.held].map(([pitch, h]) => ({ pitch, ...h }));
      const after = t.midiFx!.slice(t.midiFx!.indexOf(fx) + 1);
      for (const n of liveArpStep(held, fx, a.step, a.walk))
        for (const m of liveNotes(n.pitch, n.velocity, 0, after, this.session))
          this.notes.push(playNote(this.ctx, inst, m.pitch, m.velocity, at, step * (fx.params.gate ?? 0.6), s.input, this.sampleFor(inst), this.modFor(s)));
      a.step++;
      a.next += step;
    }
  }

  private voice(c: Clip, source: AudioBuffer, dest: AudioNode, from: number, to: number, when: number): AudioBufferSourceNode | null {
    const begin = Math.max(c.start, from);
    const end = Math.min(clipEnd(c), to);
    if (end - begin <= 0.0005) return null;
    const buffer = c.reverse ? reversedBuffer(source) : source;
    const src = new AudioBufferSourceNode(this.ctx, { buffer });
    const g = this.ctx.createGain();
    let env: GainNode | null = null;
    const pan = c.pan ? new StereoPannerNode(this.ctx, { pan: clamp(c.pan, -1, 1) }) : null;
    if (pan) pan.connect(dest);
    const out = pan ?? dest;
    if (c.envelope?.length) {
      env = this.ctx.createGain();
      src.connect(env).connect(g).connect(out);
    } else src.connect(g).connect(out);
    const at = when + (begin - from);
    const inClip = begin - c.start;
    // A reversed clip reads its window from the far end of the backwards buffer.
    const offset = c.reverse ? Math.max(0, buffer.duration - c.offset - c.length) + inClip : c.offset + inClip;
    if (offset >= buffer.duration) return null;
    // Clip gain and fades.
    const fadeInEnd = c.fadeIn,
      fadeOutStart = c.length - c.fadeOut;
    const fadeInSpan = c.fadeIn > 0 && inClip < fadeInEnd ? Math.min(fadeInEnd, end - c.start) - inClip : 0;
    if (fadeInSpan > 0.0005)
      g.gain.setValueCurveAtTime(
        fadeCurve(c.fadeInShape, inClip / c.fadeIn, (inClip + fadeInSpan) / c.fadeIn, true, c.gain),
        at,
        fadeInSpan,
      );
    else g.gain.setValueAtTime(c.gain, at);
    if (c.fadeOut > 0 && end - c.start > fadeOutStart) {
      const a = Math.max(fadeOutStart, inClip, inClip + fadeInSpan);
      const b = end - c.start;
      if (b - a > 0.001) {
        try {
          g.gain.setValueCurveAtTime(
            fadeCurve(c.fadeOutShape, (a - fadeOutStart) / c.fadeOut, (b - fadeOutStart) / c.fadeOut, false, c.gain),
            at + (a - inClip) + 1e-5,
            b - a - 1e-5,
          );
        } catch {
          g.gain.linearRampToValueAtTime(0, at + (b - inClip));
        }
      }
    }
    if (env && c.envelope) {
      // The envelope follows content time, so it stays with the sound when the clip is trimmed.
      const a = c.offset + inClip;
      env.gain.setValueCurveAtTime(envelopeCurve(c.envelope, a, a + (end - begin)), at, end - begin);
    }
    src.start(at, offset, Math.min(end - begin, buffer.duration - offset));
    src.onended = () => {
      src.disconnect();
      g.disconnect();
      env?.disconnect();
      pan?.disconnect();
    };
    this.voices.push(src);
    return src;
  }

  /** Metronome clicks on beats inside [from, to). Not part of bounces. */
  scheduleClicks(from: number, to: number, when: number, dest: AudioNode = this.ctx.destination) {
    for (const e of clickEvents(this.session, from, to)) this.click(when + (e.time - from), e.weight, dest);
  }

  /** One metronome click in the session's click sound. */
  click(at: number, weight: 0 | 1 | 2, dest: AudioNode = this.ctx.destination) {
    const c = clickOf(this.session);
    for (const node of playClick(this.ctx, at, weight, c.sound, c.level, dest)) this.extra.push(node);
  }

  stopSources() {
    this.pending = [];
    for (const a of this.arps.values()) if (a.timer) clearInterval(a.timer);
    this.arps.clear();
    for (const v of this.notes) v.dispose();
    this.notes = [];
    for (const v of [...this.voices, ...this.extra]) {
      try {
        v.stop();
      } catch {
        /* never started */
      }
      v.disconnect();
    }
    this.voices = [];
    this.extra = [];
  }

  /** The node a track tap listens to: a track or bus after its fader and pan, or before its fader. */
  tapNode(source: StudioTapSource): AudioNode | null {
    if (typeof source === "string") return null;
    const s = this.strips.get(source.track);
    if (!s) return null;
    return source.point === "pre" ? s.fx[s.fx.length - 1]?.output ?? s.phase : s.out;
  }

  /** Peak level per channel over the last meter window (a little over one display frame), 0..1+. */
  level(id: string): [number, number] {
    const s = id === MASTER ? this.master : this.strips.get(id);
    if (!s) return [0, 0];
    return s.meters.map((m) => {
      m.getFloatTimeDomainData(this.buf);
      let peak = 0;
      for (const x of this.buf) peak = Math.max(peak, Math.abs(x));
      return peak;
    }) as [number, number];
  }

  dispose() {
    this.stopSources();
    for (const s of [this.master, ...this.strips.values()]) {
      for (const n of [s.input, s.phase, s.fader, s.open, s.group, s.groupMute, s.autoMute, s.out, s.splitter, ...s.meters, ...s.sends.values()])
        n.disconnect();
      s.pan?.disconnect();
      s.fx.forEach((f) => f.dispose());
      if (s.inst) {
        for (const c of [s.inst.pitch, s.inst.shared]) {
          c.stop();
          c.disconnect();
        }
        for (const f of [...s.inst.tone, ...s.inst.sharedTone]) f.disconnect();
      }
    }
    this.clipIn.disconnect();
    this.clipper.disconnect();
  }
}

/** Tracks a stem keeps open: the chosen tracks and the busses they feed. */
function stemOpen(s: Session, only: Set<string>) {
  const open = new Set<string>();
  const visit = (id: string) => {
    if (open.has(id)) return;
    open.add(id);
    const t = s.tracks.find((x) => x.id === id);
    if (!t) return;
    if (t.output !== MASTER) visit(t.output);
    for (const send of t.sends) visit(send.target);
  };
  only.forEach(visit);
  return open;
}

/* ---------------- Realtime transport ---------------- */

type Segment = { when: number; from: number; to: number };

export class Transport {
  private graph: MixGraph | null = null;
  private segments: Segment[] = [];
  private parked = 0;
  private session: Session;
  private keys = { clips: "", automation: "" };
  private readonly outputRouter: StudioOutputRouter;
  playing = false;
  metronome = false;
  /** True while the current playback is a recording pass (for a click set to record only). */
  private recordingNow = false;
  readonly touched = new Set<string>();
  /** Outside listeners (such as Eidolarium sends), by the node they feed and the source they hear. */
  private readonly taps = new Map<AudioNode, StudioTapSource>();
  /** Bus for the metronome and input monitoring, outside the mix. */
  readonly monitor: GainNode;

  constructor(
    readonly context: AudioContext,
    readonly bank: AudioBank,
    session: Session,
  ) {
    this.session = session;
    this.outputRouter = new StudioOutputRouter(context, (id) =>
      this.session.tracks.some((track) => track.id === id && track.kind === "bus"),
    );
    this.monitor = this.outputRouter.monitor;
    this.launcher = new LaunchRuntime(this);
    this.launcher.update(session);
  }
  /** The clip launcher, playing on top of the arrangement. */
  readonly launcher: LaunchRuntime;

  /** The mix graph the clip launcher plays through. */
  launchGraph(session: Session) {
    return this.ensureGraph(this.playing ? this.session : session);
  }

  private ensureGraph(session: Session) {
    if (this.graph && this.graph.key === structureKey(session)) return this.graph;
    this.disposeGraph();
    this.graph = new MixGraph(this.context, session, this.bank, { touched: this.touched }, this.outputRouter.master);
    this.outputRouter.setBusOutputs(this.graph.busOutputs);
    for (const [target, source] of this.taps) this.graph.tapNode(source)?.connect(target);
    return this.graph;
  }

  private disposeGraph() {
    this.outputRouter.setBusOutputs();
    this.graph?.dispose();
    this.graph = null;
  }

  get outputState() {
    return this.outputRouter.state;
  }

  /** Apply a host-local device patch, or restore the default mix and monitor output. */
  setOutputPatch(patch: StudioOutputPatch | null) {
    return this.outputRouter.setPatch(patch);
  }

  get cursor() {
    if (!this.playing) return this.parked;
    const now = this.context.currentTime;
    let seg = this.segments[0];
    for (const s of this.segments) if (s.when <= now) seg = s;
    if (!seg) return this.parked;
    return clamp(seg.from + (now - seg.when), seg.from, seg.to);
  }

  private end(session: Session) {
    return session.loop.enabled && session.loop.end > session.loop.start ? session.loop.end : sessionLength(session);
  }

  /** Starts playback. With countIn, plays one bar of clicks first (for recording). */
  play(full: Session, countIn = false, recording = countIn): number {
    if (this.playing) return this.context.currentTime;
    const session = regionSession(playableSession(full));
    this.session = session;
    const length = sessionLength(session);
    const loop = session.loop.enabled && session.loop.end > session.loop.start;
    if (!loop && this.parked >= length && !countIn) this.parked = 0;
    if (loop && this.parked >= session.loop.end) this.parked = session.loop.start;
    const graph = this.ensureGraph(session);
    graph.update(session);
    // The count-in is one or more bars at the tempo and meter where recording starts.
    const here = sectionAt(session, this.parked);
    const bars = countIn ? clickOf(session).countIn : 0;
    const pre = bars * here.barLen;
    const when = this.context.currentTime + 0.05 + pre;
    for (const e of countInEvents(session, here.beat, here.meter[0], bars)) graph.click(when - pre + e.time, e.weight, this.monitor);
    this.playing = true;
    this.recordingNow = recording;
    this.segments = [];
    this.keys = { clips: clipKey(session), automation: automationKey(session) };
    const stop = Math.max(this.end(session), this.parked + (recording ? 3600 : 0));
    this.schedule(this.parked, loop && this.parked < session.loop.end ? session.loop.end : stop, when);
    return when;
  }

  private schedule(from: number, to: number, when: number) {
    const g = this.graph!;
    g.scheduleClips(from, to, when);
    g.scheduleAutomation(from, to, when);
    if (this.metronome && (this.recordingNow || !clickOf(this.session).recordOnly)) g.scheduleClicks(from, to, when, this.monitor);
    this.segments.push({ when, from, to });
    if (this.segments.length > 4) this.segments.shift();
  }

  /**
   * Called on a UI timer. Queues the next loop pass ahead of time and reports
   * whether playback ran past the end.
   */
  tick(): boolean {
    if (!this.playing) return false;
    this.graph?.pumpNotes(this.context.currentTime + NOTE_LOOKAHEAD);
    const s = this.session;
    const last = this.segments[this.segments.length - 1];
    const now = this.context.currentTime;
    const loop = s.loop.enabled && s.loop.end - s.loop.start > 0.05;
    const lastEnd = last.when + (last.to - last.from);
    if (loop && Math.abs(last.to - s.loop.end) < 1e-6 && lastEnd - now < 0.4)
      this.schedule(s.loop.start, s.loop.end, lastEnd);
    else if (now >= lastEnd) {
      this.pause();
      this.parked = last.to;
      return true;
    }
    return false;
  }

  seek(time: number, full: Session) {
    const session = regionSession(playableSession(full));
    const running = this.playing;
    this.pause();
    this.parked = clamp(time, 0, Math.max(sessionLength(session), time));
    if (running) this.play(session);
  }

  /** Reconciles a changed session with what is playing. */
  update(full: Session) {
    const prev = this.session;
    const session = regionSession(playableSession(full));
    this.session = session;
    this.launcher.update(session);
    if (!this.playing) {
      if (this.graph && this.graph.key !== structureKey(session)) this.disposeGraph();
      else this.graph?.update(session);
      return;
    }
    const restart =
      this.graph!.key !== structureKey(session) ||
      clipKey(session) !== this.keys.clips ||
      prev.loop.enabled !== session.loop.enabled ||
      (session.loop.enabled && (prev.loop.start !== session.loop.start || prev.loop.end !== session.loop.end));
    if (restart) {
      const at = this.cursor;
      this.pause();
      this.parked = at;
      this.play(session);
      return;
    }
    this.graph!.update(session);
    const autoKey = automationKey(session);
    if (autoKey !== this.keys.automation) {
      this.keys.automation = autoKey;
      this.reschedule();
    }
  }

  /** Re-queues automation for the passes still playing or queued. */
  private reschedule() {
    const g = this.graph;
    if (!g) return;
    const now = this.context.currentTime + 0.02;
    g.cancelAutomation(now);
    g.update(this.session);
    if (!this.playing) return;
    for (const seg of this.segments) {
      const end = seg.when + (seg.to - seg.from);
      if (end <= now) continue;
      const when = Math.max(seg.when, now);
      g.scheduleAutomation(seg.from + (when - seg.when), seg.to, when);
    }
  }

  /** Plays a note on a MIDI track now (for a keyboard or auditioning). */
  clipNote(session: Session, trackId: string, clipId: string, pitch: number, velocity: number) {
    if (!this.playing) this.session = session;
    return this.ensureGraph(this.playing ? this.session : session).clipNote(trackId, clipId, pitch, velocity);
  }

  liveNote(session: Session, trackId: string, pitch: number, velocity: number, expressive = false) {
    if (!this.playing) this.session = session;
    return this.ensureGraph(this.playing ? this.session : session).liveNote(trackId, pitch, velocity, this.cursor, expressive);
  }

  /** Holds a parameter at its control value during a live automation pass. */
  touch(stripId: string, param: string, on: boolean) {
    const k = touchKey(stripId, param);
    if (on) this.touched.add(k);
    else this.touched.delete(k);
    this.reschedule();
  }

  level(id: string): [number, number] {
    return this.graph?.level(id) ?? [0, 0];
  }

  /**
   * Feeds `target` from a point in the mix, outside the audible output. The tap
   * survives graph rebuilds (it is reconnected each time playback starts or the
   * track layout changes). Returns a function that removes it.
   */
  tap(source: StudioTapSource, target: AudioNode) {
    this.taps.set(target, source);
    const fixed = source === "master" ? this.outputRouter.master : source === "monitor" ? this.outputRouter.monitor : null;
    if (fixed) fixed.connect(target);
    else this.graph?.tapNode(source)?.connect(target);
    return () => {
      if (!this.taps.delete(target)) return;
      try {
        if (fixed) fixed.disconnect(target);
        else this.graph?.tapNode(source)?.disconnect(target);
      } catch {
        /* Already disconnected by a graph rebuild. */
      }
    };
  }

  pause() {
    this.parked = this.cursor;
    this.playing = false;
    this.segments = [];
    // Drop any automation ramps that were queued.
    this.disposeGraph();
  }

  dispose() {
    this.launcher.dispose();
    this.pause();
    this.outputRouter.dispose();
  }
}

/* ---------------- Offline bounce ---------------- */

/** Extra seconds a bounce needs so MIDI notes can finish their release. */
export function releaseTail(session: Session) {
  return Math.max(0, ...session.tracks.filter((t) => t.kind === "midi" && t.instrument).map((t) => releaseTime(t.instrument!)));
}

export type RenderOptions = {
  from?: number;
  to?: number;
  sampleRate?: number;
  only?: Set<string>;
  bypassMaster?: boolean;
  /** Extra seconds rendered after the end for reverb and delay tails. */
  tail?: number;
};

export async function renderSession(full: Session, bank: AudioBank, o: RenderOptions = {}) {
  const session = regionSession(playableSession(full));
  const rate = o.sampleRate ?? 44100;
  const from = o.from ?? 0;
  const to = (o.to ?? sessionLength(session)) + (o.tail ?? 0);
  const frames = Math.ceil((to - from) * rate);
  if (frames <= 0) throw new Error("Add a clip before exporting.");
  for (const t of session.tracks)
    for (const c of t.clips) if (!isMidi(c) && t.kind === "audio" && !bank.has(c.sourceId)) throw new Error("Missing audio for " + c.name);
  const ctx = new OfflineAudioContext(2, frames, rate);
  // A conventional stereo render that does not wait for a browser HRTF database.
  const graph = new MixGraph(ctx, session, bank, {
    panningModel: "equalpower",
    only: o.only,
    bypassMaster: o.bypassMaster,
    meters: false,
  });
  graph.scheduleClips(from, to, 0);
  graph.scheduleAutomation(from, to, 0);
  return ctx.startRendering();
}

export type { AutomationMode };
