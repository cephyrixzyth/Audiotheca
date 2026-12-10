import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Point } from "./session";

type Finish = THREE.Material | THREE.ColorRepresentation;

export const paint = (color: THREE.ColorRepresentation, roughness = 0.73, metalness = 0) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

export const glow = (color: THREE.ColorRepresentation) => new THREE.MeshBasicMaterial({ color, toneMapped: false });

const materialOf = (finish: Finish) => finish instanceof THREE.Material ? finish : paint(finish);

export function place(parent: THREE.Object3D, geometry: THREE.BufferGeometry, at: Point, finish: Finish) {
  const mesh = new THREE.Mesh(geometry, materialOf(finish));
  mesh.position.set(...at);
  parent.add(mesh);
  return mesh;
}

export function box(parent: THREE.Object3D, size: Point, at: Point, finish: Finish, bevel = 0) {
  const geometry = bevel ? new RoundedBoxGeometry(...size, 2, bevel) : new THREE.BoxGeometry(...size);
  return place(parent, geometry, at, finish);
}

export function tiledBox(parent: THREE.Object3D, size: Point, at: Point, finish: THREE.Material, metersPerTile: number) {
  const mesh = box(parent, size, at, finish);
  const uv = mesh.geometry.getAttribute("uv");
  const [x, y, z] = size;
  const dimensions = [[z, y], [z, y], [x, z], [x, z], [x, y], [x, y]];
  for (const [face, [width, height]] of dimensions.entries()) {
    for (let vertex = face * 4; vertex < (face + 1) * 4; vertex++) {
      uv.setXY(vertex, uv.getX(vertex) * width / metersPerTile, uv.getY(vertex) * height / metersPerTile);
    }
  }
  return mesh;
}

export function section(parent: THREE.Object3D, name: string, at: Point) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(...at);
  parent.add(group);
  return group;
}

export function cylinder(parent: THREE.Object3D, radius: number, length: number, at: Point, finish: Finish, front = false) {
  const mesh = place(parent, new THREE.CylinderGeometry(radius, radius, length, 24), at, finish);
  if (front) mesh.rotation.x = Math.PI / 2;
  return mesh;
}

export function rod(parent: THREE.Object3D, from: Point, to: Point, radius: number, finish: Finish) {
  const start = new THREE.Vector3(...from), end = new THREE.Vector3(...to);
  const direction = end.clone().sub(start);
  const mesh = place(parent, new THREE.CylinderGeometry(radius, radius, direction.length(), 8),
    start.lerp(end, 0.5).toArray(), finish);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  return mesh;
}

export function circularProfile(parent: THREE.Object3D, profile: [number, number][], at: Point, finish: Finish, front = false) {
  const nodes = profile.map(([radius, depth]) => new THREE.Vector2(radius, depth));
  const mesh = place(parent, new THREE.LatheGeometry(nodes, 32), at, finish);
  if (front) mesh.rotation.x = Math.PI / 2;
  return mesh;
}

const shadowResolution = 32;
const shadowPixels = new Uint8Array(shadowResolution * shadowResolution * 4);
for (let y = 0; y < shadowResolution; y++) {
  for (let x = 0; x < shadowResolution; x++) {
    const radius = Math.hypot((x + 0.5) * 2 / shadowResolution - 1, (y + 0.5) * 2 / shadowResolution - 1);
    shadowPixels[(y * shadowResolution + x) * 4 + 3] = Math.round(255 * Math.max(0, 1 - radius * radius) ** 2);
  }
}
const shadowTexture = new THREE.DataTexture(shadowPixels, shadowResolution, shadowResolution);
shadowTexture.magFilter = THREE.LinearFilter;
shadowTexture.minFilter = THREE.LinearFilter;
shadowTexture.needsUpdate = true;

export function contactShadow(parent: THREE.Object3D, at: Point, width: number, depth: number, opacity = 0.68) {
  const finish = new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, opacity, depthWrite: false });
  const shadow = place(parent, new THREE.PlaneGeometry(width, depth), at, finish);
  shadow.rotation.x = -Math.PI / 2;
  return shadow;
}
