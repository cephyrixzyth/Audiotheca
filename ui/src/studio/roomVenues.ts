import * as THREE from "three";
import { floorHeight, type FloorPoint, type FloorRect, type RoomFloor } from "./roomMotion";
import type { Point } from "./session";

export const VENUE_IDS = ["control-room", "live-stage", "outdoor", "club", "rehearsal"] as const;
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
    obstacles: [consoleFootprint], background: "#32413c", fog: 0.041,
  },
  "live-stage": {
    id: "live-stage", label: "Live-band stage", spawn: { x: 0, z: 1.2 },
    bounds: { minX: -6.55, maxX: 6.55, minZ: -10.1, maxZ: 6.2 },
    stage: { front: -4.7, ramp: 1.45, height: 0.28 },
    obstacles: [consoleFootprint, footprint(0, -7.15, 2.85, 1.9),
      footprint(-4.65, -6.4, 1.45, 0.9), footprint(4.65, -6.4, 1.45, 0.9)],
    background: "#2b2930", fog: 0.042,
  },
  outdoor: {
    id: "outdoor", label: "Outdoor festival", spawn: { x: 0, z: 1.6 },
    bounds: { minX: -10.2, maxX: 10.2, minZ: -14, maxZ: 10.5 },
    stage: { front: -6.2, ramp: 1.85, height: 0.38 },
    obstacles: [consoleFootprint, footprint(-5.8, -7.3, 1.9, 1.1),
      footprint(5.8, -7.3, 1.9, 1.1), footprint(0, -10.2, 4.4, 1.6)],
    background: "#101b30", fog: 0.026,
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
      footprint(2.65, -3.88, 1.7, 0.75), footprint(2.65, -2.35, 0.18, 1.25)],
    background: "#303b3d", fog: 0.056,
  },
};

const charcoal = "#202628";
const metal = "#5a676a";
const vinyl = "#171b20";

function box(parent: THREE.Object3D, size: Point, at: Point, color: THREE.ColorRepresentation, luminous = false) {
  const material = luminous
    ? new THREE.MeshBasicMaterial({ color })
    : new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.14 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...at);
  parent.add(mesh);
  return mesh;
}

function cylinder(parent: THREE.Object3D, radius: number, height: number, at: Point, color: string, front = false) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 20),
    new THREE.MeshStandardMaterial({ color, roughness: 0.61, metalness: 0.27 }));
  mesh.position.set(...at);
  if (front) mesh.rotation.x = Math.PI / 2;
  parent.add(mesh);
}

function section(parent: THREE.Object3D, name: string, at: Point) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(...at);
  parent.add(group);
  return group;
}

function platform(root: THREE.Group, profile: VenueProfile, base: THREE.Color) {
  const { minX, maxX, minZ, maxZ } = profile.bounds;
  const width = maxX - minX + 0.8;
  const middle = (maxX + minX) / 2;
  box(root, [width, 0.18, maxZ - minZ + 0.85], [middle, -0.091, (minZ + maxZ) / 2], base);
  if (!profile.stage) return;

  const { front, ramp, height } = profile.stage;
  const depth = front - minZ + 0.42;
  const deck = section(root, "Stage and access ramp", [middle, 0, 0]);
  box(deck, [width, 0.11, depth], [0, height - 0.056, front - depth / 2], "#343033");
  const slope = box(deck, [width, 0.08, Math.hypot(ramp, height)],
    [0, height / 2 - 0.041, front + ramp / 2], "#403b3b");
  slope.rotation.x = Math.atan2(height, ramp);
  for (const x of [-width / 2 + 0.24, width / 2 - 0.24]) {
    const marker = box(deck, [0.07, 0.007, ramp], [x, height / 2 + 0.006, front + ramp / 2], "#bfa077");
    marker.rotation.x = slope.rotation.x;
  }
}

function walls(root: THREE.Group, profile: VenueProfile, color: THREE.Color, height: number) {
  const { minX, maxX, minZ, maxZ } = profile.bounds;
  box(root, [maxX - minX + 0.36, height, 0.18], [0, height / 2, minZ - 0.11], color);
  for (const x of [minX - 0.13, maxX + 0.13]) {
    box(root, [0.18, height, maxZ - minZ], [x, height / 2, (minZ + maxZ) / 2], color);
  }
}

