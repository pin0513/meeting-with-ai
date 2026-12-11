// 把 UI 擬稿的畫板匯出成 PNG。
//   node export.mjs <放畫板檔案的目錄> [輸出目錄]
// 目錄裡要有各畫板的 .dc.html，以及畫布的繪製程式（存成 support.js；它是畫布所屬的 Artifact 類型的檔案，不放進這個 repo）。
// 用本機的 http server 提供檔案，再用 puppeteer 逐張截圖。

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.argv[2] || '.');
const OUT = path.resolve(process.argv[3] || HERE);

// [輸出檔名, 畫板檔案, 寬, 高, 是不是會隨內容變高的頁面]
const BOARDS = [
  ['A12-answers-1440x1080', 'Answers', 1440, 1080, true],
  ['A13-answer-jump-1440x900', 'AnswerJump', 1440, 900, true],
  ['A14-context-preview-1440x900', 'ContextPreview', 1440, 900, true],
  ['A15-context-setup-1440x900', 'ContextSetup', 1440, 900, true],
  ['A16-briefing-1440x900', 'Briefing', 1440, 900, true],
  ['S1-playing-1280x720', 'W720Playing', 1280, 720, false],
  ['S2-mark-1280x720', 'W720Mark', 1280, 720, false],
  ['S3-notes-1280x720', 'W720Notes', 1280, 720, false],
  ['S4-ai-window-1280x720', 'W720AiWindow', 1280, 720, false],
  ['S5-notes-overlay-window-1000x563', 'WOverlay', 1000, 563, false],
  ['S6-playing-1920x1080', 'W1080Playing', 1920, 1080, false],
  ['S7-mark-1920x1080', 'W1080Mark', 1920, 1080, false],
  ['S8-notes-1920x1080', 'W1080Notes', 1920, 1080, false],
  ['S9-ai-window-1920x1080', 'W1080AiWindow', 1920, 1080, false],
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const server = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = path.join(SRC, name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ headless: true });
const only = process.argv[4] ? process.argv[4].split(',') : null;
for (const [out, stem, w, h, page] of BOARDS) {
  if (only && !only.includes(stem)) continue;
  const tab = await browser.newPage();
  const errors = [];
  tab.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));
  tab.on('requestfailed', (r) => errors.push(`載入失敗 ${r.url().slice(0, 80)}`));
  await tab.setViewport({ width: w, height: h, deviceScaleFactor: w >= 1920 ? 1 : 2 });
  await tab.goto(`${base}/${stem}.dc.html`, { waitUntil: 'networkidle0', timeout: 60000 });
  await tab.evaluate(() => document.fonts.ready);
  await new Promise((ok) => setTimeout(ok, 800));
  const size = await tab.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, text: document.body.innerText.length }));
  await tab.screenshot({ path: path.join(OUT, `${out}.png`), fullPage: page });
  process.stdout.write(`${out}.png  內容 ${size.w} × ${size.h}，文字 ${size.text} 字${errors.length ? `；${errors.join('；')}` : ''}\n`);
  await tab.close();
}
await browser.close();
server.close();
