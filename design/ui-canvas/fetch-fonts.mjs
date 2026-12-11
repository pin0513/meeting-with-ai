#!/usr/bin/env node
// 把畫板用到的字型檔抓進 fonts/，讓畫布離線也能看，而且每次畫出來都一樣。
//
//   node design/ui-canvas/fetch-fonts.mjs
//
// 什麼時候要跑：build.mjs 說「fonts/ 沒有涵蓋這些字」的時候（擬稿用到新的字）。平常不用跑。
// 需要網路。字型來自 Google Fonts；三套字型都是 SIL Open Font License 1.1，授權全文一併存到 fonts/licenses/。
//
// 為什麼不直接連 Google Fonts：同一個樣式表網址，Google 有時回固定的切片檔、有時回臨時組出來的字型檔，
// 兩種畫出來差幾千個像素（2026-12-01 實測），逐像素比對就會時過時不過。
//
// 做法：Google 把一套字型切成很多片，每片負責一段 Unicode 範圍。這支程式只留下 src/ 裡出現過的字所在的那幾片。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, 'src');
const OUT = path.join(HERE, 'fonts');
const CSS_URL = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Noto+Sans+TC:wght@400;500;700&family=JetBrains+Mono:wght@400;500&display=swap';
// Google 依瀏覽器決定回哪種格式；用一般桌面瀏覽器的識別字串才會拿到 woff2
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LICENSES = {
  'Inter-OFL.txt': 'https://raw.githubusercontent.com/google/fonts/main/ofl/inter/OFL.txt',
  'NotoSansTC-OFL.txt': 'https://raw.githubusercontent.com/google/fonts/main/ofl/notosanstc/OFL.txt',
  'JetBrainsMono-OFL.txt': 'https://raw.githubusercontent.com/google/fonts/main/ofl/jetbrainsmono/OFL.txt',
};

const fail = (msg) => {
  console.error(`fetch-fonts.mjs：${msg}`);
  process.exit(1);
};
async function get(url, binary) {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) fail(`下載失敗（${res.status}）：${url}`);
  return binary ? Buffer.from(await res.arrayBuffer()) : res.text();
}

// src/ 裡出現過的所有字（樣板與畫布索引的原文）。build.mjs 用同一個定義檢查涵蓋範圍。
export function usedChars() {
  const set = new Set();
  for (const f of fs.readdirSync(SRC).sort()) {
    if (!f.endsWith('.dc.html') && f !== 'canvas.json') continue;
    for (const ch of fs.readFileSync(path.join(SRC, f), 'utf8')) if (ch.codePointAt(0) > 0x20) set.add(ch);
  }
  return [...set].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
}

function parseRanges(text) {
  return text.split(',').map((part) => {
    const m = /^U\+([0-9A-Fa-f?]+)(?:-([0-9A-Fa-f]+))?$/.exec(part.trim());
    if (!m) fail(`看不懂的 unicode-range：${part}`);
    if (m[1].includes('?')) return [parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'F'), 16)];
    return [parseInt(m[1], 16), parseInt(m[2] || m[1], 16)];
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const chars = usedChars();
  const points = chars.map((c) => c.codePointAt(0));
  const css = await get(CSS_URL, false);
  if (/font\?kit=/.test(css) || !/gstatic\.com\/s\//.test(css)) fail('Google 這次回的不是固定的切片檔，請再執行一次');
  // 區塊前面有的有註解（例如 latin），中文字型的切片沒有，改用網址裡的切片編號當標籤
  const blocks = [...css.matchAll(/(?:\/\* ([^*]+?) \*\/\s*)?@font-face \{([^}]*)\}/g)].map((m) => {
    const body = m[2];
    const pick = (re) => (re.exec(body) || [])[1];
    return {
      label: m[1] || `切片 ${pick(/\.(\d+)\.woff2\)/) || '?'}`,
      family: pick(/font-family: '([^']+)'/),
      weight: pick(/font-weight: (\d+)/),
      url: pick(/src: url\(([^)]+)\)/),
      range: pick(/unicode-range: ([^;]+);/),
    };
  });
  if (blocks.length !== (css.match(/@font-face/g) || []).length) fail('樣式表裡有解析不到的字型規則');
  if (!blocks.length || blocks.some((b) => !b.family || !b.weight || !b.url || !b.range)) fail('Google 的樣式表格式和預期的不同，沒辦法解析');

  const keep = blocks.filter((b) => {
    const ranges = parseRanges(b.range);
    return points.some((p) => ranges.some(([lo, hi]) => p >= lo && p <= hi));
  });
  const covered = new Set();
  for (const b of keep) {
    const ranges = parseRanges(b.range);
    for (const c of chars) if (ranges.some(([lo, hi]) => c.codePointAt(0) >= lo && c.codePointAt(0) <= hi)) covered.add(c);
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'files'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'licenses'), { recursive: true });
  const nameOf = new Map();
  let bytes = 0;
  for (const b of keep) {
    if (nameOf.has(b.url)) continue;
    const slug = b.family.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const name = `${slug}-${createHash('sha1').update(b.url).digest('hex').slice(0, 10)}.woff2`;
    const data = await get(b.url, true);
    if (data.subarray(0, 4).toString('latin1') !== 'wOF2') fail(`下載到的不是 woff2：${b.url}`);
    fs.writeFileSync(path.join(OUT, 'files', name), data);
    nameOf.set(b.url, name);
    bytes += data.length;
  }
  const out = keep
    .map((b) => `/* ${b.family} ${b.weight} ${b.label} */\n@font-face {\n  font-family: '${b.family}';\n  font-style: normal;\n  font-weight: ${b.weight};\n  font-display: block;\n  src: url(files/${nameOf.get(b.url)}) format('woff2');\n  unicode-range: ${b.range};\n}`)
    .join('\n');
  fs.writeFileSync(path.join(OUT, 'fonts.css'), `/* 由 fetch-fonts.mjs 產生，不要手改。字型來自 Google Fonts，授權見 licenses/。 */\n${out}\n`);
  for (const [name, url] of Object.entries(LICENSES)) {
    const text = await get(url, false);
    if (!/SIL OPEN FONT LICENSE/i.test(text)) fail(`授權檔的內容不對：${url}`);
    fs.writeFileSync(path.join(OUT, 'licenses', name), text);
  }
  // chars：抓字型當時 src/ 裡有的字。build.mjs 發現 src/ 出現這份清單以外的字，就要求重新執行這支程式。
  // system：其中沒有任何一片涵蓋的字，會用系統字型顯示。
  const system = chars.filter((c) => !covered.has(c));
  fs.writeFileSync(path.join(OUT, 'coverage.json'), `${JSON.stringify({ source: CSS_URL, chars: chars.join(''), system: system.join('') }, null, 2)}\n`);
  console.log(`src/ 用到 ${chars.length} 個不同的字；留下 ${keep.length} 條字型規則、${nameOf.size} 個字型檔，共 ${(bytes / 1024 / 1024).toFixed(2)} MB`);
  console.log(system.length ? `沒有任何一片涵蓋、會用系統字型顯示的字：${system.join(' ')}` : '每個字都有字型檔涵蓋');
}
