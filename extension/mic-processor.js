// Both recorders tap the default mono microphone at 16 kHz. The separate MediaRecorder
// owns the original file. Never play the microphone through the speakers.
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(sampleRate);
    this.at = 0;
    this.port.onmessage = event => { this.recording = event.data === "record"; };
  }

  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!this.recording || !mono) return true;
    for (const sample of mono) {
      this.samples[this.at++] = sample;
      if (this.at === this.samples.length) {
        this.port.postMessage(this.samples, [this.samples.buffer]);
        this.samples = new Float32Array(sampleRate);
        this.at = 0;
      }
    }
    return true;
  }
}

registerProcessor("mariner-mic", MicProcessor);
