// 同一份來源檔重開（docs/14 E18）：預設接回上一份工作副本（筆記還在）；--new-meeting 開新的一份並提醒「有 N 份工作副本」；
// AI 設定跟上一份不同時接不回、說原因；關掉期間來源檔變了，接回後是「來源檔已更新」（E17 的常駐提醒接手）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProjects } from '../src/start-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('同一份來源檔重開：接回上一份、開新的一份會提醒份數、AI 設定不同接不回', { timeout: 400000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-reopen-')));
  try {
    const deck = path.join(tmp, 'deck', 'index.html');
    fs.mkdirSync(path.dirname(deck));
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), deck);
    const home = path.join(tmp, 'home');
    const run = (name, steps, extra = [], deckArg = deck) => {
      const out = path.join(tmp, `${name}.json`);
      const sf = path.join(tmp, `${name}.steps.json`);
      fs.writeFileSync(sf, JSON.stringify(steps));
      const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', deckArg,
        '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sf, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off', ...extra], { env, encoding: 'utf8', timeout: 120000 });
      assert.ok(fs.existsSync(out), r.stderr + r.stdout);
      const res = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.equal(res.ok, true, res.error);
      return { ...res.steps.find((x) => x.step === 'meeting'), ai: res.steps.find((x) => x.step === 'ai') ?? null };
    };
    const a = run('a', [{ note: '第一次的筆記' }, { meeting: 'look' }], ['--bot', 'demo']);
    assert.deepEqual(a.notes, ['第一次的筆記']);
    fs.appendFileSync(deck, '\n<!-- 關掉期間來源檔被改了 -->\n');
    const b = run('b', [{ meeting: 'look' }, { ai_ask: '這頁在講什麼？' }], ['--bot', 'demo']);
    assert.equal(b.dir, a.dir, '預設接回同一份工作副本');
    assert.deepEqual(b.notes, ['第一次的筆記'], '筆記還在');
    assert.match(b.message, /接回上次的工作副本/);
    assert.equal(b.source_changed, true, '關掉期間來源檔變了：接回後要提醒');
    assert.equal(b.ai?.stop, 'end', `接回後 AI 要能回答（上一個程序的連線不在了，要重新接上）：${JSON.stringify(b.ai)}`);
    const c = run('c', [{ meeting: 'look' }], ['--bot', 'demo', '--new-meeting']);
    assert.notEqual(c.dir, a.dir);
    assert.deepEqual(c.notes, []);
    assert.match(c.message, /這份來源檔有 2 份工作副本/);
    const d = run('d', [{ meeting: 'look' }]); // AI 不啟用：跟上一份（demo AI）設定不同
    assert.notEqual(d.dir, c.dir);
    assert.match(d.message, /不同的 AI 設定/);
    assert.match(d.message, /有 3 份工作副本/);
    const [p] = listProjects(path.join(home, 'MeetingWithAI'));
    assert.equal(p.copies, 3, '開始畫面的清單標出份數');
    // 原檔搬家（docs/18 R1、R2）：內容相同、原處不在 → 用 hash 找回原本的工作目錄，接回最近一份，記一筆 deck.source.relocated
    const moved = path.join(tmp, 'moved', 'index.html');
    fs.mkdirSync(path.dirname(moved));
    fs.renameSync(path.dirname(deck), path.dirname(moved));
    const e = run('e', [{ meeting: 'look' }], [], moved);
    assert.equal(e.dir, d.dir, '原檔搬家後接回同一份工作副本');
    assert.match(e.message, /原檔搬到/);
    const reloc = fs.readFileSync(path.join(e.dir, 'events.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((f) => f.type === 'deck.source.relocated');
    assert.deepEqual(reloc.map((f) => f.data.reason), ['moved']);
    assert.equal(listProjects(path.join(home, 'MeetingWithAI')).length, 1, '沒有另開一個工作目錄');
    assert.equal(listProjects(path.join(home, 'MeetingWithAI'))[0].deckPath, moved);
    // 選某一份工作副本（E18）：開始畫面展開各份（時間、AI 設定、筆記數、修改數）→ 選最舊、有筆記的那份 → 接回它，AI 設定跟著它（示範 AI）
    const [p2] = listProjects(path.join(home, 'MeetingWithAI'));
    assert.deepEqual(p2.workCopies.map((w) => [w.id, w.agent, w.notes]), [[path.basename(e.dir), null, 0], [path.basename(c.dir), 'acp-demo', 0], [path.basename(a.dir), 'acp-demo', 2]]); // 2：一則手記的筆記＋一則問答筆記（docs/21：問答自動存到提問當下那頁）
    const startFile = path.join(tmp, 'pick.start.json');
    fs.writeFileSync(startFile, JSON.stringify([{ copy: { project: 0, copy: path.basename(a.dir) } }]));
    const pickOut = path.join(tmp, 'pick.json');
    fs.writeFileSync(path.join(tmp, 'pick.steps.json'), JSON.stringify([{ meeting: 'look' }, { ai_ask: '這頁在講什麼？' }]));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const pr = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', pickOut, '--smoke-plan', 'steps',
      '--smoke-steps', path.join(tmp, 'pick.steps.json'), '--smoke-start', startFile, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 120000 });
    assert.ok(fs.existsSync(pickOut), pr.stderr + pr.stdout);
    const picked = JSON.parse(fs.readFileSync(pickOut, 'utf8'));
    assert.equal(picked.ok, true, picked.error);
    const rows = JSON.parse(fs.readFileSync(`${pickOut}.start.json`, 'utf8')).log.find((x) => x.step === 'copies').rows;
    assert.equal(rows.length, 3, '展開後列出 3 份');
    assert.match(rows[0].text, /^建立 [0-9]+\/[0-9]+ [0-9]{2}:[0-9]{2}｜最後使用 .+（最近）｜AI 不啟用｜筆記 0 則｜修改 0 次$/);
    assert.match(rows[2].text, /筆記 2 則/); // 一則手記＋一則問答筆記（docs/21）
    const pm = picked.steps.find((x) => x.step === 'meeting');
    assert.equal(pm.dir, a.dir, '接回選的那一份，不是最近一份');
    // 第一次的手記，加上接回後問 AI 那一輪自動存的問答筆記（docs/21：問答存到提問當下那頁）
    assert.equal(pm.notes.length, 2, JSON.stringify(pm.notes));
    assert.equal(pm.notes[0], '第一次的筆記');
    assert.match(pm.notes[1], /^問：這頁在講什麼？\n\n答：/);
    assert.match(pm.message, /接回你選的那一份/);
    assert.equal(picked.steps.find((x) => x.step === 'ai')?.stop, 'end', 'AI 設定跟著那一份（示範 AI），問得到');
    assert.equal(listProjects(path.join(home, 'MeetingWithAI'))[0].copies, 3, '沒有多開一份');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
