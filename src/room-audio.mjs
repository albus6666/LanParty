export const ROOM_LOOKAHEAD_SECONDS = .3;

// Raw metering stays ahead of this delay. Selection can open the gate before
// the buffered first consonant reaches it; closing keeps the previous tail.
export class RoomAudioGate {
  constructor(context, input, output) {
    Object.assign(this, { context, input, enabled: false, suppressed: false, lookahead: ROOM_LOOKAHEAD_SECONDS });
    this.gate = context.createGain(); this.gate.connect(output);
    this.delay = context.createDelay(.6); input.connect(this.delay); this.delay.connect(this.gate);
  }
  setLookahead(seconds) {
    seconds = Number.isFinite(seconds) ? Math.min(.5, Math.max(0, seconds)) : ROOM_LOOKAHEAD_SECONDS;
    if (this.lookahead === seconds) return;
    this.lookahead = seconds;
    if (this.enabled) {
      this.flush();
      const suppressed = this.suppressed; this.suppressed = false;
      this.setSuppressed(suppressed);
    }
  }
  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled; this.flush(); this.suppressed = false;
    const now = this.context.currentTime;
    this.gate.gain.cancelScheduledValues(now); this.gate.gain.setValueAtTime(1, now);
  }
  flush() {
    this.input.disconnect(this.delay); this.delay.disconnect();
    this.delay = this.context.createDelay(.6);
    this.delay.delayTime.value = this.enabled ? this.lookahead : 0;
    this.input.connect(this.delay); this.delay.connect(this.gate);
  }
  setSuppressed(suppressed) {
    suppressed = this.enabled && suppressed;
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    const now = this.context.currentTime, param = this.gate.gain;
    param.cancelAndHoldAtTime(now);
    if (suppressed) {
      param.setValueAtTime(param.value, now + this.lookahead + .04);
      param.linearRampToValueAtTime(0, now + this.lookahead + .06);
    } else param.linearRampToValueAtTime(1, now + .012);
  }
  close() { this.input.disconnect(this.delay); this.delay.disconnect(); this.gate.disconnect(); }
}
