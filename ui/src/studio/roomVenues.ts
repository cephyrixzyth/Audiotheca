import * as THREE from "three";
import { floorHeight, type FloorPoint, type FloorRect, type RoomFloor } from "./roomMotion";
import type { Point } from "./session";
import { amplifier, cabinet, drumKit, keyboard, roadCase } from "./venueEquipment";
import { box, circularProfile, contactShadow, cylinder, glow, paint, place, rod, section, tiledBox } from "./venueGeometry";
import { spotlight, stripLight, truss } from "./venueLighting";
import { festivalSky, venueMaterials, type VenueMaterials } from "./venueMaterials";

export const VENUE_IDS = ["control-room", "live-stage", "outdoor", "club", "rehearsal", "theater"] as const;
export type VenueId = typeof VENUE_IDS[number];

export type VenueProfile = RoomFloor & {
  id: VenueId;
  label: string;
  spawn: FloorPoint;
  background: string;
  fog: number;
};

const footprint = (x: number, z: number, width: number, depth: number): FloorRect => ({
  minX: x - width / 2, maxX: x + width / 2,
  minZ: z - depth / 2, maxZ: z + depth / 2,
});

const consoleFootprint = footprint(0, -1, 3.95, 0.86);

export const STUDIO_VENUES: Record<VenueId, VenueProfile> = {
  "control-room": {
    id: "control-room", label: "Control room", spawn: { x: 0, z: 0 },
    bounds: { minX: -5.65, maxX: 5.65, minZ: -4.45, maxZ: 3.8 },
    obstacles: [consoleFootprint, footprint(-0.95, -3.04, 2.36, 0.78),
      footprint(1.62, -2.7, 1.21, 0.57), footprint(0.28, -4.25, 1.71, 0.58)], background: "#32413c", fog: 0.041,
  },
  "live-stage": {
    id: "live-stage", label: "Live-band stage", spawn: { x: 0, z: 1.2 },
    bounds: { minX: -6.55, maxX: 6.55, minZ: -10.1, maxZ: 6.2 },
    stage: { front: -4.7, ramp: 1.45, height: 0.28 },
    obstacles: [consoleFootprint, footprint(0, -7.15, 2.85, 1.9),
      footprint(-4.65, -6.4, 1.45, 0.9), footprint(4.65, -6.4, 1.45, 0.9),
      ...[-6.24, 6.24].map((x) => footprint(x, -5.2, 0.32, 0.34))],
    background: "#2b2930", fog: 0.042,
  },
  outdoor: {
    id: "outdoor", label: "Outdoor festival", spawn: { x: 0, z: 1.6 },
    bounds: { minX: -10.2, maxX: 10.2, minZ: -14, maxZ: 10.5 },
    stage: { front: -6.2, ramp: 1.85, height: 0.38 },
    obstacles: [consoleFootprint, footprint(-5.8, -7.3, 1.9, 1.1),
      footprint(5.8, -7.3, 1.9, 1.1), footprint(0, -10.2, 4.4, 1.6),
      ...[-6.62, 6.62].flatMap((x) => [-5.59, -10.51].map((z) => footprint(x, z, 0.38, 0.38))),
      ...[-9.98, 9.98].map((x) => footprint(x, 4.7, 0.16, 10.2))],
    background: "#17243a", fog: 0.019,
  },
  club: {
    id: "club", label: "Club", spawn: { x: 0, z: 1.4 },
    bounds: { minX: -6.4, maxX: 6.4, minZ: -7.6, maxZ: 6.3 },
    obstacles: [consoleFootprint, footprint(0, -5.45, 3.6, 1.25),
      footprint(-4.3, -4.9, 1.15, 0.94), footprint(4.3, -4.9, 1.15, 0.94),
      footprint(-5.6, -0.25, 1.1, 3.2), footprint(5.6, -0.25, 1.1, 3.2)],
    background: "#241a30", fog: 0.051,
  },
  rehearsal: {
    id: "rehearsal", label: "Rehearsal room", spawn: { x: 0, z: 0 },
    bounds: { minX: -4.45, maxX: 4.45, minZ: -5.9, maxZ: 3.25 },
    obstacles: [consoleFootprint, footprint(-2.1, -3.75, 2.6, 1.75),
      footprint(2.65, -3.88, 1.7, 0.75), footprint(2.65, -2.35, 0.49, 1.25),
      footprint(3.61, -4.83, 0.94, 0.59)],
    background: "#283032", fog: 0.031,
  },
  theater: {
    id: "theater", label: "Broadcast theater", spawn: { x: 0, z: 1.32 },
    bounds: { minX: -7.7, maxX: 7.7, minZ: -11.3, maxZ: 7.6 },
    stage: { front: -5.65, ramp: 1.48, height: 0.37 },
    obstacles: [consoleFootprint, footprint(0, -8.43, 2.31, 1.1),
      ...[-1, 1].flatMap((side) => [footprint(side * 5.4, -6.7, 1.14, 0.91),
        footprint(side * 4.98, 2.15, 3.56, 3.7), footprint(side * 4.98, -6.24, 0.24, 0.34),
        footprint(side * 2.52, -2.45, 0.98, 0.85)])],
    background: "#242230", fog: 0.030,
  },
};

