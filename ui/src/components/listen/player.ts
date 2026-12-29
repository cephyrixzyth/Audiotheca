/**
 * The Listen player: a play queue on two alternating <audio> decks routed
 * through Web Audio, so the next song can start the moment the current one
 * ends (gapless) or fade over it (crossfade), with a 10-band EQ, ReplayGain,
 * a preamp, playback speed, a sleep timer and an output device picker.
 *
 * Settings live in localStorage (synced per account like other prefs); the
 * queue and resume points are saved on the server so another device, or a
 * Subsonic player, can pick up where this one stopped.
 */
import type { ListenTrack } from "../../api/listen";
import { coverUrl, reportPlayed, saveBookmark, saveQueue, streamUrl } from "../../api/listen";
import { activeCorrection } from "./roomCorrection";
import {
  EQ_FREQUENCIES,
  GAPLESS_LEAD_S,
  clampGain,
  crossfadeGains,
  indexAfterMove,
  moveItem,
  nextIndex,
  playbackFormat,
  previousIndex,
  replayGainLinear,
  shuffled,
  type EqGains,
  type RepeatMode,
  type ReplayGainMode,
} from "./listenLogic";

export interface PlayerSettings {
  volume: number;
  muted: boolean;
  repeat: RepeatMode;
  shuffle: boolean;
  eqEnabled: boolean;
  eq: EqGains;
  eqPreset: string;
  preampDb: number;
  replayGain: ReplayGainMode;
  replayGainFallbackDb: number;
  preventClipping: boolean;
  crossfadeS: number;
  gapless: boolean;
  speed: number;
  maxBitrate: number;
  outputDevice: string;
  monoDownmix: boolean;
  balance: number;
}

export const DEFAULT_SETTINGS: PlayerSettings = {
  volume: 0.8,
  muted: false,
  repeat: "off",
  shuffle: false,
  eqEnabled: false,
  eq: EQ_FREQUENCIES.map(() => 0),
  eqPreset: "Flat",
  preampDb: 0,
  replayGain: "auto",
  replayGainFallbackDb: 0,
  preventClipping: true,
  crossfadeS: 0,
  gapless: true,
  speed: 1,
  maxBitrate: 0,
  outputDevice: "",
  monoDownmix: false,
  balance: 0,
};

const SETTINGS_KEY = "audiotheca.listen.player";

export interface PlayerState {
  queue: ListenTrack[];
  index: number;
  playing: boolean;
  position: number;
  duration: number;
  buffering: boolean;
  error: string;
  settings: PlayerSettings;
  sleepAt: number | null; // epoch ms, or -1 for "end of this song"
  radio: { name: string; url: string } | null;
}

/** Room / headphone correction: a list of biquad filters applied after the EQ. */
export interface CorrectionFilter {
  type: BiquadFilterType;
  frequency: number;
  gain: number;
  q: number;
  /** Which speaker the filter is for (default both). */
  channel?: "both" | "left" | "right";
}

/** A whole correction profile: filters per channel, speaker delay and level, headphone crossfeed. */
export interface CorrectionProfile {
  filters: CorrectionFilter[];
  preampDb: number;
  delayMs?: { left: number; right: number };
  levelDb?: { left: number; right: number };
  crossfeed?: { enabled: boolean; levelDb: number; cutoffHz: number };
}

const EMPTY_PROFILE: CorrectionProfile = { filters: [], preampDb: 0 };

interface Deck {
  audio: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  gain: GainNode | null;
  trackId: string;
}

type Listener = (state: PlayerState) => void;

function loadSettings(): PlayerSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PlayerSettings>;
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    if (!Array.isArray(merged.eq) || merged.eq.length !== EQ_FREQUENCIES.length) merged.eq = DEFAULT_SETTINGS.eq.slice();
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

const isSafari = typeof navigator !== "undefined" && /^((?!chrome|android).)*safari/i.test(navigator.userAgent);

