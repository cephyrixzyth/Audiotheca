import * as THREE from "three";
import type { ThemeTokens } from "../themes/types";
import type { Command } from "./commands";
import { box, lettering, v } from "./roomDraw";
import type { Track } from "./session";
import { waveformPeaks } from "./waveform";
import { reflective } from "./roomRender";
import type { RoomFinish } from "./roomFinish";

export type Rail = "start" | "end" | "volume";
export type StationTarget = { rail: Rail } | { command: Command } | { venue: 1 | -1 };

const controls: [Command, string][][] = [
  [
    ["rewind", "Return"],
    ["play", "Play"],
    ["previous", "Prev track"],
    ["next", "Next track"],
    ["mute", "Mute"],
    ["solo", "Solo"],
  ],
  [
    ["gainDown", "Gain −"],
    ["gainUp", "Gain +"],
    ["inBack", "In −"],
    ["inForward", "In +"],
    ["outBack", "Out −"],
    ["outForward", "Out +"],
  ],
  [
    ["earlier", "Earlier"],
    ["later", "Later"],
    ["undo", "Undo"],
    ["redo", "Redo"],
    ["export", "WAV"],
    ["exit", "Leave VR"],
  ],
];

const text = "#eef3f0";
const screenText = "#9ff0d7";
const caption = "#f6c59b";

/**
 * Shared finishes for every station surface. The station stays dark in light
 * themes so its labels keep their contrast, but takes its tint and accent
 * from the app theme.
 */
function stationPalette() {
  const satin = (color: string, roughness = 0.5, metalness = 0.25) =>
    reflective(new THREE.MeshStandardMaterial({ color, roughness, metalness }));
  return {
    frame: satin("#1b2125", 0.42, 0.55),
    face: satin("#242c30", 0.7, 0.05),
    key: satin("#33403f", 0.55, 0.08),
    hot: satin("#a0613d", 0.45, 0.1),
    screen: reflective(new THREE.MeshStandardMaterial({ color: "#0b1214", roughness: 0.18, metalness: 0.1 })),
    edge: new THREE.MeshBasicMaterial({ color: "#7ddbc5", toneMapped: false }),
  };
}

export class MixStation {
  readonly root = new THREE.Group();
  readonly editor = new THREE.Group();
  readonly targets = new Map<THREE.Object3D, StationTarget>();
  readonly handles = new Map<Rail, THREE.Mesh>();
  private palette = stationPalette();
  private labels = new Map<Command, (s: string) => void>();
  private writeStatus: (s: string) => void;
  private writeShelf: (s: string) => void;
  private writeVenue: (s: string) => void;
  private wave: THREE.LineSegments;
  private waveId = "";
  private tokens?: ThemeTokens;
  private skin?: RoomFinish["console"];
  private waveAudio?: AudioBuffer;

