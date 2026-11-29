const validId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const RAW_METER = 'raw-input-v1';
export class RoomMicGate {
  constructor(id) { this.id = id; this.epoch = crypto.randomUUID(); this.seq = 0; this.holdMs = 450; this.select(''); }
  configure(holdMs) { this.holdMs = Number.isFinite(holdMs) ? Math.round(Math.max(0, Math.min(1500, holdMs))) : 450; }
  select(partner) {
    partner = validId(partner) && partner !== this.id ? partner : '';
    if (this.partner === partner) return;
    this.partner = partner; this.remote = null; this.winner = null;
    this.challenge = null; this.challengeSince = 0; this.lastSpeech = -Infinity;
    this.selectedSince = -Infinity;
  }
  choose(winner, now) {
    if (this.winner !== winner) this.selectedSince = now;
    this.winner = winner; this.challenge = null;
  }
  receive(from, frame, now) {
    if (from !== this.partner || !frame || frame.v !== 1) return;
    if (frame.partner !== this.id) { this.remote = null; this.winner = null; return; }
    if (typeof frame.active !== 'boolean' || !Number.isFinite(frame.level) || frame.level < 0 || frame.level > 1 || typeof frame.epoch !== 'string' || frame.epoch.length > 64 || !Number.isSafeInteger(frame.seq) || frame.seq < 0) return;
    if (frame.winner !== null && frame.winner !== this.id && frame.winner !== this.partner) return;
    if (this.remote?.epoch === frame.epoch && frame.seq <= this.remote.seq) return;
    this.remote = { ...frame, holdMs: Number.isFinite(frame.holdMs) ? Math.round(Math.max(0, Math.min(1500, frame.holdMs))) : 450, received: now };
  }
  tick(level, active, connected, now) {
    const recent = connected && this.remote && now - this.remote.received < 700;
    const fresh = recent && this.remote.meter === RAW_METER;
    const holdMs = fresh ? Math.max(this.holdMs, this.remote.holdMs) : this.holdMs;
    let status = !this.partner ? 'off' : !connected ? 'disconnected' : !fresh ? 'waiting' : 'ready';
    if (!fresh) { this.winner = null; if (!recent) this.remote = null; this.challenge = null; }
    else if (this.id < this.partner) {
      const own = active ? level : 0, other = this.remote.active ? this.remote.level : 0;
      if (!active && !this.remote.active) this.choose(null, now);
      else if (!active) this.choose(this.partner, now);
      else if (!this.remote.active) this.choose(this.id, now);
      else if (Math.max(own, other) < .015) {
        this.challenge = null;
        if (now - this.lastSpeech > holdMs) this.winner = null;
      } else {
        this.lastSpeech = now;
        const challenger = own >= other ? this.id : this.partner;
        if (!this.winner) this.choose(challenger, now);
        else if (challenger !== this.winner && Math.max(own, other) > Math.min(own, other) * 1.45) {
          if (this.challenge !== challenger) { this.challenge = challenger; this.challengeSince = now; }
          // A single noisy sample or syllable dip cannot steal the microphone.
          const settled = now - this.selectedSince >= Math.min(250, holdMs);
          const clearNewSpeaker = Math.min(own, other) < .015 || Math.max(own, other) > Math.min(own, other) * 3;
          if (now - this.challengeSince >= 90 && (settled || clearNewSpeaker)) this.choose(challenger, now);
        } else this.challenge = null;
      }
    } else this.winner = this.remote.winner;
    const suppressed = fresh && this.winner === this.partner;
    if (fresh) status = suppressed ? 'suppressed' : this.winner === this.id ? 'selected' : 'ready';
    // Do not compare a new raw level to an older client's amplified level.
    // Advertising inactivity to a known legacy gate also keeps its mic open.
    const reportActive = !!active && (!recent || !!fresh);
    const frame = { v: 1, epoch: this.epoch, seq: this.seq++, partner: this.partner, meter: RAW_METER, level: reportActive ? Math.min(1, Math.max(0, level)) : 0, active: reportActive, winner: this.winner, holdMs: this.holdMs };
    return { gain: suppressed ? 0 : 1, status, frame, holdMs };
  }
}
