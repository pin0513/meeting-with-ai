// Debug 主控台視窗的 preload：拿目前的紀錄、收新紀錄、開某個畫面的 DevTools、開 log 檔所在的資料夾
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('debugConsole', {
  init: () => ipcRenderer.invoke('debug:init'),
  onEntry: (fn) => ipcRenderer.on('debug:entry', (_e, entry) => fn(entry)),
  devtools: (target) => ipcRenderer.invoke('debug:devtools', target),
  reveal: () => ipcRenderer.invoke('debug:reveal'),
});