const charcoal = paint("#202229", 0.8);
const steel = paint("#747b80", 0.42, 0.52);
const anodized = paint("#3d4146", 0.49, 0.38);

function platform(root: THREE.Group, profile: VenueProfile, flooring: THREE.Material, decking: THREE.Material, outside = false) {
  const { minX, maxX, minZ, maxZ } = profile.bounds;
  const width = maxX - minX + 0.54;
  const middle = (minX + maxX) / 2;
  if (outside) {
    const geometry = new THREE.CircleGeometry(43, 64);
    const uv = geometry.getAttribute("uv");
    for (let vertex = 0; vertex < uv.count; vertex++) uv.setXY(vertex, uv.getX(vertex) * 61, uv.getY(vertex) * 61);
    place(root, geometry, [0, -0.002, 0], flooring).rotation.x = -Math.PI / 2;
  } else tiledBox(root, [width, 0.18, maxZ - minZ + 0.54], [middle, -0.091, (minZ + maxZ) / 2], flooring, 1.4);
  if (!profile.stage) return;

  const { front, ramp, height } = profile.stage;
  const depth = front - minZ + 0.27;
  const deck = section(root, "Stage and access ramp", [middle, 0, 0]);
  tiledBox(deck, [width, height, depth], [0, height / 2 - 0.003, front - depth / 2], decking, 1.26);
  const slope = tiledBox(deck, [width, 0.08, Math.hypot(ramp, height)],
    [0, height / 2 - 0.041, front + ramp / 2], decking, 1.26);
  slope.rotation.x = Math.atan2(height, ramp);
  for (const x of [-width / 2 + 0.27, width / 2 - 0.27]) {
    const marker = box(deck, [0.055, 0.009, ramp], [x, height / 2 + 0.005, front + ramp / 2], "#ae8d58");
    marker.rotation.x = slope.rotation.x;
  }
}

function enclosure(root: THREE.Group, profile: VenueProfile, height: number, walls: THREE.Material, roof: THREE.Material) {
  const { minX, maxX, minZ, maxZ } = profile.bounds;
  const width = maxX - minX, depth = maxZ - minZ, middle = (maxZ + minZ) / 2;
  for (const z of [minZ - 0.12, maxZ + 0.16]) {
    tiledBox(root, [width + 0.4, height, 0.18], [0, height / 2, z], walls, 1.65);
    box(root, [width, 0.115, 0.102], [0, 0.087, z + (z < 0 ? 0.12 : -0.12)], charcoal);
  }
  for (const x of [minX - 0.14, maxX + 0.14]) {
    tiledBox(root, [0.18, height, depth], [x, height / 2, middle], walls, 1.65);
    box(root, [0.109, 0.115, depth], [x - Math.sign(x) * 0.11, 0.086, middle], charcoal);
  }
  tiledBox(root, [width + 0.5, 0.19, depth + 0.4], [0, height + 0.071, middle], roof, 1.8);
}

