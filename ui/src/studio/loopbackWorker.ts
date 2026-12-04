import { measureLoopback } from "./loopback";

self.onmessage = (event: MessageEvent<{ channels: Float32Array[]; sampleRate: number }>) => {
  const { channels, sampleRate } = event.data;
  try {
    self.postMessage({ channels: channels.map((samples) => measureLoopback(samples, sampleRate)) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
