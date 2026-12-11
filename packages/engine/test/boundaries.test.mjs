// I6（引擎不 import 外殼）與 I13（不寫死設定值）的靜態檢查，必須在做壞的樹上失敗、在 repo 上通過。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT = path.join(ROOT, 'tools', 'check-boundaries.mjs');
const run = (root) => spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });

function fakeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-boundary-'));
  // 讓 I13 檢查讀得到預設定義檔
  fs.cpSync(path.join(ROOT, 'specs', 'config-defaults'), path.join(dir, 'specs', 'config-defaults'), { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

test('repo 本身通過邊界檢查', () => {
  const r = run(ROOT);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

const BAD = [
  ['core import electron', 'packages/core/src/x.mjs', "import { app } from 'electron';\n", /I6/],
  ['engine 動態 import electron', 'packages/engine/src/x.mjs', "const e = await import('electron');\n", /I6/],
  ['engine import 外殼套件', 'packages/engine/src/x.mjs', "import s from '../../shell-headless/src/shell.mjs';\n", /I6/],
  ['engine require tauri', 'packages/engine/src/x.mjs', "const t = require('@tauri-apps/api');\n", /I6/],
  ['core 做 I/O', 'packages/core/src/x.mjs', "import fs from 'node:fs';\n", /core/],
  ['engine 寫死 selector', 'packages/engine/src/x.mjs', "const s = '#deck .stage > section.slide';\n", /I13/],
  ['engine 寫死快捷按鈕標籤', 'packages/engine/src/x.mjs', "const l = ['how to better'];\n", /I13/],
  ['套件內出現絕對路徑', 'packages/engine/src/x.mjs', "const p = '/" + "Users/someone/x';\n", /絕對路徑/],
  // M4：I8 不開 TCP 連接埠；不寫入登入資訊
  ['engine import http', 'packages/engine/src/x.mjs', "import http from 'node:http';\n", /I8-port/],
  ['engine listen 數字連接埠', 'packages/engine/src/x.mjs', "server.listen(8787, () => {});\n", /I8-port/],
  ['mcp-bridge listen port 物件', 'packages/mcp-bridge/bin/x.mjs', "server.listen({ port: 0 });\n", /I8-port/],
  ['報告裡出現 API key', 'M9-REPORT.md', 'key: sk-' + 'ant-api03-ABCDEFGHIJKL\n', /secret/],
  ['設定檔指派 API key', 'tools/x.mjs', "const env = 'ANTHROPIC_" + "API_KEY=abcdefghijklmnop';\n", /secret/],
];
for (const [name, file, text, re] of BAD) {
  test(`做壞：${name} → 失敗`, () => {
    const r = run(fakeRepo({ [file]: text }));
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, re);
  });
}
