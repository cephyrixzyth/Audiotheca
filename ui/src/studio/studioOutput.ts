import { setAudioContextOutput } from "./audioOutputs";
import { connectSpeakerRouting, MAX_SPEAKER_CHANNELS, planSpeakerRouting, type SpeakerLayout } from "./speakerRouting";

export type StudioOutputSource = "master" | "monitor" | { readonly busId: string };

export type StudioOutputRoute = {
  readonly source: StudioOutputSource;
  readonly channel: "left" | "right";
  readonly speaker: string;
};

/** A host-local patch. An empty device ID selects the system default endpoint. */
export type StudioOutputPatch = {
  readonly deviceId: string;
  readonly layout: SpeakerLayout;
  readonly routes: readonly StudioOutputRoute[];
};

export type StudioOutputState = {
  readonly patch: StudioOutputPatch | null;
  readonly deviceId: string;
  readonly maxOutputChannels: number;
  readonly active: boolean;
};

export type StudioOutputFailureReason =
  | "invalid-layout" | "invalid-patch" | "unknown-bus"
  | "output-unavailable" | "insufficient-output-channels" | "destination-rejected"
  | "sink-unsupported" | "sink-denied" | "sink-unavailable" | "sink-failed"
  | "rollback-failed" | "closed";

type Failure = {
  reason: StudioOutputFailureReason;
  /** Capacity of the attempted endpoint, which can differ from the restored endpoint. */
  maxOutputChannels?: number;
  requiredOutputChannels?: number;
};

export type StudioOutputResult =
  | { status: "applied"; state: StudioOutputState }
  | { status: "rejected"; state: StudioOutputState } & Failure;

export type StudioBusOutput = { source: AudioNode; mixTarget: AudioNode };

type PlannedRoute = { route: StudioOutputRoute; input: number; channel: number };
type PatchPlan = { patch: StudioOutputPatch; routes: PlannedRoute[]; busIds: Set<string> };
type ConnectedRoute = { busInputs: ReadonlyMap<string, AudioNode>; disconnect: () => void };

const speakerKey = (label: string) => label.trim().toLowerCase();
const sourceKey = (source: StudioOutputSource) => typeof source === "string" ? source : "bus:" + source.busId;

function preparePatch(patch: StudioOutputPatch): PatchPlan | Failure {
  if (!patch || typeof patch.deviceId !== "string" || !Array.isArray(patch.routes)) {
    return { reason: "invalid-patch" };
  }
  const speakers = planSpeakerRouting(patch.layout, MAX_SPEAKER_CHANNELS);
  if (speakers.status === "unsupported") return { reason: speakers.reason };
  const layout: SpeakerLayout = {
    name: speakers.layout.name,
    channels: speakers.layout.channels.map((channel) => ({ ...channel })),
  };
  const speakerInputs = new Map(layout.channels.map((channel, index) => [speakerKey(channel.speaker), index]));
  const connected = new Set<string>();
  const busIds = new Set<string>();
  const routes: PlannedRoute[] = [];
  for (const route of patch.routes as readonly StudioOutputRoute[]) {
    if (!route || typeof route.speaker !== "string" || (route.channel !== "left" && route.channel !== "right")) {
      return { reason: "invalid-patch" };
    }
    const input = speakerInputs.get(speakerKey(route.speaker));
    if (input === undefined) return { reason: "invalid-patch" };
    let source = route.source;
    if (source !== "master" && source !== "monitor") {
      if (!source || typeof source.busId !== "string" || !source.busId) return { reason: "invalid-patch" };
      source = { busId: source.busId };
      busIds.add(source.busId);
    }
    const channel = route.channel === "left" ? 0 : 1;
    const key = JSON.stringify([sourceKey(source), channel, input]);
    if (connected.has(key)) return { reason: "invalid-patch" };
    connected.add(key);
    routes.push({ route: { source, channel: route.channel, speaker: layout.channels[input].speaker }, input, channel });
  }
  return { patch: { deviceId: patch.deviceId, layout, routes: routes.map(({ route }) => route) }, routes, busIds };
}

