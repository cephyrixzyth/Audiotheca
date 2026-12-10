import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { VenueFx, pulseLight } from "./venueAtmosphere";
import { STUDIO_VENUES, VENUE_IDS, buildVenue } from "./roomVenues";
import { bakeStatic } from "./roomBake";

describe("venue atmosphere", () => {
  it("rides the programme level while playing and settles once when stopped", () => {
    const fx = new VenueFx();
    const light = new THREE.PointLight("#fff", 10);
    pulseLight(fx, light);
    const resting = light.intensity;
    expect(fx.update(1, 0.1, true)).toBe(true);
    expect(light.intensity).toBeGreaterThan(resting);
    expect(fx.update(0, 0.1, false)).toBe(true);
    expect(light.intensity).toBeCloseTo(resting);
    // An idle room does not ask for more renders.
    expect(fx.update(0, 0.1, false)).toBe(false);
  });

  it("gives every built venue reactive lighting and its own mood", () => {
    for (const id of VENUE_IDS) {
      const profile = STUDIO_VENUES[id];
      expect(profile.lighting.exposure).toBeGreaterThan(0.8);
      if (id === "control-room") continue;
      const fx = new VenueFx();
      buildVenue(profile, "#4cc6b1", "#242927", undefined, fx);
      expect(fx.size, id).toBeGreaterThan(2);
    }
  });

  it("puts a video wall on every performance stage", () => {
    for (const id of ["live-stage", "outdoor", "club", "theater"] as const) {
      const room = buildVenue(STUDIO_VENUES[id], "#4cc6b1", "#242927");
      expect(room.getObjectByName("LED video wall"), id).toBeDefined();
    }
  });
});

describe("static venue baking", () => {
  it("merges shared finishes into fewer draw calls and keeps live materials and landmarks", () => {
    const fx = new VenueFx();
    const room = buildVenue(STUDIO_VENUES.club, "#4cc6b1", "#242927", undefined, fx);
    const meshes = () => {
      let count = 0;
      room.traverse((object) => { if (object instanceof THREE.Mesh) count++; });
      return count;
    };
    const live = new Set<THREE.Material>();
    room.traverse((object) => {
      if (object instanceof THREE.Mesh && (object.material as THREE.Material).userData.live) live.add(object.material);
    });
    const before = meshes();
    const result = bakeStatic(room);
    expect(meshes()).toBeLessThan(before / 2);
    expect(result.after).toBeLessThan(result.before);
    const remaining = new Set<THREE.Material>();
    room.traverse((object) => { if (object instanceof THREE.Mesh) remaining.add(object.material as THREE.Material); });
    for (const material of live) expect(remaining.has(material)).toBe(true);
    expect(room.getObjectByName("DJ booth")).toBeDefined();
  });
});