export class ListenPlayer {
  private listeners = new Set<Listener>();
  private ctx: AudioContext | null = null;
  private decks: [Deck, Deck];
  private active = 0;
  private preamp: GainNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  private correctionNodes: AudioNode[] = [];
  private correctionInput: GainNode | null = null;
  private correctionOutput: GainNode | null = null;
  private panner: StereoPannerNode | null = null;
  private master: GainNode | null = null;
  analyser: AnalyserNode | null = null;
  private radioAudio: HTMLAudioElement;
  private handingOver = false;
  private fadeTimer = 0;
  private tickTimer = 0;
  private lastSave = 0;
  private reported = new Set<string>();
  private correction: CorrectionProfile = EMPTY_PROFILE;
  state: PlayerState;

  constructor() {
    this.decks = [this.makeDeck(), this.makeDeck()];
    this.radioAudio = new Audio();
    this.radioAudio.preload = "none";
    this.state = {
      queue: [],
      index: -1,
      playing: false,
      position: 0,
      duration: 0,
      buffering: false,
      error: "",
      settings: loadSettings(),
      sleepAt: null,
      radio: null,
    };
    this.correction = activeCorrection() ?? EMPTY_PROFILE;
    this.installMediaSession();
  }

  private makeDeck(): Deck {
    const audio = new Audio();
    audio.preload = "auto";
    audio.crossOrigin = "anonymous";
    const deck: Deck = { audio, source: null, gain: null, trackId: "" };
    audio.addEventListener("ended", () => this.onEnded(deck));
    audio.addEventListener("waiting", () => this.isActive(deck) && this.patch({ buffering: true }));
    audio.addEventListener("playing", () => this.isActive(deck) && this.patch({ buffering: false, playing: true, error: "" }));
    audio.addEventListener("pause", () => this.isActive(deck) && !this.handingOver && this.patch({ playing: false }));
    audio.addEventListener("loadedmetadata", () => this.isActive(deck) && this.patch({ duration: audio.duration || this.current()?.duration || 0 }));
    audio.addEventListener("error", () => {
      if (!this.isActive(deck) || !deck.trackId) return;
      this.patch({ error: "This song could not be played.", playing: false, buffering: false });
    });
    return deck;
  }

