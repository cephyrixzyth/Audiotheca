import * as THREE from "three";
import type { ThemeTokens } from "../themes/types";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Pose } from "./audio";
import type { Command } from "./commands";
import { waveformPeaks } from "./waveform";
import { floorHeight, moveOnFloor, planarMovement, roomSticks, snapTurn, turnAroundHead,
  type HeadsetLocomotion, type WalkPace } from "./roomMotion";
import { fitRoomLabel } from "./roomLabels";
import { buildVenue, STUDIO_VENUES, type VenueId, type VenueProfile } from "./roomVenues";
import { contactShadow, glow, paint, section, tiledBox } from "./venueGeometry";
import { amplifier, drumKit } from "./venueEquipment";
import { spotlight, stripLight } from "./venueLighting";
import { venueMaterials } from "./venueMaterials";
import { roomNavigation, roomPreferences, saveRoomPreferences, type DesktopEyeHeight } from "./roomNavigation";
import { RoomGearMesh, type RoomGearActions, type RoomGearState } from "./roomGearMesh";
import { DjBooth, type BoothActions, type BoothState } from "./dj/booth";
import { clamp, isAudible } from "./session";
import type { Point, Project, Track } from "./session";

type RoomEvents = {
  select: (id: string) => void;
  drag: (id: string, patch: Partial<Track>, finish: boolean) => void;
  buffer: (id: string) => AudioBuffer | undefined;
  level: (id: string) => number;
  command: (action: Command) => void;
  listener: (pose?: Pose) => void;
  immersive: (active: boolean) => void;
  gear?: RoomGearActions;
  dj?: BoothActions;
};
type Rail = "start" | "end" | "volume";
type Target = { rail: Rail } | { command: Command };
type Grab = {
  id: string;
  distance: number;
  shift: THREE.Vector3;
  plane: THREE.Plane;
  rail?: Rail;
  last: Partial<Track>;
};
const ink = "#122c30";
const sea = "#7ddbc5";
const orange = "#fab987";
const matte = (color: THREE.ColorRepresentation) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.74, metalness: 0.12 });
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function box(
  parent: THREE.Object3D,
  size: Point,
  at: Point,
  color: THREE.ColorRepresentation,
  radius = 0,
) {
  const geometry = radius
    ? new RoundedBoxGeometry(...size, 2, radius)
    : new THREE.BoxGeometry(...size);
  const mesh = new THREE.Mesh(geometry, matte(color));
  mesh.position.set(...at);
  parent.add(mesh);
  return mesh;
}
function face(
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
function lettering(
  parent: THREE.Object3D,
  w: number,
  h: number,
  at: Point,
  text: string,
  color = "#e3f2ea",
) {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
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

function disposeTree(root: THREE.Object3D) {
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

function createSpeaker(track: Track) {
  const group = new THREE.Group();
  const cabinet = box(group, [0.41, 0.55, 0.24], [0, 0, 0], track.color, 0.045);
  box(group, [0.365, 0.47, 0.023], [0, 0.015, 0.126], "#243135", 0.018);
  face(group, 0, -0.068, 0.141, 0.119, "#122124");
  face(group, 0, -0.068, 0.144, 0.11, track.color, 0.099);
  face(group, 0, -0.068, 0.146, 0.076, "#34464a");
  face(group, 0, -0.068, 0.149, 0.039, "#141f23");
  face(group, 0, 0.135, 0.142, 0.053, "#131d21");
  face(group, 0, 0.135, 0.144, 0.032, "#b2c2bf", 0.027);
  const label = box(group, [0.64, 0.12, 0.028], [0, -0.38, 0.02], ink, 0.012);
  lettering(label, 0.61, 0.086, [0, 0, 0.017], track.name);
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.385, 0.009, 6, 64),
    new THREE.MeshBasicMaterial({ color: track.color }),
  );
  ring.position.z = -0.02;
  group.add(ring);
  box(group, [0.014, 0.39, 0.009], [0.147, 0.017, 0.144], "#354946");
  const meter = box(
    group,
    [0.011, 0.385, 0.01],
    [0.147, -0.175, 0.152],
    "#9affbf",
  );
  // Scaling from the base keeps this level bar anchored to the speaker face.
  meter.geometry.translate(0, 0.1925, 0);
  meter.scale.y = 0.025;
  return { group, ring, cabinet, meter };
}

function studioArchitecture(id: string, theme: ThemeTokens, invalidate: () => void) {
  const room = new THREE.Group();
  const accent = new THREE.Color(theme.accent);
  const panel = new THREE.Color(theme.bgPanel);
  const surface = (base: string, tint: number) =>
    new THREE.Color(base).lerp(panel, tint);
  const warm = surface("#a37753", 0.23);
  const steel = surface("#41504c", 0.25);
  const finish = venueMaterials(invalidate);
  const neutral = new THREE.Color("#f4e7db").lerp(panel, 0.14);
  const oak = finish("oak", neutral);
  const plaster = finish("concrete", neutral);
  const treatment = finish("cloth", new THREE.Color("#dad1cc").lerp(accent, 0.22));
  const floor = tiledBox(
    room,
    [12, 0.16, 10],
    [0, -0.08, -0.325],
    oak,
    2.8,
  );
  floor.receiveShadow = true;
  // Frame an actual view into the tracking room instead of putting gear against a flat wall.
  for (const x of [-4.13, 4.13])
    tiledBox(room, [3.65, 4.2, 0.17], [x, 2.08, -4.6], plaster, 2.5);
  tiledBox(room, [4.64, 0.97, 0.17], [0, 0.48, -4.6], plaster, 2.5);
  tiledBox(room, [4.64, 0.92, 0.17], [0, 3.71, -4.6], plaster, 2.5);
  tiledBox(room, [11.9, 4.2, 0.17], [0, 2.08, 3.97], plaster, 2.5);
  tiledBox(room, [11.9, 0.16, 8.64], [0, 4.16, -0.32], plaster, 2.5);
  const ceiling = section(room, "Suspended acoustic cloud", [0, 3.84, -0.62]);
  for (const x of [-2.24, 0, 2.24]) {
    const cloud = box(ceiling, [2.05, 0.14, 3.86], [x, 0, 0], warm, 0.026);
    tiledBox(cloud, [1.98, 0.026, 3.79], [0, -0.075, 0], treatment, 1.15);
    for (const z of [-1.55, 1.55]) box(cloud, [0.035, 0.24, 0.035], [0, 0.17, z], steel);
  }
  for (const x of [-1.1, 1.1]) {
    box(ceiling, [0.105, 0.06, 3.65], [x, 0.009, 0], steel, 0.012);
    tiledBox(ceiling, [0.071, 0.014, 3.54], [x, -0.028, 0], glow("#ffdfb5"), 1);
  }

  const diffuser = section(room, "Rear-wall acoustic diffuser", [0, 1.73, 3.77]);
  for (const x of [-2.45, 0, 2.45]) {
    box(diffuser, [2.18, 2.67, 0.14], [x, 0, 0], warm, 0.028);
    tiledBox(diffuser, [2.08, 2.57, 0.065], [x, 0, -0.078], treatment, 1.4);
    for (let i = 0; i < 9; i++) {
      const depth = [0.045, 0.112, 0.079, 0.141, 0.063][i % 5];
      box(diffuser, [0.18, 2.62, depth], [x + (i - 4) * 0.23, 0, -0.1 - depth / 2], warm, 0.009);
    }
  }
  for (const side of [-1, 1]) {
    tiledBox(room, [0.12, 4.2, 8.65], [side * 5.85, 2.1, -0.32], plaster, 2.5);
    box(room, [0.052, 0.11, 8.5], [side * 5.76, 0.07, -0.32], steel);
    box(room, [0.07, 0.22, 8.5], [side * 5.74, 0.32, -0.32], warm);
    for (const depth of [-3.43, -1.88, -0.33, 1.22, 2.77]) {
      box(room, [0.14, 2.35, 1.18], [side * 5.72, 1.87, depth], warm, 0.03);
      tiledBox(room, [0.13, 2.24, 1.07], [side * 5.64, 1.87, depth], treatment, 1.1);
    }
    // Stepped pilasters create visible depth at both edges of the room.
    for (let i = 0; i < 6; i++) {
      const at: Point = [side * (2.32 + i * 0.52), 1.77, -4.27 + i * 0.035];
      const block = box(
        room,
        [0.41, 2.8 - i * 0.125, 0.27],
        at,
        i % 2 ? warm : steel,
        0.052,
      );
      box(
        block,
        [0.028, 2.45 - i * 0.125, 0.016],
        [-side * 0.142, 0, 0.143],
        accent,
      );
    }
  }
  const tracking = section(room, "Tracking room", [0, 0.61, -6.92]);
  const panelColor = id === "tape-room" ? "#8b5642" : "#5c6a71";
  const trackingWall = finish("cloth", panelColor);
  tiledBox(tracking, [4.68, 0.12, 4.66], [0, -0.065, 0.035], oak, 2.8);
  tiledBox(tracking, [4.7, 2.9, 0.14], [0, 1.45, -2.24], trackingWall, 1.25);
  for (const x of [-2.3, 2.3]) {
    tiledBox(tracking, [0.14, 2.9, 4.66], [x, 1.45, 0.025], trackingWall, 1.25);
    box(tracking, [0.062, 0.092, 4.42], [x * 0.966, 0.05, 0.025], steel);
  }
  for (const x of [-1.45, 0, 1.45]) {
    box(tracking, [1.24, 1.74, 0.07], [x, 1.57, -2.13], warm, 0.02);
    tiledBox(tracking, [1.16, 1.66, 0.04], [x, 1.57, -2.07], treatment, 0.94);
  }
  drumKit(tracking, "Tracking-room drum kit", [-0.51, 0, -0.36], "#813f36", finish("cloth", "#846b62"));
  amplifier(tracking, [1.42, 0, -0.81], finish("cloth"));
  spotlight(tracking, [-1.4, 2.51, 0.72], [-0.7, 0.46, -0.42], "#ffc998", 170, 0.66);

  const window = section(room, "Control-room observation window", [0, 2.12, -4.49]);
  for (const x of [-2.31, 2.31])
    box(window, [0.15, 2.35, 0.18], [x, 0, 0], warm, 0.022);
  for (const y of [-1.16, 1.16])
    box(window, [4.74, 0.15, 0.22], [0, y, 0], warm, 0.022);
  box(window, [4.44, 0.045, 0.09], [0, -1.062, 0.045], steel, 0.014);
  const glazing = paint("#8ca8aa", 0.18, 0.25);
  glazing.transparent = true;
  glazing.opacity = 0.095;
  glazing.depthWrite = false;
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(4.49, 2.15), glazing);
  window.add(glass);
  const sign = box(window, [0.83, 0.13, 0.043], [0, 1.279, 0.13], "#312520", 0.013);
  lettering(sign, 0.71, 0.078, [0, 0, 0.025], "LIVE ROOM", "#eac8a6");
  // Inset carpet and short cable troughs anchor the working area.
  const carpet = finish("cloth", "#737b7a", 0.89);
  tiledBox(room, [4.85, 0.021, 4.68], [0, 0.005, -1.29], carpet, 1.38);
  for (const x of [-2.5, 2.5]) {
    box(room, [0.106, 0.022, 2.88], [x, 0.01, -1.82], steel, 0.009);
  }
  // The console legs and under-desk lip make workstation distances readable in stereo.
  for (const x of [-0.68, 0.68])
    box(room, [0.077, 0.81, 0.075], [x, 0.38, -1.055], steel);
  box(room, [1.58, 0.072, 0.14], [0, 0.75, -1.043], warm, 0.02);
  contactShadow(room, [0, 0.004, -1.03], 2.4, 1.15, 0.55);
  contactShadow(room, [-0.95, 0.017, -3.04], 2.67, 1.38, 0.65);
  contactShadow(room, [1.62, 0.017, -2.7], 1.52, 1.19, 0.63);
  stripLight(room, [0, 3.89, -3.73], 3.35, "#ffe9c8");
  spotlight(room, [-2.8, 3.6, -2.38], [-0.95, 0.96, -3.04], "#ffddae", 280, 0.66);
  spotlight(room, [2.8, 3.6, -2.38], [1.62, 1.15, -2.7], "#e1f1ff", 220, 0.62);
  return room;
}

