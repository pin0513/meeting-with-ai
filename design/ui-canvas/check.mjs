#!/usr/bin/env node
// 把 boards/ 的每張畫板用瀏覽器畫成圖，和 png/ 裡的基準圖逐像素比對；再檢查畫布頁面的操作。
//
//   node design/ui-canvas/check.mjs                    比對；有任何差異或錯誤時結束碼 1
//   node design/ui-canvas/check.mjs --update           重畫並覆寫 png/（改了擬稿、看過新圖之後才用）
//   node design/ui-canvas/check.mjs --baseline <目錄>   改和別的目錄裡的同名圖比
//   node design/ui-canvas/check.mjs --only Mark,Notes  只看指定的畫板（不檢查畫布頁面）
//   node design/ui-canvas/check.mjs --tolerance 50     允許最多 50 個像素不同（預設 0）
//   node design/ui-canvas/check.mjs --shots <目錄>      另外把畫布頁面的截圖存到指定目錄
//
// 需要 puppeteer。畫板的字型在 fonts/，比對畫板不需要網路；字型沒載到會當成錯誤，不會拿替代字型的圖去比。
// 單一檔案版的畫布頁面連的是線上字型，檢查它的操作時要有網路。
// 圖的檔名是「匯出名稱-寬x高.png」，匯出名稱在 src/export-names.json。
// 寬度小於 1920 的畫板以 2 倍清晰度輸出，1920 以上以 1 倍輸出。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : null);
const UPDATE = flag('--update');
const BASE = path.resolve(value('--baseline') || path.join(HERE, 'png'));
const ONLY = value('--only') ? value('--only').split(',') : null;
const TOLERANCE = Number(value('--tolerance') || 0);
const SHOTS = value('--shots') ? path.resolve(value('--shots')) : null;

const canvas = JSON.parse(fs.readFileSync(path.join(HERE, 'src', 'canvas.json'), 'utf8'));
const names = JSON.parse(fs.readFileSync(path.join(HERE, 'src', 'export-names.json'), 'utf8'));
const stems = canvas.order.map((f) => f.replace(/\.dc\.html$/, ''));
const problems = [];
const bad = (msg) => problems.push(msg);
for (const s of stems) if (!names[s]) bad(`src/export-names.json 沒有 ${s} 的匯出名稱`);

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const browser = await puppeteer.launch({ headless: true });

function watch(tab, label) {
  tab.on('pageerror', (e) => bad(`${label}：頁面錯誤 ${String(e.message).slice(0, 160)}`));
  tab.on('requestfailed', (r) => bad(`${label}：載入失敗 ${r.url().slice(0, 100)}`));
}

// 在瀏覽器裡比兩張圖；回傳不同的像素數（任一色版差 8 以上才算不同）
const differ = await browser.newPage();
async function diff(a, b) {
  return differ.evaluate(async (x, y) => {
    const load = (b64) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('圖片讀不進來')); i.src = `data:image/png;base64,${b64}`; });
    const [ia, ib] = await Promise.all([load(x), load(y)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return { size: `${ia.width}×${ia.height} 與 ${ib.width}×${ib.height}` };
    const px = (img) => { const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
    const da = px(ia), db = px(ib);
    let n = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) > 8 || Math.abs(da[i + 1] - db[i + 1]) > 8 || Math.abs(da[i + 2] - db[i + 2]) > 8) {
        n++;
        const p = i / 4, px0 = p % ia.width, py0 = Math.floor(p / ia.width);
        x0 = Math.min(x0, px0); x1 = Math.max(x1, px0); y0 = Math.min(y0, py0); y1 = Math.max(y1, py0);
      }
    }
    return { n, total: da.length / 4, box: n ? `圖上 x ${x0}–${x1}、y ${y0}–${y1}` : '' };
  }, a.toString('base64'), b.toString('base64'));
}

// ───────────────────────── 每張畫板 ─────────────────────────

