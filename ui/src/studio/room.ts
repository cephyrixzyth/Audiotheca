import * as THREE from "three";
import type { ThemeTokens } from "../themes/types";
import type { Pose } from "./audio";
import type { Command } from "./commands";
import { floorHeight, moveOnFloor, planarMovement, roomSticks, snapTurn, turnAroundHead,
  type HeadsetLocomotion, type WalkPace } from "./roomMotion";
import { buildVenue, STUDIO_VENUES, VENUE_IDS, type VenueId, type VenueProfile } from "./roomVenues";
import { studioArchitecture } from "./venueControlRoom";
import { VenueFx } from "./venueAtmosphere";
import { roomNavigation, roomPreferences, saveRoomPreferences, type DesktopEyeHeight } from "./roomNavigation";
import type { GearSkins } from "../themes/gear";
import { finishColors, roomFinish } from "./roomFinish";
import { GEAR_KEY, RoomGearMesh, type RoomGearActions, type RoomGearState, type RoomMeshBuilder } from "./roomGearMesh";
import { DjBooth, type BoothActions, type BoothState } from "./dj/booth";
import { box, disposeTree, finished, lettering, surfaceTextures, v } from "./roomDraw";
import { applyReflections, configureRenderer, studioEnvironment } from "./roomRender";
import { bakeStatic } from "./roomBake";
import { SpeakerField } from "./roomSpeakers";
import { MixStation, type Rail } from "./roomStation";
import { clamp } from "./session";
import type { Project, Track } from "./session";

