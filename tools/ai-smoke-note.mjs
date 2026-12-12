#!/usr/bin/env node
// docs/21 助手的筆記：真 Claude 的冒煙（第 1 層，但不在 verify 裡跑：要網路與你自己的 Claude Code 登入，會算進你的用量，每次回答也不一樣）。
//
//   npm run ai-smoke:note [-- --keep] [-- --show]
//
// 做的事：開真的 app（Electron，隱藏視窗），用測試資料夾（不碰你的 ~/MeetingWithAI），開合成樣本簡報 fit-click-nav-6p，
// 在第 2、3、5、2、4、4 頁用助手的「筆記」模式各送一次重點（共 6 次，最後一次只打「tt」），接的是真的 Claude（不換成假的 agent）。
// 跑完用 tools/note-log.mjs 讀 debug log，依 judge() 判斷：每一則都是 AI 整理、有標題與條列、至少留下 1 個出處，
// 全部拿掉的出處不超過 20%；只打「tt」那一次要照打的字存。結束碼：0 過、1 不過、2 app 沒跑完（環境問題，例如沒登入 Claude）。
//   --keep  保留測試資料夾（看 log 與工作副本）；--show  顯示視窗（看它操作）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { factsOf, noteRuns, judge, formatRows } from './note-log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const keep = argv.includes('--keep');

// 每一次：先翻到那一頁，再送重點。重點刻意混著問題（要有「答：」）、關鍵字、與這頁對不上的字
const CASES = [
  { page: 2, text: '客訴目標要怎麼追？' },
  { page: 3, text: '風險 測試環境' },
  { page: 5, text: '下一步的順序是什麼' },
  { page: 2, text: '兩個新功能、客訴三件，跟營收有關嗎' },
  { page: 4, text: '分工' },
  { page: 4, text: 'tt', verbatim: true }, // 重點太少：要照打的字存（Paul 2026-12-12「打什麼就填什麼」）
];

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-ai-smoke-note-')));
const deckDir = path.join(tmp, 'deck');
fs.mkdirSync(deckDir);
for (const f of ['fit-click-nav-6p.html', 'fit-click-nav-6p.transcript.md']) fs.copyFileSync(path.join(ROOT, 'fixtures/decks', f), path.join(deckDir, f));
const logFile = path.join(tmp, 'debug.ndjson');
const outFile = path.join(tmp, 'out.json');

const steps = [{ mode: 'edit' }, { hotkey: 'assistant.toggle' }, { hotkey: 'window.swap' }];
let at = 1;
for (const c of CASES) {
  if (c.page !== at) steps.push({ key: c.page > at ? 'Right' : 'Left', times: Math.abs(c.page - at) });
  at = c.page;
  steps.push({ avatar_ask: c.text, role: 'note' }, { wait: 800 });
}
steps.push({ eval: { name: 'end', notes: true } });
fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify(steps));

const env = { ...process.env, MWAI_SMOKE_LIMIT_MS: '150000', MWAI_SMOKE_TOTAL_MS: String(CASES.length * 150000 + 60000) };
delete env.ELECTRON_RUN_AS_NODE;
console.log(`真 Claude 筆記冒煙：${CASES.length} 次，測試資料夾 ${tmp}`);
const t0 = Date.now();
const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'),
  '--smoke', outFile, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
  '--home', path.join(tmp, 'home'), ...(argv.includes('--show') ? [] : ['--hidden']), '--voice', 'off', '--bot', 'presenter', '--debug-console', '--debug-log', logFile,
  path.join(deckDir, 'fit-click-nav-6p.html')], { env, encoding: 'utf8', timeout: CASES.length * 150000 + 120000 });

let code = 2;
try {
  const res = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : null;
  if (r.status !== 0 || !res?.ok) {
    console.log(`app 沒跑完（結束碼 ${r.status}）：${res?.error ?? r.error?.message ?? '沒有結果檔'}`);
    if (r.stderr) console.log(r.stderr.split('\n').slice(-8).join('\n'));
  } else {
    const rows = noteRuns(factsOf(fs.readFileSync(logFile, 'utf8')));
    const j = judge(rows, { runs: CASES.length, allowVerbatim: CASES.flatMap((c, i) => (c.verbatim ? [i] : [])) });
    CASES.forEach((c, i) => { if (c.verbatim && rows[i] && !rows[i].verbatim) { j.ok = false; j.fails.push(`第 ${i + 1} 則（「${c.text}」）重點太少，應該照打的字存，AI 卻整理了：${rows[i].title}`); } });
    console.log(formatRows(rows));
    console.log(`總時間 ${((Date.now() - t0) / 1000).toFixed(0)} 秒；出處留下 ${j.kept}、拿掉 ${j.dropped}（${(j.dropRate * 100).toFixed(0)}%）`);
    console.log(j.ok ? '結果：通過' : `結果：不通過\n- ${j.fails.join('\n- ')}`);
    code = j.ok ? 0 : 1;
  }
} finally {
  if (keep || code !== 0) console.log(`log 與工作副本留在 ${tmp}`);
  else fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
