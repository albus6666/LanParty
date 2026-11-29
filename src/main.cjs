const { app, BrowserWindow, ipcMain, session, globalShortcut, clipboard, screen, nativeTheme, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { LanService, cleanName } = require('./network.cjs');
const { OverlayController, overlayURL } = require('./overlay.cjs');
const { createUpdates } = require('./updates.cjs');

const profile = process.argv.find(a => a.startsWith('--profile='))?.slice(10);
if (profile) app.setPath('userData', path.resolve(profile));
const fakeMedia = process.argv.includes('--test-media');
const testDiscoveryPort = Number(process.argv.find(arg => arg.startsWith('--test-discovery-port='))?.slice(22));
if (fakeMedia) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
let window;
let service;
let settings;
let quitting = false;
let startupError = '';
let overlay;
let updates;
let localActive = false;
let voiceLevels = new Map();
const indexURL = pathToFileURL(path.join(__dirname, 'index.html')).href;

function loadSettings() {
  let value = {};
  try { value = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')); } catch {}
  return {
    id: /^[a-f0-9-]{36}$/.test(value.id) ? value.id : randomUUID(),
    name: cleanName(value.name || os.userInfo().username),
    input: typeof value.input === 'string' ? value.input : 'default',
    output: typeof value.output === 'string' ? value.output : 'default',
    volume: Number.isFinite(value.volume) ? Math.min(100, Math.max(0, value.volume)) : 85,
    micVolume: Number.isFinite(value.micVolume) ? Math.min(200, Math.max(0, value.micVolume)) : 100,
    friendVolumes: Object.fromEntries(Object.entries(value.friendVolumes || {}).filter(([id, volume]) => /^[a-f0-9-]{36}$/.test(id) && Number.isFinite(volume)).slice(0, 256).map(([id, volume]) => [id, Math.min(200, Math.max(0, volume))])),
    theme: ['light', 'dark', 'system'].includes(value.theme) ? value.theme : 'light',
    roomPeer: /^[a-f0-9-]{36}$/.test(value.roomPeer) && value.roomPeer !== value.id ? value.roomPeer : '',
    roomDelayMs: Number.isFinite(value.roomDelayMs) ? Math.round(Math.max(0, Math.min(500, value.roomDelayMs))) : 300,
    roomHoldMs: Number.isFinite(value.roomHoldMs) ? Math.round(Math.max(0, Math.min(1500, value.roomHoldMs))) : 450,
    overlay: { enabled: !!value.overlay?.enabled, locked: value.overlay?.locked !== false, opacity: Number.isFinite(value.overlay?.opacity) ? Math.max(60, Math.min(100, value.overlay.opacity)) : 96, bounds: value.overlay?.bounds || null },
    quality: ['6k', '8k', '12k', '16k', '24k', '32k'].includes(value.quality) ? value.quality : value.quality === 'balanced' ? '24k' : value.quality === 'high' ? '32k' : '16k',
    bufferMs: [10, 20, 40, 60].includes(value.bufferMs) ? value.bufferMs : 10,
    noiseSuppression: value.noiseSuppression !== false,
    echoCancellation: value.echoCancellation !== false,
    autoGainControl: value.autoGainControl !== false,
    muted: !!value.muted,
    deafened: !!value.deafened
  };
}
function overlayConfig() { return { ...settings.overlay, theme: settings.theme, darkPreferred: nativeTheme.shouldUseDarkColors }; }
function displayList() { return screen.getAllDisplays().map((display, i) => ({ id: display.id, label: display.label || `Экран ${i + 1}`, width: display.size.width, height: display.size.height })); }
function overlayData() {
  const people = [{ id: settings.id, name: settings.name, active: localActive, muted: settings.muted, deafened: settings.deafened, connected: true, self: true }, ...service.listPeers()];
  return { people: people.map(person => ({ ...person, ...voiceLevels.get(person.id) })), config: overlayConfig() };
}
function notifySettings() { send('settings-changed', settings); overlay?.apply(); }
function saveOverlay(patch) { Object.assign(settings.overlay, patch); persist(); }
function overlayCommand(command) {
  if (command === 'hide') saveOverlay({ enabled: false });
  else if (command === 'toggle-lock') saveOverlay({ locked: !settings.overlay.locked });
  else if (command === 'toggle-mute') { send('toggle-mute'); return; }
  else return;
  notifySettings();
}
function persist() {
  const folder = app.getPath('userData');
  fs.mkdirSync(folder, { recursive: true });
  const destination = path.join(folder, 'settings.json');
  fs.writeFileSync(`${destination}.tmp`, JSON.stringify(settings, null, 2));
  fs.renameSync(`${destination}.tmp`, destination);
}
function send(event, data) { if (window && !window.isDestroyed()) window.webContents.send(event, data); }
function isWindowPage(event, targetWindow, url) {
  const contents = targetWindow?.webContents;
  const frame = event.senderFrame;
  return !!contents && contents === event.sender && !!frame && frame === contents.mainFrame && frame.url === url;
}
function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isWindowPage(event, window, indexURL)) throw new Error('Недоступный источник запроса');
    return callback(...args);
  });
}
const singleInstance = profile || app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
else app.whenReady().then(async () => {
  app.setAppUserModelId('local.lanparty.voice');
  settings = loadSettings();
  nativeTheme.themeSource = settings.theme;
  persist();
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === window?.webContents && details.requestingUrl?.startsWith(indexURL) && (permission === 'media' || permission === 'speaker-selection') && !(details.mediaTypes || []).includes('video'));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => contents === window?.webContents && (permission === 'media' || permission === 'speaker-selection') && (details?.securityOrigin === 'file://' || contents?.getURL() === indexURL));
  service = new LanService({ id: settings.id, name: settings.name, ...(fakeMedia && Number.isInteger(testDiscoveryPort) && testDiscoveryPort > 1024 && testDiscoveryPort <= 65535 ? { discoveryPort: testDiscoveryPort, tcpPort: 0 } : {}) });
  service.on('peers', peers => { send('peers', peers); overlay?.publish(); });
  service.on('signal', signal => send('signal', signal));
  service.on('diagnostic', status => send('diagnostic', status));
  try { await service.start(); } catch (error) { startupError = error.message; }
  if (process.platform === 'win32' && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE &&
      fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    const { autoUpdater } = require('electron-updater');
    updates = createUpdates(autoUpdater, state => send('update-state', state));
  }
  handle('init', () => ({ settings, peers: service.listPeers(), network: { ...service.status(), error: startupError || service.lastError }, version: app.getVersion(), platform: process.platform, displays: displayList(), update: updates?.getState() }));
  handle('update:check', () => updates?.check(true));
  handle('update:install', () => updates?.install());
  handle('save', patch => {
    if (!patch || typeof patch !== 'object') return settings;
    if ('name' in patch) settings.name = cleanName(patch.name);
    if (Number.isFinite(patch.micVolume)) settings.micVolume = Math.min(200, Math.max(0, patch.micVolume));
    if (patch.roomPeer === '' || (/^[a-f0-9-]{36}$/.test(patch.roomPeer) && patch.roomPeer !== settings.id)) settings.roomPeer = patch.roomPeer;
    if (Number.isFinite(patch.roomDelayMs)) settings.roomDelayMs = Math.round(Math.max(0, Math.min(500, patch.roomDelayMs)));
    if (Number.isFinite(patch.roomHoldMs)) settings.roomHoldMs = Math.round(Math.max(0, Math.min(1500, patch.roomHoldMs)));
    if (patch.friendVolume && /^[a-f0-9-]{36}$/.test(patch.friendVolume.id) && Number.isFinite(patch.friendVolume.volume)) settings.friendVolumes[patch.friendVolume.id] = Math.min(200, Math.max(0, patch.friendVolume.volume));
    if (['light', 'dark', 'system'].includes(patch.theme)) { settings.theme = patch.theme; nativeTheme.themeSource = settings.theme; }
    if (patch.overlay && typeof patch.overlay === 'object') {
      for (const key of ['enabled', 'locked']) if (typeof patch.overlay[key] === 'boolean') settings.overlay[key] = patch.overlay[key];
      if (Number.isFinite(patch.overlay.opacity)) settings.overlay.opacity = Math.min(100, Math.max(60, patch.overlay.opacity));
    }
    if (['6k', '8k', '12k', '16k', '24k', '32k'].includes(patch.quality)) settings.quality = patch.quality;
    if ([10, 20, 40, 60].includes(patch.bufferMs)) settings.bufferMs = patch.bufferMs;
    for (const key of ['input', 'output']) if (typeof patch[key] === 'string' && patch[key].length < 512) settings[key] = patch[key];
    for (const key of ['noiseSuppression', 'echoCancellation', 'autoGainControl', 'muted', 'deafened']) if (typeof patch[key] === 'boolean') settings[key] = patch[key];
    if (Number.isFinite(patch.volume)) settings.volume = Math.max(0, Math.min(100, patch.volume));
    persist();
    service.setState({ name: settings.name, muted: settings.muted, deafened: settings.deafened });
    overlay?.apply();
    return settings;
  });
  handle('state', state => { if (state && typeof state === 'object') { localActive = !!state.active; service.setState({ active: localActive, muted: !!state.muted, deafened: !!state.deafened }); overlay?.publish(); } });
  handle('overlay:levels', values => {
    if (!Array.isArray(values) || values.length > 25) return;
    const allowed = new Set([settings.id, ...service.listPeers().map(peer => peer.id)]);
    voiceLevels = new Map(values.filter(value => value && allowed.has(value.id) && Number.isFinite(value.level)).map(value => [value.id, {
      level: Math.max(0, Math.min(1, value.level)),
      transmission: ['off', 'muted', 'deafened', 'closed', 'transition', 'open', 'connecting', 'unknown'].includes(value.transmission) ? value.transmission : 'unknown'
    }]));
    overlay?.publish();
  });
  handle('overlay:display', id => { if (Number.isInteger(id)) overlay?.moveToDisplay(id); });
  ipcMain.handle('overlay:init', event => {
    if (!isWindowPage(event, overlay?.window, overlayURL)) throw new Error('Недоступный источник');
    return overlayData();
  });
  ipcMain.handle('overlay:command', (event, command) => {
    if (!isWindowPage(event, overlay?.window, overlayURL)) throw new Error('Недоступный источник');
    overlayCommand(command);
  });
  handle('signal', (id, payload) => typeof id === 'string' && payload && typeof payload === 'object' && JSON.stringify(payload).length < 64000 ? service.signal(id, payload) : false);
  handle('refresh', () => { service.announce(); return { ...service.status(), error: startupError || service.lastError }; });
  handle('diagnostics', () => {
    const value = `LanParty ${app.getVersion()} / ${process.platform}\n${JSON.stringify({ ...service.status(), error: startupError || service.lastError, audio: { quality: settings.quality, bufferMs: settings.bufferMs }, peers: service.listPeers() }, null, 2)}`;
    clipboard.writeText(value);
    return value;
  });
  window = new BrowserWindow({ width: 1180, height: 850, minWidth: 960, minHeight: 700, backgroundColor: nativeTheme.shouldUseDarkColors ? '#171a20' : '#f5f6f8', title: 'LanParty', icon: path.join(__dirname, '../assets/icon.png'), autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, backgroundThrottling: false } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== indexURL) event.preventDefault(); });
  await window.loadURL(indexURL);
  overlay = new OverlayController({ getConfig: overlayConfig, saveConfig: saveOverlay, getData: overlayData, onState: () => send('settings-changed', settings) });
  await overlay.create();
  window.on('closed', () => { overlay?.destroy(); app.quit(); });
  screen.on('display-removed', () => { if (overlay.window && !overlay.window.isDestroyed()) overlay.window.setBounds(require('./overlay.cjs').visibleBounds(overlay.window.getBounds(), screen.getAllDisplays())); send('displays-changed', displayList()); });
  screen.on('display-added', () => send('displays-changed', displayList()));
  nativeTheme.on('updated', () => { send('theme-updated', nativeTheme.shouldUseDarkColors); overlay?.publish(); });
  globalShortcut.register('CommandOrControl+Shift+M', () => send('toggle-mute'));
  globalShortcut.register('CommandOrControl+Shift+O', () => { saveOverlay({ enabled: !settings.overlay.enabled }); notifySettings(); });
  globalShortcut.register('CommandOrControl+Shift+L', () => { saveOverlay({ locked: !settings.overlay.locked }); notifySettings(); });
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  if (updates) {
    updates.start();
    powerMonitor.on('resume', updates.checkAfterResume);
  }
}).catch(error => { console.error(error); app.quit(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (quitting) return;
  quitting = true;
  overlay?.destroy();
  globalShortcut.unregisterAll();
  if (service) { event.preventDefault(); service.stop().catch(() => {}).finally(() => app.quit()); }
});
