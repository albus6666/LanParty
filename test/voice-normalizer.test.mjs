import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceNormalizer } from '../src/voice-normalizer.mjs';
function tone(amplitude, start = 0) { return Float32Array.from({ length: 128 }, (_, i) => amplitude * Math.sin((start + i) * 2 * Math.PI * 440 / 48000)); }
const rms = data => Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0) / data.length);
function settle(amplitude) {
  const normalizer = new VoiceNormalizer(48000), output = new Float32Array(128);
  for (let i = 0; i < 1500; i++) normalizer.process(tone(amplitude, i * 128), output, true);
  return rms(output);
}
test('outgoing normalization brings quiet and loud speech toward the same level', () => {
  const quiet = settle(.06), loud = settle(.4);
  assert.ok(quiet > .12 && quiet < .16); assert.ok(loud > .12 && loud < .16);
  assert.ok(Math.abs(quiet - loud) < .02);
});
test('normalizer never changes the input used to compare microphones; bypass is exact', () => {
  const normalizer = new VoiceNormalizer(48000), input = tone(.6), original = input.slice(), output = new Float32Array(128);
  normalizer.process(input, output, true); assert.deepEqual(input, original);
  normalizer.process(input, output, false); assert.deepEqual(output, original);
});
test('silence does not increase gain or leak a suppressed microphone; loud peaks are bounded', () => {
  const normalizer = new VoiceNormalizer(48000), output = new Float32Array(128), silence = new Float32Array(128);
  normalizer.process(tone(.06), output, true); const gain = normalizer.gain;
  for (let i = 0; i < 1000; i++) normalizer.process(silence, output, true);
  assert.equal(normalizer.gain, gain); assert.ok(output.every(value => value === 0));
  normalizer.process(tone(4), output, true); assert.ok(output.every(value => Math.abs(value) <= .951));
});