/** Owns the audible destination connections for the live Studio mix and monitor. */
export class StudioOutputRouter {
  readonly master: GainNode;
  readonly monitor: GainNode;
  private route?: ConnectedRoute;
  private applied: PatchPlan | null = null;
  private deviceId = "";
  private buses: ReadonlyMap<string, StudioBusOutput> = new Map();
  private readonly boundBuses: { bus: StudioBusOutput; input: AudioNode }[] = [];
  private switchQueue = Promise.resolve();
  private disposed = false;

  constructor(
    readonly context: BaseAudioContext,
    private readonly isBus: (id: string) => boolean,
  ) {
    this.master = context.createGain();
    this.monitor = context.createGain();
    this.attach(null);
  }

  private get closed() {
    return this.disposed || this.context.state === "closed";
  }

  private get maxOutputChannels() {
    const destination = this.context.destination;
    return "startRendering" in this.context ? destination.channelCount : destination.maxChannelCount;
  }

  get state(): StudioOutputState {
    return {
      patch: this.applied?.patch ?? null,
      deviceId: this.deviceId,
      maxOutputChannels: this.maxOutputChannels,
      active: !!this.route && !this.closed,
    };
  }

  /**
   * Apply from a device setup action. The old patch stays configured until the
   * new sink and graph both accept the requested layout.
   */
  setPatch(patch: StudioOutputPatch | null): Promise<StudioOutputResult> {
    const plan = patch === null ? null : preparePatch(patch);
    const change = this.switchQueue.then(() => this.switchPatch(plan));
    this.switchQueue = change.then(() => undefined, () => undefined);
    return change;
  }

  private rejected(failure: Failure): StudioOutputResult {
    return { ...failure, status: "rejected", state: this.state };
  }

  private async switchPatch(plan: PatchPlan | Failure | null): Promise<StudioOutputResult> {
    if (this.closed) return this.rejected({ reason: "closed" });
    if (plan && "reason" in plan) return this.rejected(plan);
    if (plan && [...plan.busIds].some((id) => !this.isBus(id))) return this.rejected({ reason: "unknown-bus" });

    const nextDevice = plan?.patch.deviceId ?? "";
    const previousDevice = this.deviceId;
    const wasActive = !!this.route;
    if (plan && nextDevice === previousDevice) {
      const checked = planSpeakerRouting(plan.patch.layout, this.maxOutputChannels);
      if (checked.status === "unsupported") return this.rejected(checked);
    }

    // Disconnect all audible paths before the browser can start rendering on
    // a different sink. Scheduled material and capture keep the same clock.
    this.detach();
    if (nextDevice !== previousDevice) {
      const selected = await setAudioContextOutput(this.context, nextDevice);
      if (selected.status === "selected") this.deviceId = nextDevice;
      if (this.closed) return this.rejected({ reason: "closed" });
      if (selected.status !== "selected") {
        return this.restore(wasActive, previousDevice, { reason: "sink-" + selected.status } as Failure);
      }
    }

    const failure = plan && [...plan.busIds].some((id) => !this.isBus(id))
      ? { reason: "unknown-bus" } as const
      : this.attach(plan);
    if (failure) return this.restore(wasActive, previousDevice, failure);
    this.applied = plan;
    return { status: "applied", state: this.state };
  }

  private async restore(wasActive: boolean, previousDevice: string, failure: Failure): Promise<StudioOutputResult> {
    if (this.deviceId !== previousDevice) {
      const restored = await setAudioContextOutput(this.context, previousDevice);
      if (restored.status === "selected") this.deviceId = previousDevice;
      if (this.closed) return this.rejected({ reason: "closed" });
      if (restored.status !== "selected") return this.rejected({ ...failure, reason: "rollback-failed" });
    }
    if (wasActive && this.attach(this.applied)) {
      return this.rejected({ ...failure, reason: "rollback-failed" });
    }
    return this.rejected(failure);
  }

