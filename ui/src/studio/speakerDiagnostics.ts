import { MAX_SPEAKER_CHANNELS, planSpeakerRouting, type SpeakerLayout } from "./speakerRouting";

const IMPULSE_AMPLITUDE = 0.125;
const IMPULSE_SPACING = 16;
const MAX_SAMPLE_ERROR = 1e-6;

/** A short, deterministic probe for offline rendering. Each channel has one separate impulse. */
export function createSpeakerProbe(inputChannelCount: number): Float32Array[] {
  if (!Number.isInteger(inputChannelCount) || inputChannelCount < 1 || inputChannelCount > MAX_SPEAKER_CHANNELS) {
    throw new RangeError("Speaker probe channel count is outside the supported range.");
  }
  return Array.from({ length: inputChannelCount }, (_, index) => {
    const samples = new Float32Array(IMPULSE_SPACING * (inputChannelCount + 1));
    samples[IMPULSE_SPACING * (index + 1)] = IMPULSE_AMPLITUDE;
    return samples;
  });
}

type ProbeOutput = { outputChannel: number; speaker: string | null; maxError: number };
export type SpeakerProbeResult = {
  status: "passed" | "signal-mismatch" | "invalid-render";
  outputs: ProbeOutput[];
};

/** Compare an offline render with the expected impulses and silence. */
export function inspectSpeakerProbe(layout: SpeakerLayout, rendered: readonly Float32Array[]): SpeakerProbeResult {
  const plan = planSpeakerRouting(layout, rendered.length);
  if (plan.status === "unsupported") return { status: "invalid-render", outputs: [] };
  const expectedLength = IMPULSE_SPACING * (layout.channels.length + 1);
  if (rendered.some((channel) => channel.length !== expectedLength)) return { status: "invalid-render", outputs: [] };

  const assignments = new Map(layout.channels.map((channel, index) => [
    channel.outputChannel, { speaker: channel.speaker, frame: IMPULSE_SPACING * (index + 1) },
  ]));
  const outputs = rendered.map((samples, outputChannel) => {
    const assignment = assignments.get(outputChannel);
    let maxError = 0;
    for (let frame = 0; frame < samples.length; frame++) {
      const expected = frame === assignment?.frame ? IMPULSE_AMPLITUDE : 0;
      const error = Math.abs(samples[frame] - expected);
      maxError = Math.max(maxError, Number.isFinite(error) ? error : Infinity);
    }
    return { outputChannel, speaker: assignment?.speaker ?? null, maxError };
  });
  return { status: outputs.every((output) => output.maxError <= MAX_SAMPLE_ERROR) ? "passed" : "signal-mismatch", outputs };
}

/** An audible low-level tone, with gentle ramps at both ends. */
export function makeSpeakerTone(sampleRate: number, speaker: string) {
  const frequency = /^(lfe|sub(?:woofer)?)$/i.test(speaker.trim()) ? 63 : 440;
  return Float32Array.from({ length: Math.floor(sampleRate * 0.45) }, (_, frame) => {
    const time = frame / sampleRate;
    const edge = Math.min(1, time / 0.045, (0.45 - time) / 0.045);
    return 0.025 * Math.sin(2 * Math.PI * frequency * time) * edge;
  });
}

/** Add a test source to one channel without changing the sink or mixer routing. */
export function startOutputProbe(context: BaseAudioContext, samples: Float32Array, outputChannel: number, when: number) {
  const destination = context.destination;
  const width = destination.channelCount;
  if (!Number.isInteger(outputChannel) || outputChannel < 0 || outputChannel >= Math.min(width, MAX_SPEAKER_CHANNELS) ||
      context.state === "closed") {
    throw new RangeError("Apply a route that exposes this output channel first.");
  }
  const buffer = context.createBuffer(1, samples.length, context.sampleRate);
  buffer.getChannelData(0).set(samples);
  const source = context.createBufferSource();
  source.buffer = buffer;
  const merger = context.createChannelMerger(width);
  let done!: () => void;
  const ended = new Promise<void>((resolve) => { done = resolve; });
  let released = false;
  const clean = () => {
    if (released) return;
    released = true;
    source.disconnect();
    merger.disconnect();
    done();
  };
  source.onended = clean;
  try {
    source.connect(merger, 0, outputChannel);
    merger.connect(destination);
    source.start(when);
  } catch (error) {
    clean();
    throw error;
  }
  return { ended, stop: () => {
    if (released) return;
    try {
      if (context.state !== "closed") source.stop();
    } finally {
      clean();
    }
  } };
}