function cabinet(parent: THREE.Object3D, at: Point, size: Point, drivers = 2) {
  const [width, height, depth] = size;
  const housing = section(parent, "Speaker cabinet", at);
  box(housing, size, [0, height / 2, 0], charcoal);
  box(housing, [width * 0.88, height * 0.9, 0.026], [0, height / 2, depth / 2], "#141719");
  const radius = Math.min(width * 0.31, height / (2.6 * drivers));
  for (let i = 0; i < drivers; i++) {
    const y = (i + 0.5) / drivers * height;
    cylinder(housing, radius, 0.023, [0, y, depth / 2 + 0.019], "#3a4447", true);
    cylinder(housing, radius * 0.36, 0.024, [0, y, depth / 2 + 0.031], "#151b1e", true);
  }
  box(housing, [0.038, 0.018, 0.012], [width * 0.34, height * 0.08, depth / 2 + 0.021], "#78c4aa", true);
  return housing;
}

function drumKit(parent: THREE.Object3D, name: string, at: Point, shell: string) {
  const kit = section(parent, name, at);
  box(kit, [2.63, 0.018, 1.56], [0, 0.011, 0], "#514041");
  cylinder(kit, 0.37, 0.52, [0, 0.38, 0.1], shell, true);
  cylinder(kit, 0.34, 0.026, [0, 0.38, 0.365], "#cec9b8", true);
  cylinder(kit, 0.069, 0.029, [0.17, 0.3, 0.378], vinyl, true);
  for (const [x, y, z, radius] of [[-0.31, 0.83, -0.02, 0.2], [0.2, 0.89, -0.04, 0.19],
    [0.67, 0.58, -0.04, 0.25], [-0.64, 0.66, 0.25, 0.2]]) {
    cylinder(kit, radius, 0.22, [x, y, z], shell);
    cylinder(kit, radius * 1.035, 0.024, [x, y + 0.119, z], "#d3c9b1");
    cylinder(kit, 0.023, y, [x, y / 2, z], metal);
  }
  for (const [x, y, z] of [[-0.95, 1.03, 0.05], [0.85, 1.16, 0.1], [0.51, 1.22, -0.47]]) {
    cylinder(kit, 0.025, y, [x, y / 2, z], metal);
    cylinder(kit, 0.265, 0.016, [x, y, z], "#b38c50");
    cylinder(kit, 0.055, 0.029, [x, y + 0.015, z], "#c7a36b");
    box(kit, [0.43, 0.034, 0.065], [x, 0.045, z], metal);
    box(kit, [0.065, 0.034, 0.4], [x, 0.045, z], metal);
  }
}

function truss(parent: THREE.Object3D, width: number, y: number, z: number, accent: THREE.ColorRepresentation) {
  for (const vertical of [-0.19, 0.19])
    box(parent, [width, 0.075, 0.16], [0, y + vertical, z], metal);
  const cells = Math.round(width / 0.64);
  for (let i = 0; i < cells; i++) {
    const x = width * ((i + 0.5) / cells - 0.5);
    const strut = box(parent, [0.048, 0.73, 0.075], [x, y, z], metal);
    strut.rotation.z = i % 2 ? 0.98 : -0.98;
    if (i % 3 === 1) {
      box(parent, [0.23, 0.22, 0.28], [x, y - 0.35, z], vinyl);
      box(parent, [0.16, 0.135, 0.01], [x, y - 0.36, z + 0.147], accent, true);
    }
  }
}

