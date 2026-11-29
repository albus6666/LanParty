import test from 'node:test';
import assert from 'node:assert/strict';
import { localTransmission, acceptTransmission, remoteTransmission, transmissionView } from '../src/transmission.mjs';

test('actual gate zero overrides raw activity and previous speaking history', () => {
  const state = localTransmission({ active: true, connected: true, roomGain: 0, closing: true });
  const view = transmissionView(state, .5, { speaking: true, loud: true });
  assert.equal(state, 'closed'); assert.equal(view.speaking, false); assert.equal(view.loud, false);
  assert.equal(view.level, 0); assert.equal(view.compact, '0%');
});
test('closing target is a transition until actual output gate reaches zero', () => {
  for (const roomGain of [1, .4, .001]) {
    const state = localTransmission({ active: true, connected: true, roomGain, closing: true });
    assert.equal(state, 'transition');
    assert.equal(transmissionView(state, .2, { speaking: true }).speaking, false);
  }
});
test('silence, no listeners, mute, volume zero and voice off remain distinct', () => {
  assert.equal(transmissionView('open', 0).compact, 'ТИШИНА');
  assert.equal(localTransmission({ active: true, connected: false }), 'connecting');
  assert.equal(localTransmission({ active: true, connected: true, gain: 0 }), 'closed');
  assert.equal(localTransmission({ active: true, muted: true }), 'muted');
  assert.equal(localTransmission({ active: true, muted: true, deafened: true }), 'deafened');
  assert.match(transmissionView('deafened', .5, { speaking: true }).label, /Звук отключён/);
  assert.equal(transmissionView('deafened', .5, { speaking: true }).level, 0);
  assert.equal(localTransmission({ active: false, roomGain: 0 }), 'off');
  assert.equal(transmissionView('open', .2, { speaking: true }).state, 'sending');
});
test('optional state reports are validated, ordered and expire to an honest legacy fallback', () => {
  const peer = { active: true, connected: true };
  const report = acceptTransmission({ v: 1, epoch: 'test', seq: 3, state: 'closed' }, null, 100);
  assert.equal(remoteTransmission(peer, report, true, 200), 'closed');
  assert.equal(remoteTransmission(peer, report, true, 1400), 'unknown');
  assert.equal(remoteTransmission(peer, null, true, 200), 'unknown');
  assert.equal(transmissionView('unknown', 0).badge, 'НЕТ СИГНАЛА');
  assert.equal(transmissionView('unknown', .2, { speaking: true }).state, 'received');
  for (const frame of [{ v: 1, epoch: 'test', seq: 2, state: 'open' }, { v: 1, epoch: 'test', seq: 4, state: 'fake' }]) {
    assert.equal(acceptTransmission(frame, report, 200), report);
  }
});