/** One frame at 60 Hz. Anything a frame takes past this is render cost. */
const FRAME_BUDGET_MS = 1_000 / 60;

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
type Grab = {
  id: string;
  distance: number;
  shift: THREE.Vector3;
  plane: THREE.Plane;
  rail?: Rail;
  last: Partial<Track>;
};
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
  private speakers: SpeakerField;
  private station: MixStation;
  private fx = new VenueFx();
  private environment: THREE.Texture;
  private track?: Track;
  private gear?: RoomGearMesh;
  private skinned = new Set<string>();
  private textures = surfaceTextures();
  private booth?: DjBooth;
  private releases = new Map<number, () => void>();
  private orbit?: { x: number; y: number };
  private view = { yaw: 0, pitch: 0, distance: 0, target: new THREE.Vector3() };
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
  private lastFx = 0;
  private renderCost = 0;
  /** rAF time of the frame that last rendered, while the frame after it has not run yet. */
  private renderedAt = 0;
  private programme = 0;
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
    configureRenderer(this.renderer);
    this.environment = studioEnvironment(this.renderer);
    const canvas = this.renderer.domElement;
    canvas.setAttribute(
      "aria-label",
      "3D mixing room. Select or drag speakers, or drag empty space to look around; double-click to reset the view. All mix controls are also available below.",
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
    this.navigation.showVenue();
    this.navigation.locomotion.value = locomotion;
    this.navigation.pace.value = pace;
    this.navigation.eyeHeight.value = eyeHeight;
    this.scene.background = new THREE.Color("#23383b");
    this.scene.fog = new THREE.FogExp2("#23383b", 0.03);
    this.overview();
    this.roomKey.position.set(-2.5, 4, 2);
    this.scene.add(this.roomFill, this.roomKey);

    this.station = new MixStation(this.scene);
    this.station.setVenue(this.venue.label);
    this.speakers = new SpeakerField(this.scene, (z) => floorHeight(this.venue, z),
      (group) => applyReflections(group, this.environment, this.venue.lighting.reflections * 2));
    // Gear keys share the station's themed key finish so the whole mix position reads as one set,
    // and parts wearing a gear skin get its paint.
    const gearBox: RoomMeshBuilder["box"] = (parent, size, at, color, radius, surface) =>
      box(parent, size, at, color === GEAR_KEY ? this.station.keyFinish
        : surface ? finished(color, this.textures.get(surface))
        : this.skinned.has(color) ? finished(color) : color, radius);
    const builder: RoomMeshBuilder = { box: gearBox, lettering, dispose: disposeTree, texture: (surface) => this.textures.get(surface) };
    if (this.events.gear) {
      this.gear = new RoomGearMesh(this.scene, builder, this.events.gear);
    }
    if (this.events.dj) {
      this.station.root.visible = this.speakers.floor.visible = false;
      this.booth = new DjBooth(this.scene, builder, this.events.dj);
      canvas.setAttribute("aria-label", "3D DJ booth. Select decks, cues, loops, and crossfade positions.");
    }
    for (let i = 0; i < 2; i++) {
      const controller = this.renderer.xr.getController(i);
      const beam = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([v(0, 0, 0), v(0, 0, -3.6)]),
        new THREE.LineBasicMaterial({
          color: "#7ddbc5",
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
    canvas.addEventListener("dblclick", this.resetView);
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
    if (this.ended || !STUDIO_VENUES[id] || this.venue.id === id) return;
    this.venue = STUDIO_VENUES[id];
    this.navigation.venue.value = id;
    this.navigation.showVenue();
    this.station.setVenue(this.venue.label);
    this.savePreferences();
    this.rebuildVenue();
    // In a headset the new venue starts at its entrance; the desktop view follows the old mode.
    if (this.session) {
      this.placeAtEntrance();
      this.dirty = true;
    } else if (this.walking) this.resetWalk();
    else this.overview();
  }
  private stepVenue(step: number) {
    const index = VENUE_IDS.indexOf(this.venue.id);
    this.setVenue(VENUE_IDS[(index + step + VENUE_IDS.length) % VENUE_IDS.length]);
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
  /** Frames the mix position and the venue behind it from over the listener's shoulder. */
  private overview() {
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    const depth = Math.max(0, this.venue.bounds.maxZ - 3.8);
    const eye = v(0, 2.2 + depth * 0.19, 2.65 + depth * 0.7);
    const target = v(0, 1.22, this.venue.stage?.front ?? -1.9);
    const offset = eye.clone().sub(target);
    this.view = {
      target,
      distance: offset.length(),
      yaw: Math.atan2(offset.x, offset.z),
      pitch: Math.asin(offset.y / offset.length()),
    };
    this.applyView();
  }
  private applyView() {
    const { yaw, pitch, distance, target } = this.view;
    this.camera.position.set(
      target.x + Math.sin(yaw) * Math.cos(pitch) * distance,
      target.y + Math.sin(pitch) * distance,
      target.z + Math.cos(yaw) * Math.cos(pitch) * distance,
    );
    this.camera.lookAt(target);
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
    const light = this.venue.lighting;
    this.roomFill.color.set(light.sky);
    this.roomFill.groundColor.set(light.ground);
    this.roomFill.intensity = light.fill;
    this.roomKey.color.set(light.key);
    this.roomKey.intensity = light.keyLevel;
    this.renderer.toneMappingExposure = light.exposure;
    const invalidate = () => { this.dirty = true; };
    this.fx = new VenueFx();
    this.architecture = control ? studioArchitecture(id, tokens, invalidate, this.fx)
      : buildVenue(this.venue, tokens.accent, tokens.bgPanel, invalidate, this.fx);
    bakeStatic(this.architecture);
    this.scene.add(this.architecture);
    this.station.setTheme(tokens);
    this.speakers.setAccent(tokens.accent);
    applyReflections(this.scene, this.environment, light.reflections * 2);
    const haze = control
      ? new THREE.Color(tokens.bgPanel).lerp(new THREE.Color("#2c3533"), 0.45)
      : new THREE.Color(this.venue.background);
    this.scene.background = haze;
    this.scene.fog = new THREE.FogExp2(haze, this.venue.fog);
    this.dirty = true;
  }
  /**
   * Desktop renders that keep the main thread busy (integrated or software GPUs)
   * lower the canvas resolution in steps, and recover it when frames are cheap
   * again, so the rest of Studio stays responsive. Headsets manage their own
   * framebuffer scale.
   */
  private adaptResolution(milliseconds: number) {
    this.renderCost = this.renderCost * 0.8 + milliseconds * 0.2;
    const full = Math.min(window.devicePixelRatio, 2);
    const current = this.renderer.getPixelRatio();
    let next = current;
    if (this.renderCost > 22 && current > full * 0.5) next = Math.max(full * 0.5, current * 0.8);
    else if (this.renderCost < 6 && current < full) next = Math.min(full, current * 1.25);
    if (Math.abs(next - current) < 0.01) return;
    this.renderCost = 12;
    this.renderer.setPixelRatio(next);
    this.resize();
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
    this.speakers.sync(project, selected, playing);
    const track = project.tracks.find((t) => t.id === selected);
    this.track = track;
    this.station.sync(track, selected, playing, () => track && this.events.buffer(track.id), status, file);
    this.dirty = true;
  }
  setGear(state: RoomGearState) {
    this.gear?.update(state);
    this.dirty = true;
  }
  /** The gear skins in use (see themes/gear.ts); the desk, rack, instrument and DJ booth take their looks. */
  setGearSkins(gear: GearSkins) {
    const finish = roomFinish(gear);
    this.skinned = finishColors(finish);
    // The last skins' pictures are dropped once nothing wears them.
    const previous = this.textures;
    this.textures = surfaceTextures();
    this.station.setSkin(finish.console);
    this.gear?.setFinish(finish);
    this.booth?.setFinish(finish);
    previous.clear();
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
      ...(this.booth?.targets.keys() ?? this.station.targets.keys()),
      ...(this.gear?.targets.keys() ?? []),
      ...this.speakers.objects(),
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
      const button = this.booth ? undefined : this.station.targets.get(o);
      if (button && "venue" in button) {
        this.stepVenue(button.venue);
        return;
      }
      if (button && "command" in button) {
        this.events.command(button.command);
        return;
      }
      if (button && "rail" in button && this.track) {
        const normal = this.station.editorNormal();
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
      for (const [id, speaker] of this.speakers.speakers) {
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
          // Nothing to report until the speaker moves: a click only selects it.
          last: {},
        };
      }
    }
  }
  private move(grab: Grab, point: THREE.Vector3) {
    if (grab.rail && this.track?.id === grab.id) {
      const hit = this.ray.ray.intersectPlane(grab.plane, new THREE.Vector3());
      if (!hit) return;
      const fraction = clamp(this.station.railFraction(hit), 0, 1);
      grab.last = {
        [grab.rail]:
          fraction * (grab.rail === "volume" ? 1.5 : this.track.duration),
      };
    } else if (!grab.rail) {
      point.add(grab.shift).clamp(v(-3.4, 0.25, -4), v(3.4, 3, 2));
      grab.last = { position: point.toArray() };
      const speaker = this.speakers.speakers.get(grab.id);
      if (speaker) {
        this.speakers.place(speaker, grab.last.position!);
        this.dirty = true;
      }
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
    // Dragging empty space looks around: it orbits the mix position, or turns the head while walking.
    if (!this.desktopGrab && !this.releases.has(-1)) this.orbit = { x: e.clientX, y: e.clientY };
    this.pointerId = e.pointerId;
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };
  private look(e: PointerEvent) {
    if (!this.orbit) return;
    const dx = (e.clientX - this.orbit.x) / Math.max(1, this.host.clientWidth);
    const dy = (e.clientY - this.orbit.y) / Math.max(1, this.host.clientHeight);
    this.orbit = { x: e.clientX, y: e.clientY };
    if (this.walking) {
      this.rig.rotation.y += dx * 2.4;
      this.camera.rotation.x = clamp(this.camera.rotation.x + dy * 1.6, -1.1, 1.1);
      this.publishDesktopPose();
    } else {
      this.view.yaw = clamp(this.view.yaw - dx * 2.6, -1.25, 1.25);
      this.view.pitch = clamp(this.view.pitch + dy * 1.4, 0.05, 1.2);
      this.applyView();
    }
    this.dirty = true;
  }
  private resetView = () => {
    if (!this.walking && !this.renderer.xr.isPresenting) this.overview();
  };
  private pointerMove = (e: PointerEvent) => {
    if (this.pointerId !== e.pointerId) return;
    if (this.orbit) return this.look(e);
    if (!this.desktopGrab) return;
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
    this.orbit = undefined;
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
    const gap = this.frameTime ? now - this.frameTime : 0;
    this.frameTime = now;
    // The GPU finishes a frame after render() returns, so a slow GPU shows up as a late
    // next frame rather than in render()'s own time. Charge that delay to the render.
    if (this.renderedAt && !this.renderer.xr.isPresenting) this.adaptResolution(Math.max(0, gap - FRAME_BUDGET_MS));
    this.renderedAt = 0;
    // Slow renders (software or weak GPUs) stretch the cadence so the rest of Studio keeps
    // at least two thirds of the main thread while the mix plays.
    const cadence = this.reducedMotion.matches ? 250 : clamp(this.renderCost * 3, 65, 250);
    if (now - this.lastMeter >= cadence) {
      this.lastMeter = now;
      if (this.gear?.readMeters(this.events.level)) this.dirty = true;
      if (this.playing) {
        this.speakers.meters(this.events.level);
        this.programme = this.speakers.programme(this.events.level);
        this.dirty = true;
      }
    }
    // Venue lights follow the mix. A headset renders every frame anyway; on desktop they
    // share the meters' cadence so playback adds no extra renders. Reduced motion keeps them still.
    const fxInterval = this.renderer.xr.isPresenting ? 0 : cadence;
    if (now - this.lastFx >= fxInterval) {
      const animate = this.playing && !this.reducedMotion.matches;
      if (this.fx.update(animate ? this.programme : 0, (now - (this.lastFx || now)) / 1_000, animate)) this.dirty = true;
      this.lastFx = now;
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
    const started = performance.now();
    // Cleared before the render: a resolution step below resizes the canvas, which
    // empties it, and has to leave the room marked for another draw.
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
    if (!this.renderer.xr.isPresenting) {
      this.adaptResolution(performance.now() - started);
      this.renderedAt = now;
    }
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
      const enteredVenue = this.venue.id;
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
        // A venue chosen in the headset has different walls, so re-frame rather than restore.
        if (this.venue.id !== enteredVenue) {
          if (this.walking) this.resetWalk();
          else this.overview();
        }
        // After the renderer's own end handler, which runs later than this one and is
        // what stops presenting: resize() does nothing while the headset still presents.
        setTimeout(() => {
          if (!this.ended) this.resize();
        }, 0);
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
    this.textures.clear();
    this.environment.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.navigation.root.remove();
  }
}
