// docs/18 第 2 階段（S1、S2、S3）：SOT 備份與原檔不見時改綁。用真的 Electron 開；簡報引用一張圖片，確認備份與改綁後圖片都載得到
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProjects } from '../src/start-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('SOT 備份與改綁：備份只收引用到的檔 → 原檔搬家自動綁回 → 整個資料夾搬家＋原檔刪掉用備份 → 原檔回來改回原檔', { timeout: 500000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-sot-')));
  try {
    // 檔名用不會在「下載」出現的名字：找回搬家時也會看使用者的下載目錄
    const deck = path.join(tmp, 'talk', 's18-sot-smoke.html');
    fs.mkdirSync(path.join(tmp, 'talk', 'img'), { recursive: true });
    fs.writeFileSync(deck, fs.readFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), 'utf8').replace('</body>', '<img id="pic" src="img/pic.png" alt="">\n</body>'));
    fs.writeFileSync(path.join(tmp, 'talk', 'img', 'pic.png'), PNG);
    fs.writeFileSync(path.join(tmp, 'talk', 'unused.txt'), '沒被引用，不該備份');
    let home = path.join(tmp, 'home');
    const run = (name, steps, deckArg) => {
      const out = path.join(tmp, `${name}.json`);
      const sf = path.join(tmp, `${name}.steps.json`);
      fs.writeFileSync(sf, JSON.stringify(steps));
      const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', deckArg,
        '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sf, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 120000 });
      assert.ok(fs.existsSync(out), r.stderr + r.stdout);
      const res = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.equal(res.ok, true, res.error);
      return { ...res.steps.find((x) => x.step === 'meeting'), sot: res.steps.find((x) => x.step === 'sot') };
    };
    const wsDir = () => path.join(home, 'MeetingWithAI', 'workspaces', fs.readdirSync(path.join(home, 'MeetingWithAI', 'workspaces'))[0]);
    const relocs = (dir) => fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((f) => f.type === 'deck.source.relocated').map((f) => f.data.reason);

    // 1. 綁原檔：備份主檔＋簡報實際請求的圖片；沒被引用的檔不收（P2）
    const a = run('a', [{ note: '第一次的筆記' }, { sot: 'look' }, { meeting: 'look' }], deck);
    assert.deepEqual(a.sot.images, [{ src: 'img/pic.png', ok: true }]);
    assert.equal(a.sot.banner.shown, false);
    const sot = path.join(wsDir(), 'sot');
    assert.deepEqual(fs.readdirSync(sot, { recursive: true }).sort(), ['img', path.join('img', 'pic.png'), 's18-sot-smoke.html', 'sot.json']);

    // 2. S3 原檔搬到上一層（內容相同）：自動綁回、不問；圖片從備份補上
    const up = path.join(tmp, 's18-sot-smoke.html');
    fs.renameSync(deck, up);
    const b = run('b', [{ sot: 'look' }, { meeting: 'look' }], deck);
    assert.equal(b.dir, a.dir, '接回同一份');
    assert.match(b.message, /原檔搬到 .*已經綁回去/);
    assert.equal(b.sot.banner.shown, false);
    assert.deepEqual(b.sot.images, [{ src: 'img/pic.png', ok: true }], '搬家後原處附近沒有圖片：從備份讀');
    assert.deepEqual(relocs(b.dir), ['moved']);

    // 3. S1＋S2：整個 app 資料夾搬家、原檔與原檔目錄都刪掉 → 用備份，筆記還在、圖片載得到、側欄常駐標記
    const home2 = path.join(tmp, 'moved-home');
    fs.renameSync(home, home2);
    home = home2;
    fs.rmSync(up);
    fs.rmSync(path.join(tmp, 'talk'), { recursive: true });
    const [p] = listProjects(path.join(home, 'MeetingWithAI'));
    assert.deepEqual([p.deckPath, p.sot_state], [up, 'backup'], '開始畫面標「用備份」');
    const c = run('c', [{ sot: 'look' }, { meeting: 'look' }], p.deckPath);
    assert.equal(path.basename(c.dir), path.basename(a.dir), '接回同一份工作副本');
    assert.deepEqual(c.notes, ['第一次的筆記']);
    assert.match(c.message, /原檔找不到.*改用工作目錄裡的備份/);
    assert.equal(c.sot.banner.shown, true);
    assert.match(c.sot.banner.text, /SOT：用備份/);
    assert.deepEqual(c.sot.images, [{ src: 'img/pic.png', ok: true }]);
    assert.deepEqual(relocs(c.dir), ['moved', 'backup']);

    // 4. 原檔放回記下的位置：改回綁原檔，標記消失
    fs.copyFileSync(path.join(wsDir(), 'sot', 's18-sot-smoke.html'), up);
    const d = run('d', [{ sot: 'look' }, { meeting: 'look' }], up);
    assert.equal(d.dir, c.dir);
    assert.match(d.message, /原檔找回來了/);
    assert.equal(d.sot.banner.shown, false);
    assert.deepEqual(relocs(d.dir), ['moved', 'backup', 'moved']);
    assert.equal(listProjects(path.join(home, 'MeetingWithAI'))[0].sot_state, 'original');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('執行中原檔不見：刪掉 → 改綁備份、標記常駐、圖片照常、之後還能記筆記；搬到上一層 → 綁到新位置', { timeout: 400000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-sotlive-')));
  try {
    const home = path.join(tmp, 'home');
    const makeDeck = (dir) => {
      const deck = path.join(tmp, dir, 'talk', 's18-live-smoke.html');
      fs.mkdirSync(path.join(path.dirname(deck), 'img'), { recursive: true });
      fs.writeFileSync(deck, fs.readFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), 'utf8').replace('</body>', `<img id="pic" src="img/pic.png" alt="">\n<!-- ${dir} -->\n</body>`));
      fs.writeFileSync(path.join(path.dirname(deck), 'img', 'pic.png'), PNG);
      return deck;
    };
    const run = (name, steps, deck) => {
      const out = path.join(tmp, `${name}.json`);
      const sf = path.join(tmp, `${name}.steps.json`);
      fs.writeFileSync(sf, JSON.stringify(steps));
      const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', deck,
        '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sf, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 120000 });
      assert.ok(fs.existsSync(out), r.stderr + r.stdout);
      const res = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.equal(res.ok, true, res.error);
      return res.steps;
    };
    const relocs = (dir) => fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((f) => f.type === 'deck.source.relocated').map((f) => f.data.reason);

    // 刪掉：改綁備份
    const a = run('a', [{ sot: 'look' }, { source_lost: 'remove' }, { sot: 'look' }, { note: '刪了之後的筆記' }, { meeting: 'look' }], makeDeck('a'));
    assert.match(a.find((x) => x.step === 'source_lost').message, /原檔不見了.*改用工作目錄裡的備份/);
    const [, after] = a.filter((x) => x.step === 'sot');
    assert.equal(after.banner.shown, true);
    assert.deepEqual(after.images, [{ src: 'img/pic.png', ok: true }]);
    const ma = a.find((x) => x.step === 'meeting');
    assert.deepEqual(ma.notes, ['刪了之後的筆記'], '改綁之後照常記筆記');
    assert.deepEqual(relocs(ma.dir), ['backup']);

    // 搬到上一層：綁到新位置，不標用備份
    const deckB = makeDeck('b');
    const b = run('b', [{ sot: 'look' }, { source_lost: 'move_up' }, { sot: 'look' }, { meeting: 'look' }], deckB);
    assert.match(b.find((x) => x.step === 'source_lost').message, /原檔搬到 .*已經綁回去/);
    assert.equal(b.filter((x) => x.step === 'sot')[1].banner.shown, false);
    assert.deepEqual(relocs(b.find((x) => x.step === 'meeting').dir), ['moved']);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('重新指定 SOT（S4）：情況 1、2 不問；情況 3 問一題（以備份為主→記候選、以新檔為主→綁新檔）；情況 4 建議另開專案；把備份另存成原檔', { timeout: 400000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-repoint-')));
  try {
    const home = path.join(tmp, 'home');
    const base = fs.readFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), 'utf8').replace('</body>', '<img id="pic" src="img/pic.png" alt="">\n</body>');
    const put = (rel, html) => { const p = path.join(tmp, rel); fs.mkdirSync(path.join(path.dirname(p), 'img'), { recursive: true }); fs.writeFileSync(p, html); fs.writeFileSync(path.join(path.dirname(p), 'img', 'pic.png'), PNG); return p; };
    const deck = put('talk/s18-repoint.html', base);
    const same = put('same/s18-repoint.html', base);
    const v2 = put('v2/s18-repoint.html', base.replace('目標一：推出兩個新功能', '目標一：推出三個新功能'));
    const v3 = put('v3/s18-repoint.html', base.replace('問題與討論', '問題、討論與下一次會議'));
    const alien = put('alien/s18-repoint.html', fs.readFileSync(path.join(ROOT, 'fixtures/decks/stage-hash-12p.html'), 'utf8'));
    const saved = path.join(tmp, 'saved', 's18-saved.html');
    const steps = [
      { repoint: same },
      { repoint: v2 },
      { key: 'Right', times: 2 },
      { mark: { slide: 3, text: '上半季完成五項，下半季還有三項。' } },
      { style: 'red' },
      { repoint: v3 },
      { repoint_choose: 'backup' },
      { repoint: v3 },
      { repoint_choose: 'new' },
      { repoint: alien },
      { repoint_choose: 'both' },
      { save_backup_as: saved },
      { sot: 'look' },
      { meeting: 'look' },
    ];
    const out = path.join(tmp, 'a.json');
    const sf = path.join(tmp, 'a.steps.json');
    fs.writeFileSync(sf, JSON.stringify(steps));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', deck,
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sf, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 150000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const rp = res.steps.filter((x) => x.step === 'repoint');
    const ch = res.steps.filter((x) => x.step === 'repoint_choose');

    // 情況 1：跟備份相同 → 直接綁、不問
    assert.equal(rp[0].case, 1);
    assert.equal(rp[0].card.shown, false);
    assert.match(rp[0].message, /只是搬家/);
    assert.equal(rp[0].binding.original, same);
    // 情況 2：內容不同、沒有修改 → 綁新檔，接既有的預演與對版
    assert.equal(rp[1].case, 2);
    assert.equal(rp[1].card.shown, false);
    assert.match(rp[1].message, /先看預演報告/);
    // 情況 3：有修改 → 側欄問一題，三個選項
    assert.equal(rp[2].case, 3);
    assert.deepEqual(rp[2].card.options, ['new', 'backup', 'both']);
    assert.match(rp[2].card.text, /1 筆修改/);
    assert.match(ch[0].message, /記在候選/);
    assert.equal(ch[0].binding.original, v2, '以備份為主：不改綁');
    assert.equal(ch[0].card_shown, false);
    assert.match(ch[1].message, /已經綁到 .*套不上的修改列在待安置/);
    assert.equal(ch[1].binding.original, v3);
    // 情況 4：另一份簡報 → 建議另開專案；選了就以新檔重新啟動（冒煙測試只記下參數）
    assert.equal(rp[4].case, 4);
    assert.deepEqual(rp[4].card.options, ['both', 'new']);
    assert.equal(ch[2].home_args[ch[2].home_args.indexOf('--deck') + 1], alien);
    assert.equal(ch[2].binding.original, v3, '另開專案：這一份不動');
    // 把備份另存成原檔：主檔＋附屬檔放到選的位置，綁到那份
    const sv = res.steps.find((x) => x.step === 'save_backup_as');
    assert.equal(sv.binding.original, saved);
    assert.equal(fs.readFileSync(saved, 'utf8'), fs.readFileSync(v3, 'utf8'));
    assert.ok(fs.existsSync(path.join(tmp, 'saved', 'img', 'pic.png')), '附屬檔一起放好');
    assert.deepEqual(res.steps.find((x) => x.step === 'sot').images, [{ src: 'img/pic.png', ok: true }]);
    // 引擎：每次改綁一筆 relocated（repointed）；候選記在 workspace.json
    const mt = res.steps.find((x) => x.step === 'meeting');
    const relocs = fs.readFileSync(path.join(mt.dir, 'events.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((f) => f.type === 'deck.source.relocated').map((f) => [f.data.reason, path.relative(tmp, path.resolve(mt.dir, f.data.location))]);
    assert.deepEqual(relocs, [['repointed', 'same/s18-repoint.html'], ['repointed', 'v2/s18-repoint.html'], ['repointed', 'v3/s18-repoint.html'], ['repointed', 'saved/s18-saved.html']]);
    const [p] = listProjects(path.join(home, 'MeetingWithAI'));
    const ws = JSON.parse(fs.readFileSync(path.join(home, 'MeetingWithAI', 'workspaces', p.id, 'workspace.json'), 'utf8'));
    assert.deepEqual(ws.candidates.map((x) => x.path), [v3]);
    assert.equal(p.deckPath, saved);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('PDF：重新指定（情況 1 搬家、情況 2 新版重新轉換）→ 執行中原檔被刪改用備份', { timeout: 400000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-sotpdf-')));
  try {
    const home = path.join(tmp, 'home');
    const put = (rel, fixture) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'fixtures/decks', fixture), p); return p; };
    const pdf = put('talk/s18-review.pdf', 'review-3p.pdf');
    const same = put('same/s18-review.pdf', 'review-3p.pdf');
    const v2 = put('v2/s18-review.pdf', 'review-3p-v2.pdf');
    const steps = [
      { note: '改綁前的筆記' },
      { repoint: same },
      { repoint: v2 },
      { wait: 2000 },
      { meeting: 'look' },
      { source_lost: 'remove' },
      { sot: 'look' },
      { note: '改綁後的筆記' },
      { meeting: 'look' },
    ];
    const out = path.join(tmp, 'a.json');
    const sf = path.join(tmp, 'a.steps.json');
    fs.writeFileSync(sf, JSON.stringify(steps));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', pdf,
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sf, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 180000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const rp = res.steps.filter((x) => x.step === 'repoint');
    const [m1, m2] = res.steps.filter((x) => x.step === 'meeting');
    // 情況 1：同一份 PDF 換位置 → 直接綁、不問
    assert.equal(rp[0].case, 1);
    assert.equal(rp[0].binding.original, same);
    // 情況 2：新版 PDF → 綁新檔、重新轉換；轉出的簡報變了，常駐提醒接手（對版之前畫面還是舊版）
    assert.equal(rp[1].case, 2);
    assert.equal(rp[1].card.shown, false, 'PDF 不能修改：不會有情況 3 的問題');
    assert.equal(rp[1].binding.original, v2);
    assert.equal(m1.source_changed, true, '重新轉換後偵測到來源改變');
    // 執行中刪掉目前綁的 PDF → 改用備份（備份是 v2），標記常駐，照常記筆記
    assert.match(res.steps.find((x) => x.step === 'source_lost').message, /原檔不見了.*改用工作目錄裡的備份/);
    assert.equal(fs.existsSync(v2), false);
    assert.equal(res.steps.find((x) => x.step === 'sot').banner.shown, true);
    assert.deepEqual(m2.notes, ['改綁前的筆記', '改綁後的筆記']);
    assert.equal(m2.dir, m1.dir);
    const [p] = listProjects(path.join(home, 'MeetingWithAI'));
    assert.deepEqual([p.deckPath, p.sot_state, p.kind], [v2, 'backup', 'pdf']);
    const ws = JSON.parse(fs.readFileSync(path.join(home, 'MeetingWithAI', 'workspaces', p.id, 'workspace.json'), 'utf8'));
    assert.equal(ws.binding.original, v2);
    assert.equal(fs.readFileSync(path.join(home, 'MeetingWithAI', 'workspaces', p.id, 'sot', 's18-review.pdf')).equals(fs.readFileSync(path.join(ROOT, 'fixtures/decks/review-3p-v2.pdf'))), true, '備份跟著改綁更新成 v2');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
