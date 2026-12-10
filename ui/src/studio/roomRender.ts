import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

/** Filmic output so lit stages, LED walls and dark rooms all hold detail. */
export function configureRenderer(renderer: THREE.WebGLRenderer) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
}

/**
 * A small prefiltered studio environment for reflections on metal, glass and
 * gloss floors. It is generated once per renderer and is cheap enough for
 * standalone headsets.
 */
export function studioEnvironment(renderer: THREE.WebGLRenderer) {
  const generator = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const texture = generator.fromScene(room, 0.04).texture;
  room.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.geometry.dispose();
      (object.material as THREE.Material).dispose();
    }
  });
  generator.dispose();
  return texture;
}

/**
 * Only surfaces where reflections read (gloss floors, metal, screens, source
 * cabinets) sample the environment. Lighting every material with it costs
 * about a quarter of the frame on low-end and software GPUs.
 */
export function reflective<T extends THREE.Material>(material: T) {
  material.userData.reflective = true;
  return material;
}

export function applyReflections(root: THREE.Object3D, environment: THREE.Texture | null, intensity: number) {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material.userData.reflective || !(material instanceof THREE.MeshStandardMaterial)) continue;
      if (material.envMap !== environment) {
        material.envMap = environment;
        material.needsUpdate = true;
      }
      material.envMapIntensity = intensity;
    }
  });
}
