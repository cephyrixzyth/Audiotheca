import * as THREE from "three";
import { reflective } from "./roomRender";
import type { Point } from "./session";
import { box, circularProfile, contactShadow, cylinder, glow, paint, rod, section, tiledBox } from "./venueGeometry";

const cabinetPaint = paint("#1c1e21", 0.79, 0.16);
const rubber = paint("#212327", 0.94);
const trim = reflective(paint("#535960", 0.42, 0.54));
const chrome = reflective(paint("#a3a6a7", 0.28, 0.66));
const brass = reflective(paint("#be9d59", 0.29, 0.63));
const skin = paint("#cec4ab", 0.76);

function woofer(parent: THREE.Group, radius: number, at: Point) {
  circularProfile(parent, [[radius, 0.029], [radius, 0.045], [radius * 0.92, 0.059],
    [radius * 0.84, 0.051], [radius * 0.79, 0.042]], at, rubber, true);
  const cone = paint("#626161", 0.87);
  circularProfile(parent, [[radius * 0.85, 0.051], [radius * 0.76, 0.044], [radius * 0.2, 0.017], [0, 0.017]], at, cone, true);
  circularProfile(parent, [[radius * 0.3, 0.022], [radius * 0.2, 0.037], [0, 0.046]], at, cabinetPaint, true);
}

export function cabinet(parent: THREE.Group, at: Point, size: Point, grille: THREE.Material, style: "main" | "sub" | "array" = "main") {
  const [width, height, depth] = size;
  const face = depth / 2;
  const housing = section(parent, "Speaker cabinet", at);
  box(housing, size, [0, height / 2, 0], cabinetPaint, 0.036);
  tiledBox(housing, [width * 0.91, height * 0.91, 0.018], [0, height * 0.5, face], grille, 0.24);
  const radius = Math.min(width * 0.36, height * (style === "main" ? 0.27 : 0.36));
  woofer(housing, radius, [0, height * (style === "main" ? 0.36 : 0.5), face + 0.008]);
  if (style === "main") {
    box(housing, [width * 0.57, height * 0.21, 0.037], [0, height * 0.77, face + 0.018], trim, 0.018);
    box(housing, [width * 0.45, height * 0.15, 0.04], [0, height * 0.77, face + 0.028], rubber, 0.014);
    cylinder(housing, width * 0.051, 0.024, [0, height * 0.77, face + 0.051], chrome, true);
  }
  for (const side of [-1, 1]) {
    box(housing, [0.016, height * 0.2, depth * 0.34], [side * width * 0.497, height * 0.57, -depth * 0.11], rubber, 0.008);
    rod(housing, [side * width * 0.507, height * 0.57, -depth * 0.24],
      [side * width * 0.507, height * 0.57, depth * 0.02], 0.019, trim);
    for (const level of [0.085, 0.915])
      cylinder(housing, 0.014, 0.009, [side * width * 0.395, level * height, face + 0.012], trim, true);
  }
  if (style !== "array") box(housing, [0.034, 0.019, 0.011], [width * 0.32, height * 0.105, face + 0.013], glow("#85c4a3"));
  return housing;
}

export function amplifier(parent: THREE.Group, at: Point, grille: THREE.Material) {
  contactShadow(parent, [at[0], at[1] + 0.002, at[2]], 1.55, 0.85);
  cabinet(parent, at, [0.94, 0.61, 0.59], grille);
  const head = section(parent, "Instrument amplifier", [at[0], at[1] + 0.61, at[2] - 0.035]);
  box(head, [0.85, 0.22, 0.47], [0, 0.115, 0], cabinetPaint, 0.026);
  box(head, [0.764, 0.08, 0.014], [0, 0.142, 0.237], paint("#9d805f", 0.43, 0.39));
  for (let i = 0; i < 6; i++) cylinder(head, 0.022, 0.028, [i * 0.087 - 0.14, 0.142, 0.254], rubber, true);
  cylinder(head, 0.016, 0.014, [-0.31, 0.142, 0.252], glow("#d9865a"), true);
  rod(head, [-0.13, 0.248, -0.043], [0.13, 0.248, -0.043], 0.021, rubber);
}

function drum(parent: THREE.Group, at: Point, radius: number, depth: number, shell: THREE.Material, front = false) {
  const body = section(parent, "Drum shell", at);
  if (front) body.rotation.x = Math.PI / 2;
  cylinder(body, radius, depth, [0, 0, 0], shell);
  for (const side of [-1, 1]) {
    cylinder(body, radius * 0.96, 0.016, [0, side * (depth / 2 + 0.006), 0], skin);
    const y = side * (depth / 2 + 0.01);
    circularProfile(body, [[radius * 0.93, y], [radius * 1.035, y], [radius * 1.035, y + 0.017], [radius * 0.94, y + 0.017]],
      [0, 0, 0], chrome);
  }
  const lugs = radius > 0.26 ? 8 : 6;
  for (let i = 0; i < lugs; i++) {
    const angle = i * Math.PI * 2 / lugs;
    const x = Math.cos(angle) * radius * 1.014, z = Math.sin(angle) * radius * 1.014;
    rod(body, [x, -depth * 0.37, z], [x, depth * 0.37, z], 0.009, chrome);
  }
  return body;
}