const controls: [Command, string][][] = [
  [
    ["rewind", "Return"],
    ["play", "Play"],
    ["previous", "Prev track"],
    ["next", "Next track"],
    ["mute", "Mute"],
    ["solo", "Solo"],
  ],
  [
    ["gainDown", "Gain −"],
    ["gainUp", "Gain +"],
    ["inBack", "In −"],
    ["inForward", "In +"],
    ["outBack", "Out −"],
    ["outForward", "Out +"],
  ],
  [
    ["earlier", "Earlier"],
    ["later", "Later"],
    ["undo", "Undo"],
    ["redo", "Redo"],
    ["export", "WAV"],
    ["exit", "Leave VR"],
  ],
];

export class StudioRoom {
  private scene = new THREE.Scene();
  private architecture?: THREE.Group;
  private theme?: { id: string; tokens: ThemeTokens };
  // The viewer and controller spaces share the same virtual floor transform.
  private rig = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(48, 1, 0.04, 62);
  private venue: VenueProfile;
  private locomotion: HeadsetLocomotion;
  private pace: WalkPace;
  private eyeHeight: DesktopEyeHeight;
  private readonly roomFill = new THREE.HemisphereLight("#f3f7ee", "#6e8d90", 2.5);
  private readonly roomKey = new THREE.DirectionalLight("#ffe3c2", 2.3);
  private navigation: ReturnType<typeof roomNavigation>;
  private walking = false;
  private keys = new Set<string>();
  private frameTime = 0;
  private snapHeld = false;
  private entering = false;
  private renderer: THREE.WebGLRenderer;
  private speakers = new Map<string, ReturnType<typeof createSpeaker>>();
  private editor = new THREE.Group();
  private handles = new Map<Rail, THREE.Mesh>();
  private wave: THREE.LineSegments;
  private waveId = "";
  private track?: Track;
  private controlTargets = new Map<THREE.Object3D, Target>();
  private gear?: RoomGearMesh;
  private booth?: DjBooth;
  private releases = new Map<number, () => void>();
  private labels = new Map<Command, (s: string) => void>();
  private writeStatus: (s: string) => void;
  private writeShelf: (s: string) => void;
  private ray = new THREE.Raycaster();
  private grabs = new Map<number, Grab>();
  private desktopGrab?: Grab;
  private pointerId?: number;
  private observer: ResizeObserver;
  private session?: XRSession;
  private ended = false;
  private dirty = true;
  private playing = false;
  private lastMeter = 0;
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private controllers: ReturnType<THREE.WebXRManager["getController"]>[] = [];
  constructor(
    private host: HTMLElement,
    private events: RoomEvents,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "low-power",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType("local-floor");
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const canvas = this.renderer.domElement;
    canvas.setAttribute(
      "aria-label",
      "3D mixing room. Select or drag speakers. All mix controls are also available below.",
    );
    canvas.setAttribute("role", "img");
    host.appendChild(canvas);
    this.scene.add(this.rig);
    this.rig.add(this.camera);
    const { venue, locomotion, pace, eyeHeight } = roomPreferences(this.reducedMotion.matches);
    this.venue = STUDIO_VENUES[venue];
    this.locomotion = locomotion;
    this.pace = pace;
    this.eyeHeight = eyeHeight;
    this.navigation = roomNavigation(host, {
      venue: (id) => this.setVenue(id),
      locomotion: (mode) => this.setHeadsetLocomotion(mode),
      pace: (next) => {
        this.pace = next;
        this.savePreferences();
      },
      eyeHeight: (next) => {
        this.eyeHeight = next;
        this.savePreferences();
        if (this.walking) {
          this.setDesktopHeight();
          this.publishDesktopPose();
          this.dirty = true;
        }
      },
      toggleWalk: () => this.setDesktopWalking(!this.walking),
      reset: () => {
        this.resetWalk();
        canvas.focus({ preventScroll: true });
      },
    });
    this.navigation.venue.value = venue;
    this.navigation.locomotion.value = locomotion;
    this.navigation.pace.value = pace;
    this.navigation.eyeHeight.value = eyeHeight;
    this.scene.background = new THREE.Color("#23383b");
    this.scene.fog = new THREE.FogExp2("#23383b", 0.063);
    this.overview();
    this.roomKey.position.set(-2.5, 4, 2);
    this.scene.add(this.roomFill, this.roomKey);

    const desk = new THREE.Group();
    desk.position.set(0, 0.86, -0.99);
    desk.rotation.x = -0.54;
    this.scene.add(desk);
    box(desk, [1.68, 0.58, 0.09], [0, 0, 0], "#263a3a", 0.035);
    const status = box(
      desk,
      [1.55, 0.103, 0.01],
      [0, 0.201, 0.053],
      "#102c2c",
      0.014,
    );
    this.writeStatus = lettering(
      status,
      1.51,
      0.077,
      [0, 0, 0.006],
      "Select a speaker",
      sea,
    );
    for (const [row, entries] of controls.entries()) {
      for (const [i, [command, name]] of entries.entries()) {
        const button = box(
          desk,
          [0.247, 0.099, 0.03],
          [(i - 2.5) * 0.262, 0.075 - row * 0.127, 0.066],
          command === "play" ? "#85583d" : "#375654",
          0.018,
        );
        this.labels.set(
          command,
          lettering(button, 0.236, 0.06, [0, 0, 0.016], name),
        );
        this.controlTargets.set(button, { command });
      }
    }
    const shelf = new THREE.Group();
    shelf.position.set(-1.43, 1.03, -0.82);
    shelf.rotation.set(-0.26, 0.71, 0);
    this.scene.add(shelf);
    box(shelf, [0.88, 0.52, 0.08], [0, 0, 0], "#344541", 0.033);
    lettering(shelf, 0.76, 0.068, [0, 0.171, 0.043], "SAMPLE SHELF", orange);
    this.writeShelf = lettering(
      shelf,
      0.8,
      0.062,
      [0, 0.074, 0.044],
      "Find audio in your library",
    );
    const shelfKeys: [Command, string][] = [
      ["findAudio", "Find WAVs"],
      ["prevFile", "Previous"],
      ["nextFile", "Next"],
      ["addFile", "Add track"],
    ];
    shelfKeys.forEach(([command, label], i) => {
      const key = box(
        shelf,
        [0.36, 0.097, 0.025],
        [((i % 2) - 0.5) * 0.39, -0.049 - Math.floor(i / 2) * 0.124, 0.057],
        "#46625b",
        0.012,
      );
      lettering(key, 0.33, 0.065, [0, 0, 0.016], label);
      this.controlTargets.set(key, { command });
    });
    this.editor.position.set(1.54, 1.03, -0.85);
    this.editor.rotation.set(-0.24, -0.64, 0);
    this.scene.add(this.editor);
    box(this.editor, [1.03, 0.58, 0.075], [0, 0, 0], "#344541", 0.04);
    lettering(
      this.editor,
      0.58,
      0.073,
      [-0.155, 0.231, 0.042],
      "CLIP EDITOR",
      orange,
    );
    this.wave = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: sea }),
    );
    this.wave.position.set(0, 0.105, 0.044);
    this.editor.add(this.wave);
    const rails: [Rail, number, string, string][] = [
      ["start", 0, "In", sea],
      ["end", -0.095, "Out", orange],
      ["volume", -0.191, "Gain", "#c9c4f7"],
    ];
    for (const [rail, y, label, color] of rails) {
      lettering(this.editor, 0.16, 0.055, [-0.409, y, 0.045], label);
      box(this.editor, [0.73, 0.014, 0.009], [0.071, y, 0.049], "#b0b7a1");
      const cap = box(
        this.editor,
        [0.063, 0.071, 0.043],
        [0.071, y, 0.077],
        color,
        0.012,
      );
      this.handles.set(rail, cap);
      this.controlTargets.set(cap, { rail });
    }
    const saveKey = box(
      this.editor,
      [0.31, 0.084, 0.025],
      [0.315, 0.233, 0.064],
      "#495751",
      0.013,
    );
    lettering(saveKey, 0.295, 0.044, [0, 0, 0.014], "Save project");
    this.controlTargets.set(saveKey, { command: "saveProject" });
    if (this.events.gear) {
      this.gear = new RoomGearMesh(this.scene, { box, lettering, dispose: disposeTree }, this.events.gear);
    }
    if (this.events.dj) {
      desk.visible = shelf.visible = this.editor.visible = false;
      this.booth = new DjBooth(this.scene, { box, lettering, dispose: disposeTree }, this.events.dj);
      canvas.setAttribute("aria-label", "3D DJ booth. Select decks, cues, loops, and crossfade positions.");
    }
    for (let i = 0; i < 2; i++) {
      const controller = this.renderer.xr.getController(i);
      const beam = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([v(0, 0, 0), v(0, 0, -3.6)]),
        new THREE.LineBasicMaterial({
          color: sea,
          transparent: true,
          opacity: 0.65,
        }),
      );
      controller.add(beam);
      this.rig.add(controller);
      this.controllers.push(controller);
      controller.addEventListener("selectstart", () => {
        controller.updateWorldMatrix(true, false);
        this.ray.setFromXRController(controller);
        if (this.grabs.size) return;
        const grab = this.pick(i);
        if (grab) this.grabs.set(i, grab);
      });
      const release = () => {
        const grab = this.grabs.get(i);
        if (grab) this.finish(grab);
        this.grabs.delete(i);
        this.releaseControl(i);
      };
      controller.addEventListener("selectend", release);
      controller.addEventListener("disconnected", release);
    }
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    canvas.addEventListener("pointerdown", this.pointerDown);
    canvas.addEventListener("pointermove", this.pointerMove);
    canvas.addEventListener("pointerup", this.pointerEnd);
    canvas.addEventListener("pointercancel", this.pointerEnd);
    canvas.addEventListener("lostpointercapture", this.pointerEnd);
    canvas.addEventListener("keydown", this.keyDown);
    canvas.addEventListener("keyup", this.keyUp);
    canvas.addEventListener("blur", this.clearKeys);
    window.addEventListener("blur", this.clearKeys);
    this.resize();
    this.renderer.setAnimationLoop(this.frame);
  }
  setTheme(id: string, tokens: ThemeTokens) {
    this.theme = { id, tokens };
    this.rebuildVenue();
  }
  setVenue(id: VenueId) {
    if (this.session || this.ended || !STUDIO_VENUES[id] || this.venue.id === id) return;
    this.venue = STUDIO_VENUES[id];
    this.navigation.venue.value = id;
    this.savePreferences();
    this.rebuildVenue();
    if (this.walking) this.resetWalk();
    else this.overview();
  }
  setHeadsetLocomotion(mode: HeadsetLocomotion) {
    if (this.session || this.ended) return;
    this.locomotion = mode;
    this.navigation.locomotion.value = mode;
    this.savePreferences();
  }
  private savePreferences() {
    saveRoomPreferences({
      venue: this.venue.id, locomotion: this.locomotion, pace: this.pace, eyeHeight: this.eyeHeight,
    });
  }
  private setDesktopHeight() {
    this.camera.position.set(0, this.eyeHeight === "seated" ? 1.2 : 1.6, 0);
  }
  setDesktopWalking(active: boolean) {
    if (this.session || this.ended || this.walking === active) return;
    this.walking = active;
    this.navigation.setWalking(active);
    const canvas = this.renderer.domElement;
    if (active) {
      canvas.tabIndex = 0;
      canvas.dataset.walking = "";
      canvas.setAttribute("aria-describedby", this.navigation.help.id);
      this.resetWalk();
      canvas.focus({ preventScroll: true });
    } else {
      this.clearKeys();
      canvas.removeAttribute("tabindex");
      canvas.removeAttribute("data-walking");
      canvas.removeAttribute("aria-describedby");
      this.overview();
      this.events.listener();
      if (document.activeElement === canvas) this.navigation.walk.focus();
    }
  }
  resetWalk() {
    if (!this.walking || this.session) return;
    this.clearKeys();
    this.placeAtEntrance();
    this.setDesktopHeight();
    this.camera.rotation.set(-Math.PI / 9, 0, 0);
    this.publishDesktopPose();
    this.dirty = true;
  }
  private placeAtEntrance() {
    const { x, z } = this.venue.spawn;
    this.rig.position.set(x, floorHeight(this.venue, z), z);
    this.rig.rotation.set(0, 0, 0);
  }
  private overview() {
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    const depth = Math.max(0, this.venue.bounds.maxZ - 3.8);
    this.camera.position.set(0, 2.2 + depth * 0.19, 2.65 + depth * 0.7);
    this.camera.lookAt(0, 1.22, this.venue.stage?.front ?? -1.9);
    this.dirty = true;
  }
  private rebuildVenue() {
    if (!this.theme) return;
    const { id, tokens } = this.theme;
    if (this.architecture) {
      this.scene.remove(this.architecture);
      disposeTree(this.architecture);
    }
    const control = this.venue.id === "control-room";
    this.roomFill.intensity = control ? 1.58 : 2.5;
    this.roomKey.intensity = control ? 1.25 : 2.3;
    const invalidate = () => { this.dirty = true; };
    this.architecture = control ? studioArchitecture(id, tokens, invalidate)
      : buildVenue(this.venue, tokens.accent, tokens.bgPanel, invalidate);
    this.scene.add(this.architecture);
    const haze = control
      ? new THREE.Color(tokens.bgPanel).lerp(new THREE.Color("#465352"), 0.31)
      : new THREE.Color(this.venue.background);
    this.scene.background = haze;
    this.scene.fog = new THREE.FogExp2(haze, this.venue.fog);
    this.dirty = true;
  }
  private resize() {
    if (this.renderer.xr.isPresenting) return;
    const { width, height } = this.host.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.fov = width / height < 1.4 ? 61 : 43;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }
  sync(
    project: Project,
    selected: string,
    playing: boolean,
    status?: string,
    file?: string,
  ) {
    this.playing = playing;
    for (const [id, entry] of this.speakers) {
      if (!project.tracks.some((t) => t.id === id)) {
        this.scene.remove(entry.group);
        disposeTree(entry.group);
        this.speakers.delete(id);
      }
    }
    for (const track of project.tracks) {
      let speaker = this.speakers.get(track.id);
      if (!speaker) {
        speaker = createSpeaker(track);
        this.speakers.set(track.id, speaker);
        this.scene.add(speaker.group);
      }
      speaker.group.position.set(...track.position);
      speaker.group.rotation.y = Math.atan2(
        -track.position[0],
        -track.position[2],
      );
      speaker.ring.visible = selected === track.id;
      if (!playing) speaker.meter.scale.y = 0.025;
      speaker.cabinet.material.color
        .set(track.color)
        .multiplyScalar(isAudible(track, project.tracks) ? 1 : 0.4);
    }
    const track = project.tracks.find((t) => t.id === selected);
    this.track = track;
    for (const [rail, handle] of this.handles) {
      handle.visible = !!track;
      if (track)
        handle.position.x =
          -0.29 +
          (0.72 * track[rail]) / (rail === "volume" ? 1.5 : track.duration);
    }
    if (this.waveId !== selected) {
      this.waveId = selected;
      const audio = track && this.events.buffer(track.id);
      let points: THREE.Vector3[] = [];
      if (audio && track) {
        const peaks = waveformPeaks(audio, 96);
        const norm = Math.max(0.05, ...peaks);
        points = Array.from(peaks, (peak, i) => {
          const x = (i / (peaks.length - 1 || 1) - 0.5) * 0.88;
          return [
            v(x, (-peak / norm) * 0.053, 0),
            v(x, (peak / norm) * 0.053, 0),
          ];
        }).flat();
        (this.wave.material as THREE.LineBasicMaterial).color.set(track.color);
      }
      this.wave.geometry.dispose();
      this.wave.geometry = new THREE.BufferGeometry().setFromPoints(points);
      this.wave.visible = !!points.length;
    }
    this.writeStatus(
      status ||
        (track
          ? track.name +
            "   " +
            Math.round(track.volume * 100) +
            "%    " +
            track.start.toFixed(2) +
            "–" +
            track.end.toFixed(2) +
            " s    @ " +
            track.offset.toFixed(2)
          : "Add audio to the studio"),
    );
    this.writeShelf(file || "Find audio in your library");
    this.labels.get("play")?.(playing ? "Pause" : "Play");
    this.labels.get("mute")?.(track?.mute ? "Unmute" : "Mute");
    this.labels.get("solo")?.(track?.solo ? "Unsolo" : "Solo");
    this.dirty = true;
  }
  setGear(state: RoomGearState) {
    this.gear?.update(state);
    this.dirty = true;
  }
  setBooth(state: BoothState) {
    if (this.booth?.setState(state)) this.dirty = true;
  }

  private releaseControl(id: number) {
    const release = this.releases.get(id);
    if (!release) return;
    this.releases.delete(id);
    release();
    this.dirty = true;
  }

  private pick(pointer: number): Grab | undefined {
    const targets = [
      ...(this.booth?.targets.keys() ?? this.controlTargets.keys()),
      ...(this.gear?.targets.keys() ?? []),
      ...Array.from(this.speakers.values(), (s) => s.group),
    ];
    const hit = this.ray.intersectObjects(targets, true)[0];
    if (!hit) return;
    for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) {
      const control = this.booth?.targets.get(o) ?? this.gear?.targets.get(o);
      if (control) {
        this.releaseControl(pointer);
        const release = control();
        if (release) this.releases.set(pointer, release);
        this.dirty = true;
        return;
      }
      const button = this.controlTargets.get(o);
      if (button && "command" in button) {
        this.events.command(button.command);
        return;
      }
      if (button && "rail" in button && this.track) {
        const normal = v(0, 0, 1).transformDirection(this.editor.matrixWorld);
        return {
          id: this.track.id,
          distance: hit.distance,
          rail: button.rail,
          shift: v(0, 0, 0),
          plane: new THREE.Plane().setFromNormalAndCoplanarPoint(
            normal,
            hit.point,
          ),
          last: {},
        };
      }
      for (const [id, speaker] of this.speakers) {
        if (o !== speaker.group) continue;
        this.events.select(id);
        return {
          id,
          distance: hit.distance,
          shift: speaker.group.position.clone().sub(hit.point),
          plane: new THREE.Plane().setFromNormalAndCoplanarPoint(
            this.camera.getWorldDirection(new THREE.Vector3()),
            hit.point,
          ),
          last: { position: speaker.group.position.toArray() },
        };
      }
    }
  }
  private move(grab: Grab, point: THREE.Vector3) {
    if (grab.rail && this.track?.id === grab.id) {
      const hit = this.ray.ray.intersectPlane(grab.plane, new THREE.Vector3());
      if (!hit) return;
      const fraction = clamp(
        (this.editor.worldToLocal(hit).x + 0.29) / 0.72,
        0,
        1,
      );
      grab.last = {
        [grab.rail]:
          fraction * (grab.rail === "volume" ? 1.5 : this.track.duration),
      };
    } else if (!grab.rail) {
      point.add(grab.shift).clamp(v(-3.4, 0.25, -4), v(3.4, 3, 2));
      grab.last = { position: point.toArray() };
    }
    this.events.drag(grab.id, grab.last, false);
  }
  private finish(grab: Grab) {
    this.events.drag(grab.id, grab.last, true);
  }
  private desktopRay(e: PointerEvent) {
    const rect = this.host.getBoundingClientRect();
    this.camera.updateWorldMatrix(true, false);
    this.ray.setFromCamera(
      new THREE.Vector2(
        (2 * (e.clientX - rect.left)) / rect.width - 1,
        1 - (2 * (e.clientY - rect.top)) / rect.height,
      ),
      this.camera,
    );
  }
  private pointerDown = (e: PointerEvent) => {
    if (
      this.renderer.xr.isPresenting ||
      this.pointerId !== undefined ||
      e.button !== 0
    )
      return;
    this.desktopRay(e);
    this.desktopGrab = this.pick(-1);
    if (this.desktopGrab || this.releases.has(-1)) {
      this.pointerId = e.pointerId;
      this.renderer.domElement.setPointerCapture(e.pointerId);
    }
  };
  private pointerMove = (e: PointerEvent) => {
    if (!this.desktopGrab || this.pointerId !== e.pointerId) return;
    this.desktopRay(e);
    const point = this.ray.ray.intersectPlane(
      this.desktopGrab.plane,
      new THREE.Vector3(),
    );
    if (point) this.move(this.desktopGrab, point);
  };
  private pointerEnd = (e: PointerEvent) => {
    if (this.pointerId !== e.pointerId) return;
    if (this.desktopGrab) this.finish(this.desktopGrab);
    this.releaseControl(-1);
    this.desktopGrab = undefined;
    this.pointerId = undefined;
  };
  private clearKeys = () => { this.keys.clear(); };
  private keyDown = (event: KeyboardEvent) => {
    if (!this.walking || this.session || event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === "escape") this.setDesktopWalking(false);
    else if ([
      "w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "pageup", "pagedown",
    ].includes(key))
      this.keys.add(key);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  private keyUp = (event: KeyboardEvent) => {
    this.keys.delete(event.key.toLowerCase());
  };
  private publishPose(position: THREE.Vector3, orientation: THREE.Quaternion) {
    this.events.listener({
      position: position.toArray(),
      forward: v(0, 0, -1).applyQuaternion(orientation).toArray(),
      up: v(0, 1, 0).applyQuaternion(orientation).toArray(),
    });
  }
  private publishDesktopPose() {
    this.publishPose(this.camera.getWorldPosition(v(0, 0, 0)),
      this.camera.getWorldQuaternion(new THREE.Quaternion()));
  }
  private translateRig(strafe: number, forward: number, yaw: number, seconds: number, head: THREE.Vector3) {
    if (!strafe && !forward) return;
    const target = moveOnFloor(this.venue, head, planarMovement(strafe, forward, yaw, seconds, this.pace));
    this.rig.position.x += target.x - head.x;
    this.rig.position.z += target.z - head.z;
    this.rig.position.y = floorHeight(this.venue, target.z);
  }
  private walkDesktop(seconds: number) {
    if (!this.walking || this.desktopGrab || !this.keys.size) return;
    const pressed = (key: string) => Number(this.keys.has(key));
    const forward = Math.max(pressed("w"), pressed("arrowup")) - Math.max(pressed("s"), pressed("arrowdown"));
    const strafe = pressed("d") - pressed("a");
    const turn = pressed("arrowleft") - pressed("arrowright");
    const look = pressed("pageup") - pressed("pagedown");
    const angle = (this.pace === "gentle" ? 0.95 : 1.65) * seconds;
    this.rig.rotation.y += turn * angle;
    this.camera.rotation.x = clamp(this.camera.rotation.x + look * angle, -1.1, 1.1);
    this.translateRig(strafe, forward, this.rig.rotation.y, seconds, this.rig.position);
    this.publishDesktopPose();
    this.dirty = true;
  }
  private updateHeadsetListener(frame: XRFrame | undefined, seconds: number) {
    const space = this.renderer.xr.getReferenceSpace();
    const pose = frame && space ? frame.getViewerPose(space) : null;
    if (!pose) return;
    const { position, orientation } = pose.transform;
    const head = v(position.x, position.y, position.z);
    const rotation = new THREE.Quaternion(orientation.x, orientation.y, orientation.z, orientation.w);
    if (this.session && this.locomotion !== "off") {
      const sources = Array.from(this.session.inputSources).flatMap((source) =>
        source.gamepad && source.gamepad.axes.length >= 2 && source.targetRayMode === "tracked-pointer"
          ? [{ handedness: source.handedness, axes: source.gamepad.axes }] : [],
      );
      const input = roomSticks(sources);
      if (this.grabs.size) {
        this.snapHeld = Math.abs(input.turn) > 0.28;
      } else {
        const step = snapTurn(input.turn, this.snapHeld);
        this.snapHeld = step.held;
        if (step.angle) {
          const yaw = this.rig.rotation.y + step.angle;
          const next = turnAroundHead(this.rig.position, head, this.rig.rotation.y, yaw);
          this.rig.position.set(next.x, this.rig.position.y, next.z);
          this.rig.rotation.y = yaw;
        }
        if (this.locomotion === "walk") {
          const worldForward = v(0, 0, -1).applyQuaternion(rotation).applyQuaternion(this.rig.quaternion);
          const heading = Math.hypot(worldForward.x, worldForward.z) > 0.04
            ? Math.atan2(-worldForward.x, -worldForward.z) : this.rig.rotation.y;
          this.translateRig(input.strafe, input.forward, heading, seconds, this.rig.localToWorld(head.clone()));
        }
      }
    }
    this.publishPose(this.rig.localToWorld(head), rotation.premultiply(this.rig.quaternion));
  }
  private frame = (now: DOMHighResTimeStamp, xrFrame?: XRFrame) => {
    const seconds = this.frameTime ? clamp((now - this.frameTime) / 1_000, 0, 0.05) : 0;
    this.frameTime = now;
    if (now - this.lastMeter >= (this.reducedMotion.matches ? 250 : 65)) {
      this.lastMeter = now;
      if (this.gear?.readMeters(this.events.level)) this.dirty = true;
      if (this.playing) {
        for (const [id, speaker] of this.speakers)
          speaker.meter.scale.y = Math.max(0.025, this.events.level(id));
        this.dirty = true;
      }
    }
    if (this.renderer.xr.isPresenting) {
      this.updateHeadsetListener(xrFrame, seconds);
      for (const [i, grab] of this.grabs) {
        const controller = this.controllers[i];
        controller.updateWorldMatrix(true, false);
        this.ray.setFromXRController(controller);
        this.move(grab, this.ray.ray.at(grab.distance, new THREE.Vector3()));
      }
    } else {
      this.walkDesktop(seconds);
      if (!this.dirty) return;
    }
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  };
  async enter() {
    if (!navigator.xr)
      throw new Error("This browser has no WebXR headset support.");
    if (this.ended || this.entering || this.session) return;
    this.entering = true;
    let session: XRSession | undefined;
    try {
      session = await navigator.xr.requestSession("immersive-vr", {
        requiredFeatures: ["local-floor"],
      });
      if (this.ended) {
        await session.end();
        return;
      }
      const current = session;
      this.session = current;
      const where = this.camera.position.clone(), orientation = this.camera.quaternion.clone();
      const rigPosition = this.rig.position.clone(), rigOrientation = this.rig.quaternion.clone();
      this.clearKeys();
      this.frameTime = 0;
      this.snapHeld = true;
      this.placeAtEntrance();
      this.navigation.setImmersive(true);
      current.addEventListener("end", () => {
        if (this.session !== current) return;
        this.session = undefined;
        for (const grab of this.grabs.values()) this.finish(grab);
        this.grabs.clear();
        for (const pointer of this.releases.keys()) this.releaseControl(pointer);
        if (this.ended) return;
        this.frameTime = 0;
        this.rig.position.copy(rigPosition);
        this.rig.quaternion.copy(rigOrientation);
        this.camera.position.copy(where);
        this.camera.quaternion.copy(orientation);
        this.navigation.setImmersive(false);
        queueMicrotask(() => {
          if (!this.ended) this.resize();
        });
        if (this.walking) this.publishDesktopPose();
        else this.events.listener();
        this.events.immersive(false);
      }, { once: true });
      await this.renderer.xr.setSession(current);
      if (!this.ended && this.session === current) this.events.immersive(true);
    } catch (error) {
      if (session && this.session === session) await session.end().catch(() => undefined);
      throw error;
    } finally {
      this.entering = false;
    }
  }
  leave() {
    return this.session?.end();
  }
  dispose() {
    this.ended = true;
    for (const pointer of this.releases.keys()) this.releaseControl(pointer);
    if (this.session) {
      void this.leave()?.catch(() => undefined);
      this.events.immersive(false);
    }
    if (this.walking || this.session) this.events.listener();
    window.removeEventListener("blur", this.clearKeys);
    this.observer.disconnect();
    this.renderer.setAnimationLoop(null);
    disposeTree(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.navigation.root.remove();
  }
}
