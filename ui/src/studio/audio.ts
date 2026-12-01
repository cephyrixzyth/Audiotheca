import { DEMO_DURATION } from "./session";
import type { Point, Voice } from "./session";
import { encodeWav as encodeAny } from "./encode";

export function synthesize(
  context: BaseAudioContext,
  voice: Voice,
): AudioBuffer {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(
    1,
    Math.round(rate * DEMO_DURATION),
    rate,
  );
  const pcm = buffer.getChannelData(0);
  const notes = [55, 65.406, 73.416, 49];
  let noise = 34;
  for (let i = 0; i < pcm.length; i++) {
    const time = i / rate;
    const beat = time / 0.375;
    const part = (beat % 1) * 0.375;
    const base = notes[Math.floor(beat / 8) % 4];
    const frequency =
      voice === "keys" ? base * [4, 5, 6, 7.5][Math.floor(beat) % 4] : base;
    const phase = 2 * Math.PI * frequency * time;
    let sample: number;
    if (voice === "percussion") {
      noise = (Math.imul(1664525, noise) + 1013904223) >>> 0;
      const drum =
        Math.floor(beat) % 4 === 0
          ? Math.sin(45 * part * 2 * Math.PI + 2 * (1 - Math.exp(-35 * part))) *
            Math.exp(-14 * part)
          : 0;
      sample =
        0.5 * drum + 0.16 * (noise / 0x80000000 - 1) * Math.exp(-60 * part);
    } else if (voice === "keys") {
      sample =
        0.29 *
        (Math.sin(phase) + 0.23 * Math.sin(2 * phase)) *
        Math.min(1, part * 150) *
        Math.exp(-8 * part);
    } else {
      sample =
        0.37 *
        (Math.sin(phase) + 0.12 * Math.sin(2 * phase)) *
        (0.7 + 0.3 * Math.exp(-9 * part));
    }
    pcm[i] = sample * Math.min(1, time * 40, (DEMO_DURATION - time) * 12);
  }
  return buffer;
}

export type Pose = { position: Point; forward: Point; up: Point };
export const listeningPosition: Pose = {
  position: [0, 1.6, 0],
  forward: [0, 0, -1],
  up: [0, 1, 0],
};

export function poseListener(context: BaseAudioContext, pose: Pose) {
  const l = context.listener;
  if (l.positionX) {
    [l.positionX.value, l.positionY.value, l.positionZ.value] = pose.position;
    [l.forwardX.value, l.forwardY.value, l.forwardZ.value] = pose.forward;
    [l.upX.value, l.upY.value, l.upZ.value] = pose.up;
  } else {
    l.setPosition(...pose.position);
    l.setOrientation(...pose.forward, ...pose.up);
  }
}

/** Interleaved 16-bit stereo PCM (kept for older callers; see encode.ts for all formats). */
export function encodeWav(left: Float32Array, right: Float32Array, sampleRate: number): Blob {
  return encodeAny([left, right], sampleRate, 16);
}