if (UPDATE) fs.mkdirSync(BASE, { recursive: true });
let compared = 0;
let written = 0;
for (const stem of stems) {
  if (ONLY && !ONLY.includes(stem)) continue;
  const b = canvas.boards[`${stem}.dc.html`];
  const file = path.join(HERE, 'boards', `${stem}.html`);
  if (!fs.existsSync(file)) { bad(`${stem}：boards/${stem}.html 不存在，請先執行 build.mjs`); continue; }
  const png = `${names[stem]}-${b.w}x${b.h}.png`;
  // 畫一次。瀏覽器畫字偶爾會有十幾個像素的差異（實測約 4 次出現 1 次），所以比對不同時最多重畫 2 次；
  // 真的改到畫面的話每一次都會不同。重畫才相同的情況會印出來，不會藏起來。
  const draw = async (quiet) => {
    const tab = await browser.newPage();
    if (!quiet) watch(tab, stem);
    await tab.setViewport({ width: b.w, height: b.h, deviceScaleFactor: b.w >= 1920 ? 1 : 2 });
    await tab.setOfflineMode(true); // 畫板不准用到網路；用到的話會出現「載入失敗」
    await tab.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0', timeout: 60000 });
    await tab.evaluate(() => document.fonts.ready);
    await sleep(500);
    const info = await tab.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
      text: document.body.innerText.trim().length,
      fonts: [...document.fonts].filter((f) => f.status === 'loaded').length,
      leftover: /\{\{|<sc-|<dc-/.test(document.body.innerHTML),
    }));
    const shot = Buffer.from(await tab.screenshot({ fullPage: b.expand === 'fill' }));
    await tab.close();
    return { info, shot };
  };
  let { info, shot } = await draw(false);
  if (info.text === 0) bad(`${stem}：畫面上沒有文字`);
  if (info.fonts === 0) bad(`${stem}：字型沒有載到（fonts/ 裡的檔案讀不到）`);
  if (info.leftover) bad(`${stem}：畫面上還有沒展開的樣板語法`);
  if (info.w > b.w) bad(`${stem}：內容寬 ${info.w}，超過畫板寬 ${b.w}，會出現水平捲軸`);
  const target = path.join(BASE, png);
  if (UPDATE) {
    // 連畫兩次相同才寫入，避免把偶發的那一次存成基準
    for (let i = 0; i < 3; i++) {
      const again = await draw(true);
      const d = await diff(shot, again.shot);
      if (!d.size && d.n === 0) break;
      shot = again.shot;
      if (i === 2) bad(`${stem}：連畫幾次結果都不一樣，沒有穩定的圖可以當基準`);
    }
    fs.writeFileSync(target, shot);
    written++;
    console.log(`已寫入 ${png}　內容 ${info.w} × ${info.h}`);
    continue;
  }
  if (!fs.existsSync(target)) { bad(`${stem}：沒有基準圖 ${png}`); continue; }
  const base = fs.readFileSync(target);
  let d = await diff(shot, base);
  let redraw = 0;
  while (!d.size && d.n > TOLERANCE && redraw < 2) {
    redraw++;
    d = await diff((await draw(true)).shot, base);
  }
  compared++;
  if (d.size) bad(`${stem}：圖的大小不同（${d.size}）　${png}`);
  else if (d.n > TOLERANCE) bad(`${stem}：有 ${d.n} 個像素不同（共 ${d.total}；${d.box}）　${png}`);
  console.log(`${d.size ? '大小不同' : d.n > TOLERANCE ? `不同 ${d.n}` : d.n ? `相同（差 ${d.n}，在容許內）` : '相同'}${redraw && !d.size && d.n <= TOLERANCE ? `（重畫第 ${redraw} 次才相同）` : ''}　${png}　內容 ${info.w} × ${info.h}${info.h > b.h ? `，比畫板的 ${b.h} 高` : ''}`);
}
await differ.close();

// ───────────────────────── 畫布頁面 ─────────────────────────

