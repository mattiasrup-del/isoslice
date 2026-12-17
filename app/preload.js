// Bridge exposing a narrow, promise-based API to the renderer.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('host', {
  openDialog: () => ipcRenderer.invoke('open-dialog'),
  save: (name, data, filters) => ipcRenderer.invoke('save-dialog', { name, data, filters }),
  get: key => ipcRenderer.invoke('store-get', key),
  set: (key, value) => ipcRenderer.invoke('store-set', key, value),
  reveal: p => ipcRenderer.invoke('reveal', p),
  onFiles: cb => ipcRenderer.on('files-opened', (_e, files) => cb(files)),
  onMenu: cb => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
});
