import * as THREE from "three";
import { box, disposeTree, face, lettering } from "./roomDraw";
import { isAudible } from "./session";
import { reflective } from "./roomRender";
import type { Project, Track } from "./session";

const stand = reflective(new THREE.MeshStandardMaterial({ color: "#1d2124", roughness: 0.42, metalness: 0.7 }));
const baffle = new THREE.MeshStandardMaterial({ color: "#191d20", roughness: 0.6, metalness: 0.1 });

type Speaker = {
  group: THREE.Group;
  ring: THREE.Mesh;
  cabinet: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  meter: THREE.Mesh;
  pole: THREE.Mesh;
  foot: THREE.Mesh;
  spot: THREE.Group;
  lead: THREE.BufferAttribute;
  /** Rewrites the name plate; a no-op while the name is unchanged. */
  label: (name: string) => void;
  /** Trim that carries the track colour, besides the cabinet. */
  tints: (THREE.MeshBasicMaterial | THREE.MeshStandardMaterial | THREE.LineBasicMaterial)[];
  name: string;
  color: string;
};

/**
 * One monitor per audio track, standing on a pole with a floor marker and a
 * line back to the mix position, so distance and direction read at a glance
 * from the desk and in a headset.
 */
function createSpeaker(track: Track, floor: THREE.Group): Speaker {
  const group = new THREE.Group();
  group.name = `Source ${track.name}`;
  const cabinet = box(group, [0.41, 0.55, 0.26], [0, 0, 0], track.color, 0.05);
  cabinet.material.roughness = 0.38;
  cabinet.material.metalness = 0.18;
  reflective(cabinet.material);
  box(group, [0.37, 0.5, 0.02], [0, 0.0, 0.128], baffle, 0.02);
  face(group, 0, -0.07, 0.141, 0.125, "#0e1214");
  const surround = face(group, 0, -0.07, 0.144, 0.115, track.color, 0.104);
  face(group, 0, -0.07, 0.146, 0.08, "#2c3236");
  face(group, 0, -0.07, 0.149, 0.032, "#0f1315");
  face(group, 0, 0.14, 0.142, 0.056, "#0e1214");
  face(group, 0, 0.14, 0.144, 0.034, "#c4c9c6", 0.029);
  const label = box(group, [0.66, 0.11, 0.024], [0, 0.39, 0], "#101416", 0.02);
  const write = lettering(label, 0.63, 0.08, [0, 0, 0.014], track.name, "#f1f4f1");
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.4, 0.011, 6, 64),
    new THREE.MeshBasicMaterial({ color: track.color, toneMapped: false }),
  );
  ring.position.z = -0.02;
  group.add(ring);
  box(group, [0.016, 0.4, 0.008], [0.158, 0.0, 0.141], "#0b0e0f");
  const meter = box(group, [0.011, 0.385, 0.01], [0.158, -0.192, 0.146],
    new THREE.MeshBasicMaterial({ color: "#8dffb6", toneMapped: false }));
  // Scaling from the base keeps this level bar anchored to the speaker face.
  meter.geometry.translate(0, 0.1925, 0);
  meter.scale.y = 0.025;

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 10), stand);
  pole.geometry.translate(0, -0.5, 0);
  pole.position.y = -0.275;
  group.add(pole);
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.025, 24), stand);
  group.add(foot);

  const spot = new THREE.Group();
  const marker = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.24, 40),
    new THREE.MeshBasicMaterial({ color: track.color, transparent: true, opacity: 0.85, toneMapped: false, depthWrite: false }));
  marker.rotation.x = -Math.PI / 2;
  spot.add(marker);
  floor.add(spot);
  const line = new THREE.BufferGeometry();
  const lead = new THREE.BufferAttribute(new Float32Array(6), 3);
  line.setAttribute("position", lead);
  const leadLine = new THREE.Line(line, new THREE.LineBasicMaterial({ color: track.color, transparent: true, opacity: 0.5, toneMapped: false }));
  leadLine.frustumCulled = false;
  spot.userData.lead = leadLine;
  floor.add(leadLine);
  return {
    group, ring, cabinet, meter, pole, foot, spot, lead, label: write,
    tints: [surround.material, ring.material as THREE.MeshBasicMaterial, marker.material, leadLine.material],
    name: track.name, color: track.color,
  };
}

function ringGeometry(radius: number) {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= 96; i++) {
    const angle = (i / 96) * Math.PI * 2;
    points.push(new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius));
  }
  return new THREE.BufferGeometry().setFromPoints(points);
}