function curtain(root: THREE.Group, at: Point, width: number, height: number, color: string) {
  const geometry = new THREE.PlaneGeometry(width, height, Math.ceil(width * 18), 10);
  const positions = geometry.getAttribute("position");
  for (let vertex = 0; vertex < positions.count; vertex++) {
    const x = positions.getX(vertex), y = positions.getY(vertex);
    const fold = x * 17 + 0.22 * Math.sin(y * 2.6 + x * 0.61);
    positions.setZ(vertex, 0.09 * Math.cos(fold) + 0.036 * Math.cos(fold * 2));
  }
  geometry.computeVertexNormals();
  const velvet = new THREE.MeshPhysicalMaterial({ color, roughness: 0.93, sheen: 0.8, sheenColor: new THREE.Color("#a66375") });
  place(root, geometry, at, velvet);
}

function liveStage(root: THREE.Group, profile: VenueProfile, material: VenueMaterials, panel: THREE.ColorRepresentation) {
  const deck = floorHeight(profile, -7.15);
  const wall = material("concrete", new THREE.Color(panel).lerp(new THREE.Color("#b9aaad"), 0.67));
  const grille = material("cloth");
  platform(root, profile, material("concrete", "#c4b4ac"), material("oak"));
  enclosure(root, profile, 5.18, wall, charcoal);
  curtain(root, [0, 2.38, -9.79], 12.72, 4.17, "#5b293b");
  box(root, [12.35, 0.15, 0.18], [0, 4.55, -9.78], anodized);
  drumKit(root, "Live drum kit", [0, deck, -7.15], "#903c45", material("cloth", "#936e70"));
  for (const x of [-4.65, 4.65]) {
    amplifier(root, [x, deck, -6.4], grille);
    box(root, [0.32, 4.54, 0.34], [x * 1.342, 2.3, -5.2], charcoal);
    stripLight(root, [x * 1.26, 3.95, -7.5], 0.75, "#dec8ae");
  }
  truss(root, 12.7, 4.51, -4.91);
  spotlight(root, [-3.58, 4.18, -4.87], [-1.1, 0.4, -7.6], "#ffc697", 760, 0.52, true);
  spotlight(root, [3.58, 4.18, -4.87], [2.2, 0.43, -7.4], "#a1c4fa", 670, 0.48, true);
  spotlight(root, [0, 4.76, -8.55], [0, 0.8, -6.9], "#f0aaa3", 365, 0.6);
  stripLight(root, [0, 4.94, -0.8], 2.5, "#b3a79d");
}

