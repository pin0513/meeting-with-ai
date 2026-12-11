// 1. 在頁面的 script 執行之前，把會跳出原生對話框的函式換成無動作，避免量測時卡住。
// 2. 從文件一開始就監看 DOM 變動，記下「被投影片自己的 script 寫過」的元素。
//    解析器在載入過程中也會產生變動紀錄，要分辨開來：
//      - 解析器只會新增節點，不會移除；所以帶有被移除節點的紀錄一定來自 script。
//      - 解析器對文字節點只會往後接；不是「往後接」的文字變動一定來自 script。
//      - 解析器不會產生屬性變動紀錄；屬性變動一定來自 script。
const { webFrame } = require('electron');

webFrame.executeJavaScript(`(() => {
  const noop = () => {};
  window.alert = noop;
  window.confirm = () => true;
  window.prompt = () => null;
  window.print = noop;
  window.open = () => null;
})()`);

const textSids = new Set();
const attrSids = new Map();
const sidOf = (node) => {
  const el = node && node.nodeType === 3 ? node.parentElement : node;
  return el && el.getAttribute ? el.getAttribute('data-mwai-sid') : null;
};
// 變動紀錄是批次延後送達的；送達時文件可能已經解析完。
// 所以「是不是還在解析」不能在處理紀錄時才問，要在解析結束的那一刻先把累積的紀錄取出來處理。
let parsing = true;
function handle(records, duringParse) {
  for (const r of records) {
    if (r.type === 'attributes') {
      if (r.attributeName === 'data-mwai-sid') continue;
      const s = sidOf(r.target);
      if (s === null) continue;
      if (!attrSids.has(s)) attrSids.set(s, new Set());
      attrSids.get(s).add(r.attributeName);
    } else if (r.type === 'characterData') {
      const now = r.target.data;
      const old = r.oldValue || '';
      const pureAppend = duringParse && now.length > old.length && now.startsWith(old);
      if (!pureAppend) { const s = sidOf(r.target); if (s !== null) textSids.add(s); }
    } else if (r.type === 'childList') {
      const scripted = r.removedNodes.length > 0 || !duringParse;
      if (!scripted) continue;
      const touchesText = [...r.removedNodes, ...r.addedNodes].some((n) => n.nodeType === 3);
      if (touchesText) { const s = sidOf(r.target); if (s !== null) textSids.add(s); }
    }
  }
}
const observer = new MutationObserver((records) => handle(records, parsing));
observer.observe(document, { subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true });
document.addEventListener('DOMContentLoaded', () => {
  handle(observer.takeRecords(), true);
  parsing = false;
}, { capture: true, once: true });

globalThis.__mwaiObserved = () => ({
  text: [...textSids].map(Number),
  attrs: [...attrSids.entries()].map(([sid, names]) => [Number(sid), [...names]]),
});
