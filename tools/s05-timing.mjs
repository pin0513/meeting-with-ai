#!/usr/bin/env node
// S05 計時步驟的量測工具：把 S05 在無視窗外殼跑 N 次，記下有 within_ms 上限的三步（release、undo_color、turn_page）
// 每次的耗時與是否超過上限，可選擇同時加 CPU 負載。用來重現「高負載下 S05 計時測試偶爾不穩」。
//
//   node tools/s05-timing.mjs [--runs 30] [--stress <背景忙碌行程數>] [--out 結果.json]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScenarioFile } from '../packages/scenario-runner/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const runs = Number(opt('--runs', '30'));
const stress = Number(opt('--stress', '0'));
const out = opt('--out', null);
const burners = Array.from({ length: stress }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
const stop = () => burners.forEach((b) => b.kill('SIGKILL'));
process.on('exit', stop);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

const WATCH = ['release', 'undo_color', 'turn_page'];
const rows = [];
for (let i = 1; i <= runs; i++) {
  const r = await runScenarioFile(path.join(ROOT, 'specs/scenarios/S05-live-style-edit-undo.scenario.yaml'));
  const steps = Object.fromEntries(r.steps.filter((s) => WATCH.includes(s.id)).map((s) => [s.id, { ms: Math.round(s.ms), ok: s.ok, failures: s.failures }]));
  rows.push({ run: i, ok: r.ok, steps });
  console.log(`${String(i).padStart(3)}/${runs}  ${r.ok ? '通過' : '失敗'}  ${WATCH.map((id) => `${id} ${steps[id]?.ms ?? '?'} ms`).join('、')}${r.ok ? '' : `  ${r.steps.filter((s) => !s.ok).map((s) => `${s.id}: ${s.failures.join('；')}`).join(' | ')}`}`);
}
stop();
const failed = rows.filter((x) => !x.ok).length;
const stat = (id) => { const v = rows.map((x) => x.steps[id]?.ms).filter((x) => x != null).sort((a, b) => a - b); return v.length ? `${id} 中位數 ${v[Math.floor(v.length / 2)]} ms、最大 ${v.at(-1)} ms` : `${id} 無資料`; };
console.log(`\n結果：${runs} 次，失敗 ${failed} 次（${((failed / runs) * 100).toFixed(1)}%），背景負載 ${stress} 個忙碌行程（本機 ${os.cpus().length} 核）`);
for (const id of WATCH) console.log(`  ${stat(id)}`);
if (out) fs.writeFileSync(out, JSON.stringify({ runs, stress, failed, rows }, null, 2));
process.exitCode = failed ? 1 : 0;