function liveStage(root: THREE.Group, profile: VenueProfile, panel: THREE.Color, accent: THREE.ColorRepresentation) {
  platform(root, profile, panel.clone().lerp(new THREE.Color("#544a4b"), 0.56));
  walls(root, profile, new THREE.Color("#383539"), 4.85);
  for (let i = -15; i <= 15; i++)
    box(root, [0.415, 3.45, 0.115], [i * 0.426, 2.14, -9.94 + (i % 2) * 0.045], i % 2 ? "#4c2c39" : "#3b2932");
  const deck = floorHeight(profile, -7.15);
  drumKit(root, "Live drum kit", [0, deck, -7.15], "#793d42");
  for (const x of [-4.65, 4.65]) {
    cabinet(root, [x, deck, -6.4], [1.04, 0.74, 0.62]);
    box(root, [0.82, 0.23, 0.41], [x, deck + 0.86, -6.45], "#4e4139");
    box(root, [0.7, 0.04, 0.012], [x, deck + 0.895, -6.237], "#baa678");
  }
  truss(root, 12.7, 4.15, -4.6, accent);
}

function festival(root: THREE.Group, profile: VenueProfile, accent: THREE.ColorRepresentation) {
  platform(root, profile, new THREE.Color("#3b4640"));
  const roof = section(root, "Festival canopy", [0, 0, -8.05]);
  box(roof, [13.6, 0.15, 5.2], [0, 5.65, 0], "#26343f");
  for (const x of [-6.62, 6.62])
    for (const z of [-2.46, 2.46])
      box(roof, [0.19, 5.51, 0.19], [x, 2.755, z], metal);
  truss(roof, 13.31, 4.89, 2.54, accent);
  const pa = section(root, "Festival PA", [0, floorHeight(profile, -7.3), 0]);
  for (const x of [-5.8, 5.8]) {
    cabinet(pa, [x, 0, -7.3], [1.22, 0.66, 0.86], 1);
    cabinet(pa, [x, 0.67, -7.3], [1.22, 0.62, 0.86], 1);
    for (let row = 0; row < 4; row++) {
      const array = cabinet(pa, [x, 1.34 + row * 0.36, -7.39 - row * 0.045], [0.64, 0.35, 0.47], 1);
      array.rotation.x = (3 - row) * 0.062;
    }
  }
  box(root, [4.4, 0.72, 1.6], [0, floorHeight(profile, -10.2) + 0.35, -10.2], charcoal);
  for (const x of [-9.98, 9.98]) {
    for (let i = 0; i < 10; i++) {
      const z = 9.9 - i * 1.13;
      box(root, [0.11, 1.05, 0.07], [x, 0.525, z], metal);
      box(root, [0.065, 0.09, 1.05], [x, 0.93, z - 0.54], "#7a8180");
    }
    for (let i = 0; i < 7; i++) {
      const edge = x + Math.sign(x) * (0.8 + i % 2 * 0.7);
      const z = 10.5 - i * 3.74;
      const tree = section(root, "Perimeter tree", [edge, 0, z]);
      cylinder(tree, 0.18, 2, [0, 1, 0], "#514942");
      for (let layer = 0; layer < 3; layer++) {
        const canopy = new THREE.Mesh(new THREE.DodecahedronGeometry(1.22 - layer * 0.14),
          new THREE.MeshStandardMaterial({ color: layer % 2 ? "#244841" : "#203c38" }));
        canopy.position.set(layer % 2 ? 0.36 : -0.28, 2.05 + layer * 0.67, layer * -0.25);
        tree.add(canopy);
      }
    }
  }
}

