import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampVolume, friendVolume, microphoneGain, playbackGain, voiceActivity, resolvedTheme } from '../src/ui-state.mjs';
test('independent friend volume, master volume, boost and microphone gain', () => {
  const settings = { volume: 80, micVolume: 150, friendVolumes: { alice: 50, boris: 200 } };
  assert.equal(playbackGain(settings, 'alice'), .4); assert.equal(playbackGain(settings, 'boris'), 1.6);
  assert.equal(friendVolume(settings, 'new'), 100); assert.equal(microphoneGain(settings), 1.5);
  settings.friendVolumes.alice = 0; assert.equal(playbackGain(settings, 'alice'), 0); assert.equal(playbackGain(settings, 'boris'), 1.6);
  assert.equal(clampVolume(-1), 0); assert.equal(clampVolume(1000), 200); assert.equal(clampVolume(NaN), 100);
});
test('voice indicator holds between syllables and distinguishes loud speech', () => {
  const first = voiceActivity(.05, {}, 1000); assert.equal(first.speaking, true); assert.equal(first.loud, false);
  const gap = voiceActivity(0, first, 1200); assert.equal(gap.speaking, true);
  assert.equal(voiceActivity(0, gap, 1400).speaking, false);
  const loud = voiceActivity(.4, {}, 1500); assert.equal(loud.loud, true);
  assert.equal(voiceActivity(0, loud, 1900).loud, true); assert.equal(voiceActivity(0, loud, 2000).loud, false);
  assert.equal(voiceActivity(NaN, {}, 0).speaking, false);
});
test('light, dark and system theme resolve predictably', () => {
  assert.equal(resolvedTheme('light', true), 'light'); assert.equal(resolvedTheme('dark', false), 'dark');
  assert.equal(resolvedTheme('system', true), 'dark'); assert.equal(resolvedTheme('system', false), 'light');
});
