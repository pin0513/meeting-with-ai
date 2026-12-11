// 浮動 AI 頭像視窗的 preload：只暴露送出動作與接收狀態。動作與側欄共用 ui:action，由 main 檢查來源視窗。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mwai', {
  send: (action, data) => ipcRenderer.send('ui:action', { action, data }),
  onAvatar: (fn) => ipcRenderer.on('ui:avatar', (_e, s) => fn(s)),
  onFocus: (fn) => ipcRenderer.on('ui:focus', (_e, id) => fn(id)),
});