function festival(root: THREE.Group, profile: VenueProfile, material: VenueMaterials, invalidate?: () => void) {
  root.add(festivalSky(invalidate));
  const deck = floorHeight(profile, -7.3);
  platform(root, profile, material("meadow", "#a9b2a4"), material("concrete", "#a7b1b4"), true);
  const canopy = section(root, "Festival canopy", [0, 0, -8.05]);
  const canopyFinish = material("cloth", "#788ba4");
  for (const side of [-1, 1]) {
    const roof = tiledBox(canopy, [7.05, 0.077, 5.38], [side * 3.41, 5.85, 0], canopyFinish, 1.17);
    roof.rotation.z = side * -0.093;
    for (const z of [-2.46, 2.46]) {
      const x = side * 6.62;
      rod(canopy, [x, 0.32, z], [x, 5.6, z], 0.119, steel);
      box(canopy, [0.38, 0.107, 0.38], [x, 0.43, z], anodized);
      rod(canopy, [x, 4.02, z], [x - side * 0.59, 5.37, z], 0.031, steel);
    }
  }
  truss(canopy, 13.2, 5.23, 2.53);
  truss(canopy, 13.2, 4.98, -2.34);
  curtain(root, [0, 2.82, -10.45], 12.73, 4.66, "#303546");

  const pa = section(root, "Festival PA", [0, deck, 0]);
  const cloth = material("cloth");
  for (const x of [-5.8, 5.8]) {
    contactShadow(pa, [x, 0.002, -7.3], 2.15, 1.58);
    cabinet(pa, [x, 0, -7.3], [1.28, 0.66, 0.85], cloth, "sub");
    cabinet(pa, [x, 0.67, -7.3], [1.14, 0.64, 0.79], cloth, "sub");
    for (let row = 0; row < 5; row++) {
      const flown = cabinet(pa, [x, 1.47 + row * 0.38, -7.42 - row * 0.054], [0.83, 0.377, 0.55], cloth, "array");
      flown.rotation.x = (4 - row) * 0.066;
    }
    for (const gap of [-0.26, 0.26]) rod(root, [x + gap, deck + 3.36, -7.63], [x + gap, 5.23, -7.63], 0.015, anodized);
    spotlight(root, [x * 0.67, 4.93, -5.69], [x * 0.2, deck + 0.26, -8.65],
      x < 0 ? "#a4cafa" : "#ffbb7d", 950, 0.48, true);
    spotlight(root, [x * 0.57, 4.67, -10.04], [x * 0.35, deck + 0.9, -7.2],
      x < 0 ? "#84a3e8" : "#ed9e97", 430, 0.56);
  }
  for (const x of [-1.46, 0, 1.46]) roadCase(root, [x, deck, -10.05], [1.15, 0.63, 0.89]);
  for (const x of [-9.98, 9.98]) {
    for (let i = 0; i < 10; i++) {
      const z = 9.85 - i * 1.11;
      rod(root, [x, 0.043, z], [x, 1.02, z], 0.045, steel);
      if (i === 9) continue;
      for (const height of [0.43, 0.93]) rod(root, [x, height, z], [x, height, z - 1.11], 0.027, steel);
    }
  }
}

function djDeck(booth: THREE.Group, x: number, accent: THREE.ColorRepresentation) {
  box(booth, [0.88, 0.105, 0.723], [x, 1.19, 0], charcoal, 0.022);
  cylinder(booth, 0.267, 0.051, [x, 1.26, 0.035], steel);
  cylinder(booth, 0.235, 0.016, [x, 1.291, 0.035], paint("#292a2f", 0.28, 0.1));
  circularProfile(booth, [[0.217, 0], [0.225, 0], [0.225, 0.006], [0.219, 0.006]], [x, 1.299, 0.035], anodized);
  cylinder(booth, 0.051, 0.004, [x, 1.302, 0.035], "#b48b75");
  cylinder(booth, 0.011, 0.022, [x, 1.313, 0.035], steel);
  cylinder(booth, 0.039, 0.039, [x + 0.349, 1.267, -0.245], steel);
  rod(booth, [x + 0.349, 1.293, -0.246], [x + 0.303, 1.291, 0.083], 0.013, steel);
  box(booth, [0.078, 0.012, 0.069], [x - 0.326, 1.244, 0.273], glow(accent), 0.005);
}

