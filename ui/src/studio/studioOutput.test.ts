import { expect, it } from "vitest";
import { SPEAKER_PRESETS } from "./speakerRouting";
import { StudioOutputRouter, type StudioOutputPatch } from "./studioOutput";

class TestNode {
  readonly edges = new Set<TestNode>();
  channelCount = 2;
  channelCountMode = "explicit";
  channelInterpretation = "speakers";

  constructor(readonly context: TestContext) {}

  connect(node: TestNode) {
    if (node === this.context.destination && this.context.rejectedOutputs.has(this.context.sink)) {
      throw new Error("Output is gone.");
    }
    this.edges.add(node);
    return node;
  }

  disconnect(node?: TestNode) {
    if (node) {
      if (!this.edges.delete(node)) throw new Error("Node is not connected.");
    } else this.edges.clear();
  }
}

class TestContext {
  state: AudioContextState = "running";
  sink = "";
  readonly destinations = new Map([["", 2], ["analog", 2], ["optical", 8]]);
  readonly denied = new Set<string>();
  readonly rejectedOutputs = new Set<string>();
  readonly switches: string[] = [];
  beforeSwitch?: () => Promise<void>;
  readonly nodes: TestNode[] = [];
  readonly destination = Object.defineProperty(new TestNode(this), "maxChannelCount", {
    get: () => this.destinations.get(this.sink) ?? 0,
  });

  createGain() {
    const node = new TestNode(this);
    this.nodes.push(node);
    return node;
  }

  createChannelSplitter() { return this.createGain(); }
  createChannelMerger() { return this.createGain(); }

  async setSinkId(device: string) {
    this.switches.push(device);
    await this.beforeSwitch?.();
    if (this.denied.has(device)) throw new DOMException("Output is denied.", "NotAllowedError");
    this.sink = device;
  }

  get outputConnections() {
    return this.nodes.filter((node) => node.edges.has(this.destination)).length;
  }
}

const output = (deviceId: string, wide = false): StudioOutputPatch => ({
  deviceId,
  layout: wide ? SPEAKER_PRESETS["7.1"] : SPEAKER_PRESETS.stereo,
  routes: [
    { source: "master", channel: "left", speaker: "FL" },
    { source: { busId: "aux" }, channel: "right", speaker: wide ? "SR" : "FR" },
  ],
});

function fixture() {
  const context = new TestContext();
  const router = new StudioOutputRouter(context as unknown as AudioContext, (id) => id === "aux");
  return { context, router };
}

it("validates a source and output lane before making a sink request", async () => {
  const { context, router } = fixture();
  const patch = output("optical", true);
  const invalid = [
    { ...patch, routes: [...patch.routes, { source: "master", channel: "left", speaker: " fl " }] },
    { ...patch, routes: [{ source: "master", channel: "right", speaker: "No such speaker" }] },
    { ...patch, routes: [{ source: { busId: "removed" }, channel: "right", speaker: "FR" }] },
  ] as const;
  for (const [index, invalidPatch] of invalid.entries()) {
    expect(await router.setPatch(invalidPatch)).toMatchObject({
      status: "rejected",
      reason: index === 2 ? "unknown-bus" : "invalid-patch",
      state: { patch: null, active: true },
    });
  }
  expect(context.switches).toEqual([]);
  expect(context.outputConnections).toBe(2);
});

it("preserves an active wider route when the next sink denies access", async () => {
  const { context, router } = fixture();
  const patch = output("optical", true);
  expect(await router.setPatch(patch)).toMatchObject({ status: "applied" });
  context.denied.add("analog");
  expect(await router.setPatch(output("analog"))).toMatchObject({
    status: "rejected", reason: "sink-denied",
    state: { deviceId: "optical", patch, maxOutputChannels: 8, active: true },
  });
  expect(context.switches).toEqual(["optical", "analog"]);
  expect(context.destination.channelCount).toBe(8);
  expect(context.outputConnections).toBe(1);
});

it("restores the original sink and route if the new endpoint lacks the requested channels", async () => {
  const { context, router } = fixture();
  const patch = output("optical", true);
  await router.setPatch(patch);
  expect(await router.setPatch(output("analog", true))).toMatchObject({
    status: "rejected", reason: "insufficient-output-channels", requiredOutputChannels: 8, maxOutputChannels: 2,
    state: { deviceId: "optical", patch, maxOutputChannels: 8, active: true },
  });
  expect(context.switches).toEqual(["optical", "analog", "optical"]);
  expect(context.destination.channelCount).toBe(8);
  expect(context.outputConnections).toBe(1);
});

it("rejects a wider layout before disrupting the active default route", async () => {
  const { context, router } = fixture();
  expect(await router.setPatch(output("", true))).toMatchObject({
    status: "rejected", reason: "insufficient-output-channels",
    state: { patch: null, deviceId: "", active: true },
  });
  expect(context.switches).toEqual([]);
  expect(context.outputConnections).toBe(2);
});

it("leaves the output disconnected when a previous endpoint cannot be restored", async () => {
  const { context, router } = fixture();
  await router.setPatch(output("optical", true));
  context.denied.add("optical");
  expect(await router.setPatch(output("analog", true))).toMatchObject({
    status: "rejected", reason: "rollback-failed",
    state: { deviceId: "analog", maxOutputChannels: 2, active: false },
  });
  expect(context.outputConnections).toBe(0);
  expect(await router.setPatch(null)).toMatchObject({
    status: "applied", state: { patch: null, deviceId: "", active: true },
  });
  expect(context.outputConnections).toBe(2);
  expect(context.destination.channelInterpretation).toBe("speakers");
});

it("restores the previous graph after the next destination rejects the connection", async () => {
  const { context, router } = fixture();
  const patch = output("optical", true);
  await router.setPatch(patch);
  context.rejectedOutputs.add("analog");
  expect(await router.setPatch(output("analog"))).toMatchObject({
    status: "rejected", reason: "destination-rejected",
    state: { deviceId: "optical", patch, active: true },
  });
  expect(context.outputConnections).toBe(1);
});

it("serializes concurrent changes and rolls back to the last successfully applied route", async () => {
  const { context, router } = fixture();
  const patch = output("optical", true);
  const [first, second] = await Promise.all([router.setPatch(patch), router.setPatch(output("analog", true))]);
  expect(first).toMatchObject({ status: "applied", state: { deviceId: "optical" } });
  expect(second).toMatchObject({
    status: "rejected", reason: "insufficient-output-channels", state: { deviceId: "optical", patch },
  });
  expect(context.switches).toEqual(["optical", "analog", "optical"]);
  expect(context.outputConnections).toBe(1);
});

it("disconnects all audible paths during a sink switch and prevents reattachment after disposal", async () => {
  const { context, router } = fixture();
  const pending = Promise.withResolvers<void>();
  context.beforeSwitch = () => pending.promise;
  const switching = router.setPatch(output("optical", true));
  await Promise.resolve();
  expect(context.outputConnections).toBe(0);
  router.dispose();
  pending.resolve();
  expect(await switching).toMatchObject({ status: "rejected", reason: "closed", state: { active: false } });
  expect(context.outputConnections).toBe(0);
});
