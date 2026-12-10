import * as THREE from "three";
import { EFFECTS } from "./effects";
import { isBlackKey, noteName } from "./instrument";
import { clamp, toDb } from "./model";
import { ROOM_CONSOLES, ROOM_RACK, roomInstrumentSurface, roomRackSetting,
  type RoomConsoleId, type RoomGearEdit, type RoomMixStrip } from "./roomGear";

type Point = [number, number, number];
type Write = (text: string) => void;
type Press = () => void | (() => void);
export type RoomMeshBuilder = {
  box: (parent: THREE.Object3D, size: Point, where: Point, color: string, radius?: number) => THREE.Mesh;
  lettering: (parent: THREE.Object3D, width: number, height: number, where: Point, content: string, color?: string) => Write;
  dispose: (group: THREE.Object3D) => void;
};

/** Default finish of a gear key; the room swaps it for its themed key finish. */
export const GEAR_KEY = "#495652";

export type RoomGearActions = {
  edit: (id: string, action: RoomGearEdit) => void;
  select: (id: string) => void;
  console: () => void;
  instrument: (step: number) => void;
  note: (pitch: number, active: boolean) => void;
  record: () => void;
};

export type RoomGearState = {
  console: RoomConsoleId;
  selected: string;
  strips: RoomMixStrip[];
  instrument: string;
  recording: boolean;
};

export class RoomGearMesh {
  readonly targets = new Map<THREE.Object3D, Press>();
  private readonly desk = new THREE.Group();
  private readonly rack = new THREE.Group();
  private readonly keyboard = new THREE.Group();
  private state?: RoomGearState;
  private stripOffset = 0;
  private stripControls: { label: Write; cap: THREE.Mesh; meter: THREE.Mesh }[] = [];
  private rackDisplays: { write: Write; lamp: THREE.Color }[] = [];
  private writeInstrument?: Write;
  private writeRecord?: Write;
  private pressedNotes = new Map<number, number>();

  constructor(parent: THREE.Object3D, private draw: RoomMeshBuilder, private actions: RoomGearActions) {
    this.desk.position.set(-0.95, 0.96, -3.04);
    this.desk.rotation.x = -0.83;
    this.rack.position.set(1.62, 1.15, -2.7);
    this.rack.rotation.y = -0.33;
    this.keyboard.position.set(0.28, 0.94, -4.25);
    this.keyboard.rotation.x = -0.83;
    parent.add(this.desk, this.rack, this.keyboard);
    this.buildRack();
  }

  update(state: RoomGearState) {
    const previous = this.state;
    this.state = state;
    if (previous?.console !== state.console) this.buildDesk(state.console);
    if (roomInstrumentSurface(previous?.instrument ?? "").kind !== roomInstrumentSurface(state.instrument).kind || !this.writeInstrument) {
      this.buildInstrument(state.instrument);
    }
    if (this.stripOffset >= state.strips.length) this.stripOffset = 0;
    this.stripControls.forEach(({ label, cap }, index) => {
      const strip = this.strip(index);
      label(strip ? strip.name.slice(0, 16) + (strip.mute ? " · M" : strip.solo ? " · S" : "") : "");
      cap.position.y = -0.25 + 0.39 * clamp((toDb(strip?.volume ?? 0) + 48) / 54, 0, 1);
    });
    this.rackDisplays.forEach(({ write, lamp }, index) => {
      const item = ROOM_RACK[index];
      const strip = this.selectedStrip();
      if (!strip) {
        lamp.set("#222a2b");
        write("");
        return;
      }
      const setting = roomRackSetting(strip, item);
      lamp.set(setting.effect ? setting.effect.bypass ? "#d8a064" : "#a8eac2" : "#2e3b38");
      const value = setting.unit === "%" ? Math.round(setting.value * 100) : Math.round(setting.value * 10) / 10;
      write(setting.effect
        ? setting.effect.bypass ? `${strip.name} · Bypass` : `${setting.name} ${value}${setting.unit}`
        : `${strip.name} · Press Power`);
    });
    this.writeInstrument?.(state.instrument);
    this.writeRecord?.(state.recording ? "Stop recording" : "Record notes");
  }

