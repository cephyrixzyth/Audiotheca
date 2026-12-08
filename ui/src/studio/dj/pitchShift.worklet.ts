import { PitchShifter } from "./pitchShift";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;
declare const sampleRate: number;

class KeyLockProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "ratio", defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: "k-rate" }];
  }

  private readonly shifter = new PitchShifter(sampleRate, 2);

  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
    this.shifter.ratio = parameters.ratio[0];
    this.shifter.process(inputs[0] ?? [], outputs[0]);
    return true;
  }
}

registerProcessor("audiotheca-key-lock", KeyLockProcessor);
