const { _electron: electron } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
async function main() {
  const root = path.resolve(__dirname, '..');
  const executablePath = process.env.LANPARTY_EXE;
  const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : [root]), `--profile=${path.join(root, 'test-output', `voice-processing-${Date.now()}`)}`, '--test-media', `--test-discovery-port=${20000 + process.pid % 20000}`] });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.hide()));
    const result = await page.evaluate(async () => {
      const { createOutgoingNormalizer } = await import('./voice-processing.mjs');
      async function render(enabled, volume = .5) {
        const context = new OfflineAudioContext(2, 144000, 48000);
        const source = context.createBufferSource(), buffer = context.createBuffer(1, 144000, 48000);
        const input = buffer.getChannelData(0);
        for (let i = 0; i < input.length; i++) input[i] = (i < 62400 ? .08 : .5) * Math.sin(i * 2 * Math.PI * 440 / 48000);
        source.buffer = buffer;
        const normalizer = await createOutgoingNormalizer(context, enabled);
        const gate = context.createGain(), gain = context.createGain(), merger = context.createChannelMerger(2);
        gain.gain.value = volume;
        source.connect(merger, 0, 0); // Raw comparison branch, before every gain.
        source.connect(gate); gate.connect(normalizer.node); normalizer.node.connect(gain); gain.connect(merger, 0, 1);
        merger.connect(context.destination);
        gate.gain.setValueAtTime(0, 2.5); source.start();
        const output = await context.startRendering(), raw = output.getChannelData(0), voice = output.getChannelData(1);
        function rms(data, start) { let sum = 0; for (let i = start * 48000; i < (start + .1) * 48000; i++) sum += data[Math.round(i)] ** 2; return Math.sqrt(sum / 4800); }
        const values = { rawUnchanged: raw.every((value, i) => value === input[i]), rawQuiet: rms(raw, .9), rawLoud: rms(raw, 2), quiet: rms(voice, .9), loud: rms(voice, 2), closed: rms(voice, 2.7) };
        normalizer.close(); return values;
      }
      const media = await navigator.mediaDevices.getUserMedia({ audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false } });
      const track = media.getAudioTracks()[0], before = track.getSettings().autoGainControl;
      await track.applyConstraints({ ...track.getConstraints(), noiseSuppression: true, autoGainControl: false });
      const after = track.getSettings().autoGainControl; track.stop();
      return { enabled: await render(true), bypass: await render(false), fullVolume: await render(true, 1), before, after };
    });
    assert.equal(result.before, false); assert.equal(result.after, false);
    for (const output of [result.enabled, result.bypass, result.fullVolume]) {
      assert.equal(output.rawUnchanged, true); assert.ok(output.rawLoud > output.rawQuiet * 5);
      assert.equal(output.closed, 0, 'Normalization must not reopen a closed gate');
    }
    assert.ok(Math.abs(result.enabled.quiet - result.enabled.loud) < .02);
    assert.ok(result.bypass.loud > result.bypass.quiet * 5);
    assert.ok(Math.abs(result.fullVolume.loud / result.enabled.loud - 2) < .01, 'Manual volume must apply after normalization');
    console.log('PASS real AudioWorklet rendering: unchanged raw input, outgoing normalization, bypass, post-AGC manual volume, exact closed-gate silence and browser capture AGC disabled');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