  readMeters(level: (id: string) => number): boolean {
    let changed = false;
    this.stripControls.forEach(({ meter }, index) => {
      const strip = this.strip(index);
      const next = strip ? Math.max(0.035, clamp(level(strip.id) * 1.6, 0, 1)) : 0.035;
      if (Math.abs(meter.scale.y - next) > 0.005) {
        meter.scale.y = next;
        changed = true;
      }
    });
    return changed;
  }

  private selectedStrip() {
    return this.state?.strips.find((strip) => strip.id === this.state?.selected) ?? this.state?.strips[0];
  }
  private strip(index: number) { return this.state?.strips[index + this.stripOffset]; }

  private clear(group: THREE.Group) {
    group.traverse((object) => { this.targets.delete(object); });
    this.draw.dispose(group);
    group.clear();
  }

  private key(group: THREE.Object3D, x: number, y: number, width: number, label: string, action: Press, color = GEAR_KEY) {
    const face = this.draw.box(group, [width, 0.075, 0.026], [x, y, 0.053], color, 0.009);
    const write = this.draw.lettering(face, width, 0.042, [0, 0, 0.016], label);
    this.targets.set(face, action);
    return write;
  }

  private buildDesk(id: RoomConsoleId) {
    this.clear(this.desk);
    this.stripControls = [];
    const console = ROOM_CONSOLES[id];
    const span = Math.max(1.65, console.strips * 0.25 + 0.28);
    const base = this.draw.box(this.desk, [span, 0.99, 0.09], [0, -0.03, 0], console.surface, 0.025);
    for (const sign of [-1, 1]) {
      this.draw.box(this.desk, [0.08, 0.99, 0.11], [sign * span / 2, -0.03, -0.014], console.edge);
    }
    this.draw.lettering(base, span * 0.56, 0.06, [-span * 0.145, 0.43, 0.049], console.name, console.fader);
    this.key(this.desk, span / 2 - 0.30, 0.40, 0.45, "Change console", () => this.actions.console());
    const marks: number[] = [];
    for (let i = 0; i < console.strips; i++) {
      const x = (i - (console.strips - 1) / 2) * 0.24;
      const display = this.draw.box(this.desk, [0.22, 0.062, 0.013], [x, 0.296, 0.055], "#11191c", 0.005);
      const label = this.draw.lettering(display, 0.205, 0.047, [0, 0, 0.008], "", "#e3f6ed");
      for (let tick = 0; tick < 7; tick++) {
        const y = 0.151 - tick * 0.065;
        marks.push(x - 0.057, y, 0.05, x - (tick % 3 === 0 ? 0.024 : 0.037), y, 0.05);
      }
      this.draw.box(this.desk, [0.017, 0.42, 0.008], [x, -0.043, 0.048], "#151719");
      this.draw.box(this.desk, [0.025, 0.36, 0.006], [x + 0.067, -0.06, 0.047], "#182123");
      const meter = this.draw.box(this.desk, [0.014, 0.36, 0.010], [x + 0.067, -0.06, 0.054], "#6de39a");
      const cap = this.draw.box(this.desk, [0.07, 0.057, 0.040], [x, -0.10, 0.072], console.fader, 0.009);
      const edit = (action: RoomGearEdit) => {
        const strip = this.strip(i);
        if (strip) this.actions.edit(strip.id, action);
      };
      this.key(this.desk, x, 0.218, 0.19, "Select", () => {
        const strip = this.strip(i);
        if (strip) this.actions.select(strip.id);
      });
      this.key(this.desk, x, -0.298, 0.185, "Mute", () => edit({ kind: "mute" }), "#684855");
      this.key(this.desk, x - 0.052, -0.393, 0.093, "−", () => edit({ kind: "gain", delta: -1 }));
      this.key(this.desk, x + 0.052, -0.393, 0.093, "+", () => edit({ kind: "gain", delta: 1 }));
      this.stripControls.push({ label, cap, meter });
    }
    const scale = new THREE.BufferGeometry();
    scale.setAttribute("position", new THREE.Float32BufferAttribute(marks, 3));
    this.desk.add(new THREE.LineSegments(scale, new THREE.LineBasicMaterial({ color: "#9fa7a6" })));
    this.key(this.desk, 0, -0.492, 0.47, "Next bank", () => {
      if (!this.state) return;
      this.stripOffset = (this.stripOffset + console.strips) % Math.max(1, this.state.strips.length);
      this.update(this.state);
    });
  }