async function checkCanvas(fileName, single) {
  const label = fileName;
  const tab = await browser.newPage();
  watch(tab, label);
  await tab.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await tab.goto(pathToFileURL(path.join(HERE, fileName)).href, { waitUntil: 'networkidle0', timeout: 120000 });
  await sleep(600);
  const frames = tab.frames().filter((f) => f !== tab.mainFrame());
  if (frames.length !== stems.length) bad(`${label}：畫板框有 ${frames.length} 個，預期 ${stems.length} 個`);
  let empty = 0;
  for (const f of frames) {
    const n = await f.evaluate(() => document.body.querySelectorAll('*').length).catch(() => 0);
    if (n < 3) empty++;
  }
  if (empty) bad(`${label}：有 ${empty} 個畫板框是空的`);
  // 全覽：全部畫板都在可視範圍內
  const outside = await tab.evaluate(() => {
    const v = document.getElementById('view').getBoundingClientRect();
    return [...document.querySelectorAll('.frame-body')].filter((el) => { const r = el.getBoundingClientRect(); return r.left < v.left - 1 || r.top < v.top - 1 || r.right > v.right + 1 || r.bottom > v.bottom + 1; }).length;
  });
  if (outside) bad(`${label}：全覽時有 ${outside} 張畫板超出可視範圍`);
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot({ path: path.join(SHOTS, `${single ? 'single' : 'index'}-overview.png`) }); }
  // 點一張畫板：進入那一張，而且整張放得進可視範圍
  const box = await tab.evaluate(() => { const r = document.querySelector('.frame[data-board="Answers"] .frame-body').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await tab.mouse.click(box.x, box.y);
  await sleep(500);
  const state = await tab.evaluate(() => {
    const f = document.querySelector('.frame.focused');
    if (!f) return null;
    const v = document.getElementById('view').getBoundingClientRect();
    const r = f.querySelector('.frame-body').getBoundingClientRect();
    return { id: f.dataset.board, inside: r.left >= v.left && r.top >= v.top && r.right <= v.right + 1 && r.bottom <= v.bottom + 1, pick: document.getElementById('pick').value };
  });
  if (!state || state.id !== 'Answers') bad(`${label}：點畫板之後沒有進入那一張`);
  else if (!state.inside) bad(`${label}：進入畫板之後，畫板沒有完整落在可視範圍內`);
  else if (state.pick !== 'Answers') bad(`${label}：進入畫板之後，選單沒有跟著換`);
  if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `${single ? 'single' : 'index'}-focus.png`) });
  // 畫板裡連到別張畫板的連結：畫布跟著換到那一張
  const handle = await tab.$('.frame[data-board="Answers"] iframe');
  const inner = await handle.contentFrame();
  const target = await inner.evaluate(() => { const a = document.querySelector('a[data-board]'); if (!a) return null; a.click(); return a.getAttribute('data-board'); });
  await sleep(500);
  const after = await tab.evaluate(() => (document.querySelector('.frame.focused') || { dataset: {} }).dataset.board || null);
  if (!target) bad(`${label}：Answers 畫板裡找不到連到別張畫板的連結`);
  else if (after !== target) bad(`${label}：點畫板裡的連結之後應該換到 ${target}，實際在 ${after}`);
  // 鍵盤：右鍵換下一張，Esc 回全覽
  await tab.evaluate(() => document.getElementById('view').focus());
  await tab.keyboard.press('Escape');
  await sleep(450);
  const back = await tab.evaluate(() => document.querySelector('.frame.focused') === null);
  if (!back) bad(`${label}：按 Esc 沒有回到全覽`);
  // 手機大小：工具列不超出畫面，進入畫板後整張看得到
  await tab.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await sleep(400);
  await tab.evaluate(() => { location.hash = '#W720Notes'; });
  await sleep(500);
  const phone = await tab.evaluate(() => {
    const f = document.querySelector('.frame.focused');
    const v = document.getElementById('view').getBoundingClientRect();
    const r = f ? f.querySelector('.frame-body').getBoundingClientRect() : null;
    return { id: f ? f.dataset.board : null, scroll: document.documentElement.scrollWidth, inside: !!r && r.left >= v.left && r.right <= v.right + 1 && r.top >= v.top && r.bottom <= v.bottom + 1 };
  });
  if (phone.id !== 'W720Notes') bad(`${label}：網址加上 #W720Notes 沒有進入那一張`);
  if (phone.scroll > 390) bad(`${label}：手機寬度 390 時頁面寬 ${phone.scroll}，會出現水平捲軸`);
  if (!phone.inside) bad(`${label}：手機大小時，進入的畫板沒有完整落在可視範圍內`);
  if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `${single ? 'single' : 'index'}-phone.png`) });
  await tab.close();
  console.log(`畫布頁面 ${fileName}：${frames.length} 個畫板框，全覽、點畫板、畫板內連結、Esc、手機大小都檢查過`);
}

if (!ONLY && !value('--baseline')) {
  await checkCanvas('index.html', false);
  await checkCanvas('ui-canvas.single.html', true);
}
await browser.close();

if (problems.length) {
  console.error(`\n有 ${problems.length} 個問題：`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(UPDATE ? `\n已寫入 ${written} 張圖到 ${path.relative(process.cwd(), BASE) || '.'}` : `\n全部通過：${compared} 張畫板與基準圖相同`);
