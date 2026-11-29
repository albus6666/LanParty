import { VoiceNormalizer } from './voice-normalizer.mjs';
class OutgoingVoiceNormalizer extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' }]; }
  constructor() { super(); this.normalizer = new VoiceNormalizer(sampleRate); this.alive = true; this.port.onmessage = event => { if (event.data === 'stop') this.alive = false; }; }
  process(inputs, outputs, parameters) {
    if (!this.alive) return false;
    const output = outputs[0]?.[0], input = inputs[0]?.[0];
    if (output) {
      if (input) this.normalizer.process(input, output, parameters.enabled[0] >= .5);
      else output.fill(0);
    }
    return true;
  }
}
registerProcessor('outgoing-voice-normalizer', OutgoingVoiceNormalizer);
