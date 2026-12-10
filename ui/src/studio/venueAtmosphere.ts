import * as THREE from "three";
import type { Point } from "./session";
import { place } from "./venueGeometry";

/**
 * Per-venue effects that follow the mix. Each pulse receives the smoothed
 * programme level (0..1) and the elapsed seconds; the room only advances
 * them while audio is playing or a headset is presenting, so an idle room
 * still renders on demand.
 */
export type Pulse = (level: number, time: number) => void;

export class VenueFx {
  private pulses: Pulse[] = [];
  private level = 0;
  private time = 0;
  private resting = true;

  add(pulse: Pulse) {
    this.pulses.push(pulse);
    pulse(0, 0);
  }

  get size() { return this.pulses.length; }

  /** Returns true when the scene changed and needs a render. */
  update(target: number, seconds: number, animate: boolean): boolean {
    if (!this.pulses.length) return false;
    if (!animate) {
      if (this.resting) return false;
      this.level = 0;
      this.resting = true;
      for (const pulse of this.pulses) pulse(0, this.time);
      return true;
    }
    this.resting = false;
    this.time += seconds;
    // Fast attack and slower release keeps lights musical rather than flickery.
    const rate = target > this.level ? 14 : 3.2;
    this.level += (target - this.level) * Math.min(1, rate * seconds);
    for (const pulse of this.pulses) pulse(this.level, this.time);
    return true;
  }
}

/** A light whose output swells with the programme level. */
export function pulseLight(fx: VenueFx | undefined, light: THREE.Light, depth = 0.55) {
  if (!fx) return;
  const base = light.intensity;
  fx.add((level) => { light.intensity = base * (1 - depth * 0.35 + depth * level); });
}

/** A glowing material that brightens with the programme level. */
export function pulseGlow(fx: VenueFx | undefined, material: THREE.MeshBasicMaterial, depth = 0.6) {
  if (!fx) return;
  material.userData.live = true;
  const base = material.color.clone();
  fx.add((level) => {
    material.color.copy(base).multiplyScalar(1 - depth * 0.4 + depth * level * 1.1);
  });
}

const washVertex = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Light pooling on a wall from a fixture at its base: a soft additive cone
 * instead of a real light, so whole rooms can be lit for one draw call each.
 */
