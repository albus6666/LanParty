const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlay', {
  init: () => ipcRenderer.invoke('overlay:init'),
  command: command => ipcRenderer.invoke('overlay:command', command),
  on: (event, callback) => {
    if (!['overlay-data', 'overlay-config'].includes(event)) return;
    const listener = (_event, value) => callback(value);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  }
});
