const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'test-output');
const errors = [];
const apps = [];
const discoveryPort = 40000 + process.pid % 20000;
async function closeApp(app) {
  let timer;
  await Promise.race([app.close().catch(() => {}), new Promise(resolve => { timer = setTimeout(() => { app.process().kill(); resolve(); }, 4000); })]);
  clearTimeout(timer);
}
async function launch(name, source = root) {
  const profile = path.join(out, `${name}-${Date.now()}`);
  const executablePath = process.env.LANPARTY_EXE;
  const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : [source]), `--profile=${profile}`, '--test-media', `--test-discovery-port=${discoveryPort}`], timeout: 60000 });
  apps.push(app);
  app.process().on('exit', (code, signal) => console.log(`PROCESS ${name} exited: code=${code} signal=${signal}`));
  app.process().stderr.on('data', data => { if (/FATAL|ERROR|crash/i.test(data.toString())) console.log(`ELECTRON ${name}`, data.toString().slice(0, 1500)); });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.hide(); });
  page.on('crash', () => console.log(`RENDERER ${name} crashed`));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) console.log('RENDERER', message.text()); });
  await page.waitForFunction(() => document.getElementById('participants').children.length > 0, undefined, { polling: 100 });
  await page.waitForSelector('.participant.self');
  await page.evaluate(() => {
    const Original = window.RTCPeerConnection;
    window.__testConnections = [];
    window.RTCPeerConnection = class extends Original { constructor(...args) { super(...args); window.__testConnections.push(this); } };
  });
  return { app, page, profile };
}
async function main() {
  await fs.mkdir(out, { recursive: true });
  const source = path.join(out, `LanParty [Тест] 100%20-${Date.now()}`);
  if (!process.env.LANPARTY_EXE) {
    await fs.mkdir(source);
    await Promise.all(['src', 'assets', 'package.json'].map(file => fs.cp(path.join(root, file), path.join(source, file), { recursive: true })));
  }
  const a = await launch('alice', source);
  const overlay = a.app.windows().find(page => page !== a.page) || await a.app.waitForEvent('window');
  await overlay.waitForURL('**/overlay.html');
  const overlayData = await overlay.evaluate(() => window.overlay.init());
  assert.ok(overlayData.people.some(person => person.self));
  console.log('PASS main window and overlay IPC initialization');
  const b = await launch('boris');
  await a.page.locator('#nickname').fill('Алиса'); await a.page.locator('#profile-form').evaluate(form => form.requestSubmit());
  await b.page.locator('#nickname').fill('Борис'); await b.page.locator('#profile-form').evaluate(form => form.requestSubmit());
  await a.page.waitForFunction(() => [...document.querySelectorAll('.participant-name')].some(n => n.textContent === 'Борис'), { timeout: 20000 });
  await b.page.waitForFunction(() => [...document.querySelectorAll('.participant-name')].some(n => n.textContent === 'Алиса'), { timeout: 20000 });
  console.log('PASS automatic multicast/broadcast discovery and nickname updates');
  await a.page.locator('#join').click({ force: true }); await b.page.locator('#join').click({ force: true });
  for (const { page } of [a, b]) await page.waitForFunction(() => document.getElementById('call-subtitle').textContent.includes('Голосовая связь: 1'), { timeout: 30000 });
  console.log('PASS real WebRTC audio connection in both directions');
  for (const { page } of [a, b]) await page.waitForFunction(async () => {
    const reports = await Promise.all(window.__testConnections.filter(pc => pc.connectionState === 'connected').map(pc => pc.getStats()));
    return reports.some(stats => [...stats.values()].some(s => s.type === 'inbound-rtp' && s.kind === 'audio' && s.bytesReceived > 0) && [...stats.values()].some(s => s.type === 'outbound-rtp' && s.kind === 'audio' && s.bytesSent > 0));
  });
  console.log('PASS audio RTP packets sent and received by both participants');
  for (const bitrate of [6000, 8000, 12000, 16000, 24000, 32000]) {
    const quality = `${bitrate / 1000}k`, packetMs = 10, bufferMs = 10;
    for (const { page } of [a, b]) {
      await page.locator('#audio-quality').selectOption(quality);
      await page.waitForFunction(() => !document.getElementById('audio-quality').disabled);
    }
    for (const { page } of [a, b]) await page.waitForFunction(({ bitrate, packetMs, bufferMs }) => {
      const pc = window.__testConnections.find(pc => pc.connectionState === 'connected');
      return pc?.signalingState === 'stable'
        && pc.getSenders().some(sender => sender.getParameters().encodings?.[0]?.maxBitrate === bitrate)
        && pc.getReceivers().every(receiver => !('jitterBufferTarget' in receiver) || receiver.jitterBufferTarget === bufferMs)
        && pc.remoteDescription.sdp.includes(`a=ptime:${packetMs}\r\n`)
        && pc.remoteDescription.sdp.includes(`maxaveragebitrate=${bitrate}`);
    }, { bitrate, packetMs, bufferMs });
    const measure = page => page.evaluate(async () => {
      const pc = window.__testConnections.find(pc => pc.connectionState === 'connected');
      const reports = await pc.getStats();
      const rtp = [...reports.values()].find(r => r.type === 'outbound-rtp' && r.kind === 'audio');
      return { packets: rtp.packetsSent, bytes: rtp.bytesSent, time: rtp.timestamp };
    });
    const before = await measure(a.page);
    await a.page.waitForTimeout(1800);
    const after = await measure(a.page);
    const packetsPerSecond = (after.packets - before.packets) * 1000 / (after.time - before.time);
    assert.ok(packetsPerSecond > (packetMs === 10 ? 75 : 35) && packetsPerSecond < (packetMs === 10 ? 120 : 70), `${quality}: unexpected packet rate ${packetsPerSecond}`);
    assert.ok(after.bytes > before.bytes);
    for (const { page } of [a, b]) assert.equal(await page.evaluate(() => window.__testConnections.length), 1, 'Quality switching replaced the live connection');
    console.log(`PASS live ${quality} profile: ${bitrate} bit/s cap, ${bufferMs} ms target buffer, ${Math.round(packetsPerSecond)} audio packets/sec`);
  }
  for (const bufferMs of [20, 40, 60, 10]) {
    await a.page.locator('#playout-buffer').selectOption(String(bufferMs));
    await a.page.waitForFunction(bufferMs => {
      const pc = window.__testConnections.find(pc => pc.connectionState === 'connected');
      return !document.getElementById('playout-buffer').disabled && pc?.getReceivers().every(receiver => receiver.jitterBufferTarget === bufferMs);
    }, bufferMs);
  }
  console.log('PASS independent live playout buffer: 10 / 20 / 40 / 60 ms');
  const states = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getWebRTCIPHandlingPolicy());
  assert.equal(typeof states, 'string');
  await a.page.locator('#mute').click({ force: true });
  await b.page.waitForFunction(() => [...document.querySelectorAll('.participant')].some(n => n.textContent.includes('Алиса') && n.textContent.includes('Микрофон отключён')));
  await a.page.locator('#mute').click({ force: true });
  await a.page.locator('#deafen').click({ force: true });
  await b.page.waitForFunction(() => [...document.querySelectorAll('.participant')].some(n => n.textContent.includes('Алиса') && n.textContent.includes('Звук отключён')));
  await a.page.locator('#deafen').click({ force: true });
  console.log('PASS mute and deafen propagated to other participant');
  await a.page.locator('#volume').fill('42'); await a.page.locator('#volume').dispatchEvent('change');
  await a.page.locator('.audio-options').evaluate(details => { details.open = true; });
  await a.page.locator('#noiseSuppression').evaluate(checkbox => { checkbox.checked = false; checkbox.dispatchEvent(new Event('change', { bubbles: true })); });
  const inputValues = await a.page.locator('#input-device option').evaluateAll(options => options.map(o => o.value));
  if (inputValues.length > 1) { await a.page.locator('#input-device').selectOption(inputValues[1]); await a.page.waitForTimeout(1000); }
  const outputValues = await a.page.locator('#output-device option').evaluateAll(options => options.map(o => o.value));
  if (outputValues.length > 1) { await a.page.locator('#output-device').selectOption(outputValues[1]); await a.page.waitForTimeout(500); }
  await a.page.locator('#join').click({ force: true });
  await b.page.waitForFunction(() => [...document.querySelectorAll('.participant')].some(n => n.textContent.includes('Алиса') && /голос выключен/i.test(n.textContent)));
  await a.page.locator('#join').click({ force: true });
  await b.page.waitForFunction(() => document.getElementById('call-subtitle').textContent.includes('Голосовая связь: 1'), { timeout: 30000 });
  console.log('PASS leaving and rejoining voice');
  const config = JSON.parse(await fs.readFile(path.join(a.profile, 'settings.json'), 'utf8'));
  assert.equal(config.name, 'Алиса'); assert.equal(config.volume, 42); assert.equal(config.noiseSuppression, false); assert.equal(config.quality, '32k'); assert.equal(config.bufferMs, 10);
  await closeApp(b.app); apps.splice(apps.indexOf(b.app), 1);
  await a.page.waitForFunction(() => document.querySelectorAll('.participant').length === 1, { timeout: 15000 });
  console.log('PASS preferences persisted and disconnected peer removed');
  assert.deepEqual(errors, []);
  const warnings = await a.page.locator('#notice').textContent();
  assert.equal(warnings, '', `Unexpected UI warning: ${warnings}`);
  console.log('PASS no renderer errors or audio warnings');
}
main().catch(async error => {
  console.error(error); process.exitCode = 1;
  for (const app of apps) {
    try {
      const page = app.windows()[0];
      console.log(await page.evaluate(() => ({ notice: document.getElementById('notice').textContent, subtitle: document.getElementById('call-subtitle').textContent, connections: window.__testConnections?.map(pc => ({ state: pc.connectionState, signaling: pc.signalingState, senders: pc.getSenders().map(s => s.getParameters()), receivers: pc.getReceivers().map(r => ({ target: r.jitterBufferTarget })) })) })));
    } catch {}
  }
}).finally(async () => {
  for (const app of apps) {
    await closeApp(app);
  }
  process.exit(process.exitCode || 0);
});
