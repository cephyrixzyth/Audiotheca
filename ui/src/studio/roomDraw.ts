import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Surface } from "./roomFinish";
import { fitRoomLabel } from "./roomLabels";
import { paintSurface, SURFACE_SIZE } from "./roomTexture";
import type { Point } from "./session";

/** Small mesh and label builders shared by the room's panels, speakers and gear. */
export const matte = (color: THREE.ColorRepresentation) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.74, metalness: 0.12 });
/**
 * Paint for skinned gear. Room lighting lifts and warms a matte surface a long way from its
 * colour, which would turn a dark desk tan and wash out its lettering, so a skinned part is
 * mostly self-coloured and takes only its shading from the room.
 */
export const finished = (color: THREE.ColorRepresentation, texture?: THREE.Texture) => {
  // A textured part takes all its colour from the texture.
  const base = new THREE.Color(texture ? "#ffffff" : color);
  return new THREE.MeshStandardMaterial({
    color: base.clone().multiplyScalar(0.1), emissive: base, emissiveIntensity: 0.7, roughness: 1, metalness: 0,
    map: texture ?? null, emissiveMap: texture ?? null,
  });
};

/**
 * Canvas textures for skinned gear, one canvas per surface however many parts wear it. Each part
 * gets its own handle on the shared picture, so disposing a rebuilt part leaves the others alone.
 */
export function surfaceTextures() {
  const made = new Map<string, THREE.CanvasTexture>();
  return {
    get(surface: Surface): THREE.Texture {
      const key = JSON.stringify(surface);
      let master = made.get(key);
      if (!master) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = SURFACE_SIZE;
        paintSurface(canvas.getContext("2d")!, surface);
        master = new THREE.CanvasTexture(canvas);
        master.colorSpace = THREE.SRGBColorSpace;
        master.anisotropy = 4;
        made.set(key, master);
      }
      const copy = master.clone();
      copy.needsUpdate = true;
      return copy;
    },
    clear() {
      for (const master of made.values()) master.dispose();
      made.clear();
    },
  };
}
export const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function box(
  parent: THREE.Object3D,
  size: Point,
  at: Point,
  color: THREE.ColorRepresentation | THREE.Material,
  radius = 0,
) {
  const geometry = radius
    ? new RoundedBoxGeometry(...size, 2, radius)
    : new THREE.BoxGeometry(...size);
  const mesh = new THREE.Mesh(geometry, color instanceof THREE.Material ? color : matte(color));
  mesh.position.set(...at);
  parent.add(mesh);
  return mesh as unknown as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
}
export function face(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  radius: number,
  color: string,
  hole = 0,
) {
  const geometry = hole
    ? new THREE.RingGeometry(hole, radius, 40)
    : new THREE.CircleGeometry(radius, 40);
  const mesh = new THREE.Mesh(geometry, matte(color));
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}
export function lettering(
  parent: THREE.Object3D,
  w: number,
  h: number,
  at: Point,
  text: string,
  color = "#e3f2ea",
) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = Math.max(40, Math.round(canvas.width * h / w));
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  mesh.position.set(...at);
  parent.add(mesh);
  let previous = "";
  const write = (value: string) => {
    if (previous === value) return;
    previous = value;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const setFont = (font: number) => { ctx.font = `650 ${font}px system-ui`; };
    const fitted = fitRoomLabel(value, canvas.width * 0.94, Math.round(canvas.height * 0.72), (text, font) => {
      setFont(font);
      return ctx.measureText(text).width;
    });
    setFont(fitted.font);
    ctx.fillStyle = color;
    ctx.fillText(fitted.text, canvas.width / 2, canvas.height / 2);
    texture.needsUpdate = true;
  };
  write(text);
  return write;
}

export function disposeTree(root: THREE.Object3D) {
  root.traverse((object) => {
    if (!(
      object instanceof THREE.Mesh ||
      object instanceof THREE.LineSegments ||
      object instanceof THREE.Line
    ))
      return;
    object.geometry.dispose();
    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    for (const material of materials) {
      if ("map" in material && material.map instanceof THREE.Texture)
        material.map.dispose();
      material.dispose();
    }
  });
}
