const { EventEmitter } = require('node:events');
const dgram = require('node:dgram');
const net = require('node:net');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

const DISCOVERY_PORT = 45832;
const GROUP = '239.255.42.99';
const PROTOCOL = 'lanparty-voice-v1';
const MAX_PEERS = 24;
const MAX_FRAME = 96 * 1024;
const validId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const cleanName = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 32) || 'Игрок' : 'Игрок';
function isLocalAddress(address) {
  const parts = address.replace(/^::ffff:/, '').split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
function interfaces() {
  return Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal);
}
function broadcastAddresses() {
  return [...new Set(['255.255.255.255', ...interfaces().map(i => i.address.split('.').map((part, n) => Number(part) | (255 ^ Number(i.netmask.split('.')[n]))).join('.'))])];
}

class LanService extends EventEmitter {
  constructor({ id = randomUUID(), name = 'Игрок', discoveryPort = DISCOVERY_PORT, tcpPort = 45833, heartbeatMs = 2000, staleMs = 9000 } = {}) {
    super();
    this.id = id;
    this.sessionId = randomUUID();
    this.name = cleanName(name);
    this.discoveryPort = discoveryPort;
    this.tcpPort = tcpPort;
    this.heartbeatMs = heartbeatMs;
    this.staleMs = staleMs;
    this.peers = new Map();
    this.sockets = new Set();
    this.stopped = false;
    this.active = false;
    this.muted = false;
    this.deafened = false;
    this.lastError = '';
  }
  status() {
    return { id: this.id, name: this.name, port: this.port, discoveryPort: this.discoveryPort, addresses: interfaces().map(i => i.address), error: this.lastError, maxPeers: MAX_PEERS };
  }
  report(error) {
    this.lastError = String(error.message || error);
    this.emit('diagnostic', this.status());
  }
  async start() {
    this.server = net.createServer(socket => this.attach(socket));
    await new Promise((resolve, reject) => {
      const onError = error => {
        if (error.code === 'EADDRINUSE' && this.tcpPort !== 0) { this.tcpPort = 0; this.server.listen(0, '0.0.0.0'); }
        else reject(error);
      };
      this.server.on('error', onError);
      this.server.once('listening', () => { this.server.removeListener('error', onError); resolve(); });
      this.server.listen(this.tcpPort, '0.0.0.0');
    });
    this.server.on('error', error => this.report(error));
    this.port = this.server.address().port;
    this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udp.on('error', error => this.report(error));
    this.udp.on('message', (data, info) => this.receiveAnnouncement(data, info));
    await new Promise((resolve, reject) => {
      this.udp.once('error', reject);
      this.udp.bind(this.discoveryPort, '0.0.0.0', () => { this.udp.removeListener('error', reject); resolve(); });
    });
    this.discoveryPort = this.udp.address().port;
    this.udp.setBroadcast(true);
    this.udp.setMulticastTTL(1);
    this.udp.setMulticastLoopback(true);
    const adapters = interfaces();
    for (const address of [...adapters.map(i => i.address), '127.0.0.1']) {
      try { this.udp.addMembership(GROUP, address); } catch { /* Some virtual adapters do not support multicast. */ }
    }
    this.timer = setInterval(() => { this.announce(); this.expire(); }, this.heartbeatMs);
    this.announce();
    return this.status();
  }
  announcement(type = 'hello') {
    return { protocol: PROTOCOL, type, id: this.id, sessionId: this.sessionId, name: this.name, port: this.port, active: this.active, muted: this.muted, deafened: this.deafened };
  }
  announce() {
    if (!this.udp || this.stopped) return;
    for (const peer of this.peers.values()) this.write(peer.socket, { type: 'state', name: this.name, active: this.active, muted: this.muted, deafened: this.deafened });
    const data = Buffer.from(JSON.stringify(this.announcement()));
    for (const address of [...broadcastAddresses(), GROUP]) {
      this.udp.send(data, this.discoveryPort, address, error => { if (error && !this.stopped) this.report(error); });
    }
  }
  receiveAnnouncement(data, info) {
    if (data.length > 2048 || !isLocalAddress(info.address)) return;
    let packet;
    try { packet = JSON.parse(data); } catch { return; }
    if (packet.protocol !== PROTOCOL || !validId(packet.id) || !validId(packet.sessionId) || packet.id === this.id) return;
    const old = this.peers.get(packet.id);
    if (packet.type === 'bye') {
      if (old?.sessionId === packet.sessionId && old.address === info.address) this.removePeer(packet.id);
      return;
    }
    if (packet.type !== 'hello' || !Number.isInteger(packet.port) || packet.port < 1 || packet.port > 65535) return;
    if (!old && this.peers.size >= MAX_PEERS) return;
    if (old && old.sessionId !== packet.sessionId) this.removePeer(packet.id);
    const peer = this.peers.get(packet.id) || { id: packet.id };
    const changed = !peer.sessionId || peer.name !== cleanName(packet.name) || peer.active !== !!packet.active || peer.muted !== !!packet.muted || peer.deafened !== !!packet.deafened;
    Object.assign(peer, { sessionId: packet.sessionId, name: cleanName(packet.name), port: packet.port, address: info.address, active: !!packet.active, muted: !!packet.muted, deafened: !!packet.deafened, lastSeen: Date.now() });
    this.peers.set(peer.id, peer);
    if (changed) this.emitPeers();
    if (!old) this.announce();
    if (this.id < peer.id && !peer.socket && !peer.connecting) this.connect(peer);
  }
  connect(peer) {
    if (this.stopped) return;
    peer.connecting = true;
    const socket = net.createConnection({ host: peer.address, port: peer.port });
    this.attach(socket, peer.id);
    socket.once('connect', () => { peer.connecting = false; });
    socket.once('close', () => { peer.connecting = false; });
  }
  attach(socket, expectedId) {
    if (this.stopped || this.sockets.size >= MAX_PEERS * 2) { socket.destroy(); return; }
    this.sockets.add(socket);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 3000);
    socket.setEncoding('utf8');
    let buffer = '';
    let remoteId;
    const deadline = setTimeout(() => socket.destroy(), 5000);
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(deadline);
      this.sockets.delete(socket);
      const peer = this.peers.get(remoteId);
      if (peer?.socket === socket) { delete peer.socket; this.emitPeers(); }
    });
    const hello = () => {
      if (!isLocalAddress(socket.remoteAddress || '')) { socket.destroy(); return; }
      this.write(socket, { type: 'hello', ...this.announcement() });
    };
    if (socket.connecting) socket.once('connect', hello); else hello();
    socket.on('data', chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_FRAME) { socket.destroy(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let packet;
        try { packet = JSON.parse(line); } catch { socket.destroy(); return; }
        if (!remoteId) {
          if (packet.type !== 'hello' || packet.protocol !== PROTOCOL || !validId(packet.id) || !validId(packet.sessionId) || packet.id === this.id || (expectedId && expectedId !== packet.id) || !Number.isInteger(packet.port) || packet.port < 1 || packet.port > 65535) { socket.destroy(); return; }
          const existing = this.peers.get(packet.id);
          if (existing?.socket && !existing.socket.destroyed) { socket.destroy(); return; }
          if (!existing && this.peers.size >= MAX_PEERS) { socket.destroy(); return; }
          remoteId = packet.id;
          clearTimeout(deadline);
          const peer = existing || { id: remoteId };
          Object.assign(peer, { sessionId: packet.sessionId, name: cleanName(packet.name), port: packet.port, address: socket.remoteAddress.replace(/^::ffff:/, ''), active: !!packet.active, muted: !!packet.muted, deafened: !!packet.deafened, lastSeen: Date.now(), socket });
          this.peers.set(remoteId, peer);
          this.emitPeers();
          this.emit('connected', remoteId);
        } else if (packet.type === 'signal') {
          if (packet.payload && typeof packet.payload === 'object' && JSON.stringify(packet.payload).length < 64000) this.emit('signal', { from: remoteId, payload: packet.payload });
        } else if (packet.type === 'state') {
          const peer = this.peers.get(remoteId);
          if (peer) { Object.assign(peer, { name: cleanName(packet.name), active: !!packet.active, muted: !!packet.muted, deafened: !!packet.deafened, lastSeen: Date.now() }); this.emitPeers(); }
        }
      }
    });
  }
  write(socket, packet) {
    if (!socket || socket.destroyed || socket.writableLength > MAX_FRAME * 4) return false;
    socket.write(`${JSON.stringify(packet)}\n`);
    return true;
  }
  signal(id, payload) { return this.write(this.peers.get(id)?.socket, { type: 'signal', payload }); }
  setState(state) {
    if ('name' in state) this.name = cleanName(state.name);
    for (const key of ['active', 'muted', 'deafened']) if (key in state) this[key] = !!state[key];
    for (const peer of this.peers.values()) this.write(peer.socket, { type: 'state', name: this.name, active: this.active, muted: this.muted, deafened: this.deafened });
    this.announce();
  }
  listPeers() {
    return [...this.peers.values()].map(p => ({ id: p.id, name: p.name, address: p.address, active: p.active, muted: p.muted, deafened: p.deafened, connected: !!p.socket && !p.socket.destroyed })).sort((a, b) => a.name.localeCompare(b.name));
  }
  emitPeers() { this.emit('peers', this.listPeers()); }
  removePeer(id) {
    const peer = this.peers.get(id);
    this.peers.delete(id);
    peer?.socket?.destroy();
    this.emitPeers();
  }
  expire() {
    for (const peer of this.peers.values()) {
      if (Date.now() - peer.lastSeen > this.staleMs) this.removePeer(peer.id);
      else if (this.id < peer.id && !peer.socket && !peer.connecting) this.connect(peer);
    }
  }
  async stop() {
    if (this.stopped) return;
    clearInterval(this.timer);
    if (this.udp) {
      const bye = Buffer.from(JSON.stringify(this.announcement('bye')));
      await Promise.all([...broadcastAddresses(), GROUP].map(address => new Promise(resolve => this.udp.send(bye, this.discoveryPort, address, () => resolve()))));
    }
    this.stopped = true;
    for (const socket of this.sockets) socket.destroy();
    await Promise.all([
      this.udp ? new Promise(resolve => this.udp.close(resolve)) : Promise.resolve(),
      this.server?.listening ? new Promise(resolve => this.server.close(resolve)) : Promise.resolve()
    ]);
  }
}
module.exports = { LanService, cleanName, isLocalAddress, broadcastAddresses, DISCOVERY_PORT, PROTOCOL, GROUP };
