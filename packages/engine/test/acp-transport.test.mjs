// 啟動閘門（第 1 層）：同一個指令同時只有一個在啟動中（2026-12-10 真實執行：兩個 npx 第一次安裝同時跑，一個 exit 127）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnAgentProcess } from '../src/node/acp-transport.mjs';

// 假的「慢啟動」agent：記下啟動時間，400 毫秒後才印第一行（模擬 npx 正在安裝），之後回聲收到的行
const SCRIPT = "const fs=require('fs');fs.appendFileSync(process.env.LOG,`start ${process.env.NAME} ${Date.now()}\\n`);setTimeout(()=>{console.log('ready');fs.appendFileSync(process.env.LOG,`ready ${process.env.NAME} ${Date.now()}\\n`)},400);process.stdin.on('data',d=>process.stdout.write(d));";

function launch(log, name, extraArg) {
  const lines = [];
  const p = spawnAgentProcess({ command: process.execPath, args: ['-e', SCRIPT, ...(extraArg ? [extraArg] : [])], env: { LOG: log, NAME: name } });
  p.onLine((l) => lines.push(l));
  const exit = new Promise((r) => p.onExit(r));
  return { p, lines, exit };
}
const read = (log) => Object.fromEntries(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => { const [k, n, t] = l.split(' '); return [`${k} ${n}`, Number(t)]; }));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('逾時'); await new Promise((r) => setTimeout(r, 20)); } };

test('同一個指令：第二個等第一個印出第一行才啟動；啟動前寫入的行不會丟', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-gate-')), 'log');
  const a = launch(log, 'a');
  const b = launch(log, 'b');
  b.p.write('hello-b'); // 還沒啟動就寫：要先暫存，啟動後送出
  assert.equal(b.p.pid, null, '第二個還沒 spawn');
  await until(() => b.lines.includes('hello-b'));
  const t = read(log);
  assert.ok(t['start b'] >= t['ready a'], JSON.stringify(t));
  assert.ok(b.p.pid > 0);
  a.p.kill(); b.p.kill();
  await Promise.all([a.exit, b.exit]);
});

test('不同指令互不等待；還沒輪到就被結束的，放行時直接以結束收尾、不 spawn', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-gate-')), 'log');
  const a = launch(log, 'a', 'x');
  const c = launch(log, 'c', 'y'); // 參數不同＝不同指令
  const b = launch(log, 'b', 'x');
  b.p.kill();
  await until(() => a.lines.includes('ready') && c.lines.includes('ready'));
  const t = read(log);
  assert.ok(t['start c'] < t['ready a'], `不同指令不必等：${JSON.stringify(t)}`);
  await b.exit;
  assert.equal(b.p.pid, null);
  assert.equal(read(log)['start b'], undefined, '被結束的不再 spawn');
  a.p.kill(); c.p.kill();
  await Promise.all([a.exit, c.exit]);
});
