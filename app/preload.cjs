// The only bridge between the pages and the rest of Helm.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('helm', {
  send: (what, ...details) => ipcRenderer.send('press', what, ...details),
  onState: (draw) => ipcRenderer.on('state', (_event, state) => draw(state)),
});
