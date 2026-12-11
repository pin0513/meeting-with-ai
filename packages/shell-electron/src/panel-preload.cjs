// 側欄（小助手＋筆記抽屜）的 preload：只暴露送出動作與接收狀態兩個函式。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mwai', {
  send: (action, data) => ipcRenderer.send('ui:action', { action, data }),
  onState: (fn) => ipcRenderer.on('ui:state', (_e, s) => fn(s)),
  // M3：對版、待安置、時間軸的狀態
  onM3: (fn) => ipcRenderer.on('ui:m3', (_e, s) => fn(s)),
  // M4：AI 區的狀態（回應輪、串流文字、等人確認的提案）
  onAi: (fn) => ipcRenderer.on('ui:ai', (_e, s) => fn(s)),
  // M5：模式、逐字稿與備忘錄；熱鍵要求聚焦某個輸入框
  onScript: (fn) => ipcRenderer.on('ui:script', (_e, s) => fn(s)),
  onFocus: (fn) => ipcRenderer.on('ui:focus', (_e, id) => fn(id)),
  onSearch: (fn) => ipcRenderer.on('ui:search', (_e, r) => fn(r)),
  onSearchThumb: (fn) => ipcRenderer.on('ui:search-thumb', (_e, r) => fn(r)),
  onChatRole: (fn) => ipcRenderer.on('ui:chat-role', (_e, r) => fn(r)),
  // M6：對話模式（與助手窗同一串對話、助手的狀態與工作目錄）
  onChat: (fn) => ipcRenderer.on('ui:chat', (_e, s) => fn(s)),
  // 筆記語音輸入：錄好的音訊（webm）交給主程序轉文字，回傳文字
  sttStatus: () => ipcRenderer.invoke('stt:status'),
  micAccess: () => ipcRenderer.invoke('stt:mic'),
  transcribe: (bytes) => ipcRenderer.invoke('stt:transcribe', bytes),
});