export function wallWash(
  parent: THREE.Object3D, at: Point, width: number, height: number, color: THREE.ColorRepresentation,
  facing = 0, strength = 0.5, fx?: VenueFx, fromTop = false,
) {
  const uniforms = {
    tint: { value: new THREE.Color(color) },
    strength: { value: strength },
    fromTop: { value: fromTop ? 1 : 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: washVertex,
    fragmentShader: `
      uniform vec3 tint;
      uniform float strength;
      uniform float fromTop;
      varying vec2 vUv;
      void main() {
        float y = mix(vUv.y, 1.0 - vUv.y, fromTop);
        float spread = mix(0.18, 0.5, y);
        float across = 1.0 - smoothstep(spread * 0.35, spread, abs(vUv.x - 0.5));
        float fade = pow(1.0 - y, 1.6) * smoothstep(0.0, 0.05, y);
        gl_FragColor = vec4(tint * strength * across * fade, 1.0);
        #include <colorspace_fragment>
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const wash = place(parent, new THREE.PlaneGeometry(width, height), at, material);
  wash.rotation.y = facing;
  wash.renderOrder = 2;
  if (fx) fx.add((level) => { uniforms.strength.value = strength * (0.72 + level * 0.75); });
  return wash;
}

/**
 * An LED video wall. With no audio it holds a slow gradient; with audio it
 * becomes a spectrum of columns that ride the programme level.
 */
export function ledWall(
  parent: THREE.Object3D, at: Point, width: number, height: number,
  colors: [THREE.ColorRepresentation, THREE.ColorRepresentation], fx?: VenueFx, columns = 32,
) {
  const uniforms = {
    low: { value: new THREE.Color(colors[0]) },
    high: { value: new THREE.Color(colors[1]) },
    level: { value: 0 },
    time: { value: 0 },
    grid: { value: new THREE.Vector2(columns, Math.max(6, Math.round(columns * height / width))) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: washVertex,
    fragmentShader: `
      uniform vec3 low;
      uniform vec3 high;
      uniform float level;
      uniform float time;
      uniform vec2 grid;
      varying vec2 vUv;
      float hash(float n) { return fract(sin(n * 91.345) * 47453.21); }
      void main() {
        vec2 cell = floor(vUv * grid);
        vec2 inCell = fract(vUv * grid);
        float pixel = smoothstep(0.0, 0.12, inCell.x) * smoothstep(1.0, 0.88, inCell.x)
          * smoothstep(0.0, 0.12, inCell.y) * smoothstep(1.0, 0.88, inCell.y);
        float column = cell.x / grid.x;
        float bounce = 0.5 + 0.5 * sin(time * (2.0 + hash(cell.x) * 5.0) + hash(cell.x + 7.0) * 6.28);
        float shape = 0.35 + 0.65 * (1.0 - abs(column - 0.5) * 1.3);
        float bar = pow(level, 0.7) * shape * (0.5 + 0.8 * bounce);
        float lit = step(cell.y / grid.y, bar);
        float idle = 0.1 + 0.07 * sin(column * 6.28 + vUv.y * 3.0 + time * 0.6);
        vec3 tone = mix(low, high, cell.y / grid.y);
        float glow = max(idle, lit * (0.7 + 0.3 * level));
        gl_FragColor = vec4(tone * glow * pixel * 1.6, 1.0);
        #include <colorspace_fragment>
      }
    `,
    toneMapped: false,
  });
  const screen = place(parent, new THREE.PlaneGeometry(width, height), at, material);
  screen.name = "LED video wall";
  if (fx) fx.add((level, time) => {
    uniforms.level.value = level;
    uniforms.time.value = time;
  });
  return screen;
}

/** Strings of warm bulbs hung in catenaries between posts. */
export function festoon(
  parent: THREE.Object3D, spans: [Point, Point][], color: THREE.ColorRepresentation, spacing = 0.55, sag = 0.55, fx?: VenueFx,
) {
  const points: THREE.Vector3[] = [];
  const wire: number[] = [];
  for (const [from, to] of spans) {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
    const steps = Math.max(2, Math.round(a.distanceTo(b) / spacing));
    let previous: THREE.Vector3 | undefined;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const at = a.clone().lerp(b, t);
      at.y -= sag * 4 * t * (1 - t);
      if (i > 0 && i < steps) points.push(at.clone().add(new THREE.Vector3(0, -0.06, 0)));
      if (previous) wire.push(...previous.toArray(), ...at.toArray());
      previous = at;
    }
  }
  const group = new THREE.Group();
  group.name = "Festoon lights";
  const line = new THREE.BufferGeometry();
  line.setAttribute("position", new THREE.Float32BufferAttribute(wire, 3));
  group.add(new THREE.LineSegments(line, new THREE.LineBasicMaterial({ color: "#1b1a18" })));
  const bulb = new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.045, 10, 8), bulb, points.length);
  const matrix = new THREE.Matrix4();
  points.forEach((point, index) => bulbs.setMatrixAt(index, matrix.makeTranslation(point)));
  group.add(bulbs);
  parent.add(group);
  pulseGlow(fx, bulb, 0.35);
  return group;
}

/** A thin emissive line, used for LED tape along edges and steps. */
export function ledTape(parent: THREE.Object3D, from: Point, to: Point, color: THREE.ColorRepresentation, fx?: VenueFx) {
  const start = new THREE.Vector3(...from), end = new THREE.Vector3(...to);
  const material = new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const length = start.distanceTo(end);
  const tape = place(parent, new THREE.BoxGeometry(0.018, 0.018, length), start.clone().lerp(end, 0.5).toArray(), material);
  tape.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), end.clone().sub(start).normalize());
  pulseGlow(fx, material, 0.5);
  return tape;
}
