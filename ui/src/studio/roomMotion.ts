import { clamp } from "./session";

export type FloorPoint = { x: number; z: number };
export type FloorRect = { minX: number; maxX: number; minZ: number; maxZ: number };
export type RoomFloor = {
  bounds: FloorRect;
  obstacles: readonly FloorRect[];
  stage?: { front: number; ramp: number; height: number };
};

export type HeadsetLocomotion = "walk" | "snap" | "off";

const clearance = 0.22;
export type WalkPace = "normal" | "gentle";

const walkSpeed: Record<WalkPace, number> = { normal: 1.8, gentle: 0.9 };

export function floorHeight(floor: RoomFloor, z: number) {
  const stage = floor.stage;
  return stage ? stage.height * clamp((stage.front + stage.ramp - z) / stage.ramp, 0, 1) : 0;
}

export function planarMovement(
  strafe: number, forward: number, yaw: number, seconds: number, pace: WalkPace = "normal",
): FloorPoint {
  const distance = walkSpeed[pace] * clamp(seconds, 0, 0.05) / Math.max(1, Math.hypot(strafe, forward));
  return rotate({ x: strafe * distance, z: -forward * distance }, yaw);
}

function penetration(rect: FloorRect, x: number, z: number) {
  return Math.min(x - rect.minX, rect.maxX - x, z - rect.minZ, rect.maxZ - z) + clearance;
}

export function moveOnFloor(floor: RoomFloor, from: FloorPoint, delta: FloorPoint): FloorPoint {
  const { bounds, obstacles } = floor;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(delta.x), Math.abs(delta.z)) / clearance));
  let { x, z } = from;
  for (let step = 0; step < steps; step++) {
    const nextX = clamp(x + delta.x / steps, bounds.minX + clearance, bounds.maxX - clearance);
    const nextZ = clamp(z + delta.z / steps, bounds.minZ + clearance, bounds.maxZ - clearance);
    // Evaluate axes in sequence so an angled approach slides along the obstruction.
    if (!obstacles.some((rect) => penetration(rect, nextX, z) > Math.max(0, penetration(rect, x, z))))
      x = nextX;
    if (!obstacles.some((rect) => penetration(rect, x, nextZ) > Math.max(0, penetration(rect, x, z))))
      z = nextZ;
  }
  return { x, z };
}

function rotate(offset: FloorPoint, yaw: number): FloorPoint {
  const cosine = Math.cos(yaw), sine = Math.sin(yaw);
  return { x: offset.x * cosine + offset.z * sine, z: offset.z * cosine - offset.x * sine };
}

export function turnAroundHead(rig: FloorPoint, head: FloorPoint, current: number, next: number): FloorPoint {
  const before = rotate(head, current), after = rotate(head, next);
  return { x: rig.x + before.x - after.x, z: rig.z + before.z - after.z };
}

type StickSource = { handedness: string; axes: readonly number[] };

function stick(source: StickSource | undefined, axis: number) {
  // xr-standard reserves axes 0/1 for the trackpad and 2/3 for the thumbstick.
  const axes = source?.axes ?? [];
  return clamp(axes[(axes.length >= 4 ? 2 : 0) + axis] || 0, -1, 1);
}

function deadZone(axis: number) {
  return axis === 0 ? 0 : Math.sign(axis) * clamp((Math.abs(axis) - 0.2) / 0.8, 0, 1) || 0;
}

export function roomSticks(sources: readonly StickSource[]) {
  const move = sources.find((source) => source.handedness === "left")
    ?? sources.find((source) => source.handedness !== "right")
    ?? sources[0];
  const turn = sources.find((source) => source !== move && source.handedness === "right")
    ?? sources.find((source) => source !== move)
    ?? move;
  return {
    strafe: move === turn ? 0 : deadZone(stick(move, 0)),
    forward: deadZone(-stick(move, 1)),
    turn: stick(turn, 0),
  };
}

export function snapTurn(axis: number, held: boolean) {
  if (Math.abs(axis) <= 0.28) return { angle: 0, held: false };
  if (held || Math.abs(axis) < 0.68) return { angle: 0, held };
  return { angle: -Math.sign(axis) * Math.PI / 6, held: true };
}
