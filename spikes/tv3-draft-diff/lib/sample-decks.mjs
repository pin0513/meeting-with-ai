// 合成的樣本投影片。內容全部是編出來的，不含任何真實報告的文字。
// 三種：A 一般的全螢幕投影片、B 內容放在 declarative shadow DOM 裡、C 很大的一份（每頁帶一張內嵌圖片）。

import { mulberry32 } from './mutate.mjs';

const CSS_A = `
  body{margin:0;font-family:system-ui,sans-serif;background:#14161a;color:#e8e8e8}
  .stage{width:100vw;height:100vh;position:relative;overflow:hidden}
  section.slide{position:absolute;inset:0;padding:48px 64px;display:none}
  section.slide.active{display:block}
  h1{font-size:56px;margin:0 0 16px}
  h2{color:#f5a623;font-size:40px;margin:0 0 24px}
  table{border-collapse:collapse}
  td,th{border:1px solid #555;padding:6px 12px;text-align:right}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
  .card{background:#20242b;border-radius:8px;padding:16px}
  .kpi{font-size:48px;font-weight:700}
  .note{color:#9aa4b2;font-size:14px}
`;

const PAGER = `
  (function(){
    var slides=[].slice.call(document.querySelectorAll('section.slide'));
    var i=Math.max(0,parseInt((location.hash||'#1').slice(1),10)-1)||0;
    function show(n){i=Math.max(0,Math.min(slides.length-1,n));slides.forEach(function(s,k){s.classList.toggle('active',k===i)});location.hash='#'+(i+1);document.getElementById('page').textContent=(i+1)+' / '+slides.length}
    document.addEventListener('keydown',function(e){if(e.key==='ArrowRight')show(i+1);if(e.key==='ArrowLeft')show(i-1)});
    show(i);
  })();
`;

const SLIDES_A = [
  ['封面', '<h1>範例產品 Q3 營運回顧</h1>\n      <p class="note">2026 年 10 月｜營運分析小組</p>'],
  ['議程', '<h2>今天要談的四件事</h2>\n      <ul>\n        <li>Q3 的三個關鍵數字</li>\n        <li>各區域的營收變化</li>\n        <li>客服案件為什麼增加</li>\n        <li>Q4 要做的決定</li>\n      </ul>'],
  ['關鍵數字', '<h2>Q3 的三個關鍵數字</h2>\n      <div class="grid">\n        <div class="card"><div class="kpi">1,284</div><div>新增付費客戶</div></div>\n        <div class="card"><div class="kpi">92.4%</div><div>續約率</div></div>\n        <div class="card"><div class="kpi">3.1 天</div><div>平均導入時間</div></div>\n      </div>\n      <p class="note">續約率比 Q2 高 1.8 個百分點。</p>'],
  ['區域營收', '<h2>各區域的營收變化</h2>\n      <table>\n        <thead><tr><th>區域</th><th>Q1</th><th>Q2</th><th>Q3</th></tr></thead>\n        <tbody>\n          <tr><td>北區</td><td>420</td><td>455</td><td>498</td></tr>\n          <tr><td>中區</td><td>310</td><td>298</td><td>305</td></tr>\n          <tr><td>南區</td><td>275</td><td>301</td><td>342</td></tr>\n          <tr><td>海外</td><td>88</td><td>120</td><td>171</td></tr>\n        </tbody>\n      </table>\n      <p class="note">單位：萬元。</p>'],
  ['客服案件', '<h2>客服案件為什麼增加</h2>\n      <ul>\n        <li>新版匯入功能上線後，格式錯誤的詢問變多</li>\n        <li>海外客戶的時區問題\n          <ul>\n            <li>排程通知在當地半夜送出</li>\n            <li>報表日期差一天</li>\n          </ul>\n        </li>\n        <li>帳單改版造成的重複詢問</li>\n      </ul>'],
  ['導入時間', '<h2>導入時間縮短的原因</h2>\n      <p>Q3 把導入檢查表從 42 項減到 17 項，並把資料匯入改成自助流程。</p>\n      <p>平均導入時間從 5.6 天降到 3.1 天。</p>'],
  ['風險', '<h2>目前看到的三個風險</h2>\n      <ol>\n        <li>中區營收連兩季持平</li>\n        <li>海外客服人力不足</li>\n        <li>帳單系統的舊版 API 年底停用</li>\n      </ol>'],
  ['Q4 計畫', '<h2>Q4 要做的決定</h2>\n      <div class="grid">\n        <div class="card"><strong>決定一</strong><p>是否在海外增設客服時段</p></div>\n        <div class="card"><strong>決定二</strong><p>中區是否調整業務配置</p></div>\n        <div class="card"><strong>決定三</strong><p>帳單系統搬移的時程</p></div>\n      </div>'],
  ['時程', '<h2>Q4 時程</h2>\n      <table>\n        <tr><th>月份</th><th>事項</th></tr>\n        <tr><td>10 月</td><td>確認海外客服方案</td></tr>\n        <tr><td>11 月</td><td>帳單系統搬移演練</td></tr>\n        <tr><td>12 月</td><td>正式切換</td></tr>\n      </table>'],
  ['問答', '<h2>問答</h2>\n      <p>Q3 的完整數字放在附錄。</p>'],
];

