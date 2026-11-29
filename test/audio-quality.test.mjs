import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIO_PROFILES, normalizeQuality, normalizeBuffer, audioDescription, setReceiverBuffer } from '../src/audio-quality.mjs';

const session = 'v=0\r\na=group:BUNDLE 0 1\r\n';
const audio = 'm=audio 9 UDP/TLS/RTP/SAVPF 111 0\r\na=mid:0\r\na=ice-ufrag:preserve\r\na=fingerprint:sha-256 preserve\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1;stereo=1;custom=keep\r\na=rtpmap:0 PCMU/8000\r\na=ptime:60\r\na=maxptime:120\r\n';
const video = 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\na=fmtp:96 custom=untouched\r\n';

test('all quality modes preserve ICE/DTLS/video and consistently replace audio preferences', () => {
  for (const [quality, profile] of Object.entries(AUDIO_PROFILES)) {
    const result = audioDescription({ type: 'offer', sdp: session + audio + video }, quality);
    assert.equal(result.type, 'offer');
    assert.ok(result.sdp.startsWith(session)); assert.ok(result.sdp.endsWith(video));
    assert.ok(result.sdp.includes('a=ice-ufrag:preserve\r\na=fingerprint:sha-256 preserve\r\n'));
    assert.ok(result.sdp.includes(`maxaveragebitrate=${profile.bitrate}`));
    assert.ok(result.sdp.includes(`a=ptime:${profile.packetMs}\r\n`));
    assert.ok(result.sdp.includes(`a=maxptime:${profile.packetMs}\r\n`));
    assert.ok(result.sdp.includes('stereo=0;custom=keep'));
    assert.equal(result.sdp.match(/^a=ptime:/gm).length, 1);
    assert.deepEqual(audioDescription(result, quality), result);
  }
});
test('missing fmtp, non-Opus audio and invalid saved quality are handled', () => {
  const sdp = 'm=audio 9 RTP/SAVPF 109\r\na=rtpmap:109 opus/48000/2\r\n';
  assert.ok(audioDescription({ type: 'answer', sdp }, 'bad').sdp.includes('a=fmtp:109 minptime=10;maxaveragebitrate=16000'));
  const nonOpus = { type: 'offer', sdp: 'm=audio 9 RTP/SAVPF 0\r\na=rtpmap:0 PCMU/8000\r\n' };
  assert.deepEqual(audioDescription(nonOpus, '16k'), nonOpus);
  for (const value of [null, undefined, 'constructor', '__proto__', 'invalid']) assert.equal(normalizeQuality(value), '16k');
  assert.equal(normalizeQuality('high'), '32k'); assert.equal(normalizeQuality('balanced'), '24k');
});
test('receiver buffer uses milliseconds, legacy seconds and safely skips unsupported APIs', () => {
  const receiver = { jitterBufferTarget: null }; setReceiverBuffer(receiver, 10); assert.equal(receiver.jitterBufferTarget, 10);
  setReceiverBuffer(receiver, 60); assert.equal(receiver.jitterBufferTarget, 60);
  const legacy = { playoutDelayHint: null }; setReceiverBuffer(legacy, 40); assert.equal(legacy.playoutDelayHint, 0.04);
  const unsupported = {}; setReceiverBuffer(unsupported, 10); assert.deepEqual(unsupported, {});
  for (const value of [null, -1, 0, '40', 60000]) assert.equal(normalizeBuffer(value), 10);
});
