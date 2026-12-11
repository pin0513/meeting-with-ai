// 開始畫面的 preload：送出動作、接收狀態。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mwai', {
  send: (action, data) => ipcRenderer.send('start:action', { action, data }),
  onState: (fn) => ipcRenderer.on('start:state', (_e, s) => fn(s)),
});
