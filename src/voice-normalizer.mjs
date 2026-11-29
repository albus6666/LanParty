// Outgoing speech normalization only. This processor never supplies the level
// used to choose a microphone; that is measured in a separate upstream branch.
export class VoiceNormalizer {
  constructor(sampleRate) { this.sampleRate = sampleRate; this.gain = 1; }
  process(input, output, enabled) {
    if (!enabled) { this.gain = 1; output.set(input); return; }
    let energy = 0;
    for (const sample of input) energy += sample * sample;
    const rms = Math.sqrt(energy / Math.max(1, input.length));
    // Freeze in silence: do not turn background noise or a closed gate up.
    const target = rms >= .012 ? Math.max(.2, Math.min(4, .14 / rms)) : this.gain;
    const seconds = target < this.gain ? .025 : .4;
    const next = target + (this.gain - target) * Math.exp(-input.length / (this.sampleRate * seconds));
    const step = (next - this.gain) / Math.max(1, input.length);
    let gain = this.gain;
    for (let i = 0; i < input.length; i++) {
      gain += step;
      const value = input[i] * gain, magnitude = Math.abs(value);
      output[i] = magnitude <= .8 ? value : Math.sign(value) * (.8 + .15 * Math.tanh((magnitude - .8) / .15));
    }
    this.gain = next;
  }
}
