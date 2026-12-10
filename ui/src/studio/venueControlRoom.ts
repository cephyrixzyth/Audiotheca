import * as THREE from "three";
import type { ThemeTokens } from "../themes/types";
import { box, lettering } from "./roomDraw";
import type { Point } from "./session";
import { ledTape, wallWash, type VenueFx } from "./venueAtmosphere";
import { amplifier, drumKit } from "./venueEquipment";
import { contactShadow, glow, paint, section, tiledBox } from "./venueGeometry";
import { spotlight, stripLight } from "./venueLighting";
import { venueMaterials } from "./venueMaterials";

/**
 * The control room is the only venue dressed by the active app theme: its
 * treatment and trim pick up the theme's panel and accent colours.
 */
export function studioArchitecture(id: string, theme: ThemeTokens, invalidate: () => void, fx?: VenueFx) {
  const room = new THREE.Group();
  const accent = new THREE.Color(theme.accent);
  const panel = new THREE.Color(theme.bgPanel);
  const surface = (base: string, tint: number) =>
    new THREE.Color(base).lerp(panel, tint);
  const warm = surface("#a37753", 0.23);
  const steel = surface("#41504c", 0.25);
  const finish = venueMaterials(invalidate);
  const neutral = new THREE.Color("#f4e7db").lerp(panel, 0.14);
  const oak = finish("oak", neutral);
  const plaster = finish("concrete", neutral);
  const treatment = finish("cloth", new THREE.Color("#dad1cc").lerp(accent, 0.22));
  const floor = tiledBox(
    room,
    [12, 0.16, 10],
    [0, -0.08, -0.325],
    oak,
    2.8,
  );
  floor.receiveShadow = true;
  // Frame an actual view into the tracking room instead of putting gear against a flat wall.
  for (const x of [-4.13, 4.13])
    tiledBox(room, [3.65, 4.2, 0.17], [x, 2.08, -4.6], plaster, 2.5);
  tiledBox(room, [4.64, 0.97, 0.17], [0, 0.48, -4.6], plaster, 2.5);
  tiledBox(room, [4.64, 0.92, 0.17], [0, 3.71, -4.6], plaster, 2.5);
  tiledBox(room, [11.9, 4.2, 0.17], [0, 2.08, 3.97], plaster, 2.5);
  tiledBox(room, [11.9, 0.16, 8.64], [0, 4.16, -0.32], plaster, 2.5);
  const ceiling = section(room, "Suspended acoustic cloud", [0, 3.84, -0.62]);
  for (const x of [-2.24, 0, 2.24]) {
    const cloud = box(ceiling, [2.05, 0.14, 3.86], [x, 0, 0], warm, 0.026);
    tiledBox(cloud, [1.98, 0.026, 3.79], [0, -0.075, 0], treatment, 1.15);
    for (const z of [-1.55, 1.55]) box(cloud, [0.035, 0.24, 0.035], [0, 0.17, z], steel);
  }
  for (const x of [-1.1, 1.1]) {
    box(ceiling, [0.105, 0.06, 3.65], [x, 0.009, 0], steel, 0.012);
    tiledBox(ceiling, [0.071, 0.014, 3.54], [x, -0.028, 0], glow("#ffdfb5"), 1);
  }

  const diffuser = section(room, "Rear-wall acoustic diffuser", [0, 1.73, 3.77]);
  for (const x of [-2.45, 0, 2.45]) {
    box(diffuser, [2.18, 2.67, 0.14], [x, 0, 0], warm, 0.028);
    tiledBox(diffuser, [2.08, 2.57, 0.065], [x, 0, -0.078], treatment, 1.4);
    for (let i = 0; i < 9; i++) {
      const depth = [0.045, 0.112, 0.079, 0.141, 0.063][i % 5];
      box(diffuser, [0.18, 2.62, depth], [x + (i - 4) * 0.23, 0, -0.1 - depth / 2], warm, 0.009);
    }
  }
  for (const side of [-1, 1]) {
    tiledBox(room, [0.12, 4.2, 8.65], [side * 5.85, 2.1, -0.32], plaster, 2.5);
    box(room, [0.052, 0.11, 8.5], [side * 5.76, 0.07, -0.32], steel);
    box(room, [0.07, 0.22, 8.5], [side * 5.74, 0.32, -0.32], warm);
    for (const depth of [-3.43, -1.88, -0.33, 1.22, 2.77]) {
      box(room, [0.14, 2.35, 1.18], [side * 5.72, 1.87, depth], warm, 0.03);
      tiledBox(room, [0.13, 2.24, 1.07], [side * 5.64, 1.87, depth], treatment, 1.1);
    }
    // Stepped pilasters create visible depth at both edges of the room.
    for (let i = 0; i < 6; i++) {
      const at: Point = [side * (2.32 + i * 0.52), 1.77, -4.27 + i * 0.035];
      const block = box(
        room,
        [0.41, 2.8 - i * 0.125, 0.27],
        at,
        i % 2 ? warm : steel,
        0.052,
      );
      box(
        block,
        [0.028, 2.45 - i * 0.125, 0.016],
        [-side * 0.142, 0, 0.143],
        accent,
      );
    }
  }
  const tracking = section(room, "Tracking room", [0, 0.61, -6.92]);
  const panelColor = id === "tape-room" ? "#8b5642" : "#5c6a71";
  const trackingWall = finish("cloth", panelColor);
  tiledBox(tracking, [4.68, 0.12, 4.66], [0, -0.065, 0.035], oak, 2.8);
  tiledBox(tracking, [4.7, 2.9, 0.14], [0, 1.45, -2.24], trackingWall, 1.25);
  for (const x of [-2.3, 2.3]) {
    tiledBox(tracking, [0.14, 2.9, 4.66], [x, 1.45, 0.025], trackingWall, 1.25);
    box(tracking, [0.062, 0.092, 4.42], [x * 0.966, 0.05, 0.025], steel);
  }
  for (const x of [-1.45, 0, 1.45]) {
    box(tracking, [1.24, 1.74, 0.07], [x, 1.57, -2.13], warm, 0.02);
    tiledBox(tracking, [1.16, 1.66, 0.04], [x, 1.57, -2.07], treatment, 0.94);
  }
  drumKit(tracking, "Tracking-room drum kit", [-0.51, 0, -0.36], "#813f36", finish("cloth", "#846b62"));
  amplifier(tracking, [1.42, 0, -0.81], finish("cloth"));
  spotlight(tracking, [-1.4, 2.51, 0.72], [-0.7, 0.46, -0.42], "#ffc998", 170, 0.66, false, fx);
  // Soft washes behind the panels make the live room read through the glass.
  for (const x of [-1.45, 0, 1.45]) wallWash(tracking, [x, 1.5, -2.15], 1.4, 2.9, accent, 0, 0.35, fx);

  const window = section(room, "Control-room observation window", [0, 2.12, -4.49]);
  for (const x of [-2.31, 2.31])
    box(window, [0.15, 2.35, 0.18], [x, 0, 0], warm, 0.022);
  for (const y of [-1.16, 1.16])
    box(window, [4.74, 0.15, 0.22], [0, y, 0], warm, 0.022);
  box(window, [4.44, 0.045, 0.09], [0, -1.062, 0.045], steel, 0.014);
  const glazing = paint("#8ca8aa", 0.18, 0.25);
  glazing.transparent = true;
  glazing.opacity = 0.095;
  glazing.depthWrite = false;
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(4.49, 2.15), glazing);
  window.add(glass);
  const sign = box(window, [0.83, 0.13, 0.043], [0, 1.279, 0.13], "#312520", 0.013);
  lettering(sign, 0.71, 0.078, [0, 0, 0.025], "LIVE ROOM", "#eac8a6");
  // Inset carpet and short cable troughs anchor the working area.
  const carpet = finish("cloth", "#737b7a", 0.89);
  tiledBox(room, [4.85, 0.021, 4.68], [0, 0.005, -1.29], carpet, 1.38);
  for (const x of [-2.5, 2.5]) {
    box(room, [0.106, 0.022, 2.88], [x, 0.01, -1.82], steel, 0.009);
  }
  // The console legs and under-desk lip make workstation distances readable in stereo.
  for (const x of [-0.68, 0.68])
    box(room, [0.077, 0.81, 0.075], [x, 0.38, -1.055], steel);
  box(room, [1.58, 0.072, 0.14], [0, 0.75, -1.043], warm, 0.02);
  contactShadow(room, [0, 0.004, -1.03], 2.4, 1.15, 0.55);
  contactShadow(room, [-0.95, 0.017, -3.04], 2.67, 1.38, 0.65);
  contactShadow(room, [1.62, 0.017, -2.7], 1.52, 1.19, 0.63);
  stripLight(room, [0, 3.89, -3.73], 3.35, "#ffe9c8");
  spotlight(room, [-2.8, 3.6, -2.38], [-0.95, 0.96, -3.04], "#ffddae", 280, 0.66, false, fx);
  spotlight(room, [2.8, 3.6, -2.38], [1.62, 1.15, -2.7], "#e1f1ff", 220, 0.62, false, fx);
  // Accent LED tape under the treatment rails and warm washes on the rear diffuser.
  for (const side of [-1, 1]) ledTape(room, [side * 5.66, 0.46, -4.5], [side * 5.66, 0.46, 3.8], accent, fx);
  for (const x of [-2.45, 0, 2.45]) wallWash(room, [x, 1.8, 3.62], 2.3, 3.4, "#ffd3a1", Math.PI, 0.3);
  return room;
}