function club(root: THREE.Group, profile: VenueProfile, material: VenueMaterials, accent: THREE.ColorRepresentation) {
  const leather = paint("#4c303d", 0.38);
  platform(root, profile, material("concrete", "#9990a5", 0.72), charcoal);
  enclosure(root, profile, 4.47, material("concrete", "#797387"), charcoal);
  tiledBox(root, [7.08, 0.018, 5.9], [0, 0.008, 1.06], material("oak", "#aaa4ba", 0.45), 1.25);
  const booth = section(root, "DJ booth", [0, 0, -5.45]);
  contactShadow(booth, [0, 0.002, 0.08], 4.35, 1.68);
  box(booth, [3.6, 1.09, 1.25], [0, 0.545, 0], charcoal, 0.03);
  tiledBox(booth, [3.52, 0.9, 0.04], [0, 0.57, 0.631], material("oak", "#a49bac", 0.38), 0.8);
  box(booth, [3.34, 0.025, 0.031], [0, 0.18, 0.662], glow(accent), 0.006);
  box(booth, [3.63, 0.091, 1.27], [0, 1.105, 0], anodized, 0.023);
  for (const x of [-1.03, 1.03]) djDeck(booth, x, accent);
  box(booth, [0.66, 0.11, 0.71], [0, 1.197, 0], charcoal, 0.02);
  for (let col = 0; col < 6; col++) {
    const x = (col - 2.5) * 0.09;
    for (let row = 0; row < 3; row++) {
      const z = row * 0.073 - 0.236;
      cylinder(booth, 0.024, 0.028, [x, 1.264, z], anodized);
      box(booth, [0.016, 0.007, 0.006], [x, 1.281, z - 0.01], "#cac2b8");
    }
    box(booth, [0.021, 0.017, 0.207], [x, 1.257, 0.122], "#52545a");
    box(booth, [0.049, 0.021, 0.041], [x, 1.273, 0.035 + col * 0.029], steel, 0.005);
  }

  const grille = material("cloth");
  for (const x of [-4.3, 4.3]) {
    contactShadow(root, [x, 0.002, -4.82], 1.58, 1.32);
    cabinet(root, [x, 0, -4.9], [1.13, 0.61, 0.87], grille, "sub");
    cabinet(root, [x, 0.62, -4.9], [0.94, 1.48, 0.78], grille);
  }
  for (const x of [-5.6, 5.6]) {
    contactShadow(root, [x, 0.003, -0.2], 1.48, 3.33);
    box(root, [1.06, 0.37, 3.2], [x, 0.2, -0.25], charcoal, 0.022);
    box(root, [0.3, 0.69, 3.2], [x + Math.sign(x) * 0.37, 0.59, -0.25], leather, 0.09);
    for (let cushion = 0; cushion < 4; cushion++)
      box(root, [0.97, 0.14, 0.747], [x, 0.414, -1.42 + cushion * 0.78], leather, 0.055);
    box(root, [0.034, 0.02, 3.04], [x - Math.sign(x) * 0.54, 0.13, -0.25], glow("#c88175"));
  }
  for (const z of [-4.15, -1.8, 0.55, 2.9]) {
    box(root, [11.3, 0.086, 0.26], [0, 4.02, z], charcoal);
    stripLight(root, [0, 3.95, z], 10.7, z < -2 ? "#b387e2" : accent);
  }
  spotlight(root, [-3.25, 3.79, -2.5], [-0.95, 0.96, -5.43], "#c2a0ff", 590, 0.62, true);
  spotlight(root, [3.25, 3.79, -2.5], [1.58, 0.4, -4.8], "#e8a497", 480, 0.54, true);
  spotlight(root, [0, 3.92, 1.55], [0.3, 0.03, 1.45], "#7eb5e9", 285, 0.64);
}

