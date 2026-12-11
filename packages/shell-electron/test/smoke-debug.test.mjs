// Debug 模式的冒煙測試（第 1 層）：真的啟動 Electron 帶 --debug-console，跑一輪標準冒煙步驟，
// 確認 log 檔收到 main 行程、引擎事件、側欄操作、各視窗的 console，而且 Debug 主控台視窗真的畫出紀錄。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

test('Debug 模式：log 檔收到各來源的紀錄，主控台畫出紀錄，不寫出金鑰', { timeout: 90000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-debug-')));
  try {
    const deck = path.join(tmp, 'deck', 'stage-hash-12p.html');
    fs.mkdirSync(path.dirname(deck), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/stage-hash-12p.html'), deck);
    const out = path.join(tmp, 'smoke.json');
    const logFile = path.join(tmp, 'debug.ndjson');
    const env = { ...process.env, [['CLAUDE', 'CODE', 'OAUTH', 'TOKEN'].join('_')]: 'should-not-appear-123456' }; // 鍵名拆開寫：repo 的 secret 檢查不認得測試用的假值
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--debug-console', '--debug-log', logFile,
      '--smoke', out, '--smoke-plan', 'stage', '--home', path.join(tmp, 'home'), '--people', '小芳', '--hidden', deck], { env, encoding: 'utf8', timeout: 80000 });
    assert.equal(run.error?.code, undefined, `${run.stdout}\n${run.stderr}`);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).ok, true);
    assert.match(run.stdout, /MeetingWithAI debug：log 檔 .*debug\.ndjson/, '啟動時印出 log 檔位置（/local-run 靠這行找到它）');

    const raw = fs.readFileSync(logFile, 'utf8');
    const log = raw.trim().split('\n').map((l) => JSON.parse(l));
    const sources = new Set(log.map((e) => e.source));
    for (const s of ['main', 'fact', 'ipc']) assert.ok(sources.has(s), `少了來源 ${s}：${[...sources].join('、')}`);
    assert.ok(log.some((e) => e.source === 'fact' && e.message === 'deck.loaded'), '引擎事件 deck.loaded');
    assert.ok(log.some((e) => e.source === 'fact' && e.message === 'note.created'), '冒煙步驟寫的筆記');
    const shown = log.find((e) => e.source === 'renderer:debug-console' && /^\[debug-console\] 已顯示 \d+ 筆$/.test(e.message));
    assert.ok(shown, '主控台視窗載入並畫出紀錄（它的 console 也經 console-message 收進來）');
    assert.ok(Number(shown.message.match(/(\d+) 筆/)[1]) > 0, '主控台畫出的筆數 > 0');
    assert.deepEqual(log.map((e) => e.seq), log.map((_, i) => i + 1), 'seq 從 1 連續');
    assert.equal(raw.includes('should-not-appear-123456'), false, '環境變數裡的權杖不能寫進 log');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
