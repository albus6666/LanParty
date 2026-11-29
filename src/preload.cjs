const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lanparty', {
  init: () => ipcRenderer.invoke('init'),
  save: settings => ipcRenderer.invoke('save', settings),
  state: state => ipcRenderer.invoke('state', state),
  signal: (id, payload) => ipcRenderer.invoke('signal', id, payload),
  refresh: () => ipcRenderer.invoke('refresh'),
  diagnostics: () => ipcRenderer.invoke('diagnostics'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  overlayLevels: levels => ipcRenderer.invoke('overlay:levels', levels),
  overlayDisplay: id => ipcRenderer.invoke('overlay:display', id),
  on: (event, listener) => {
    if (!['peers', 'signal', 'diagnostic', 'toggle-mute', 'settings-changed', 'theme-updated', 'displays-changed', 'update-state'].includes(event)) return;
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on(event, handler);
    return () => ipcRenderer.removeListener(event, handler);
  }
});