function rehearsal(root: THREE.Group, profile: VenueProfile, material: VenueMaterials) {
  const oak = material("oak", "#e5d9c1");
  const fabric = material("cloth", "#afb0a0");
  platform(root, profile, oak, oak);
  enclosure(root, profile, 3.59, material("concrete", "#9eac9c"), charcoal);
  for (let i = -5; i <= 5; i++) {
    const x = i * 0.76;
    box(root, [0.684, 1.84, 0.16], [x, 1.93, -5.78], anodized, 0.019);
    tiledBox(root, [0.644, 1.792, 0.018], [x, 1.93, -5.691], fabric, 0.44);
    box(root, [0.661, 0.034, 0.035], [x, 2.855, -5.678], "#9d8466");
  }
  for (const x of [-4.42, 4.42]) {
    for (const z of [-3.42, -1.72, -0.02]) {
      const panel = tiledBox(root, [1.44, 1.71, 0.18], [x, 1.94, z], fabric, 0.44);
      panel.rotation.y = Math.sign(x) * -Math.PI / 2;
    }
  }
  drumKit(root, "Practice drum kit", [-2.1, 0, -3.75], "#52677d", material("cloth", "#aaa19b"));
  const gobo = section(root, "Acoustic gobo", [2.65, 0, -2.35]);
  tiledBox(gobo, [0.174, 1.76, 1.25], [0, 0.968, 0], fabric, 0.42);
  for (const z of [-0.61, 0.61]) {
    box(gobo, [0.19, 1.81, 0.042], [0, 0.966, z], "#8c7961");
    box(gobo, [0.49, 0.062, 0.096], [0, 0.045, z * 0.75], anodized, 0.009);
  }
  keyboard(root, [2.65, 0, -3.88]);
  amplifier(root, [3.61, 0, -4.83], material("cloth"));
  for (const z of [-3.5, -0.96, 1.52]) {
    box(root, [8.76, 0.13, 0.195], [0, 3.48, z], charcoal);
    stripLight(root, [0, 3.38, z], 2.55, "#f0d6af");
  }
  spotlight(root, [-2.78, 3.27, -1.82], [-2, 0.16, -3.82], "#ffdbb3", 420, 0.68);
  spotlight(root, [2.55, 3.28, -1.48], [2.18, 0.57, -3.86], "#b6d6ef", 255, 0.59);
}

function broadcastCamera(root: THREE.Group, x: number) {
  const camera = section(root, "Broadcast camera on pedestal", [x, 0, -2.45]);
  camera.rotation.y = -Math.sign(x) * 2.84;
  rod(camera, [0, 0.06, 0], [0, 1.33, 0], 0.063, anodized);
  for (const [legX, legZ] of [[0.32, 0.23], [-0.32, 0.23], [0, -0.39]]) {
    rod(camera, [0, 0.35, 0], [legX, 0.052, legZ], 0.036, anodized);
    cylinder(camera, 0.068, 0.073, [legX, 0.05, legZ], charcoal);
  }
  box(camera, [0.36, 0.245, 0.48], [0, 1.47, 0], charcoal, 0.022);
  cylinder(camera, 0.105, 0.231, [0, 1.48, 0.294], anodized, true);
  cylinder(camera, 0.081, 0.012, [0, 1.48, 0.413], paint("#354e64", 0.16, 0.37), true);
  box(camera, [0.089, 0.035, 0.012], [0, 1.577, 0.243], glow("#e86b58"), 0.004);
}