  setBusOutputs(outputs: ReadonlyMap<string, StudioBusOutput> = new Map()) {
    this.unbindBuses();
    this.buses = outputs;
    if (this.route) this.bindBuses(this.route.busInputs);
  }

  private bindBuses(inputs: ReadonlyMap<string, AudioNode>) {
    for (const [id, input] of inputs) {
      const bus = this.buses.get(id);
      if (!bus) continue;
      // A directly patched bus replaces its downstream mix path. A send is
      // a separate connection and keeps its existing behavior.
      bus.source.disconnect(bus.mixTarget);
      try {
        bus.source.connect(input);
      } catch (error) {
        bus.source.connect(bus.mixTarget);
        throw error;
      }
      this.boundBuses.push({ bus, input });
    }
  }

  private unbindBuses() {
    for (const { bus, input } of this.boundBuses) {
      bus.source.disconnect(input);
      bus.source.connect(bus.mixTarget);
    }
    this.boundBuses.length = 0;
  }

  private attach(plan: PatchPlan | null): Failure | undefined {
    if (this.closed) return { reason: "closed" };
    const context = this.context;
    const destination = context.destination;
    if (!plan) {
      try {
        this.master.connect(destination);
        try {
          this.monitor.connect(destination);
        } catch (error) {
          this.master.disconnect(destination);
          throw error;
        }
      } catch {
        return { reason: "destination-rejected" };
      }
      this.route = {
        busInputs: new Map(),
        disconnect: () => {
          this.master.disconnect(destination);
          this.monitor.disconnect(destination);
        },
      };
      return;
    }

    const layout = plan.patch.layout;
    const checked = planSpeakerRouting(layout, this.maxOutputChannels);
    if (checked.status === "unsupported") return checked;
    const widths = {
      requiredOutputChannels: checked.requiredOutputChannels,
      maxOutputChannels: checked.maxOutputChannels,
    };
    const ports = new Map<string, { parent?: AudioNode; input: GainNode; splitter: ChannelSplitterNode }>();
    const busInputs = new Map<string, AudioNode>();
    let merger: ChannelMergerNode | undefined;
    const cleanup = () => {
      this.unbindBuses();
      for (const { parent, input, splitter } of ports.values()) {
        parent?.disconnect(input);
        input.disconnect();
        splitter.disconnect();
      }
      merger?.disconnect();
    };

    try {
      merger = context.createChannelMerger(layout.channels.length);
      for (const { route, channel, input: slot } of plan.routes) {
        const key = sourceKey(route.source);
        let port = ports.get(key);
        if (!port) {
          const input = context.createGain();
          // Define the stereo mix tap before splitting. Web Audio centers a
          // mono strip or click across L/R at this stage.
          input.channelCount = 2;
          input.channelCountMode = "explicit";
          input.channelInterpretation = "speakers";
          const splitter = context.createChannelSplitter(2);
          input.connect(splitter);
          const parent = route.source === "master" ? this.master : route.source === "monitor" ? this.monitor : undefined;
          parent?.connect(input);
          port = { parent, input, splitter };
          ports.set(key, port);
          if (typeof route.source === "object") busInputs.set(route.source.busId, input);
        }
        port.splitter.connect(merger, channel, slot);
      }
      this.bindBuses(busInputs);
      const connection = connectSpeakerRouting(context, merger, layout.channels.length, layout);
      if (connection.status === "unsupported") {
        cleanup();
        return { ...widths, reason: "destination-rejected" };
      }
      this.route = {
        busInputs,
        disconnect: () => {
          connection.disconnect();
          cleanup();
        },
      };
    } catch {
      cleanup();
      return { ...widths, reason: "destination-rejected" };
    }
  }

  private detach() {
    const route = this.route;
    this.route = undefined;
    route?.disconnect();
  }

  dispose() {
    this.disposed = true;
    this.detach();
    this.buses = new Map();
  }
}
