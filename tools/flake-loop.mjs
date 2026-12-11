#!/usr/bin/env node
// 不穩定測試的重現工具：把一支測試檔循環跑 N 次，可選擇同時加 CPU 負載，統計失敗率與失敗的斷言。
//
//   node tools/flake-loop.mjs <測試檔…> [--runs 30] [--stress <背景忙碌行程數>] [--name <測試名稱的一段>] [--out <結果.json>] [--log <進度.txt>]
//
// 給多個測試檔時，node --test 會同時跑它們（與 verify 的 Electron 那一輪相同的並行情境）。
// --stress K：另開 K 個 node 行程跑無窮迴圈（每個吃滿一個核心），全部跑完再關掉。
// 失敗時記下 node --test 輸出裡的錯誤訊息與測試檔中的行號（斷言所在行），用來判斷是哪一個斷言。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
const files = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const file = files.join(' ');
if (!files.length) { console.error('用法：node tools/flake-loop.mjs <測試檔> [--runs 30] [--stress K] [--name 片段] [--out 結果.json]'); process.exit(2); }
const runs = Number(opt('--runs', '30'));
const stress = Number(opt('--stress', '0'));
const name = opt('--name', null);
const out = opt('--out', null);
const log = opt('--log', null); // 每跑完一次就附加一行，跑到一半也看得到進度
const say = (line) => { console.log(line); if (log) fs.appendFileSync(log, `${line}\n`); };

const burners = [];
// 忙碌行程每隔一段檢查父行程還在不在；父行程被強制結束時自己結束，不留下來吃 CPU
const BURN = `const p = process.ppid; for (let i = 0; ; i++) { if (i % 5e6 === 0 && process.ppid !== p) process.exit(0); }`;
for (let i = 0; i < stress; i++) burners.push(spawn(process.execPath, ['-e', BURN], { stdio: 'ignore' }));
let child = null; // 目前這一次的 node --test（自己一個行程群組，連同它開的 Electron 一起結束）
const stopAll = () => { for (const b of burners) b.kill('SIGKILL'); if (child) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已結束 */ } } };
process.on('exit', stopAll);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));
const run = (args) => new Promise((resolve) => {
  let text = '';
  child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { text += d; });
  child.stderr.on('data', (d) => { text += d; });
  child.on('close', (status) => { child = null; resolve({ status, text }); });
});

const bases = files.map((f) => path.basename(f).replace(/\./g, '\\.'));
const results = [];
for (let i = 1; i <= runs; i++) {
  const args = ['--test', ...(name ? ['--test-name-pattern', name] : []), ...files];
  const t0 = Date.now();
  const r = await run(args);
  const ms = Date.now() - t0;
  const text = r.text;
  const ok = r.status === 0;
  let where = null;
  let message = null;
  if (!ok) {
    // 「location:」那一行是測試宣告的位置，不是斷言；取堆疊裡第一個指向這支測試檔的行
    const lines = text.split('\n').filter((l) => !/location:/.test(l));
    const re = new RegExp(`(${bases.join('|')}):(\\d+):\\d+`);
    const hit = lines.map((l) => l.match(re)).find(Boolean);
    where = hit ? `${hit[1].replace(/\\/g, '')}:${hit[2]}` : null;
    const em = text.match(/error: \|?-?\s*\n?\s*'?([^\n]+)/);
    message = em ? em[1].trim() : text.split('\n').filter((l) => /fail|Error|expected/i.test(l)).slice(0, 3).join(' / ');
  }
  results.push({ run: i, ok, ms, where, message, ...(ok ? {} : { tail: text.split('\n').slice(-60).join('\n') }) });
  say(`${String(i).padStart(3)}/${runs}  ${ok ? '通過' : '失敗'}  ${ms} ms${ok ? '' : `  ${where ?? '?'}  ${message ?? ''}`}`);
}
stopAll();

const failed = results.filter((x) => !x.ok);
const byWhere = {};
for (const f of failed) byWhere[f.where ?? '?'] = (byWhere[f.where ?? '?'] || 0) + 1;
say(`\n結果：${runs} 次，失敗 ${failed.length} 次（${((failed.length / runs) * 100).toFixed(1)}%），背景負載 ${stress} 個忙碌行程（本機 ${os.cpus().length} 核）`);
for (const [w, n] of Object.entries(byWhere)) say(`  ${w}：${n} 次`);
if (out) fs.writeFileSync(out, JSON.stringify({ file, runs, stress, cores: os.cpus().length, failed: failed.length, byWhere, results }, null, 2));
process.exitCode = failed.length ? 1 : 0;