function club(root: THREE.Group, profile: VenueProfile, accent: THREE.ColorRepresentation) {
  platform(root, profile, new THREE.Color("#292833"));
  walls(root, profile, new THREE.Color("#322b39"), 4.4);
  const booth = section(root, "DJ booth", [0, 0, -5.45]);
  box(booth, [3.6, 1.09, 1.25], [0, 0.545, 0], "#27232c");
  box(booth, [3.37, 0.065, 0.032], [0, 0.18, 0.64], accent, true);
  box(booth, [3.68, 0.09, 1.28], [0, 1.11, 0], "#4c4752");
  for (const x of [-1.04, 1.04]) {
    box(booth, [0.84, 0.104, 0.72], [x, 1.18, 0], vinyl);
    cylinder(booth, 0.263, 0.055, [x, 1.255, 0.03], "#7f858d");
    cylinder(booth, 0.224, 0.016, [x, 1.288, 0.03], "#343941");
    box(booth, [0.38, 0.014, 0.096], [x, 1.242, -0.253], accent, true);
  }
  box(booth, [0.53, 0.112, 0.71], [0, 1.185, 0], vinyl);
  for (let col = 0; col < 5; col++) {
    const x = (col - 2) * 0.087;
    for (let row = 0; row < 3; row++)
      cylinder(booth, 0.026, 0.032, [x, 1.257, row * 0.08 - 0.23], "#9da4aa");
    box(booth, [0.023, 0.014, 0.21], [x, 1.246, 0.105], "#595460");
    box(booth, [0.054, 0.025, 0.038], [x, 1.261, 0.04 + col * 0.041], "#a7a5ae");
  }
  for (const x of [-4.3, 4.3]) {
    cabinet(root, [x, 0, -4.9], [1.15, 0.74, 0.9], 1);
    cabinet(root, [x, 0.76, -4.9], [0.94, 1.5, 0.78]);
  }
  for (const x of [-5.6, 5.6]) {
    box(root, [1.1, 0.44, 3.2], [x, 0.22, -0.25], "#4b3646");
    box(root, [0.27, 0.91, 3.2], [x * 1.065, 0.455, -0.25], "#583f51");
  }
  for (let i = -4; i <= 4; i++) {
    box(root, [0.009, 0.005, 5.8], [i * 0.78, 0.006, 1.82], i % 2 ? "#463c5a" : "#39495a");
    box(root, [0.055, 0.059, 8.3], [i * 1.28, 3.65, -1.1], i % 2 ? accent : "#977cb1", true);
  }
}

function rehearsal(root: THREE.Group, profile: VenueProfile, accent: THREE.ColorRepresentation) {
  platform(root, profile, new THREE.Color("#504e47"));
  walls(root, profile, new THREE.Color("#42443e"), 3.65);
  for (let i = -5; i <= 5; i++) {
    box(root, [0.66, 1.79, 0.19], [i * 0.747, 1.83, -5.79], i % 2 ? "#525d53" : "#3e4944");
    box(root, [0.59, 0.026, 0.021], [i * 0.747, 2.73, -5.683], "#8e8e75");
  }
  drumKit(root, "Practice drum kit", [-2.1, 0, -3.75], "#474f61");
  const gobo = section(root, "Acoustic gobo", [2.65, 0, -2.35]);
  box(gobo, [0.17, 1.74, 1.25], [0, 0.96, 0], "#57524a");
  for (const z of [-0.47, 0.47])
    box(gobo, [0.49, 0.06, 0.081], [0, 0.035, z], metal);
  const keys = section(root, "Keyboard stand", [2.65, 0, -3.88]);
  box(keys, [1.7, 0.14, 0.71], [0, 0.86, 0], vinyl);
  for (let i = 0; i < 24; i++)
    box(keys, [0.046, 0.026, 0.27], [(i - 11.5) * 0.051, 0.941, 0.13], "#d5d1c2");
  for (const side of [-1, 1]) {
    const leg = box(keys, [0.07, 0.97, 0.066], [0, 0.427, side * 0.2], metal);
    leg.rotation.z = side * 0.49;
  }
  box(root, [2.6, 0.1, 0.19], [0, 3.28, -2.7], accent, true);
}

export function buildVenue(profile: VenueProfile, accent: THREE.ColorRepresentation, panel: THREE.ColorRepresentation) {
  const root = new THREE.Group();
  root.name = profile.label;
  if (profile.id === "live-stage") liveStage(root, profile, new THREE.Color(panel), accent);
  if (profile.id === "outdoor") festival(root, profile, accent);
  if (profile.id === "club") club(root, profile, accent);
  if (profile.id === "rehearsal") rehearsal(root, profile, accent);
  // The control room continues to use the theme-specific architecture in StudioRoom.
  if (profile.id !== "control-room") {
    for (const x of [-0.68, 0.68])
      box(root, [0.087, 0.81, 0.075], [x, 0.38, -1.055], metal);
    box(root, [1.58, 0.083, 0.15], [0, 0.75, -1.043], charcoal);
  }
  return root;
}
