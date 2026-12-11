// 筆記總覽（縮圖＋筆記的畫布）的 preload：送出動作、接收總覽狀態與一張一張產生好的縮圖。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mwai', {
  send: (action, data) => ipcRenderer.send('ui:action', { action, data }),
  onOverview: (fn) => ipcRenderer.on('ui:overview', (_e, s) => fn(s)),
  onThumb: (fn) => ipcRenderer.on('ui:thumb', (_e, t) => fn(t)),
  onAnalysis: (fn) => ipcRenderer.on('ui:analysis', (_e, a) => fn(a)),
});
