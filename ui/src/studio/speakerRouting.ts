/** Splitter and merger widths through 32 are standardized by Web Audio. */
export const MAX_SPEAKER_CHANNELS = 32;

export type SpeakerChannel = {
  readonly speaker: string;
  readonly outputChannel: number;
};

export type SpeakerLayout = {
  readonly name: string;
  /** The array is in logical source order. Output indices are zero-based. */
  readonly channels: readonly SpeakerChannel[];
};

function preset(name: string, speakers: readonly string[]): SpeakerLayout {
  return { name, channels: speakers.map((speaker, outputChannel) => ({ speaker, outputChannel })) };
}

const surround51 = ["FL", "FR", "FC", "LFE", "SL", "SR"];
const surround71 = ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR"];

export const SPEAKER_PRESETS = {
  mono: preset("Mono", ["FC"]),
  stereo: preset("Stereo", ["FL", "FR"]),
  quad: preset("Quad", ["FL", "FR", "SL", "SR"]),
  "5.1": preset("5.1", surround51),
  "7.1": preset("7.1", surround71),
  "5.1.2": preset("5.1.2", [...surround51, "TML", "TMR"]),
  "7.1.4": preset("7.1.4", [...surround71, "TFL", "TFR", "TBL", "TBR"]),
} as const;

type RoutingFailure<
  Reason = "invalid-layout" | "output-unavailable" | "insufficient-output-channels",
> = {
  status: "unsupported";
  reason: Reason;
  maxOutputChannels: number;
  requiredOutputChannels?: number;
};

type RoutingChoice = {
  layout: SpeakerLayout;
  maxOutputChannels: number;
  requiredOutputChannels: number;
} & ({ status: "ready" } | { status: "fallback"; requestedOutputChannels: number });

export type SpeakerRoutingPlan = RoutingChoice | RoutingFailure;

const speakerKey = (name: string) => name.trim().toLowerCase();

function requiredOutputs(layout: SpeakerLayout): number | undefined {
  if (typeof layout?.name !== "string" || !layout.name.trim() || !Array.isArray(layout.channels)
      || layout.channels.length < 1 || layout.channels.length > MAX_SPEAKER_CHANNELS) return;
  const speakers = new Set<string>();
  const outputs = new Set<number>();
  for (const channel of layout.channels) {
    if (!channel || typeof channel.speaker !== "string") return;
    const label = speakerKey(channel.speaker);
    const output = channel.outputChannel;
    if (!label || speakers.has(label) || outputs.has(output)
        || !Number.isInteger(output) || output < 0 || output >= MAX_SPEAKER_CHANNELS) return;
    speakers.add(label);
    outputs.add(output);
  }
  return Math.max(...outputs) + 1;
}

/** Select a lossless route for the reported endpoint width. Fallbacks must preserve source order. */
export function planSpeakerRouting(
  layout: SpeakerLayout,
  maxOutputChannels: number,
  fallback?: SpeakerLayout,
): SpeakerRoutingPlan {
  const requiredOutputChannels = requiredOutputs(layout);
  if (requiredOutputChannels === undefined) {
    return { status: "unsupported", reason: "invalid-layout", maxOutputChannels };
  }
  if (!Number.isInteger(maxOutputChannels) || maxOutputChannels < 1) {
    return { status: "unsupported", reason: "output-unavailable", requiredOutputChannels, maxOutputChannels };
  }
  if (requiredOutputChannels <= maxOutputChannels) {
    return { status: "ready", layout, requiredOutputChannels, maxOutputChannels };
  }

  if (fallback) {
    const fallbackOutputs = requiredOutputs(fallback);
    if (fallbackOutputs !== undefined && fallbackOutputs <= maxOutputChannels
        && fallback.channels.length === layout.channels.length
        && fallback.channels.every((channel, index) => speakerKey(channel.speaker) === speakerKey(layout.channels[index].speaker))) {
      return {
        status: "fallback", layout: fallback, requiredOutputChannels: fallbackOutputs,
        requestedOutputChannels: requiredOutputChannels, maxOutputChannels,
      };
    }
  }
  return { status: "unsupported", reason: "insufficient-output-channels", requiredOutputChannels, maxOutputChannels };
}