function theater(root: THREE.Group, profile: VenueProfile, material: VenueMaterials) {
  const deck = floorHeight(profile, -8.43);
  const fabric = material("cloth", "#af818c");
  platform(root, profile, material("concrete", "#a19ba3"), material("oak", "#efd9b8"));
  enclosure(root, profile, 5.9, material("concrete", "#877c8c"), charcoal);
  const stage = section(root, "Broadcast stage", [0, deck, -8.43]);
  curtain(root, [0, 2.82, -11.08], 14.3, 4.85, "#46364f");
  box(root, [10.02, 0.216, 0.34], [0, 4.93, -6.24], anodized);
  for (const x of [-4.98, 4.98]) box(root, [0.24, 4.59, 0.34], [x, 2.64, -6.24], anodized);
  const backdrop = tiledBox(stage, [7.86, 2.91, 0.19], [0, 2.41, -1.8], material("concrete", "#6a879c"), 1.1);
  backdrop.name = "Broadcast soundstage backdrop";
  for (let i = -12; i <= 12; i++) {
    box(stage, [0.092, 2.83, 0.148], [i * 0.296, 2.42, -1.667], "#596872", 0.008);
  }
  box(stage, [7.74, 0.032, 0.063], [0, 0.98, -1.644], glow("#7b8fc9"), 0.008);
  contactShadow(stage, [0, 0.008, 0.08], 2.9, 1.42);
  box(stage, [2.27, 0.08, 0.9], [0, 1.0, 0], "#524133", 0.033);
  box(stage, [2.03, 0.796, 0.19], [0, 0.558, 0.24], charcoal, 0.041);
  for (const x of [-0.65, 0.65]) {
    rod(stage, [x, 1.05, -0.15], [x * 0.85, 1.273, 0.005], 0.014, anodized);
    cylinder(stage, 0.037, 0.116, [x * 0.85, 1.273, 0.015], charcoal, true);
  }
  truss(root, 12.91, 5.3, -5.77);
  const grille = material("cloth");
  const velvet = paint("#58404e", 0.8);
  for (const side of [-1, 1]) {
    const x = side * 5.4;
    contactShadow(root, [x, deck + 0.004, -6.72], 1.35, 1.28);
    cabinet(root, [x, deck, -6.7], [0.96, 1.64, 0.8], grille);
    broadcastCamera(root, side * 2.52);
    const audience = section(root, "Auditorium seating", [side * 4.98, 0, 2.15]);
    for (let row = 0; row < 4; row++) {
      const y = row * 0.15, z = (row - 1.5) * 0.88;
      box(audience, [3.48, 0.14 + y, 0.87], [0, (0.14 + y) / 2, z], charcoal);
      for (let seat = 0; seat < 5; seat++) {
        const chair = (seat - 2) * 0.66;
        box(audience, [0.57, 0.12, 0.47], [chair, y + 0.43, z], velvet, 0.054);
        box(audience, [0.57, 0.46, 0.105], [chair, y + 0.663, z + 0.23], velvet, 0.046);
      }
      const aisle = -Math.sign(x) * 1.75;
      box(audience, [0.024, 0.028, 0.43], [aisle, y + 0.12, z], glow("#c79370"), 0.005);
    }
    tiledBox(root, [0.17, 2.48, 2.35], [side * 7.56, 2.35, 2.44], fabric, 0.52);
    spotlight(root, [side * 3.67, 4.98, -5.58], [side * 0.83, deck + 0.84, -8.4],
      side < 0 ? "#ffcfaa" : "#b7d4ff", 720, 0.54, true);
  }
  spotlight(root, [0, 5.14, -9.73], [0, 1.38, -8.32], "#c9aded", 470, 0.59);
  stripLight(root, [0, 5.48, 1.82], 5.27, "#af9eab");
}

export function buildVenue(
  profile: VenueProfile, accent: THREE.ColorRepresentation, panel: THREE.ColorRepresentation, invalidate?: () => void,
) {
  const root = new THREE.Group();
  root.name = profile.label;
  // StudioRoom owns the theme-specific control room.
  if (profile.id === "control-room") return root;

  const material = venueMaterials(invalidate);
  switch (profile.id) {
    case "live-stage": liveStage(root, profile, material, panel); break;
    case "outdoor": festival(root, profile, material, invalidate); break;
    case "club": club(root, profile, material, accent); break;
    case "rehearsal": rehearsal(root, profile, material); break;
    case "theater": theater(root, profile, material); break;
  }
  contactShadow(root, [0, 0.004, -0.99], 2.32, 1.16, 0.49);
  for (const x of [-0.68, 0.68]) {
    box(root, [0.084, 0.81, 0.075], [x, 0.38, -1.055], anodized, 0.012);
    box(root, [0.206, 0.039, 0.17], [x, 0.024, -1.053], charcoal, 0.008);
  }
  box(root, [1.58, 0.083, 0.15], [0, 0.75, -1.043], charcoal, 0.014);
  return root;
}
