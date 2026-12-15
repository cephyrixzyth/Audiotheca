import * as THREE from "three";
import clothUrl from "./assets/venues/acoustic-cloth.jpg";
import concreteUrl from "./assets/venues/concrete.jpg";
import meadowUrl from "./assets/venues/meadow.jpg";
import oakUrl from "./assets/venues/smoked-oak.jpg";
import skyUrl from "./assets/venues/blue-hour.jpg";

function sourceTexture(url: string, tiled: boolean) {
  if (typeof Image === "undefined") return undefined;
  const image = new Image();
  const texture = new THREE.Texture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = tiled ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
  texture.wrapT = tiled ? THREE.MirroredRepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.anisotropy = tiled ? 4 : 1;
  const ready = new Promise<boolean>((resolve) => {
    image.onload = () => {
      texture.needsUpdate = true;
      resolve(true);
    };
    image.onerror = () => resolve(false);
  });
  image.src = url;
  return { image, texture, ready };
}

const surfaces = {
  cloth: { source: sourceTexture(clothUrl, true), fallback: "#343136", roughness: 0.97, relief: 0.009 },
  concrete: { source: sourceTexture(concreteUrl, true), fallback: "#494846", roughness: 0.88, relief: 0.032 },
  meadow: { source: sourceTexture(meadowUrl, true), fallback: "#353d2c", roughness: 0.99, relief: 0.038 },
  oak: { source: sourceTexture(oakUrl, true), fallback: "#634a37", roughness: 0.64, relief: 0.013 },
};
const sky = sourceTexture(skyUrl, false);

function applyTexture(
  material: THREE.Material,
  source: ReturnType<typeof sourceTexture>,
  apply: (texture: THREE.Texture) => void,
  invalidate?: () => void,
) {
  if (!source) return;
  if (source.image.complete && source.image.naturalWidth) {
    if (!source.texture.version) source.texture.needsUpdate = true;
    apply(source.texture);
    return;
  }
  let disposed = false;
  const cancel = () => { disposed = true; };
  material.addEventListener("dispose", cancel);
  void source.ready.then((loaded) => {
    material.removeEventListener("dispose", cancel);
    if (!loaded || disposed) return;
    apply(source.texture);
    material.needsUpdate = true;
    invalidate?.();
  });
}

export function venueMaterials(invalidate?: () => void) {
  return (kind: keyof typeof surfaces, tint: THREE.ColorRepresentation = "#ffffff", roughness?: number) => {
    const { source, fallback, roughness: defaultRoughness, relief } = surfaces[kind];
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(fallback).multiply(new THREE.Color(tint)),
      roughness: roughness ?? defaultRoughness,
    });
    // Its texture arrives later, so the room must not merge it with plain finishes.
    material.userData.live = true;
    applyTexture(material, source, (map) => {
      material.color.set(tint);
      material.map = map;
      material.bumpMap = map;
      material.bumpScale = relief;
    }, invalidate);
    return material;
  };
}

export type VenueMaterials = ReturnType<typeof venueMaterials>;

export function festivalSky(invalidate?: () => void) {
  const material = new THREE.MeshBasicMaterial({ color: "#17233d", side: THREE.BackSide, depthWrite: false, fog: false });
  material.userData.live = true;
  applyTexture(material, sky, (map) => {
    material.color.set("#ffffff");
    material.map = map;
  }, invalidate);
  const geometry = new THREE.SphereGeometry(41, 40, 24);
  const uv = geometry.getAttribute("uv");
  // Align the photographed treetops with the meadow's geometric horizon.
  for (let vertex = 0; vertex < uv.count; vertex++) uv.setY(vertex, (uv.getY(vertex) - 0.5) * 0.88 + 0.39);
  const dome = new THREE.Mesh(geometry, material);
  dome.name = "Blue-hour sky and horizon";
  dome.rotation.y = Math.PI * 0.34;
  dome.renderOrder = -1;
  return dome;
}
