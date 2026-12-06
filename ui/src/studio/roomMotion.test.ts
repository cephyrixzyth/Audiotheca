import { describe, expect, it } from "vitest";
import {
  floorHeight, moveOnFloor, planarMovement, roomSticks, snapTurn, turnAroundHead,
  type RoomFloor,
} from "./roomMotion";
import { STUDIO_VENUES, buildVenue } from "./roomVenues";

const floor: RoomFloor = {
  bounds: { minX: -4, maxX: 4, minZ: -4, maxZ: 4 },
  obstacles: [{ minX: -0.75, maxX: 0.75, minZ: -1, maxZ: -0.5 }],
};

describe("studio room locomotion", () => {
  it("moves relative to the listener without boosting diagonal speed", () => {
    expect(planarMovement(0, 1, 0, 0.05)).toEqual({ x: 0, z: expect.closeTo(-0.09) });
    const diagonal = planarMovement(1, 1, Math.PI / 2, 0.05);
    expect(diagonal.x).toBeLessThan(0);
    expect(diagonal.z).toBeLessThan(0);
    expect(Math.hypot(diagonal.x, diagonal.z)).toBeCloseTo(0.09);
    expect(planarMovement(0, 1, 0, 4)).toEqual({ x: 0, z: expect.closeTo(-0.09) });
  });

  it("reduces translation at a gentle pace with the same diagonal cap", () => {
    const normal = planarMovement(1, 1, 0, 0.05, "normal");
    const gentle = planarMovement(1, 1, 0, 0.05, "gentle");
    expect(Math.hypot(gentle.x, gentle.z)).toBeCloseTo(Math.hypot(normal.x, normal.z) / 2);
    expect(planarMovement(0, 1, 0, 5, "gentle").z).toBeCloseTo(-0.045);
  });

  it("stops at gear and walls, slides along gear, and lets someone step out of a prop", () => {
    const stopped = moveOnFloor(floor, { x: 0, z: 0 }, { x: 0, z: -3 });
    expect(stopped.z).toBeGreaterThanOrEqual(-0.28);
    const sliding = moveOnFloor(floor, stopped, { x: 0.48, z: -0.8 });
    expect(sliding.x).toBeCloseTo(0.48);
    expect(sliding.z).toBeCloseTo(stopped.z);
    expect(moveOnFloor(floor, { x: 3.6, z: 0 }, { x: 1, z: 0 }).x).toBeCloseTo(3.78);
    expect(moveOnFloor(floor, { x: 0, z: -0.6 }, { x: 0, z: 0.8 }).z).toBeCloseTo(0.2);
  });

  it("uses a continuous stage ramp and reads both handset layouts", () => {
    const ramp = { ...floor, stage: { front: -2, ramp: 1.2, height: 0.3 } };
    expect(floorHeight(ramp, -2.5)).toBe(0.3);
    expect(floorHeight(ramp, -1.4)).toBeCloseTo(0.15);
    expect(floorHeight(ramp, 0)).toBe(0);
    expect(roomSticks([
      { handedness: "right", axes: [0, 0, 0.9, 0] },
      { handedness: "left", axes: [0, 0, 0, -1] },
    ])).toEqual({ strafe: 0, forward: 1, turn: 0.9 });
    expect(roomSticks([{ handedness: "right", axes: [0.9, -1] }]))
      .toEqual({ strafe: 0, forward: 1, turn: 0.9 });
    expect(roomSticks([{ handedness: "none", axes: [0.09, -0.06] }]))
      .toEqual({ strafe: 0, forward: 0, turn: 0.09 });
  });

  it("turns once per stick deflection and pivots around the tracked head", () => {
    const first = snapTurn(0.9, false);
    expect(first).toEqual({ angle: -Math.PI / 6, held: true });
    expect(snapTurn(0.9, first.held)).toEqual({ angle: 0, held: true });
    expect(snapTurn(0.1, true)).toEqual({ angle: 0, held: false });
    const rig = turnAroundHead({ x: 10, z: 8 }, { x: 1, z: 2 }, 0, Math.PI / 2);
    expect(rig.x).toBeCloseTo(9);
    expect(rig.z).toBeCloseTo(11);
  });
});

describe("Studio venue profiles", () => {
  it("blocks the control-room console and lets listeners pass to either side", () => {
    const room = STUDIO_VENUES["control-room"];
    expect(moveOnFloor(room, { x: -0.95, z: -1.9 }, { x: 0, z: -1.5 }).z).toBeGreaterThan(-2.55);
    expect(moveOnFloor(room, { x: -3, z: -1.9 }, { x: 0, z: -1.5 }).z).toBeCloseTo(-3.4);
    expect(moveOnFloor(room, { x: 3, z: -1.9 }, { x: 0, z: -1.5 }).z).toBeCloseTo(-3.4);
  });

  it("builds distinct original geometry and leaves each entry walkable", () => {
    const landmark: Record<Exclude<keyof typeof STUDIO_VENUES, "control-room">, string> = {
      "live-stage": "Live drum kit",
      "outdoor": "Festival PA",
      "club": "DJ booth",
      "rehearsal": "Acoustic gobo",
      "theater": "Broadcast stage",
    };
    expect(Object.keys(STUDIO_VENUES)).toHaveLength(6);
    for (const profile of Object.values(STUDIO_VENUES)) {
      expect(moveOnFloor(profile, profile.spawn, { x: 0.4, z: 0.4 })).toEqual({
        x: expect.closeTo(profile.spawn.x + 0.4), z: expect.closeTo(profile.spawn.z + 0.4),
      });
    }
    for (const [id, name] of Object.entries(landmark)) {
      const room = buildVenue(STUDIO_VENUES[id as keyof typeof landmark], "#4cc6b1", "#242927");
      expect(room.getObjectByName(name)).toBeDefined();
    }
    expect(STUDIO_VENUES.outdoor.bounds.maxZ).toBeGreaterThan(STUDIO_VENUES["control-room"].bounds.maxZ * 2);
  });
});
