const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const overlayURL = pathToFileURL(path.join(__dirname, 'overlay.html')).href;

function visibleBounds(saved, displays) {
  const areas = displays.map(display => display.workArea);
  const fallback = areas[0] || { x: 0, y: 0, width: 1280, height: 720 };
  const bounds = saved && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(saved[key])) ? saved : { x: fallback.x + 20, y: fallback.y + 20, width: 224, height: 200 };
  const area = areas.find(area => bounds.x + bounds.width > area.x + 80 && bounds.x < area.x + area.width - 80 && bounds.y >= area.y && bounds.y < area.y + area.height - 60) || fallback;
  const width = Math.min(area.width, 280, Math.max(180, Math.round(bounds.width)));
  const height = Math.min(area.height, 360, Math.max(88, Math.round(bounds.height)));
  return { x: Math.round(Math.min(area.x + area.width - width, Math.max(area.x, bounds.x))), y: Math.round(Math.min(area.y + area.height - height, Math.max(area.y, bounds.y))), width, height };
}

class OverlayController {
  constructor({ getConfig, saveConfig, getData, onState }) {
    Object.assign(this, { getConfig, saveConfig, getData, onState });
    this.window = null;
    this.timer = null;
    this.visibilityTimer = null;
  }
  async create() {
    if (this.window && !this.window.isDestroyed()) return;
    const config = this.getConfig();
    const bounds = visibleBounds(config.bounds, screen.getAllDisplays());
    this.window = new BrowserWindow({ ...bounds, minWidth: 180, minHeight: 88, maxWidth: 280, maxHeight: 360, title: 'LanParty — Оверлей', frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true, show: false, focusable: false, resizable: true, maximizable: false, fullscreenable: false, hasShadow: false, webPreferences: { preload: path.join(__dirname, 'overlay-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    this.window.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'linux') this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.window.webContents.on('will-navigate', event => event.preventDefault());
    this.window.on('close', event => { if (!this.destroying) { event.preventDefault(); this.saveConfig({ enabled: false }); this.apply(); } });
    const remember = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => { if (this.window && !this.window.isDestroyed()) this.saveConfig({ bounds: this.window.getBounds() }); }, 250);
    };
    this.window.on('move', remember); this.window.on('resize', remember);
    await this.window.loadURL(overlayURL);
    this.apply();
    // Games and other topmost windows can move ahead of us after activation.
    // Repair z-order without focusing the overlay or sending input to the game.
    this.visibilityTimer = setInterval(() => this.ensureVisible(), 1000);
    this.visibilityTimer.unref();
  }
  ensureVisible() {
    if (!this.window || this.window.isDestroyed() || !this.getConfig().enabled) return;
    this.window.setAlwaysOnTop(true, 'screen-saver');
    if (!this.window.isVisible()) this.window.showInactive();
    this.window.moveTop();
  }
  apply() {
    if (!this.window || this.window.isDestroyed()) return;
    const config = this.getConfig();
    this.window.setOpacity(config.opacity / 100);
    this.window.setIgnoreMouseEvents(config.locked, { forward: true });
    this.window.setResizable(!config.locked);
    if (config.enabled) { this.window.showInactive(); this.ensureVisible(); } else this.window.hide();
    this.window.webContents.send('overlay-config', config);
    this.publish(); this.onState?.();
  }
  publish() {
    if (this.window && !this.window.isDestroyed() && this.getConfig().enabled) this.window.webContents.send('overlay-data', this.getData());
  }
  moveToDisplay(id) {
    const display = screen.getAllDisplays().find(value => value.id === id);
    if (!display || !this.window) return;
    const bounds = this.window.getBounds();
    this.window.setBounds(visibleBounds({ ...bounds, x: display.workArea.x + 24, y: display.workArea.y + 40 }, [display]));
    this.saveConfig({ bounds: this.window.getBounds() });
  }
  destroy() {
    clearInterval(this.visibilityTimer);
    clearTimeout(this.timer); this.destroying = true;
    if (this.window && !this.window.isDestroyed()) { this.saveConfig({ bounds: this.window.getBounds() }); this.window.destroy(); }
  }
}
module.exports = { OverlayController, overlayURL, visibleBounds };