  private isActive(deck: Deck): boolean {
    return this.decks[this.active] === deck;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private patch(next: Partial<PlayerState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener(this.state);
  }

  current(): ListenTrack | null {
    return this.state.queue[this.state.index] ?? null;
  }

  // ---------------------------------------------------------------- audio graph

  private ensureGraph(): AudioContext {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext({ latencyHint: "playback" });
    this.ctx = ctx;
    this.preamp = ctx.createGain();
    this.eqNodes = EQ_FREQUENCIES.map((frequency, i) => {
      const node = ctx.createBiquadFilter();
      node.type = i === 0 ? "lowshelf" : i === EQ_FREQUENCIES.length - 1 ? "highshelf" : "peaking";
      node.frequency.value = frequency;
      node.Q.value = 1.1;
      return node;
    });
    this.correctionInput = ctx.createGain();
    this.correctionOutput = ctx.createGain();
    this.panner = ctx.createStereoPanner();
    this.master = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    let node: AudioNode = this.preamp;
    for (const eq of this.eqNodes) {
      node.connect(eq);
      node = eq;
    }
    node.connect(this.correctionInput);
    this.rebuildCorrection();
    this.correctionOutput.connect(this.panner);
    this.panner.connect(this.master);
    this.master.connect(this.analyser);
    this.analyser.connect(ctx.destination);
    for (const deck of this.decks) this.attach(deck);
    this.applySettings();
    void this.applyOutputDevice();
    return ctx;
  }

  private attach(deck: Deck): void {
    if (!this.ctx || deck.source) return;
    deck.source = this.ctx.createMediaElementSource(deck.audio);
    deck.gain = this.ctx.createGain();
    deck.source.connect(deck.gain);
    deck.gain.connect(this.preamp!);
  }

  private rebuildCorrection(): void {
    const ctx = this.ctx;
    if (!ctx || !this.correctionInput || !this.correctionOutput) return;
    this.correctionInput.disconnect();
    for (const node of this.correctionNodes) node.disconnect();
    this.correctionNodes = [];
    const profile = this.correction;
    const keep = <T extends AudioNode>(node: T): T => {
      this.correctionNodes.push(node);
      return node;
    };
    this.correctionOutput.gain.value = Math.pow(10, Math.min(0, profile.preampDb) / 20);
    const filters = profile.filters.slice(0, 64);
    const delay = profile.delayMs ?? { left: 0, right: 0 };
    const level = profile.levelDb ?? { left: 0, right: 0 };
    const crossfeed = profile.crossfeed?.enabled ? profile.crossfeed : null;
    const perChannel = filters.some((f) => f.channel && f.channel !== "both") || delay.left || delay.right || level.left || level.right || crossfeed;
    const chain = (from: AudioNode, list: CorrectionFilter[]): AudioNode => {
      let node = from;
      for (const filter of list) {
        const biquad = keep(ctx.createBiquadFilter());
        biquad.type = filter.type;
        biquad.frequency.value = Math.max(10, Math.min(ctx.sampleRate / 2 - 1, filter.frequency));
        biquad.gain.value = Math.max(-30, Math.min(30, filter.gain));
        const q = Math.max(0.05, Math.min(30, filter.q));
        // Web Audio reads low/high-pass Q in dB; profiles store it as a plain Q.
        biquad.Q.value = filter.type === "lowpass" || filter.type === "highpass" ? 20 * Math.log10(q) : q;
        node.connect(biquad);
        node = biquad;
      }
      return node;
    };
    if (!perChannel) {
      chain(this.correctionInput, filters).connect(this.correctionOutput);
      return;
    }
    const splitter = keep(ctx.createChannelSplitter(2));
    const merger = keep(ctx.createChannelMerger(2));
    this.correctionInput.connect(splitter);
    const sides: Array<"left" | "right"> = ["left", "right"];
    const outs = sides.map((side, i) => {
      const input = keep(ctx.createGain());
      splitter.connect(input, i);
      const end = chain(input, filters.filter((f) => !f.channel || f.channel === "both" || f.channel === side));
      const gain = keep(ctx.createGain());
      gain.gain.value = Math.pow(10, Math.max(-24, Math.min(12, level[side])) / 20);
      end.connect(gain);
      const ms = Math.max(0, Math.min(50, delay[side]));
      if (ms > 0) {
        const d = keep(ctx.createDelay(0.1));
        d.delayTime.value = ms / 1000;
        gain.connect(d);
        return d;
      }
      return gain;
    });
    outs.forEach((out, i) => out.connect(merger, 0, i));
    if (crossfeed) {
      // Each ear also hears the other speaker a little later, quieter and duller.
      outs.forEach((out, i) => {
        const low = keep(ctx.createBiquadFilter());
        low.type = "lowpass";
        low.frequency.value = Math.max(300, Math.min(2000, crossfeed.cutoffHz));
        low.Q.value = 0.5;
        const late = keep(ctx.createDelay(0.01));
        late.delayTime.value = 0.0003;
        const amount = keep(ctx.createGain());
        amount.gain.value = Math.pow(10, Math.max(-20, Math.min(-1, crossfeed.levelDb)) / 20);
        out.connect(low);
        low.connect(late);
        late.connect(amount);
        amount.connect(merger, 0, 1 - i);
      });
    }
    merger.connect(this.correctionOutput);
  }

  /** Apply a room or headphone correction profile (no filters and no options turns it off). */
  setCorrection(profile: CorrectionProfile | null): void {
    this.correction = profile ?? EMPTY_PROFILE;
    this.rebuildCorrection();
  }

  correctionProfile(): CorrectionProfile {
    return this.correction;
  }

  private applySettings(): void {
    const s = this.state.settings;
    if (this.preamp) this.preamp.gain.value = Math.pow(10, (s.eqEnabled ? s.preampDb : 0) / 20);
    this.eqNodes.forEach((node, i) => {
      node.gain.value = s.eqEnabled ? clampGain(s.eq[i] ?? 0) : 0;
    });
    if (this.master) this.master.gain.value = s.muted ? 0 : s.volume * s.volume;
    if (this.panner) this.panner.pan.value = Math.max(-1, Math.min(1, s.balance));
    if (this.master) {
      this.master.channelCount = s.monoDownmix ? 1 : 2;
      this.master.channelCountMode = s.monoDownmix ? "explicit" : "max";
    }
    for (const deck of this.decks) deck.audio.playbackRate = s.speed;
    // Without Web Audio yet (nothing played), the element volume stands in.
    if (!this.ctx) for (const deck of this.decks) deck.audio.volume = s.muted ? 0 : s.volume;
    this.radioAudio.volume = s.muted ? 0 : s.volume;
    this.applyTrackGain(this.decks[this.active], this.current(), 1);
  }

  private async applyOutputDevice(): Promise<void> {
    const id = this.state.settings.outputDevice;
    const ctx = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    try {
      if (ctx?.setSinkId) await ctx.setSinkId(id || "");
      const radio = this.radioAudio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (radio.setSinkId) await radio.setSinkId(id || "");
    } catch {
      this.patch({ error: "That output device is not available." });
    }
  }

  updateSettings(next: Partial<PlayerSettings>): void {
    const settings = { ...this.state.settings, ...next };
    this.patch({ settings });
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* storage full or blocked */
    }
    this.applySettings();
    if ("outputDevice" in next) void this.applyOutputDevice();
  }

