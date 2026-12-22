import * as THREE from "three";
import { CUE_SLOTS, type DjControlDispatch } from "./controls";
import type { DeckId } from "./engine";
import type { RoomFinish } from "../roomFinish";
import type { RoomMeshBuilder } from "../roomGearMesh";

export type BoothSurface = "dual-decks" | "club-mixer" | "performance-pads";
export type BoothState = {
  surface: BoothSurface;
  /** The booth shows decks A and B. */
  tracks: Record<"A" | "B", string>;
  playing: Record<"A" | "B", boolean>;
  crossfader: number;
  recording: boolean;
  librarySelection: string;
};
export type BoothActions = {
  dispatch: DjControlDispatch;
  record: () => void;
  libraryStep: (step: number) => void;
  libraryLoad: (deck: DeckId) => void;
};

export class DjBooth {
  readonly targets = new Map<THREE.Object3D, () => void>();
  private readonly desk = new THREE.Group();
  private labels = new Map<string, (text: string) => void>();
  private displayed = new Map<string, string>();
  private style?: BoothSurface;
  private fader?: THREE.Mesh;
  private finish: RoomFinish = { id: "" };
  private state?: BoothState;

  constructor(parent: THREE.Object3D, private draw: RoomMeshBuilder, private actions: BoothActions) {
    this.desk.position.set(0, 1.02, -1.05);
    this.desk.rotation.x = -0.96;
    parent.add(this.desk);
  }

  /** Dresses the booth in the chosen deck, mixer and pad skins. True when anything changed. */
  setFinish(finish: RoomFinish) {
    if (finish.id === this.finish.id) return false;
    this.finish = finish;
    this.style = undefined;
    if (this.state) this.setState(this.state);
    return true;
  }

  setState(state: BoothState): boolean {
    this.state = state;
    const rebuilt = this.style !== state.surface;
    if (rebuilt) this.build(state.surface);
    const text = {
      A: state.tracks.A || "Load a track on Deck A",
      B: state.tracks.B || "Load a track on Deck B",
      playA: state.playing.A ? "Pause A" : "Play A",
      playB: state.playing.B ? "Pause B" : "Play B",
      record: state.recording ? "Stop recording" : "Record mix",
      library: state.librarySelection || "Browse the library in DJ mode",
    };
    let changed = rebuilt;
    for (const [key, content] of Object.entries(text)) {
      if (content === this.displayed.get(key)) continue;
      this.displayed.set(key, content);
      this.labels.get(key)?.(content);
      changed = true;
    }
    const x = state.crossfader * 0.24;
    if (this.fader && this.fader.position.x !== x) {
      this.fader.position.x = x;
      changed = true;
    }
    return changed;
  }

  private build(surface: BoothSurface) {
    this.style = surface;
    this.draw.dispose(this.desk);
    this.desk.clear();
    this.targets.clear();
    this.labels.clear();
    this.displayed.clear();
    const dark = surface === "club-mixer" ? "#342d37" : "#20272e";
    const pad = surface === "performance-pads" ? "#70463b" : "#39565f";
    const names = { "dual-decks": "Dual decks", "club-mixer": "Club mixer", "performance-pads": "Performance pads" };
    const { deck, mixer, pads } = this.finish;
    const button = (x: number, y: number, width: number, title: string, action: () => void, color = pad, text?: string) => {
      const key = this.draw.box(this.desk, [width, 0.089, 0.03], [x, y, 0.072], color, 0.009);
      this.targets.set(key, action);
      return this.draw.lettering(key, width * 0.92, 0.044, [0, 0, 0.016], title, text);
    };
    const mixerKey = (x: number, y: number, width: number, title: string, action: () => void) =>
      button(x, y, width, title, action, mixer?.key, mixer?.keyText);
    const command = (value: Parameters<DjControlDispatch>[0]) => () => { void this.actions.dispatch(value); };
    this.draw.box(this.desk, [2.42, 1.03, 0.1], [0, 0, 0], mixer?.plate ?? dark, 0.035);
    // A mixer skin shows its trim down both sides of the centre section.
    if (mixer) for (const sign of [-1, 1]) this.draw.box(this.desk, [0.012, 0.95, 0.008], [sign * 0.345, 0, 0.052], mixer.trim);
    this.draw.lettering(this.desk, 0.58, 0.067, [0, 0.415, 0.055], names[surface], mixer?.text ?? "#f0c486");
    this.draw.box(this.desk, [0.57, 0.02, 0.012], [0, -0.174, 0.065], mixer?.slot ?? "#080d17");
    this.fader = this.draw.box(this.desk, [0.10, 0.058, 0.03], [0, -0.174, 0.085], mixer?.cap ?? "#d9e0d5", 0.009);
    this.labels.set("library", this.draw.lettering(this.desk, 0.59, 0.052, [0, 0.315, 0.055], "", mixer?.text));
    mixerKey(-0.15, 0.225, 0.275, "Previous", () => this.actions.libraryStep(-1));
    mixerKey(0.15, 0.225, 0.275, "Next", () => this.actions.libraryStep(1));
    mixerKey(-0.15, 0.12, 0.275, "Load A", () => this.actions.libraryLoad("A"));
    mixerKey(0.15, 0.12, 0.275, "Load B", () => this.actions.libraryLoad("B"));
    for (const [index, value] of [-1, -0.5, 0, 0.5, 1].entries()) {
      mixerKey((index - 2) * 0.122, -0.265, 0.109, ["A", "¾ A", "Center", "¾ B", "B"][index], command({ type: "crossfader", value }));
    }
    this.labels.set("record", button(0, -0.391, 0.61, "Record mix", this.actions.record, "#6d413b"));
    for (const [index, id] of (["A", "B"] as const).entries()) {
      const x = (index ? 1 : -1) * 0.77;
      // A deck skin lays its own plate over each deck's half of the booth.
      if (deck) this.draw.box(this.desk, [0.83, 0.99, 0.006], [x, 0, 0.0475], deck.plate, 0.02);
      this.labels.set(id, this.draw.lettering(this.desk, 0.74, 0.05, [x, 0.397, 0.053], "", deck?.text ?? mixer?.text));
      if (surface !== "performance-pads") {
        const platter = deck ? [deck.rim, deck.platter, deck.label] : ["#121719", "#414647", "#181d21"];
        for (const [part, [radius, height]] of ([[0.208, 0.028], [0.192, 0.012], [0.14, 0.009]] as const).entries()) {
          const color = platter[part];
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 48),
            new THREE.MeshStandardMaterial({ color, metalness: 0.63, roughness: 0.44 }));
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(x, 0.122, radius === 0.208 ? 0.069 : 0.103 - radius * 0.06);
          this.desk.add(wheel);
        }
      }
      this.labels.set("play" + id, button(x - 0.185, -0.385, 0.32, "Play " + id, command({ type: "toggle-play", deck: id }),
        deck?.play ?? "#446255", deck?.playText));
      button(x + 0.18, -0.385, 0.29, "Loop", command({ type: "toggle-loop", deck: id }), deck?.key, deck?.keyText);
      for (const [i, slot] of CUE_SLOTS.entries()) {
        const large = surface === "performance-pads";
        button(x + (large ? i % 2 - 0.5 : i - 1.5) * (large ? 0.29 : 0.185),
          large ? 0.193 - Math.floor(i / 2) * 0.18 : -0.225, large ? 0.268 : 0.163,
          "Cue " + slot, command({ type: "hot-cue", deck: id, slot }),
          pads?.colors[i % 4] ?? deck?.cue, pads?.text[i % 4] ?? deck?.cueText);
      }
    }
  }
}