export type SpeakerConnection = RoutingFailure
  | RoutingFailure<"input-channel-mismatch" | "destination-in-use" | "destination-rejected">
  | RoutingChoice & { outputChannelCount: number; disconnect: () => void };

const activeDestinations = new WeakSet<AudioDestinationNode>();

/**
 * Connect an already-rendered speaker bus. The caller supplies the exact width
 * of source output zero and owns other connections to the destination.
 */
export function connectSpeakerRouting(
  context: BaseAudioContext,
  source: AudioNode,
  inputChannelCount: number,
  layout: SpeakerLayout,
  fallback?: SpeakerLayout,
): SpeakerConnection {
  const destination = context.destination;
  // Offline destinations have a fixed width chosen when the context was created.
  const capacity = "startRendering" in context ? destination.channelCount : destination.maxChannelCount;
  const plan = planSpeakerRouting(layout, capacity, fallback);
  if (plan.status === "unsupported") return plan;
  const { maxOutputChannels, requiredOutputChannels } = plan;
  const bufferChannels = typeof AudioBufferSourceNode !== "undefined" && source instanceof AudioBufferSourceNode
    ? source.buffer?.numberOfChannels
    : undefined;
  if (inputChannelCount !== plan.layout.channels.length || (bufferChannels !== undefined && bufferChannels !== inputChannelCount)) {
    return { status: "unsupported", reason: "input-channel-mismatch", maxOutputChannels, requiredOutputChannels };
  }
  if (activeDestinations.has(destination)) {
    return { status: "unsupported", reason: "destination-in-use", maxOutputChannels, requiredOutputChannels };
  }
  const rejected = { status: "unsupported", reason: "destination-rejected", maxOutputChannels, requiredOutputChannels } as const;
  if (source.context !== context || context.state === "closed" || destination.channelCountMode !== "explicit") {
    return rejected;
  }

  const previousCount = destination.channelCount;
  const previousInterpretation = destination.channelInterpretation;
  const outputChannelCount = previousCount <= maxOutputChannels
    ? Math.max(previousCount, requiredOutputChannels)
    : requiredOutputChannels;
  let splitter: ChannelSplitterNode | undefined;
  let merger: ChannelMergerNode | undefined;
  let sourceConnected = false;
  let released = false;

  function disconnect() {
    if (released) return;
    released = true;
    activeDestinations.delete(destination);
    if (sourceConnected && splitter) {
      try { source.disconnect(splitter); } catch { /* The caller may already have disconnected its source. */ }
    }
    splitter?.disconnect();
    merger?.disconnect();
    try {
      if (destination.channelInterpretation === "discrete" && previousInterpretation !== "discrete") {
        destination.channelInterpretation = previousInterpretation;
      }
      if (destination.channelCount === outputChannelCount && previousCount !== outputChannelCount
          && previousCount <= destination.maxChannelCount) {
        destination.channelCount = previousCount;
      }
    } catch {
      // An endpoint can disappear before its settings can be restored.
    }
  }

  try {
    const input = context.createChannelSplitter(inputChannelCount);
    splitter = input;
    merger = context.createChannelMerger(requiredOutputChannels);
    for (const [index, channel] of plan.layout.channels.entries()) {
      input.connect(merger, index, channel.outputChannel);
    }
    if (previousCount !== outputChannelCount) destination.channelCount = outputChannelCount;
    if (previousInterpretation !== "discrete") destination.channelInterpretation = "discrete";
    if (destination.channelCount !== outputChannelCount || destination.channelInterpretation !== "discrete") {
      disconnect();
      return rejected;
    }
    source.connect(splitter);
    sourceConnected = true;
    merger.connect(destination);
    activeDestinations.add(destination);
    return { ...plan, outputChannelCount, disconnect };
  } catch {
    disconnect();
    return rejected;
  }
}