  private gainFor(track: ListenTrack | null, index: number): number {
    if (!track) return 1;
    const s = this.state.settings;
    const queue = this.state.queue;
    const neighbour = queue[index + 1] ?? queue[index - 1];
    return replayGainLinear(track, s.replayGain, {
      preampDb: 0,
      fallbackDb: s.replayGainFallbackDb,
      preventClipping: s.preventClipping,
      sameAlbumAsNeighbour: !!neighbour && neighbour.album_id === track.album_id,
    });
  }

  private applyTrackGain(deck: Deck, track: ListenTrack | null, fade: number): void {
    const value = this.gainFor(track, this.state.index) * fade;
    if (deck.gain && this.ctx) deck.gain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.01);
  }

  // ---------------------------------------------------------------- queue

  async playQueue(tracks: ListenTrack[], start = 0, startAt = 0): Promise<void> {
    if (!tracks.length) return;
    this.stopRadio();
    let queue = tracks.slice();
    let index = Math.max(0, Math.min(start, queue.length - 1));
    if (this.state.settings.shuffle) {
      queue = shuffled(queue, index);
      index = 0;
    }
    this.patch({ queue, index, error: "" });
    await this.load(index, startAt, true);
  }

  /** Put back a saved queue without starting playback (browsers need a click first). */
  async restoreQueue(tracks: ListenTrack[], index: number, position: number): Promise<void> {
    if (!tracks.length || this.state.queue.length) return;
    this.patch({ queue: tracks, index: Math.max(0, Math.min(index, tracks.length - 1)) });
    await this.load(this.state.index, position, false);
  }

  enqueue(tracks: ListenTrack[], next = false): void {
    if (!tracks.length) return;
    const queue = this.state.queue.slice();
    const at = next && this.state.index >= 0 ? this.state.index + 1 : queue.length;
    queue.splice(at, 0, ...tracks);
    this.patch({ queue });
    if (this.state.index < 0) void this.load(0, 0, false);
    else this.preloadNext();
  }

  removeAt(index: number): void {
    const queue = this.state.queue.slice();
    if (index < 0 || index >= queue.length) return;
    queue.splice(index, 1);
    let current = this.state.index;
    if (index < current) current -= 1;
    if (index === this.state.index) {
      this.patch({ queue, index: Math.min(current, queue.length - 1) });
      if (queue.length) void this.load(this.state.index, 0, this.state.playing);
      else this.stop();
      return;
    }
    this.patch({ queue, index: current });
    this.preloadNext();
  }

  move(from: number, to: number): void {
    this.patch({ queue: moveItem(this.state.queue, from, to), index: indexAfterMove(this.state.index, from, to) });
    this.preloadNext();
  }

  clearQueue(): void {
    this.stop();
    this.patch({ queue: [], index: -1, position: 0, duration: 0 });
    void saveQueue([], null, 0).catch(() => undefined);
  }

  toggleShuffle(): void {
    const shuffle = !this.state.settings.shuffle;
    this.updateSettings({ shuffle });
    if (shuffle && this.state.queue.length > 1) {
      this.patch({ queue: shuffled(this.state.queue, this.state.index), index: 0 });
      this.preloadNext();
    }
  }

  cycleRepeat(): void {
    const order: RepeatMode[] = ["off", "all", "one"];
    this.updateSettings({ repeat: order[(order.indexOf(this.state.settings.repeat) + 1) % order.length] });
  }

  // ---------------------------------------------------------------- transport

  private async srcFor(track: ListenTrack): Promise<string> {
    return streamUrl(track.id, {
      format: playbackFormat(track.suffix, isSafari),
      maxBitrate: this.state.settings.maxBitrate || undefined,
    });
  }

  private async load(index: number, startAt: number, autoplay: boolean): Promise<void> {
    const track = this.state.queue[index];
    if (!track) return;
    if (autoplay) this.ensureGraph();
    window.clearInterval(this.fadeTimer);
    this.handingOver = false;
    for (const deck of this.decks) {
      deck.audio.pause();
    }
    const deck = this.decks[this.active];
    deck.trackId = track.id;
    deck.audio.src = await this.srcFor(track);
    deck.audio.playbackRate = this.state.settings.speed;
    if (startAt > 0) deck.audio.currentTime = startAt;
    this.applyTrackGain(deck, track, 1);
    this.patch({ index, position: startAt, duration: track.duration, error: "" });
    this.updateMediaSession(track);
    this.startTicking();
    if (autoplay) await this.resume();
    this.preloadNext();
  }

  private async preloadNext(): Promise<void> {
    const ni = nextIndex(this.state.index, this.state.queue.length, this.state.settings.repeat);
    const track = ni >= 0 ? this.state.queue[ni] : null;
    const spare = this.decks[1 - this.active];
    if (!track || ni === this.state.index) {
      spare.trackId = "";
      return;
    }
    if (spare.trackId === track.id && spare.audio.src) return;
    spare.trackId = track.id;
    spare.audio.src = await this.srcFor(track);
    spare.audio.preload = "auto";
    spare.audio.load();
  }

  async resume(): Promise<void> {
    if (this.state.radio) {
      await this.radioAudio.play().catch(() => this.patch({ error: "The station did not start." }));
      this.patch({ playing: true });
      return;
    }
    const ctx = this.ensureGraph();
    if (ctx.state === "suspended") await ctx.resume();
    const deck = this.decks[this.active];
    if (!deck.audio.src && this.current()) {
      await this.load(this.state.index, this.state.position, false);
    }
    try {
      await deck.audio.play();
      this.patch({ playing: true });
    } catch (error) {
      this.patch({ playing: false, error: error instanceof Error && error.name === "NotAllowedError" ? "Press play to start." : "This song could not be played." });
    }
    const track = this.current();
    if (track && !this.reported.has(`np:${track.id}`)) {
      this.reported.add(`np:${track.id}`);
      void reportPlayed(track.id, true).catch(() => undefined);
    }
  }

  pause(): void {
    if (this.state.radio) this.radioAudio.pause();
    for (const deck of this.decks) deck.audio.pause();
    this.patch({ playing: false });
    this.saveNow();
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else void this.resume();
  }

  stop(): void {
    this.pause();
    for (const deck of this.decks) {
      deck.audio.removeAttribute("src");
      deck.audio.load();
      deck.trackId = "";
    }
  }

  seek(seconds: number): void {
    const deck = this.decks[this.active];
    if (!Number.isFinite(seconds)) return;
    deck.audio.currentTime = Math.max(0, Math.min(seconds, (deck.audio.duration || this.state.duration || seconds) - 0.05));
    this.patch({ position: deck.audio.currentTime });
  }

  skip(seconds: number): void {
    this.seek(this.decks[this.active].audio.currentTime + seconds);
  }

  async next(): Promise<void> {
    const ni = nextIndex(this.state.index, this.state.queue.length, this.state.settings.repeat === "one" ? "all" : this.state.settings.repeat);
    if (ni < 0) {
      this.pause();
      return;
    }
    await this.load(ni, 0, true);
  }

  async previous(): Promise<void> {
    if (this.decks[this.active].audio.currentTime > 3) {
      this.seek(0);
      return;
    }
    await this.load(previousIndex(this.state.index, this.state.queue.length, this.state.settings.repeat), 0, true);
  }

  async jump(index: number): Promise<void> {
    await this.load(index, 0, true);
  }

  // ---------------------------------------------------------------- hand-over

  private startTicking(): void {
    window.clearInterval(this.tickTimer);
    this.tickTimer = window.setInterval(() => this.tick(), 50);
  }

  private tick(): void {
    const deck = this.decks[this.active];
    const audio = deck.audio;
    const position = audio.currentTime || 0;
    const duration = audio.duration || this.current()?.duration || 0;
    if (Math.abs(position - this.state.position) > 0.2) this.patch({ position, duration });
    if (!this.state.playing || this.handingOver || !duration) return;
    const s = this.state.settings;
    const left = (duration - position) / (audio.playbackRate || 1);
    const fade = s.crossfadeS > 0 ? s.crossfadeS : s.gapless ? GAPLESS_LEAD_S : 0;
    const track = this.current();
    if (track && !this.reported.has(`pl:${track.id}:${this.state.index}`) && (position > duration / 2 || position > 240)) {
      this.reported.add(`pl:${track.id}:${this.state.index}`);
      void reportPlayed(track.id, false, position).catch(() => undefined);
    }
    if (this.state.sleepAt && this.state.sleepAt > 0 && Date.now() >= this.state.sleepAt) {
      this.patch({ sleepAt: null });
      this.pause();
      return;
    }
    if (Date.now() - this.lastSave > 15000) this.saveNow();
    if (fade > 0 && left <= fade && left > 0) this.handOver(Math.max(left, 0.01), s.crossfadeS > 0);
  }

  private handOver(seconds: number, crossfade: boolean): void {
    if (this.state.sleepAt === -1) return; // stop at the end of this song
    const ni = nextIndex(this.state.index, this.state.queue.length, this.state.settings.repeat);
    if (ni < 0 || ni === this.state.index) return;
    const nextTrack = this.state.queue[ni];
    const spare = this.decks[1 - this.active];
    if (spare.trackId !== nextTrack.id || !spare.audio.src) return;
    this.handingOver = true;
    const outgoing = this.decks[this.active];
    const outgoingTrack = this.current();
    spare.audio.currentTime = 0;
    spare.audio.playbackRate = this.state.settings.speed;
    if (crossfade && this.ctx) {
      const started = performance.now();
      const total = seconds * 1000;
      this.applyTrackGain(spare, nextTrack, 0);
      window.clearInterval(this.fadeTimer);
      this.fadeTimer = window.setInterval(() => {
        const [out, inn] = crossfadeGains((performance.now() - started) / total);
        if (outgoing.gain) outgoing.gain.gain.value = this.gainFor(outgoingTrack, this.state.index - 1) * out;
        if (spare.gain) spare.gain.gain.value = this.gainFor(nextTrack, ni) * inn;
        if (performance.now() - started >= total) window.clearInterval(this.fadeTimer);
      }, 30);
    } else {
      this.applyTrackGain(spare, nextTrack, 1);
    }
    // Start the next deck just before this one runs out, so there is no gap.
    window.setTimeout(() => {
      void spare.audio.play().catch(() => undefined);
      this.active = 1 - this.active;
      this.patch({ index: ni, position: 0, duration: nextTrack.duration });
      this.updateMediaSession(nextTrack);
      void reportPlayed(nextTrack.id, true).catch(() => undefined);
      window.setTimeout(() => {
        if (!crossfade) outgoing.audio.pause();
        this.handingOver = false;
        void this.preloadNext();
      }, crossfade ? seconds * 1000 + 50 : 200);
    }, crossfade ? 0 : Math.max(0, (seconds - 0.02) * 1000));
  }

  private onEnded(deck: Deck): void {
    if (!this.isActive(deck) || this.handingOver) return;
    if (this.state.sleepAt === -1) {
      this.patch({ sleepAt: null, playing: false });
      return;
    }
    if (this.state.settings.repeat === "one") {
      this.seek(0);
      void this.resume();
      return;
    }
    void this.next();
  }

  setSleepTimer(minutes: number | "end" | null): void {
    if (minutes === null) this.patch({ sleepAt: null });
    else if (minutes === "end") this.patch({ sleepAt: -1 });
    else this.patch({ sleepAt: Date.now() + minutes * 60000 });
  }

  // ---------------------------------------------------------------- radio

  async playRadio(name: string, url: string): Promise<void> {
    this.pause();
    this.patch({ radio: { name, url }, error: "" });
    this.radioAudio.src = url;
    await this.resume();
    if ("mediaSession" in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: name, artist: "Internet radio" });
  }

  stopRadio(): void {
    if (!this.state.radio) return;
    this.radioAudio.pause();
    this.radioAudio.removeAttribute("src");
    this.patch({ radio: null, playing: false });
  }

  // ---------------------------------------------------------------- saving

  saveNow(): void {
    this.lastSave = Date.now();
    const track = this.current();
    const positionMs = (this.decks[this.active].audio.currentTime || 0) * 1000;
    if (!this.state.queue.length) return;
    void saveQueue(this.state.queue.map((t) => t.id), track?.id ?? null, positionMs).catch(() => undefined);
    if (track && (track.audiobook || track.id.startsWith("pe-")) && positionMs > 5000) {
      void saveBookmark(track.id, positionMs).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- lock screen / media keys

  private installMediaSession(): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* unsupported action */
      }
    };
    set("play", () => void this.resume());
    set("pause", () => this.pause());
    set("nexttrack", () => void this.next());
    set("previoustrack", () => void this.previous());
    set("seekforward", (d) => this.skip(d.seekOffset ?? 15));
    set("seekbackward", (d) => this.skip(-(d.seekOffset ?? 15)));
    set("seekto", (d) => d.seekTime !== undefined && this.seek(d.seekTime));
    set("stop", () => this.pause());
  }

  private updateMediaSession(track: ListenTrack): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    void coverUrl(track.album_id, 512)
      .then((src) => {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album,
          artwork: track.has_cover ? [{ src, sizes: "512x512" }] : [],
        });
      })
      .catch(() => undefined);
  }

  /** The <audio> element now playing (used by cast buttons for AirPlay). */
  activeElement(): HTMLAudioElement {
    return this.state.radio ? this.radioAudio : this.decks[this.active].audio;
  }
}

let shared: ListenPlayer | null = null;

/** One player for the whole app, so music keeps going while you browse other tabs. */
export function listenPlayer(): ListenPlayer {
  if (!shared) shared = new ListenPlayer();
  return shared;
}
