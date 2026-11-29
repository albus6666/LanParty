const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const net = require('node:net');
const { LanService, cleanName, isLocalAddress, PROTOCOL } = require('../src/network.cjs');

async function until(predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error('Timed out waiting for network state');
}
function announceTo(receiver, sender) {
  receiver.receiveAnnouncement(Buffer.from(JSON.stringify(sender.announcement())), { address: '127.0.0.1' });
}
test('nickname and source address validation', () => {
  assert.equal(cleanName('  Игрок\n\u0000  '), 'Игрок');
  assert.equal(cleanName('  '), 'Игрок');
  assert.equal(cleanName('a'.repeat(90)).length, 32);
  for (const address of ['192.168.1.5', '10.0.0.2', '172.16.0.2', '100.70.1.5', '127.0.0.1', '::ffff:192.168.4.2']) assert.ok(isLocalAddress(address));
  for (const address of ['8.8.8.8', '172.32.0.1', '192.0.2.1', 'garbage', '192.168.1.999']) assert.equal(isLocalAddress(address), false);
});
test('two real TCP peers discover, exchange SDP/ICE, update names and reconnect', async t => {
  const a = new LanService({ tcpPort: 0, discoveryPort: 0, heartbeatMs: 60000 });
  const b = new LanService({ tcpPort: 0, discoveryPort: 0, heartbeatMs: 60000 });
  t.after(async () => { await Promise.all([a.stop(), b.stop()]); });
  await Promise.all([a.start(), b.start()]);
  announceTo(a, b); announceTo(b, a);
  await until(() => a.listPeers()[0]?.connected && b.listPeers()[0]?.connected);
  let received;
  b.on('signal', value => { received = value; });
  const payload = { description: { type: 'offer', sdp: 'test SDP' }, candidate: { candidate: 'LAN candidate' } };
  assert.ok(a.signal(b.id, payload));
  await until(() => received);
  assert.deepEqual(received, { from: a.id, payload });
  a.setState({ name: 'Новый ник', active: true, muted: true, deafened: false });
  await until(() => b.listPeers()[0].name === 'Новый ник');
  assert.equal(b.listPeers()[0].active, true);
  assert.equal(b.listPeers()[0].muted, true);
  a.peers.get(b.id).socket.destroy();
  await until(() => !a.listPeers()[0].connected && !b.listPeers()[0].connected);
  announceTo(a, b); announceTo(b, a);
  await until(() => a.listPeers()[0]?.connected && b.listPeers()[0]?.connected);
  a.receiveAnnouncement(Buffer.from(JSON.stringify(b.announcement('bye'))), { address: '127.0.0.1' });
  assert.equal(a.listPeers().length, 0);
});
test('malformed, oversized, external discovery and foreign goodbye are ignored', async t => {
  const service = new LanService({ tcpPort: 0, discoveryPort: 0, heartbeatMs: 60000 });
  t.after(() => service.stop()); await service.start();
  const packet = { protocol: PROTOCOL, type: 'hello', id: randomUUID(), sessionId: randomUUID(), port: 12345, name: '<img src=x>' };
  service.receiveAnnouncement(Buffer.from('{'), { address: '127.0.0.1' });
  service.receiveAnnouncement(Buffer.alloc(3000), { address: '127.0.0.1' });
  service.receiveAnnouncement(Buffer.from(JSON.stringify(packet)), { address: '8.8.8.8' });
  service.receiveAnnouncement(Buffer.from(JSON.stringify({ ...packet, port: -1 })), { address: '127.0.0.1' });
  assert.equal(service.listPeers().length, 0);
  service.id = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  service.receiveAnnouncement(Buffer.from(JSON.stringify(packet)), { address: '127.0.0.1' });
  assert.equal(service.listPeers()[0].name, '<img src=x>');
  service.receiveAnnouncement(Buffer.from(JSON.stringify({ ...packet, type: 'bye', sessionId: randomUUID() })), { address: '127.0.0.1' });
  assert.equal(service.listPeers().length, 1);
  service.peers.get(packet.id).lastSeen = Date.now() - 10000; service.expire();
  assert.equal(service.listPeers().length, 0);
});
test('TCP rejects non-handshake traffic and releases socket', async t => {
  const service = new LanService({ tcpPort: 0, discoveryPort: 0, heartbeatMs: 60000 });
  t.after(() => service.stop()); await service.start();
  const socket = net.createConnection({ host: '127.0.0.1', port: service.port });
  socket.on('error', () => {});
  socket.resume();
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write(JSON.stringify({ type: 'signal', payload: { exploit: 'ignored' } }) + '\n');
  await until(() => socket.destroyed);
  assert.equal(service.listPeers().length, 0);
});
