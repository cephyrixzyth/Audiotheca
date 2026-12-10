import * as THREE from "three";
import { reflective } from "./roomRender";
import type { Point } from "./session";
import { box, cylinder, glow, paint, place, rod } from "./venueGeometry";
import { pulseGlow, pulseLight, type VenueFx } from "./venueAtmosphere";

const housing = paint("#171a20", 0.61, 0.42);
const aluminum = reflective(paint("#747c82", 0.44, 0.54));

export function truss(parent: THREE.Object3D, width: number, y: number, z: number) {
  const left = -width / 2, right = width / 2;
  for (const height of [y - 0.18, y + 0.18]) {
    for (const depth of [z - 0.15, z + 0.15]) rod(parent, [left, height, depth], [right, height, depth], 0.035, aluminum);
  }
  const cells = Math.round(width / 1.05);
  for (let i = 0; i < cells; i++) {
    const x = left + width * i / cells;
    const next = x + width / cells;
    const rise = i % 2 ? 0.18 : -0.18;
    for (const depth of [z - 0.15, z + 0.15]) rod(parent, [x, y + rise, depth], [next, y - rise, depth], 0.022, aluminum);
    rod(parent, [x, y + 0.18, z - 0.15], [x, y + 0.18, z + 0.15], 0.024, aluminum);
  }
}

function hazeBeam(
  parent: THREE.Object3D, at: THREE.Vector3, direction: THREE.Vector3, color: THREE.ColorRepresentation, angle: number, fx?: VenueFx,
) {
  const length = direction.length();
  const uniforms = { lightColor: { value: new THREE.Color(color) }, strength: { value: 1 } };
  if (fx) fx.add((level) => { uniforms.strength.value = 0.75 + level * 0.9; });
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying float alongBeam;
      varying float edge;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        alongBeam = uv.y;
        edge = abs(dot(normalize(normalMatrix * normal), normalize(-view.xyz)));
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: `
      uniform vec3 lightColor;
      uniform float strength;
      varying float alongBeam;
      varying float edge;
      void main() {
        float opacity = 0.13 * strength * smoothstep(0.0, 0.85, alongBeam) * pow(clamp(edge, 0.0, 1.0), 1.6);
        gl_FragColor = vec4(lightColor, opacity);
        #include <colorspace_fragment>
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const center = at.clone().addScaledVector(direction, 0.5);
  const beam = place(parent, new THREE.CylinderGeometry(0.062, Math.tan(angle) * length, length, 24, 1, true),
    center.toArray(), material);
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), direction.clone().normalize());
}

export function spotlight(
  parent: THREE.Group, at: Point, aim: Point, color: THREE.ColorRepresentation,
  lumens: number, angle: number, visibleBeam = false, fx?: VenueFx,
) {
  const light = new THREE.SpotLight(color, 1, 22, angle, 0.79);
  light.power = lumens;
  light.position.set(...at);
  light.target.position.set(...aim);
  parent.add(light, light.target);

  const direction = light.target.position.clone().sub(light.position);
  const down = new THREE.Vector3(0, -1, 0);
  const axis = direction.clone().normalize();
  const fixture = cylinder(parent, 0.135, 0.28, at, housing);
  fixture.quaternion.setFromUnitVectors(down, axis);
  const face = light.position.clone().addScaledVector(axis, 0.148);
  const lensFinish = glow(color);
  const lens = cylinder(parent, 0.096, 0.023, face.toArray(), lensFinish);
  lens.quaternion.copy(fixture.quaternion);
  if (visibleBeam) hazeBeam(parent, face, light.target.position.clone().sub(face), color, angle * 0.47, fx);
  pulseLight(fx, light);
  pulseGlow(fx, lensFinish, 0.4);
  return light;
}

export function stripLight(parent: THREE.Group, at: Point, width: number, color: THREE.ColorRepresentation, fx?: VenueFx) {
  box(parent, [width + 0.05, 0.075, 0.17], at, housing, 0.015);
  const tube = glow(color);
  box(parent, [width, 0.012, 0.116], [at[0], at[1] - 0.038, at[2]], tube, 0.005);
  pulseGlow(fx, tube, 0.3);
}
