import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomMicGate } from '../src/room-mic.mjs';
const aId = '00000000-0000-0000-0000-000000000001';
const bId = '00000000-0000-0000-0000-000000000002';
function pair() { const a = new RoomMicGate(aId), b = new RoomMicGate(bId); a.select(bId); b.select(aId); return [a, b]; }
function exchange(a, b, own, other, now, activeA = true, activeB = true) {
  const frameB = b.tick(other, activeB, true, now).frame;
  a.receive(bId, frameB, now);
  const first = a.tick(own, activeA, true, now);
  b.receive(aId, first.frame, now);
  return [first, b.tick(other, activeB, true, now)];
}
test('sustained louder speech switches the pair; syllable pauses retain the winner', () => {
  const [a, b] = pair();
  assert.deepEqual(exchange(a, b, .3, .05, 0).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .03, .4, 100).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .03, .4, 200).map(s => s.gain), [0, 1]);
  exchange(a, b, .5, .01, 210);
  assert.deepEqual(exchange(a, b, .5, .01, 310).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, 0, 0, 400).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, 0, 0, 800).map(s => s.gain), [1, 1]);
});
test('modest fluctuations and short spikes cannot steal the microphone', () => {
  const [a, b] = pair();
  exchange(a, b, .2, .1, 0);
  assert.deepEqual(exchange(a, b, .2, .21, 70).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .2, .23, 140).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .2, .4, 200).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .2, .1, 260).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .2, .4, 300).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .2, .4, 390).map(s => s.gain), [0, 1]);
});
test('a modest challenger must respect the minimum hold; a clear new speaker can take over sooner', () => {
  const [a, b] = pair();
  exchange(a, b, .2, .1, 0);
  exchange(a, b, .2, .4, 50);
  assert.deepEqual(exchange(a, b, .2, .4, 150).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, .2, .4, 260).map(s => s.gain), [0, 1]);
  exchange(a, b, .6, .01, 280);
  assert.deepEqual(exchange(a, b, .6, .01, 380).map(s => s.gain), [1, 0]);
});
test('configurable hold uses the larger setting of the pair and releases at the chosen time', () => {
  const [a, b] = pair(); a.configure(50); b.configure(150);
  assert.equal(exchange(a, b, .2, .1, 0)[0].holdMs, 150);
  assert.deepEqual(exchange(a, b, 0, 0, 100).map(s => s.gain), [1, 0]);
  assert.deepEqual(exchange(a, b, 0, 0, 151).map(s => s.gain), [1, 1]);
  a.configure(0); b.configure(0);
  exchange(a, b, .2, .1, 200);
  assert.deepEqual(exchange(a, b, 0, 0, 201).map(s => s.gain), [1, 1]);
  a.configure(9999); assert.equal(a.holdMs, 1500);
  a.configure(-1); assert.equal(a.holdMs, 0);
  a.configure(NaN); assert.equal(a.holdMs, 450);
});
test('older paired clients without a hold setting retain the compatible 450 ms fallback', () => {
  const [a, b] = pair(); a.configure(0);
  const frame = b.tick(.1, true, true, 0).frame; delete frame.holdMs;
  a.receive(bId, frame, 0);
  assert.equal(a.tick(.2, true, true, 0).holdMs, 450);
});
test('legacy amplified reports cannot gate a raw-input client, and legacy mic is left open', () => {
  const a = new RoomMicGate(aId); a.select(bId);
  a.receive(bId, { v: 1, partner: aId, epoch: 'legacy', seq: 1, active: true, level: .9, winner: bId }, 0);
  const state = a.tick(.2, true, true, 1);
  assert.equal(state.status, 'waiting'); assert.equal(state.gain, 1);
  assert.equal(state.frame.active, false); assert.equal(state.frame.level, 0);
});
test('manual mute is excluded; stale reports, disconnects and unpairing release suppression', () => {
  const [a, b] = pair();
  assert.deepEqual(exchange(a, b, .6, .1, 0, false).map(s => s.gain), [0, 1]);
  assert.equal(a.tick(.4, true, true, 701).gain, 1);
  exchange(a, b, .1, .5, 800);
  assert.equal(a.tick(.4, true, false, 801).gain, 1);
  a.select(''); assert.equal(a.tick(.4, true, true, 802).status, 'off');
});
test('old clients and one-sided selection remain open; arbitrary peers cannot close a mic', () => {
  const a = new RoomMicGate(aId); a.select(bId);
  assert.equal(a.tick(.3, true, true, 0).gain, 1);
  a.receive('foreign', { v: 1, partner: aId }, 0);
  assert.equal(a.tick(.3, true, true, 1).status, 'waiting');
  a.receive(bId, { v: 1, partner: aId, active: true, level: NaN, seq: 0, epoch: 'x', winner: bId }, 2);
  assert.equal(a.tick(.3, true, true, 3).gain, 1);
  a.receive(bId, { v: 1, partner: '' }, 4);
  assert.equal(a.tick(.3, true, true, 5).gain, 1);
});
test('replayed frames are ignored and peer changes clear the old winner', () => {
  const [a, b] = pair();
  exchange(a, b, .1, .5, 0);
  const frame = b.tick(.5, true, true, 1).frame;
  a.receive(bId, frame, 1);
  a.receive(bId, { ...frame, active: false }, 2);
  assert.equal(a.tick(.1, true, true, 3).gain, 0);
  a.select('00000000-0000-0000-0000-000000000003');
  assert.equal(a.tick(.1, true, true, 4).gain, 1);
});
