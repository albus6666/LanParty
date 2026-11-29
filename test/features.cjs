const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'test-output');
const apps = [];
const errors = [];
const discoveryPort = 20000 + process.pid % 20000;
const wait = (page, fn, argument) => page.waitForFunction(fn, argument, { polling: 100, timeout: 25000 });
async function close(app) {
  let timer;
  await Promise.race([app.close().catch(() => {}), new Promise(resolve => { timer = setTimeout(() => { app.process().kill(); resolve(); }, 5000); })]);
  clearTimeout(timer);
}
function tone() {
  const samples = 48000, buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8); buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(48000, 24); buffer.writeUInt32LE(96000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 440 / 48000) * .3 * 32767), 44 + i * 2);
  return buffer;
}
async function launch(name, profile) {
  profile ||= path.join(out, `features-${name}-${Date.now()}`);
  const executablePath = process.env.LANPARTY_EXE;
  const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : [root]), `--profile=${profile}`, '--test-media', `--test-discovery-port=${discoveryPort}`, `--use-file-for-fake-audio-capture=${path.join(out, 'voice-tone.wav')}`], timeout: 60000 });
  apps.push(app);
  const page = await app.firstWindow();
  await wait(page, () => !!document.querySelector('.participant.self'));
  await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.hide(); });
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => {
    window.__gainNodes = [];
    window.__delayNodes = [];
    window.__peerConnections = [];
    const OriginalPeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends OriginalPeer { constructor(...args) { super(...args); window.__peerConnections.push(this); } };
    window.__audios = [];
    const OriginalAudio = window.Audio;
    window.Audio = function(...args) { const audio = new OriginalAudio(...args); window.__audios.push(audio); return audio; };
    const Original = window.AudioContext;
    window.__captureSettings = [];
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const input = await getUserMedia(constraints);
      window.__captureSettings.push(input.getAudioTracks()[0].getSettings());
      // Independent physical input level, ahead of the app's metering/AGC.
      const context = new Original(); await context.resume();
      const source = context.createMediaStreamSource(input), amplitude = context.createGain(), output = context.createMediaStreamDestination();
      source.connect(amplitude); amplitude.connect(output);
      window.__captureAmplitude = amplitude;
      return output.stream;
    };
    window.AudioContext = class extends Original {
      createGain() { const node = super.createGain(); window.__gainNodes.push(node); return node; }
      createDelay(...args) { const node = super.createDelay(...args); window.__delayNodes.push(node); return node; }
    };
  });
  await page.locator('#nickname').fill(name); await page.locator('#profile-form').evaluate(form => form.requestSubmit());
  await page.evaluate(() => window.lanparty.save({ noiseSuppression: false, autoGainControl: false, echoCancellation: false }));
  const data = await page.evaluate(() => window.lanparty.init());
  return { app, page, profile, id: data.settings.id };
}
async function setRange(page, selector, value) {
  await page.locator(selector).evaluate((element, value) => { element.value = String(value); element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true })); }, value);
}
async function main() {
  await fs.mkdir(out, { recursive: true }); await fs.writeFile(path.join(out, 'voice-tone.wav'), tone());
  const a = await launch('Алиса'), b = await launch('Борис'), c = await launch('Виктор');
  for (const client of [a, b, c]) assert.equal((await client.page.evaluate(() => window.lanparty.init())).network.discoveryPort, discoveryPort);
  for (const client of [a, b, c]) {
    await wait(client.page, () => document.querySelectorAll('.participant').length >= 3);
    await client.page.locator('#join').click({ force: true });
    await wait(client.page, () => !!window.__captureAmplitude && !document.getElementById('join').disabled && document.getElementById('call-title').textContent === 'Голос включён');
  }
  await b.page.evaluate(() => { window.__captureAmplitude.gain.value = .3; });
  await c.page.evaluate(() => { window.__captureAmplitude.gain.value = .5; });
  for (const client of [a, b, c]) assert.equal(await client.page.evaluate(() => window.__captureSettings.at(-1).autoGainControl), false, 'Browser capture AGC must be disabled');
  for (const client of [a, b, c]) await wait(client.page, () => document.getElementById('call-subtitle').textContent.includes('Голосовая связь: 2'));
  await wait(a.page, () => window.__gainNodes.length === 4);
  assert.equal(await a.page.evaluate(() => window.__delayNodes.at(-1).delayTime.value), 0, 'Ordinary voice must have no added lookahead');
  console.log('PASS three-way real voice connection');
  await setRange(a.page, `[data-friend-volume="${b.id}"]`, 35);
  await setRange(a.page, `[data-friend-volume="${c.id}"]`, 170);
  await wait(a.page, () => {
    const gains = window.__gainNodes.map(node => node.gain.value);
    return gains.some(value => Math.abs(value - .85 * .35) < .005) && gains.some(value => Math.abs(value - .85 * 1.7) < .005);
  });
  await setRange(a.page, '#volume', 50);
  await wait(a.page, () => { const values = window.__gainNodes.map(node => node.gain.value); return values.some(v => Math.abs(v - .175) < .005) && values.some(v => Math.abs(v - .85) < .005); });
  console.log('PASS independent friend gains including boost and master multiplication');
  await a.page.locator('#overlay-enabled').check({ force: true });
  await a.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей')); window.showInactive(); });
  const overlay = a.app.windows().find(page => page.url().endsWith('overlay.html'));
  assert.ok(overlay, 'Overlay window missing');
  overlay.on('pageerror', error => errors.push(error.message));
  await wait(overlay, () => document.querySelectorAll('.person').length >= 3);
  assert.equal(await a.page.locator('#overlay-locked').isChecked(), true, 'New profiles must pass mouse input through to the game');
  await wait(overlay, () => document.body.classList.contains('locked'));
  const compact = await overlay.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    header: getComputedStyle(document.querySelector('header')).display,
    footer: getComputedStyle(document.querySelector('footer')).display,
    background: getComputedStyle(document.querySelector('.overlay-panel')).backgroundColor,
    avatar: document.querySelector('.avatar').getBoundingClientRect().width,
    row: document.querySelector('.person').getBoundingClientRect().height,
    overflow: document.documentElement.scrollWidth > innerWidth
  }));
  assert.deepEqual(compact, { width: 224, height: 200, header: 'none', footer: 'none', background: 'rgba(0, 0, 0, 0)', avatar: 28, row: 30, overflow: false });
  await overlay.screenshot({ path: path.join(out, 'overlay-compact-game.png'), omitBackground: true });
  await a.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей'));
    const original = window.setIgnoreMouseEvents.bind(window);
    window.setIgnoreMouseEvents = (ignore, options) => { window.__ignoreMouse = ignore; return original(ignore, options); };
  });
  await wait(overlay, id => document.querySelector(`[data-peer="${id}"]`).classList.contains('speaking'), a.id);
  await wait(overlay, id => Number(document.querySelector(`[data-peer="${id}"]`).style.getPropertyValue('--voice-amplitude')) > 0, a.id);
  assert.equal(await overlay.locator(`[data-peer="${a.id}"] .avatar svg .monogram-letter`).count(), 1, 'Avatar must contain one custom Cyrillic letter');
  await wait(overlay, id => Number(getComputedStyle(document.querySelector(`[data-peer="${id}"] .voice-wave`)).opacity) > .6, a.id);
  const coverage = await overlay.locator(`[data-peer="${a.id}"] .voice-wave`).evaluate(wave => ({ width: wave.getBoundingClientRect().width, container: wave.parentElement.getBoundingClientRect().width, opacity: Number(getComputedStyle(wave).opacity) }));
  assert.equal(coverage.width, coverage.container, 'Wave must span the full name plate');
  assert.ok(coverage.opacity > .6, 'Wave must be bright enough to see in game');
  assert.equal(await overlay.locator(`[data-peer="${a.id}"] .voice-wave`).getAttribute('aria-hidden'), 'true');
  const wave = overlay.locator(`[data-peer="${a.id}"] .voice-wave i`).first();
  assert.equal(await wave.evaluate(bar => getComputedStyle(bar).animationName), 'none', 'Wave must follow measured voice instead of an independent animation loop');
  await overlay.screenshot({ path: path.join(out, 'overlay-voice-wave.png'), omitBackground: true });
  await setRange(a.page, '#mic-volume', 0);
  await wait(a.page, () => Math.abs(window.__gainNodes[0].gain.value) < .001);
  await wait(overlay, id => !document.querySelector(`[data-peer="${id}"]`).classList.contains('speaking'), a.id);
  assert.equal(await overlay.locator(`[data-peer="${a.id}"]`).evaluate(row => Number(row.style.getPropertyValue('--voice-amplitude'))), 0, 'Wave must stop when microphone gain is zero');
  assert.equal(await wave.evaluate(bar => getComputedStyle(bar).animationPlayState), 'paused');
  await wait(b.page, id => !document.querySelector(`[data-peer="${id}"]`).classList.contains('speaking'), a.id);
  await setRange(a.page, '#mic-volume', 200);
  await wait(a.page, () => window.__gainNodes[0].gain.value > 1.99);
  await wait(overlay, id => document.querySelector(`[data-peer="${id}"]`).classList.contains('loud'), a.id);
  await wait(b.page, id => document.querySelector(`[data-peer="${id}"]`).classList.contains('speaking'), a.id);
  console.log('PASS microphone gain silences outgoing audio at 0%, boosts at 200%, loud/speaking indicators reflect real capture');
  const topmost = await a.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей'));
    return { top: window.isAlwaysOnTop(), focusable: window.isFocusable(), visible: window.isVisible(), movable: window.isMovable() };
  });
  assert.deepEqual(topmost, { top: true, focusable: false, visible: true, movable: true });
  await a.app.evaluate(({ BrowserWindow }) => {
    const overlay = BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей'));
    const competitor = new BrowserWindow({ width: 800, height: 600, show: false });
    global.__overlayCompetitor = competitor;
    competitor.setAlwaysOnTop(true, 'screen-saver');
    competitor.show();
    competitor.focus();
    overlay.setAlwaysOnTop(false);
    overlay.hide();
  });
  await a.page.waitForFunction(async () => document.body != null);
  const deadline = Date.now() + 5000;
  let repaired;
  do {
    repaired = await a.app.evaluate(({ BrowserWindow }) => {
      const overlay = BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей'));
      return overlay.isVisible() && overlay.isAlwaysOnTop() && !overlay.isFocused();
    });
    if (!repaired) await new Promise(resolve => setTimeout(resolve, 100));
  } while (!repaired && Date.now() < deadline);
  assert.equal(repaired, true, 'Overlay must recover visibility and topmost priority without taking focus');
  assert.equal(await a.app.evaluate(() => global.__overlayCompetitor.isFocused()), true);
  await a.app.evaluate(() => { global.__overlayCompetitor.destroy(); delete global.__overlayCompetitor; });
  console.log('PASS overlay recovers after hidden/lost topmost state while another topmost window keeps focus');
  await a.page.locator('#overlay-locked').uncheck({ force: true });
  await wait(overlay, () => !document.body.classList.contains('locked'));
  await overlay.locator('#lock').click({ force: true });
  await wait(overlay, () => document.body.classList.contains('locked'));
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей')).isResizable()), false);
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей')).__ignoreMouse), true);
  await a.page.locator('#overlay-locked').uncheck({ force: true });
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей')).__ignoreMouse), false);
  await a.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => window.getTitle().includes('Оверлей')); window.setBounds({ x: 120, y: 100, width: 260, height: 200 }); });
  await a.page.waitForTimeout(500);
  await a.page.locator('#theme').selectOption('dark'); await wait(overlay, () => document.body.dataset.theme === 'dark');
  await a.page.locator('#theme').selectOption('light'); await wait(overlay, () => document.body.dataset.theme === 'light');
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'LanParty').show());
  await a.page.screenshot({ path: path.join(out, 'lanparty-0.3-light.png') });
  await overlay.screenshot({ path: path.join(out, 'lanparty-0.3-overlay.png') });
  await a.page.locator('#theme').selectOption('dark'); await wait(a.page, () => document.body.dataset.theme === 'dark'); await a.page.waitForTimeout(200);
  await a.page.screenshot({ path: path.join(out, 'lanparty-0.3-dark.png') });
  await a.page.locator('#theme').selectOption('light');
  const config = await a.page.evaluate(() => window.lanparty.init());
  assert.equal(config.settings.friendVolumes[b.id], 35); assert.equal(config.settings.friendVolumes[c.id], 170);
  assert.equal(config.settings.micVolume, 200); assert.equal(config.settings.overlay.bounds.width, 260);
  assert.equal(config.settings.theme, 'light');
  assert.equal(await a.page.locator('body').textContent().then(text => /Рядом|ТВОИ ЛЮДИ|ИГРАЙТЕ ВМЕСТЕ/.test(text)), false);
  console.log('PASS overlay topmost, move/resize, mouse lock, light/dark themes and clean interface');
  for (const client of [a, b]) await client.page.locator('.room-settings').evaluate(details => { details.open = true; });
  await a.page.locator('#room-peer').selectOption(b.id);
  await wait(a.page, () => document.getElementById('room-status').textContent.includes('Ждём взаимный'));
  assert.ok(await a.page.evaluate(() => window.__gainNodes[0].gain.value) > 1.9, 'One-sided pair must not suppress audio');
  await b.page.locator('#room-peer').selectOption(a.id);
  await wait(b.page, () => document.querySelector('.participant.self').dataset.transmission === 'transition');
  assert.ok(await b.page.evaluate(() => window.__gainNodes[1].gain.value > 0), 'Transition must precede actual gate zero');
  await wait(a.page, () => document.getElementById('room-status').textContent.includes('Ваш микрофон громче'));
  await wait(b.page, () => document.getElementById('room-status').textContent.includes('временно приглушён'));
  await wait(b.page, () => window.__gainNodes[1].gain.value < .001);
  await wait(b.page, () => document.querySelector('.participant.self').dataset.transmission === 'closed');
  assert.ok(await b.page.locator('#raw-meter i.on').count() > 0, 'Closed mic must still show raw input independently');
  assert.equal(await b.page.locator('#mic-meter i.on').count(), 0, 'Outgoing closed meter must be empty');
  assert.match(await b.page.locator('.participant.self .transmission-badge').textContent(), /0%/);
  for (const client of [a, c]) await wait(client.page, id => document.querySelector(`[data-peer="${id}"]`).dataset.transmission === 'closed', b.id);
  await wait(overlay, id => document.querySelector(`[data-peer="${id}"]`).dataset.transmission === 'closed', b.id);
  assert.equal(await overlay.locator(`[data-peer="${b.id}"] .tx-label`).textContent(), '0%');
  assert.equal(await overlay.locator(`[data-peer="${b.id}"]`).evaluate(row => row.classList.contains('speaking') || row.classList.contains('loud')), false);
  await b.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getTitle().includes('Оверлей')).showInactive());
  await b.page.screenshot({ path: path.join(out, 'transmission-closed-main.png') });
  await b.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getTitle().includes('Оверлей')).hide());
  await overlay.screenshot({ path: path.join(out, 'transmission-closed-overlay.png'), omitBackground: true });
  console.log('PASS transition, actual 0%, independent raw input and remote/overlay transmission state');
  assert.ok(await b.page.evaluate(() => Math.abs(window.__delayNodes.at(-1).delayTime.value - .3) < 1e-6), 'Active pair must buffer the start of speech');
  await a.page.screenshot({ path: path.join(out, 'room-microphones.png') });
  await wait(c.page, id => !document.querySelector(`[data-peer="${id}"]`).classList.contains('speaking'), b.id);
  for (const client of [a, b]) {
    await client.page.locator('.audio-options').evaluate(details => { details.open = true; });
    await client.page.locator('#autoGainControl').check({ force: true });
  }
  await wait(a.page, () => document.getElementById('room-status').textContent.includes('Ваш микрофон громче'));
  await setRange(a.page, '#mic-volume', 10);
  await a.page.waitForTimeout(400);
  assert.ok(await b.page.evaluate(() => window.__gainNodes[1].gain.value < .001), 'Output volume and AGC must not change raw mic selection');
  assert.equal(await a.page.evaluate(() => window.__captureSettings.length), 1, 'AGC toggle must not reopen or alter browser capture');
  await b.page.evaluate(() => { window.__captureAmplitude.gain.value = 1.8; });
  await wait(b.page, () => document.getElementById('room-status').textContent.includes('Ваш микрофон громче'));
  await wait(a.page, () => window.__gainNodes[1].gain.value < .001);
  await wait(b.page, () => window.__gainNodes[1].gain.value > .99);
  await wait(c.page, id => document.querySelector(`[data-peer="${id}"]`).classList.contains('speaking'), b.id);
  await a.page.locator('#mute').click({ force: true });
  await wait(a.page, () => window.__peerConnections.filter(pc => pc.connectionState !== 'closed').every(pc => pc.getSenders().every(sender => !sender.track || !sender.track.enabled)));
  await wait(b.page, () => window.__gainNodes[1].gain.value > .99);
  await a.page.locator('#mute').click({ force: true });
  await setRange(a.page, '#mic-volume', 200);
  await b.page.evaluate(() => { window.__captureAmplitude.gain.value = .3; });
  await wait(b.page, () => window.__gainNodes[1].gain.value < .001);
  await setRange(a.page, '#mic-volume', 0);
  await wait(b.page, () => window.__gainNodes[1].gain.value > .99);
  await setRange(a.page, '#mic-volume', 200);
  await wait(b.page, () => window.__gainNodes[1].gain.value < .001);
  const connectionCount = await a.page.evaluate(() => window.__peerConnections.length);
  await setRange(a.page, '#room-delay', 100);
  await wait(a.page, () => Math.abs(window.__delayNodes.at(-1).delayTime.value - .1) < 1e-6);
  await setRange(a.page, '#room-hold', 150);
  await wait(a.page, () => document.getElementById('room-effective').textContent.includes('удержание пары: 450 мс'));
  await setRange(b.page, '#room-hold', 150);
  await wait(a.page, () => document.getElementById('room-effective').textContent.includes('удержание пары: 150 мс'));
  await setRange(a.page, '#room-delay', 0);
  await wait(a.page, () => window.__delayNodes.at(-1).delayTime.value === 0);
  assert.equal(await a.page.evaluate(() => window.__peerConnections.length), connectionCount, 'Timing changes must not reconnect voice');
  await setRange(a.page, '#room-delay', 100);
  await a.page.screenshot({ path: path.join(out, 'room-timing-settings.png') });
  await a.page.locator('#room-peer').selectOption('');
  await wait(b.page, () => window.__gainNodes[1].gain.value > .99);
  await b.page.locator('#room-peer').selectOption('');
  await wait(b.page, () => window.__delayNodes.at(-1).delayTime.value === 0);
  await a.page.locator('#room-peer').selectOption(b.id);
  console.log('PASS paired microphones compare pre-gate levels, switch the louder sender, preserve manual mute and release on unpair; third peer hears only the selected sender');
  await close(a.app); apps.splice(apps.indexOf(a.app), 1);
  const reloaded = await launch('Алиса', a.profile);
  const loaded = await reloaded.page.evaluate(() => window.lanparty.init());
  assert.equal(loaded.settings.micVolume, 200); assert.equal(loaded.settings.friendVolumes[b.id], 35);
  assert.equal(loaded.settings.friendVolumes[c.id], 170); assert.equal(loaded.settings.overlay.enabled, true);
  assert.equal(loaded.settings.roomPeer, b.id, 'Pair selection persists by participant ID');
  assert.equal(loaded.settings.roomDelayMs, 100);
  assert.equal(loaded.settings.roomHoldMs, 150);
  assert.equal(await reloaded.page.locator('#room-delay').inputValue(), '100');
  assert.equal(await reloaded.page.locator('#room-hold').inputValue(), '150');
  assert.equal(await reloaded.page.locator('#room-peer').inputValue(), b.id);
  assert.equal(loaded.settings.overlay.bounds.x, 120);
  // Windows may round the restored frame by a few DIPs at fractional scaling.
  assert.ok(Math.abs(loaded.settings.overlay.bounds.width - config.settings.overlay.bounds.width) <= 8);
  await reloaded.page.locator('#overlay-enabled').uncheck({ force: true });
  assert.deepEqual(errors, []);
  console.log('PASS all gains, overlay settings/position and theme persisted after restart; no renderer errors');
}
main().catch(async error => {
  console.error(error); process.exitCode = 1;
  for (const app of apps) try {
    const page = app.windows().find(page => page.url().endsWith('index.html'));
    console.log(JSON.stringify(await page.evaluate(async () => ({
      statuses: [...document.querySelectorAll('.participant')].map(row => row.textContent),
      audios: window.__audios.map(audio => ({ paused: audio.paused, ready: audio.readyState, active: audio.srcObject?.active })),
      gains: window.__gainNodes.map(gain => gain.gain.value),
      stats: await Promise.all(window.__peerConnections.map(async pc => ({ tracks: pc.getSenders().map(sender => ({ enabled: sender.track.enabled, state: sender.track.readyState })), reports: [...(await pc.getStats()).values()].filter(stat => ['inbound-rtp', 'media-source', 'outbound-rtp'].includes(stat.type)).map(stat => ({ type: stat.type, audioLevel: stat.audioLevel, bytes: stat.bytesReceived ?? stat.bytesSent, packets: stat.packetsReceived ?? stat.packetsSent, energy: stat.totalAudioEnergy, concealed: stat.concealedSamples, received: stat.totalSamplesReceived, emitted: stat.jitterBufferEmittedCount })) })))
    })), null, 2));
  } catch {}
}).finally(async () => { for (const app of apps) await close(app); process.exit(process.exitCode || 0); });
