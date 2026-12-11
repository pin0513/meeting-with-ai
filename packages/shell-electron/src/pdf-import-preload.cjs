// PDF 匯入離屏視窗的 preload：只暴露拿工作、交一頁、完成、失敗四個函式（docs/15）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pdfImport', {
  job: () => ipcRenderer.invoke('pdf:job'),
  page: (p) => ipcRenderer.invoke('pdf:page', p),
  done: (r) => ipcRenderer.invoke('pdf:done', r),
  fail: (message) => ipcRenderer.invoke('pdf:fail', message),
});