export class SpeakerField {
  readonly speakers = new Map<string, Speaker>();
  /** Floor overlay: distance rings around the mix position plus source markers. */
  readonly floor = new THREE.Group();
  private ringMaterial = new THREE.LineBasicMaterial({ color: "#7ddbc5", transparent: true, opacity: 0.32, toneMapped: false });

  constructor(private scene: THREE.Scene, private floorAt: (z: number) => number,
    private created: (group: THREE.Group) => void = () => {}) {
    this.floor.name = "Mix position rings";
    this.floor.position.y = 0.012;
    for (const radius of [1, 2, 3]) {
      const ring = new THREE.Line(ringGeometry(radius), this.ringMaterial);
      this.floor.add(ring);
    }
    const ticks: number[] = [];
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      const inner = i % 3 ? 2.85 : 0.6;
      ticks.push(Math.sin(angle) * inner, 0, -Math.cos(angle) * inner, Math.sin(angle) * 3.15, 0, -Math.cos(angle) * 3.15);
    }
    const tickGeometry = new THREE.BufferGeometry();
    tickGeometry.setAttribute("position", new THREE.Float32BufferAttribute(ticks, 3));
    this.floor.add(new THREE.LineSegments(tickGeometry, this.ringMaterial));
    scene.add(this.floor);
  }

  setAccent(color: THREE.ColorRepresentation) {
    this.ringMaterial.color.set(color);
  }

  objects() {
    return Array.from(this.speakers.values(), (speaker) => speaker.group);
  }

  sync(project: Project, selected: string, playing: boolean) {
    for (const [id, entry] of this.speakers) {
      if (project.tracks.some((track) => track.id === id)) continue;
      this.scene.remove(entry.group);
      this.floor.remove(entry.spot, entry.spot.userData.lead);
      disposeTree(entry.group);
      disposeTree(entry.spot);
      disposeTree(entry.spot.userData.lead);
      this.speakers.delete(id);
    }
    for (const track of project.tracks) {
      let speaker = this.speakers.get(track.id);
      if (!speaker) {
        speaker = createSpeaker(track, this.floor);
        this.speakers.set(track.id, speaker);
        this.scene.add(speaker.group);
        this.created(speaker.group);
      }
      // A track renamed or recoloured after its speaker was built keeps the same speaker.
      if (speaker.name !== track.name) {
        speaker.name = track.name;
        speaker.group.name = `Source ${track.name}`;
        speaker.label(track.name);
      }
      if (speaker.color !== track.color) {
        speaker.color = track.color;
        for (const tint of speaker.tints) tint.color.set(track.color);
      }
      this.place(speaker, track.position);
      speaker.ring.visible = selected === track.id;
      if (!playing) speaker.meter.scale.y = 0.025;
      const audible = isAudible(track, project.tracks);
      speaker.cabinet.material.color.set(track.color).multiplyScalar(audible ? 1 : 0.35);
      const marker = speaker.spot.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
      marker.material.opacity = audible ? (selected === track.id ? 1 : 0.7) : 0.25;
    }
  }

  /** Moves a source and its stand; used while dragging before the session catches up. */
  place(speaker: Speaker, position: [number, number, number]) {
    const [x, y, z] = position;
    speaker.group.position.set(x, y, z);
    speaker.group.rotation.y = Math.atan2(-x, -z);
    const ground = this.floorAt(z);
    const drop = y - 0.275 - ground;
    speaker.pole.visible = speaker.foot.visible = drop > 0.05;
    speaker.pole.scale.y = Math.max(0.01, drop);
    speaker.foot.position.y = -0.275 - drop + 0.012;
    speaker.spot.position.set(x, ground, z);
    const lead = speaker.lead;
    lead.setXYZ(0, 0, 0, 0);
    lead.setXYZ(1, x, ground, z);
    lead.needsUpdate = true;
    speaker.spot.userData.lead.geometry.computeBoundingSphere();
  }

  meters(level: (id: string) => number) {
    for (const [id, speaker] of this.speakers) speaker.meter.scale.y = Math.max(0.025, level(id));
  }

  /** Loudest source right now, used to drive the venue's reactive lighting. */
  programme(level: (id: string) => number) {
    let peak = 0;
    for (const id of this.speakers.keys()) peak = Math.max(peak, level(id));
    // Meter levels sit low for most material; a square-root curve gives the lights useful travel.
    return Math.min(1, Math.sqrt(peak) * 1.25);
  }
}
