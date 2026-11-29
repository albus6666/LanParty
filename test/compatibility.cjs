// Exercise the current app against the original app sources in released archives.
const { _electron: electron } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const asar = require('@electron/asar');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'test-output', `compatibility-${Date.now()}`);
const apps = new Set();
const discoveryPort = 20000 + process.pid % 20000;
const wait = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 30000, polling: 100 });
async function close(app) {
  let timer;
  await Promise.race([app.close().catch(() => {}), new Promise(resolve => { timer = setTimeout(() => { app.process().kill(); resolve(); }, 5000); })]);
  clearTimeout(timer); apps.delete(app);
}
async function launch(source, name, executablePath) {
  const app = await electron.launch({ executablePath, args: [...(executablePath ? [] : [source]), `--profile=${path.join(out, name)}`, '--test-media', `--test-discovery-port=${discoveryPort}`], timeout: 60000 });
  apps.add(app);
  const page = await app.firstWindow();
  await wait(page, () => !!document.querySelector('.participant.self'));
  await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.hide(); });
  await page.evaluate(() => {
    const Original = window.RTCPeerConnection;
    window.__connections = [];
    window.RTCPeerConnection = class extends Original { constructor(...args) { super(...args); window.__connections.push(this); } };
  });
  await page.locator('#nickname').fill(name);
  await page.locator('#profile-form').evaluate(form => form.requestSubmit());
  const { settings } = await page.evaluate(() => window.lanparty.init());
  return { app, page, id: settings.id };
}
async function main() {
  await fs.mkdir(out, { recursive: true });
  const current = await launch(process.env.LANPARTY_APP || root, 'Current', process.env.LANPARTY_EXE);
  await current.page.locator('#join').click({ force: true });
  for (const version of ['0.1.0', '0.2.0', '0.3.0']) {
    const archive = path.join(root, 'dist', `LanParty-${version}-Linux-x64.tar.gz`);
    const legacyFolder = path.join(out, version);
    await fs.mkdir(legacyFolder);
    const asarPath = path.join(legacyFolder, 'app.asar');
    await fs.writeFile(asarPath, execFileSync('tar', ['-xOf', archive, `LanParty-${version}-Linux-x64/resources/app.asar`], { maxBuffer: 16 * 1024 * 1024 }));
    const source = path.join(legacyFolder, 'app');
    asar.extractAll(asarPath, source);
    // Only the discovery port of the test copy changes; audio, signal handling
    // and all wire messages remain the original released implementation.
    const legacyNetwork = path.join(source, 'src', 'network.cjs');
    const oldNetwork = await fs.readFile(legacyNetwork, 'utf8');
    assert.ok(oldNetwork.includes('const DISCOVERY_PORT = 45832;'));
    await fs.writeFile(legacyNetwork, oldNetwork.replace('const DISCOVERY_PORT = 45832;', `const DISCOVERY_PORT = ${discoveryPort};`));
    const legacy = await launch(source, `Legacy-${version}`);
    await wait(current.page, id => !!document.querySelector(`[data-peer="${id}"]`), legacy.id);
    await wait(legacy.page, id => !!document.querySelector(`[data-peer="${id}"]`), current.id);
    await legacy.page.locator('#join').click({ force: true });
    // Legacy peers ignore this optional feature and keep normal voice working.
    await current.page.evaluate(id => window.lanparty.save({ roomPeer: id }), legacy.id);
    await wait(current.page, () => document.getElementById('room-status').textContent.includes('Ждём взаимный'));
    for (const client of [current, legacy]) {
      await wait(client.page, async () => {
        const reports = await Promise.all(window.__connections.filter(pc => pc.connectionState === 'connected').map(pc => pc.getStats()));
        return reports.some(stats => [...stats.values()].some(s => s.type === 'inbound-rtp' && s.kind === 'audio' && s.bytesReceived > 0) && [...stats.values()].some(s => s.type === 'outbound-rtp' && s.kind === 'audio' && s.bytesSent > 0));
      });
    }
    await current.page.locator('#mute').click({ force: true });
    await wait(legacy.page, id => document.querySelector(`[data-peer="${id}"]`).textContent.includes('Микрофон отключён'), current.id);
    await current.page.locator('#mute').click({ force: true });
    assert.equal(JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8')).version, version);
    console.log(`PASS current ↔ ${version}: discovery, bidirectional audio RTP, mute state`);
    await current.page.evaluate(() => window.lanparty.save({ roomPeer: '' }));
    await close(legacy.app);
    await wait(current.page, id => !document.querySelector(`[data-peer="${id}"]`), legacy.id);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { for (const app of apps) await close(app); process.exit(process.exitCode || 0); });
