import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const ATTRIBUTES = ["position", "normal", "uv"] as const;

function finishKey(material: THREE.Material) {
  // Live materials (pulsing glows, textures that load later) keep their identity.
  if (material.userData.live || material.transparent || material instanceof THREE.ShaderMaterial) return material.uuid;
  if (material instanceof THREE.MeshStandardMaterial) {
    return ["std", material.color.getHexString(), material.roughness.toFixed(3), material.metalness.toFixed(3),
      material.map?.uuid ?? "", material.side, !!material.userData.reflective].join("|");
  }
  if (material instanceof THREE.MeshPhysicalMaterial || !(material instanceof THREE.MeshBasicMaterial)) return material.uuid;
  return ["basic", material.color.getHexString(), material.toneMapped, material.fog, material.side].join("|");
}

function mergeable(geometry: THREE.BufferGeometry) {
  return ATTRIBUTES.every((name) => geometry.getAttribute(name)) && !geometry.morphAttributes.position;
}

/**
 * Venue architecture is built from hundreds of small static meshes. Merging
 * meshes that share a finish into one draw call each keeps headsets within
 * their frame budget without changing how the venue looks. Lights, instanced
 * meshes, lines and anything with a live material are left as they are.
 */
export function bakeStatic(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const buckets = new Map<string, { material: THREE.Material; meshes: THREE.Mesh[] }>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || (object as THREE.InstancedMesh).isInstancedMesh) return;
    if (Array.isArray(object.material) || !mergeable(object.geometry) || object.renderOrder) return;
    const key = finishKey(object.material);
    const bucket = buckets.get(key) ?? { material: object.material as THREE.Material, meshes: [] as THREE.Mesh[] };
    bucket.meshes.push(object);
    buckets.set(key, bucket);
  });
  let before = 0, after = 0;
  for (const { material, meshes } of buckets.values()) {
    before += meshes.length;
    if (meshes.length < 2) {
      after += meshes.length;
      continue;
    }
    const parts = meshes.map((mesh) => {
      const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      const part = new THREE.BufferGeometry();
      for (const name of ATTRIBUTES) part.setAttribute(name, source.getAttribute(name));
      part.applyMatrix4(toRoot.clone().multiply(mesh.matrixWorld));
      if (source !== mesh.geometry) source.dispose();
      return part;
    });
    const merged = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    if (!merged) {
      after += meshes.length;
      continue;
    }
    for (const mesh of meshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      if (mesh.material !== material) (mesh.material as THREE.Material).dispose();
    }
    const baked = new THREE.Mesh(merged, material);
    baked.name = "Baked finish";
    root.add(baked);
    after++;
  }
  return { before, after };
}
