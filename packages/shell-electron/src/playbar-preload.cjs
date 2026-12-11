// 純播放的浮動工具列（docs/14 E10）的 preload：只送動作、收狀態。
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mwai', {
  send: (action, data) => ipcRenderer.send('ui:action', { action, data }),
  onState: (fn) => ipcRenderer.on('ui:playbar', (_e, s) => fn(s)),
});