  constructor(parent: THREE.Object3D) {
    this.root.name = "Mix station";
    parent.add(this.root);
    const { frame, face, key, hot, screen, edge } = this.palette;

    // Transport desk: a raked surface with a status screen and three rows of keys.
    const desk = new THREE.Group();
    desk.name = "Transport desk";
    desk.position.set(0, 0.86, -0.99);
    desk.rotation.x = -0.54;
    this.root.add(desk);
    box(desk, [1.72, 0.62, 0.07], [0, 0, -0.012], frame, 0.03);
    box(desk, [1.64, 0.55, 0.04], [0, 0, 0.022], face, 0.02);
    box(desk, [1.6, 0.008, 0.012], [0, 0.302, 0.03], edge);
    const status = box(desk, [1.56, 0.11, 0.012], [0, 0.205, 0.047], screen, 0.012);
    this.writeStatus = lettering(status, 1.52, 0.082, [0, 0, 0.007], "Select a speaker", screenText);
    for (const [row, entries] of controls.entries()) {
      for (const [i, [command, name]] of entries.entries()) {
        const button = box(desk, [0.25, 0.1, 0.03], [(i - 2.5) * 0.262, 0.075 - row * 0.127, 0.055],
          command === "play" ? hot : key, 0.02);
        this.labels.set(command, lettering(button, 0.238, 0.066, [0, 0, 0.016], name, text));
        this.targets.set(button, { command });
      }
    }

    // Sample shelf on the left, angled toward the listener.
    const shelf = new THREE.Group();
    shelf.name = "Sample shelf";
    shelf.position.set(-1.43, 1.03, -0.82);
    shelf.rotation.set(-0.26, 0.71, 0);
    this.root.add(shelf);
    box(shelf, [0.92, 0.7, 0.06], [0, -0.07, -0.01], frame, 0.03);
    box(shelf, [0.86, 0.64, 0.03], [0, -0.07, 0.02], face, 0.02);
    box(shelf, [0.84, 0.008, 0.01], [0, 0.272, 0.03], edge);
    lettering(shelf, 0.76, 0.07, [0, 0.188, 0.037], "SAMPLE SHELF", caption);
    const browser = box(shelf, [0.82, 0.08, 0.01], [0, 0.094, 0.04], screen, 0.01);
    this.writeShelf = lettering(browser, 0.79, 0.062, [0, 0, 0.006], "Find audio in your library", text);
    const shelfKeys: [Command, string][] = [
      ["findAudio", "Find WAVs"],
      ["prevFile", "Previous"],
      ["nextFile", "Next"],
      ["addFile", "Add track"],
    ];
    shelfKeys.forEach(([command, label], i) => {
      const button = box(shelf, [0.38, 0.1, 0.028], [((i % 2) - 0.5) * 0.4, -0.04 - Math.floor(i / 2) * 0.125, 0.05],
        command === "addFile" ? hot : key, 0.018);
      lettering(button, 0.35, 0.066, [0, 0, 0.016], label, text);
      this.targets.set(button, { command });
    });
    // Venue switcher, so a headset user can change rooms without leaving VR.
    const venueScreen = box(shelf, [0.4, 0.09, 0.01], [0, -0.3, 0.04], screen, 0.01);
    this.writeVenue = lettering(venueScreen, 0.38, 0.062, [0, 0, 0.006], "", screenText);
    for (const step of [-1, 1] as const) {
      const button = box(shelf, [0.17, 0.1, 0.028], [step * 0.31, -0.3, 0.05], key, 0.018);
      lettering(button, 0.15, 0.07, [0, 0, 0.016], step < 0 ? "◀" : "▶", text);
      this.targets.set(button, { venue: step });
    }

    // Clip editor on the right: waveform, trim rails and gain.
    this.editor.name = "Clip editor";
    this.editor.position.set(1.54, 1.03, -0.85);
    this.editor.rotation.set(-0.24, -0.64, 0);
    this.root.add(this.editor);
    box(this.editor, [1.07, 0.62, 0.06], [0, 0, -0.012], frame, 0.03);
    box(this.editor, [1.01, 0.56, 0.03], [0, 0, 0.02], face, 0.02);
    box(this.editor, [0.99, 0.008, 0.01], [0, 0.292, 0.03], edge);
    lettering(this.editor, 0.58, 0.075, [-0.17, 0.232, 0.04], "CLIP EDITOR", caption);
    box(this.editor, [0.92, 0.14, 0.01], [0, 0.105, 0.038], screen, 0.01);
    this.wave = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: screenText, toneMapped: false }));
    this.wave.position.set(0, 0.105, 0.045);
    this.editor.add(this.wave);
    const rails: [Rail, number, string, string][] = [
      ["start", 0, "In", "#7ddbc5"],
      ["end", -0.095, "Out", "#fab987"],
      ["volume", -0.191, "Gain", "#c9c4f7"],
    ];
    for (const [rail, y, label, color] of rails) {
      lettering(this.editor, 0.16, 0.058, [-0.415, y, 0.045], label, text);
      box(this.editor, [0.73, 0.012, 0.008], [0.071, y, 0.04], new THREE.MeshBasicMaterial({ color: "#6f7a78", toneMapped: false }));
      const cap = box(this.editor, [0.066, 0.078, 0.04], [0.071, y, 0.062],
        new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.2 }), 0.014);
      this.handles.set(rail, cap);
      this.targets.set(cap, { rail });
    }
    const saveKey = box(this.editor, [0.31, 0.088, 0.025], [0.32, 0.232, 0.05], key, 0.016);
    lettering(saveKey, 0.295, 0.05, [0, 0, 0.014], "Save project", text);
    this.targets.set(saveKey, { command: "saveProject" });
  }

  setVenue(label: string) {
    this.writeVenue(label);
  }

  /** The themed key finish, shared with the room gear. */
  get keyFinish() { return this.palette.key; }

  setTheme(tokens: ThemeTokens) {
    this.tokens = tokens;
    this.paint();
  }

  /** A console skin lends the station its surface and control colours in place of the theme's. */
  setSkin(skin: RoomFinish["console"]) {
    this.skin = skin;
    this.paint();
  }

  private paint() {
    if (!this.tokens) return;
    const accent = new THREE.Color(this.skin?.accent ?? this.tokens.accent);
    const accentHsl = accent.getHSL({ h: 0, s: 0, l: 0 });
    // Light themes and skins contribute only their hue: the station's own lightness is capped.
    const hsl = new THREE.Color(this.skin?.surface ?? this.tokens.bgPanel).getHSL({ h: 0, s: 0, l: 0 });
    const tint = new THREE.Color().setHSL(hsl.h, hsl.s, Math.min(hsl.l, 0.14));
    // Keep the station dark whatever the theme, nudged toward its panel colour.
    const dark = (base: string, amount: number) => new THREE.Color(base).lerp(tint, amount);
    const strength = this.skin ? 2.4 : 1;
    this.palette.frame.color.copy(dark("#171c20", 0.18 * strength));
    this.palette.face.color.copy(dark("#20272b", 0.28 * strength));
    this.palette.key.color.copy(dark("#2f3a3b", 0.22).lerp(accent, 0.08));
    // Dim enough that white labels stay readable on light accents.
    this.palette.hot.color.setHSL(accentHsl.h, accentHsl.s * 0.8, Math.min(accentHsl.l, 0.6) * 0.5);
    this.palette.edge.color.copy(accent);
  }

  /** Converts a hit on the editor plane into a rail fraction. */
  railFraction(point: THREE.Vector3) {
    return (this.editor.worldToLocal(point.clone()).x + 0.29) / 0.72;
  }

  editorNormal() {
    return v(0, 0, 1).transformDirection(this.editor.matrixWorld);
  }

  sync(track: Track | undefined, selected: string, playing: boolean, buffer: () => AudioBuffer | undefined,
    status?: string, file?: string) {
    for (const [rail, handle] of this.handles) {
      handle.visible = !!track;
      if (track) handle.position.x = -0.29 + (0.72 * track[rail]) / (rail === "volume" ? 1.5 : track.duration);
    }
    // Keyed on the decoded audio as well as the track: a track selected while its
    // file is still decoding (or whose audio is replaced) draws once the buffer arrives.
    const audio = track && buffer();
    if (this.waveId !== selected || this.waveAudio !== audio) {
      this.waveId = selected;
      this.waveAudio = audio;
      let points: THREE.Vector3[] = [];
      if (audio && track) {
        const peaks = waveformPeaks(audio, 120);
        const norm = Math.max(0.05, ...peaks);
        points = Array.from(peaks, (peak, i) => {
          const x = (i / (peaks.length - 1 || 1) - 0.5) * 0.88;
          return [v(x, (-peak / norm) * 0.058, 0), v(x, (peak / norm) * 0.058, 0)];
        }).flat();
        (this.wave.material as THREE.LineBasicMaterial).color.set(track.color);
      }
      this.wave.geometry.dispose();
      this.wave.geometry = new THREE.BufferGeometry().setFromPoints(points);
      this.wave.visible = !!points.length;
    }
    this.writeStatus(status || (track
      ? `${track.name}   ${Math.round(track.volume * 100)}%    ${track.start.toFixed(2)}–${track.end.toFixed(2)} s    @ ${track.offset.toFixed(2)}`
      : "Add audio to the studio"));
    this.writeShelf(file || "Find audio in your library");
    this.labels.get("play")?.(playing ? "Pause" : "Play");
    this.labels.get("mute")?.(track?.mute ? "Unmute" : "Mute");
    this.labels.get("solo")?.(track?.solo ? "Unsolo" : "Solo");
  }
}
