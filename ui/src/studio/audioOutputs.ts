type OutputEnvironment = {
  isSecureContext?: boolean;
  navigator?: {
    mediaDevices?: {
      enumerateDevices?: () => Promise<readonly MediaDeviceInfo[]>;
      selectAudioOutput?: unknown;
    };
  };
  AudioContext?: { prototype: unknown };
  HTMLMediaElement?: { prototype: unknown };
};

type SinkSetter = (deviceId: string) => Promise<void>;

function hasSinkSetter(value: unknown): value is { setSinkId: SinkSetter } {
  return typeof (value as { setSinkId?: unknown } | undefined)?.setSinkId === "function";
}

/** Report API exposure. Browser permission and endpoint channels are inspected separately. */
export function browserAudioOutputSupport(environment: OutputEnvironment = globalThis) {
  const secureContext = environment.isSecureContext === true;
  const devices = environment.navigator?.mediaDevices;
  return {
    secureContext,
    enumerate: secureContext && typeof devices?.enumerateDevices === "function",
    choose: secureContext && typeof devices?.selectAudioOutput === "function",
    contextSink: secureContext && hasSinkSetter(environment.AudioContext?.prototype),
    mediaElementSink: secureContext && hasSinkSetter(environment.HTMLMediaElement?.prototype),
  };
}

type OutputFailure = "unsupported" | "denied" | "unavailable" | "failed";
type OutputDevice = { deviceId: string; label: string };

function failureStatus(error: unknown): Exclude<OutputFailure, "unsupported"> {
  if (typeof error === "object" && error !== null && "name" in error) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") return "denied";
    if (error.name === "NotFoundError") return "unavailable";
  }
  return "failed";
}

/** Enumerate only endpoints that the browser already exposes. This does not request access. */
export async function listBrowserAudioOutputs(environment: OutputEnvironment = globalThis): Promise<
  { status: "available" | OutputFailure; devices: OutputDevice[] }
> {
  const devices = environment.navigator?.mediaDevices;
  if (environment.isSecureContext !== true || typeof devices?.enumerateDevices !== "function") {
    return { status: "unsupported", devices: [] };
  }
  try {
    const listed = await devices.enumerateDevices();
    return {
      status: "available",
      devices: listed.filter((device) => device.kind === "audiooutput" && device.deviceId !== "")
        .map(({ deviceId, label }) => ({ deviceId, label })),
    };
  } catch (error) {
    return { status: failureStatus(error), devices: [] };
  }
}

/** Invoke from an explicit user selection. An empty ID selects the system default. */
export async function setAudioContextOutput(context: object, deviceId: string): Promise<
  { status: "selected"; deviceId: string } | { status: OutputFailure }
> {
  if (!hasSinkSetter(context)) return { status: "unsupported" };
  try {
    await context.setSinkId(deviceId);
    return { status: "selected", deviceId };
  } catch (error) {
    return { status: failureStatus(error) };
  }
}