export function deckA() {
  const slides = SLIDES_A.map(([title, body], i) => `    <section class="slide${i === 0 ? ' active' : ''}" data-title="${title}">\n      ${body}\n    </section>`).join('\n');
  return `<!doctype html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n<title>範例產品 Q3 營運回顧</title>\n<style>${CSS_A}</style>\n</head>\n<body>\n<div id="deck">\n  <div class="stage">\n${slides}\n  </div>\n</div>\n<div id="page" class="note" style="position:fixed;right:16px;bottom:8px"></div>\n<script>${PAGER}</script>\n</body>\n</html>\n`;
}

export function deckB() {
  const board = (title, cols) => `  <section class="slide" data-title="${title}">\n    <retro-board>\n      <template shadowrootmode="open">\n        <style>.col{display:inline-block;vertical-align:top;width:30%;margin:0 1%} .card{border:1px solid #888;border-radius:6px;padding:8px;margin:6px 0} h3{margin:4px 0}</style>\n        <h2>${title}</h2>\n${cols.map(([name, cards]) => `        <div class="col">\n          <h3>${name}</h3>\n${cards.map((c) => `          <div class="card">${c}</div>`).join('\n')}\n        </div>`).join('\n')}\n      </template>\n    </retro-board>\n  </section>`;
  const body = [
    board('第 12 期回顧', [['做得好的', ['每日站會準時結束', '部署流程自動化完成']], ['要改進的', ['需求在期中變更三次', '測試環境常常不穩定']], ['行動項目', ['把需求凍結日寫進行事曆', '測試環境每天早上自動重建']]]),
    board('第 13 期回顧', [['做得好的', ['提早兩天完成驗收', '新成員上手很快']], ['要改進的', ['程式碼審查排隊太久']], ['行動項目', ['審查超過一天就在站會提出']]]),
  ].join('\n');
  return `<!doctype html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n<title>團隊回顧</title>\n<style>body{font-family:system-ui;margin:24px} section.slide{margin-bottom:48px}</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
}

export function deckC(pages = 120, imageChars = 6000) {
  const rng = mulberry32(20261128);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const blob = (n) => { let s = ''; for (let i = 0; i < n; i += 1) s += alphabet[Math.floor(rng() * 64)]; return s; };
  const slides = [];
  for (let p = 1; p <= pages; p += 1) {
    const items = [1, 2, 3, 4].map((k) => `<li>第 ${p} 頁的重點 ${k}：項目代號 P${p}-${k}</li>`).join('');
    const table = p % 10 === 0 ? `<table><tr><th>指標</th><th>數值</th></tr><tr><td>完成率</td><td>${50 + (p % 45)}%</td></tr><tr><td>延遲件數</td><td>${p % 7}</td></tr></table>` : '';
    slides.push(`<section class="slide" id="p${p}"><h2>第 ${p} 頁：主題 ${p}</h2><ul>${items}</ul>${table}<img alt="圖 ${p}" src="data:image/png;base64,${blob(imageChars)}"></section>`);
  }
  return `<!doctype html>\n<html lang="zh-Hant">\n<head><meta charset="utf-8"><title>大型範例</title><style>section.slide{min-height:100vh;padding:40px} h2{color:#246}</style></head>\n<body>\n${slides.join('\n')}\n</body>\n</html>\n`;
}