  private buildRack() {
    this.draw.box(this.rack, [1.12, 0.82, 0.18], [0, 0, -0.04], "#302720", 0.01);
    this.rackDisplays = ROOM_RACK.map((item, index) => {
      const y = 0.24 - index * 0.245;
      const panel = this.draw.box(this.rack, [1.01, 0.223, 0.06], [0, y, 0.054], ["#404951", "#484249", "#384a45"][index], 0.01);
      this.draw.lettering(panel, 0.45, 0.06, [-0.24, 0.067, 0.036], EFFECTS[item.type].label);
      const display = this.draw.box(panel, [0.45, 0.067, 0.016], [-0.24, -0.01, 0.039], "#10191b", 0.009);
      const write = this.draw.lettering(display, 0.427, 0.052, [0, 0, 0.009], "", "#c5f4d9");
      const lamp = new THREE.MeshBasicMaterial({ color: "#2e3b38" });
      const indicator = new THREE.Mesh(new THREE.CircleGeometry(0.013, 12), lamp);
      indicator.position.set(0.36, 0.061, 0.034);
      panel.add(indicator);
      const adjust = (step: number) => {
        const strip = this.selectedStrip();
        if (!strip) return;
        const setting = roomRackSetting(strip, item);
        if (!setting.effect) return;
        this.actions.edit(strip.id, { kind: "parameter", id: setting.effect.id, key: setting.key, value: setting.value + step * setting.step });
      };
      this.key(panel, 0.041, -0.013, 0.12, "−", () => adjust(-1));
      this.key(panel, 0.179, -0.013, 0.12, "+", () => adjust(1));
      this.key(panel, 0.36, -0.013, 0.19, "Power", () => {
        const strip = this.selectedStrip();
        if (!strip) return;
        const setting = roomRackSetting(strip, item);
        this.actions.edit(strip.id, setting.effect ? { kind: "bypass", id: setting.effect.id } : { kind: "insert", type: item.type });
      });
      return { write, lamp: lamp.color };
    });
  }

  private buildInstrument(preset: string) {
    const surface = roomInstrumentSurface(preset);
    this.clear(this.keyboard);
    const material = surface.kind === "strings" ? "#684636" : surface.kind === "fingers" ? "#374650" : "#20282d";
    this.draw.box(this.keyboard, [1.64, 0.70, 0.085], [0, -0.065, 0], material, 0.019);
    this.writeInstrument = this.draw.lettering(this.keyboard, 1.02, 0.072, [0, 0.21, 0.051], preset);
    this.key(this.keyboard, -0.67, 0.123, 0.24, "Previous", () => this.actions.instrument(-1));
    this.key(this.keyboard, 0.67, 0.123, 0.24, "Next", () => this.actions.instrument(1));
    this.writeRecord = this.key(this.keyboard, 0, 0.111, 0.51, "Record notes", () => this.actions.record(), "#714641");
    for (const [i, pitch] of surface.pitches.entries()) {
      const count = surface.pitches.length;
      const position = (i - (count - 1) / 2) * (1.44 / count);
      const dark = surface.kind === "keys" && isBlackKey(pitch);
      const color = surface.kind === "keys" ? (dark ? "#161e27" : "#e6dfc9") : i % 2 ? "#567979" : "#456163";
      const box = this.draw.box(this.keyboard, [1.3 / count, dark ? 0.24 : 0.31, 0.042],
        [position, dark ? -0.09 : -0.165, dark ? 0.077 : 0.056], color, 0.006);
      this.draw.lettering(box, 1.3 / count, 0.043, [0, -0.075, 0.024], noteName(pitch), !dark && surface.kind === "keys" ? "#202326" : "#f1f3eb");
      this.targets.set(box, () => {
        const count = this.pressedNotes.get(pitch) ?? 0;
        this.pressedNotes.set(pitch, count + 1);
        if (!count) this.actions.note(pitch, true);
        box.position.z -= 0.012;
        return () => {
          box.position.z += 0.012;
          const remaining = (this.pressedNotes.get(pitch) ?? 1) - 1;
          if (remaining) this.pressedNotes.set(pitch, remaining);
          else {
            this.pressedNotes.delete(pitch);
            this.actions.note(pitch, false);
          }
        };
      });
    }
  }
}