function tripod(parent: THREE.Group, at: Point, height: number, baseRadius: number) {
  const [x, y, z] = at;
  rod(parent, [x, y + 0.04, z], [x, y + height, z], 0.014, chrome);
  for (let leg = 0; leg < 3; leg++) {
    const angle = leg * Math.PI * 2 / 3;
    const end: Point = [x + Math.sin(angle) * baseRadius, y + 0.023, z + Math.cos(angle) * baseRadius];
    rod(parent, [x, y + 0.22, z], end, 0.015, chrome);
    cylinder(parent, 0.026, 0.023, end, rubber);
  }
}

export function drumKit(parent: THREE.Group, name: string, at: Point, color: string, fabric: THREE.Material) {
  const kit = section(parent, name, at);
  const shell = paint(color, 0.32, 0.23);
  tiledBox(kit, [2.68, 0.016, 1.82], [0, 0.01, -0.14], fabric, 0.42);
  contactShadow(kit, [0, 0.023, -0.05], 2.38, 1.54);
  const kick = drum(kit, [0, 0.39, 0.12], 0.37, 0.55, shell, true);
  cylinder(kick, 0.072, 0.019, [0.18, 0.29, 0.096], rubber);
  for (const side of [-1, 1]) rod(kit, [side * 0.31, 0.23, 0.31], [side * 0.45, 0.051, 0.45], 0.017, chrome);
  for (const [x, y, z, radius, depth] of [[-0.28, 0.86, -0.016, 0.19, 0.22], [0.19, 0.88, -0.045, 0.212, 0.24],
    [0.64, 0.53, -0.11, 0.28, 0.34], [-0.61, 0.7, -0.18, 0.22, 0.15]]) {
    drum(kit, [x, y, z], radius, depth, shell);
    tripod(kit, [x, 0.024, z], y - depth / 2, radius * 0.78);
  }
  for (const [x, y, z, radius] of [[-0.96, 1.01, -0.23, 0.23], [0.91, 1.12, 0.05, 0.275], [0.52, 1.24, -0.63, 0.31]]) {
    tripod(kit, [x, 0.023, z], y + 0.043, 0.26);
    const pan = circularProfile(kit, [[0, 0.038], [0.08, 0.02], [radius * 0.64, 0.006], [radius, 0.001],
      [radius, 0.005], [radius * 0.64, 0.01], [0.086, 0.023], [0.055, 0.039], [0, 0.042]], [x, y, z], brass);
    pan.rotation.z = x > 0 ? 0.12 : -0.09;
    cylinder(kit, 0.023, 0.026, [x, y + 0.038, z], rubber);
  }
  tripod(kit, [0, 0.024, -0.63], 0.51, 0.23);
  cylinder(kit, 0.25, 0.079, [0, 0.54, -0.63], cabinetPaint);
  return kit;
}

export function keyboard(parent: THREE.Group, at: Point) {
  const keys = section(parent, "Keyboard stand", at);
  contactShadow(keys, [0, 0.003, 0], 1.9, 0.92);
  box(keys, [1.7, 0.142, 0.69], [0, 0.88, 0], cabinetPaint, 0.026);
  const ivory = paint("#d6ccba", 0.59);
  for (let i = 0; i < 28; i++) {
    const x = (i - 13.5) * 0.055;
    box(keys, [0.051, 0.026, 0.31], [x, 0.956, 0.123], ivory, 0.004);
    if (i !== 27 && i % 7 !== 2 && i % 7 !== 6)
      box(keys, [0.029, 0.035, 0.177], [x + 0.0275, 0.971, 0.047], rubber, 0.003);
  }
  box(keys, [0.28, 0.012, 0.095], [-0.53, 0.956, -0.225], glow("#829e9c"), 0.005);
  for (const [x, z] of [[-0.54, -0.19], [0.54, 0.19]]) {
    rod(keys, [x, 0.034, z], [-x, 0.819, z], 0.036, trim);
    rod(keys, [x, 0.034, z - 0.18], [x, 0.034, z + 0.18], 0.035, rubber);
  }
}

export function roadCase(parent: THREE.Group, at: Point, size: Point) {
  const [w, h, d] = size;
  const shell = section(parent, "Road case", at);
  box(shell, [w, h, d], [0, h / 2, 0], cabinetPaint, 0.02);
  for (const y of [0.045, h - 0.045]) {
    box(shell, [w + 0.025, 0.029, d + 0.025], [0, y, 0], trim, 0.009);
  }
  for (const x of [-w * 0.28, w * 0.28]) {
    box(shell, [0.12, 0.14, 0.021], [x, h * 0.62, d / 2 + 0.016], trim, 0.011);
    box(shell, [0.066, 0.048, 0.025], [x, h * 0.62, d / 2 + 0.024], rubber, 0.008);
  }
  return shell;
}
