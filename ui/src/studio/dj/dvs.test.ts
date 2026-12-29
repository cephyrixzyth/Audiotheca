import { describe, expect, it } from "vitest";
import { readTimecode, TimecodeFollower, timecodeTone } from "./dvs";

describe("timecode vinyl", () => {
  it("reads speed and direction from the stereo tone", () => {
    for (const speed of [1, 0.92, 1.08, 0.5, -1, -0.3]) {
      const { left, right } = timecodeTone(1000, speed, 48_000, 2048, 0.4, 1.3);
      const reading = readTimecode(left, right, 48_000, 1000);
      expect(reading.locked).toBe(true);
      expect(reading.speed).toBeCloseTo(speed, 2);
    }
  });

  it("ignores silence and noise below the threshold", () => {
    const silent = readTimecode(new Float32Array(1024), new Float32Array(1024), 48_000, 1000);
    expect(silent).toMatchObject({ locked: false, speed: 0 });
  });

  it("follows the record: plays forward, pauses when stopped or backwards", () => {
    const follower = new TimecodeFollower();
    const at = (speed: number) => {
      const { left, right } = timecodeTone(2000, speed, 44_100, 2048);
      return follower.update(readTimecode(left, right, 44_100, 2000));
    };
    let action = at(1);
    for (let i = 0; i < 5; i++) action = at(1);
    expect(action.play).toBe(true);
    expect(action.rate).toBeCloseTo(1, 1);
    for (let i = 0; i < 4; i++) action = follower.update({ speed: 0, level: 0, locked: false });
    expect(action.play).toBe(false);
    for (let i = 0; i < 4; i++) action = at(-1);
    expect(action).toMatchObject({ play: false, reverse: true });
  });
});
