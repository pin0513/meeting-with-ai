// 筆記語音輸入的冒煙測試（docs/14 E8）：真的開 app、按「語音輸入」、錄音（合成音當麥克風）、轉文字、記成筆記；沒有模型時給提示。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const ELECTRON = path.join(ROOT, 'node_modules/.bin/electron');
const DECK = path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html');

function run(stt, steps, extraEnv = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-dictate-')));
  try {
    const out = path.join(tmp, 'out.json');
    const sp = path.join(tmp, 'steps.json');
    fs.writeFileSync(sp, JSON.stringify(steps));
    const env = { ...process.env, ...extraEnv };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(ELECTRON, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', DECK, '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sp, '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--stt', stt], { env, encoding: 'utf8', timeout: 120000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    return { res, stdout: r.stdout };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('語音輸入：錄音 → 轉文字填進筆記框（不自動送出）→ 按「記下筆記」記在目前這一頁', { timeout: 150000 }, () => {
  const { res, stdout } = run('fake', [{ key: 'Right' }, { voice_note: { submit: false } }, { voice_note: { submit: true } }], { MWAI_STT_FAKE_TEXT: '數字要再對一次來源' });
  const [a, b] = res.steps.filter((s) => s.step === 'voice_note');
  assert.equal(a.state, 'done');
  assert.ok(a.bytes > 0, '真的錄到音訊');
  assert.equal(a.text, '數字要再對一次來源');
  assert.equal(a.notes, 0, '轉完只填進筆記框，不自動送出');
  assert.equal(b.notes, 1);
  assert.deepEqual(b.last_note, { body: '數字要再對一次來源', slide: 2 });
  assert.match(stdout, /語音輸入 \d+ bytes → 9 字/);
});

test('沒有語音模型：按「語音輸入」不錄音，提示放模型的位置與 macOS 聽寫（按兩下 Fn）', { timeout: 150000 }, () => {
  const { res } = run('auto', [{ voice_note: { submit: true } }], { MWAI_WHISPER_MODEL: '/nonexistent/ggml-none.bin' });
  const v = res.steps.find((s) => s.step === 'voice_note');
  assert.equal(v.state, 'unavailable');
  assert.equal(v.bytes, 0);
  assert.match(v.status, /語音輸入不能用：[\s\S]*按兩下 Fn/);
  assert.equal(v.notes, 0);
});
