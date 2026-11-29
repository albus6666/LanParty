const { _electron: electron } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
async function main() {
  const root = path.resolve(__dirname, '..');
  const app = await electron.launch({ args: [root, `--profile=${path.join(root, 'test-output', `room-audio-${Date.now()}`)}`, '--test-media', `--test-discovery-port=${20000 + process.pid % 20000}`] });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.hide()));
    const result = await page.evaluate(async () => {
      const { RoomAudioGate } = await import('./room-audio.mjs');
      async function render({ paired = true, suppressed = false, openAt, closeAt, flushAt, delay = .3, changeAt, changeDelay } = {}) {
        const context = new OfflineAudioContext(1, 62400, 48000);
        const source = context.createBufferSource();
        const buffer = context.createBuffer(1, 62400, 48000), data = buffer.getChannelData(0);
        // A short first consonant that has already ended when selection arrives.
        for (let i = 24000; i < 25920; i++) data[i] = .5 * Math.sin((i - 24000) * 2 * Math.PI * 440 / 48000);
        for (let i = 45600; i < 47520; i++) data[i] = .5 * Math.sin((i - 45600) * 2 * Math.PI * 440 / 48000);
        source.buffer = buffer;
        const room = new RoomAudioGate(context, source, context.destination);
        room.setLookahead(delay);
        room.setEnabled(paired); room.setSuppressed(suppressed);
        for (const [time, callback] of [[openAt, () => room.setSuppressed(false)], [closeAt, () => room.setSuppressed(true)], [flushAt, () => room.flush()], [changeAt, () => room.setLookahead(changeDelay)]]) {
          if (time != null) context.suspend(time).then(() => { callback(); context.resume(); });
        }
        source.start();
        const output = (await context.startRendering()).getChannelData(0);
        const rms = start => {
          let sum = 0; for (let i = Math.round(start * 48000); i < Math.round((start + .01) * 48000); i++) sum += output[i] ** 2;
          return Math.sqrt(sum / 480);
        };
        return { onset: rms(.5 + delay), immediate: rms(.5), probe: rms(.95), gate: room.gate.gain.value, delay: room.delay.delayTime.value };
      }
      return { normal: await render({ paired: false }), reopened: await render({ suppressed: true, openAt: .65 }), closed: await render({ suppressed: true }), tail: await render({ closeAt: .55 }), flushed: await render({ flushAt: .65 }), zero: await render({ delay: 0 }), short: await render({ delay: .1 }), long: await render({ delay: .5 }), changed: await render({ suppressed: true, changeAt: .65, changeDelay: 0 }) };
    });
    assert.ok(result.normal.immediate > .3); assert.equal(result.normal.delay, 0);
    assert.ok(result.reopened.onset > .3, 'Buffered first consonant must survive a decision that arrived after raw speech ended');
    assert.ok(result.reopened.immediate < .001); assert.ok(Math.abs(result.reopened.delay - .3) < 1e-6);
    assert.ok(result.closed.onset < .001); assert.equal(result.closed.gate, 0, 'Suppression must reach exact zero');
    assert.ok(result.tail.onset > .3, 'Closing must preserve the buffered tail of the previous speaker');
    assert.equal(result.tail.gate, 0);
    assert.ok(result.flushed.onset < .001, 'Mute flush must discard audio buffered before a mute/unmute action');
    assert.equal(result.zero.delay, 0); assert.ok(result.zero.immediate > .3);
    assert.ok(Math.abs(result.short.delay - .1) < 1e-6); assert.ok(result.short.onset > .3);
    assert.ok(Math.abs(result.long.delay - .5) < 1e-6); assert.ok(result.long.onset > .3);
    assert.equal(result.changed.delay, 0); assert.equal(result.changed.gate, 0);
    assert.ok(result.changed.probe < .001, 'Changing delay must not reopen a suppressed microphone');
    console.log('PASS real offline audio rendering: consonant pre-roll, buffered tail, exact zero suppression, mute flush and zero delay when unpaired');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
