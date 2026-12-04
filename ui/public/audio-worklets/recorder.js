class AudiothecaRecorder extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input?.length) this.port.postMessage({ channels: input, at: currentFrame / sampleRate });
    return true;
  }
}

registerProcessor("audiotheca-recorder", AudiothecaRecorder);
