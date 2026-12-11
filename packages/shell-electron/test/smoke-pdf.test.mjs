// PDF 來源（docs/15）：轉成每頁圖片＋文字層的 HTML 簡報；對照檔 sot-map.json 逐頁記 hash；
// 文字層看得到（搜尋、每頁標題）；改樣式與請 AI 修改停用；PDF 改了（插一頁、改一頁）重開時逐頁比對、說出改了哪幾頁，常駐提醒接手。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProjects } from '../src/start-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('PDF：轉成 HTML 簡報與對照檔、文字層可搜尋、唯讀選單、PDF 改了逐頁比對', { timeout: 300000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-pdf-')));
  try {
    const pdf = path.join(tmp, 'deck', 'review.pdf');
    fs.mkdirSync(path.dirname(pdf));
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/review-3p.pdf'), pdf);
    const before = fs.readdirSync(path.dirname(pdf));
    const home = path.join(tmp, 'home');
    const run = (name, steps) => {
      const out = path.join(tmp, `${name}.json`);
      const sf = path.join(tmp, `${name}.steps.json`);
      fs.writeFileSync(sf, JSON.stringify(steps));
      const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', pdf, '--bot', 'demo',
        '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', sf, '--home', home, '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 150000 });
      assert.ok(fs.existsSync(out), r.stderr + r.stdout);
      const res = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.equal(res.ok, true, res.error);
      return res.steps;
    };
    const s1 = run('a', [{ meeting: 'look' }, { search: '逾期' }, { mark: { slide: 1, text: '三個專案準時上線' } }, { pick_menu: 'look' }]);
    const m1 = s1.find((x) => x.step === 'meeting');
    const all = JSON.stringify(s1, null, 1).slice(0, 3000);
    assert.deepEqual(m1.slides, ['第三季回顧：交付準時率回到 92%', '逾期工單的三個原因', '下一季要決定的兩件事'], all);
    assert.ok(m1.lines.every((n) => n >= 3), `每頁都有文字層：${m1.lines}`);
    const se = s1.find((x) => x.step === 'search');
    assert.deepEqual(se.results.map((r) => r.page), [1, 2], `搜尋比對文字層：${JSON.stringify(se)}`);
    const pm = s1.find((x) => x.step === 'pick_menu');
    assert.deepEqual(pm.menu_disabled?.slice().sort(), ['edit', 'style'], `PDF 來源：請 AI 修改與改樣式停用：${JSON.stringify(pm)}`);
    // 對照檔與轉出的檔都在 app 的目錄，簡報目錄沒有多任何檔
    assert.deepEqual(fs.readdirSync(path.dirname(pdf)), before);
    // 一份簡報一個資料夾（docs/18 P1）：轉檔在工作目錄的 imports/ 裡
    const [wsDir] = fs.readdirSync(path.join(home, 'MeetingWithAI', 'workspaces')).map((d) => path.join(home, 'MeetingWithAI', 'workspaces', d));
    assert.equal(fs.existsSync(path.join(home, 'MeetingWithAI', 'imports')), false, '不再放在 app 層的 imports/');
    const [dir] = fs.readdirSync(path.join(wsDir, 'imports')).map((d) => path.join(wsDir, 'imports', d));
    const map1 = JSON.parse(fs.readFileSync(path.join(dir, 'sot-map.json'), 'utf8'));
    assert.equal(map1.schema, 'mwai.sot-map/1');
    assert.deepEqual([map1.source.kind, map1.source.page_count, map1.pages.length, map1.last_change], ['pdf', 3, 3, null]);
    assert.ok(map1.pages.every((p) => /^[0-9a-f]{64}$/.test(p.text_sha256) && /^[0-9a-f]{64}$/.test(p.image_sha256) && fs.existsSync(path.join(dir, p.img))));
    const [p1] = listProjects(path.join(home, 'MeetingWithAI'));
    assert.deepEqual([p1.deckPath, p1.kind, p1.title], [pdf, 'pdf', 'review'], '開始畫面列的是原本的 PDF');

    // PDF 被改了：第 2 頁前插一頁、原本的第 2 頁多一個原因
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/review-3p-v2.pdf'), pdf);
    fs.utimesSync(pdf, new Date(), new Date(Date.now() + 5000));
    assert.equal(listProjects(path.join(home, 'MeetingWithAI'))[0].drift, 'sot', '還沒開就在開始畫面標出來');
    const s2 = run('b', [{ meeting: 'look' }]);
    const m2 = s2.find((x) => x.step === 'meeting');
    assert.equal(m2.dir, m1.dir, '接回同一份工作副本（筆記在這裡）');
    assert.match(m2.message, /來源 PDF 更新了：改動 1 頁（新版第 3 頁）；新增 1 頁（新版第 2 頁）；1 頁內文沒變、只有畫面不同（新版第 4 頁/, m2.message);
    assert.equal(m2.source_changed, true, '轉出的簡報變了：常駐提醒接手，對版之前畫面還是舊版');
    const map2 = JSON.parse(fs.readFileSync(path.join(dir, 'sot-map.json'), 'utf8'));
    assert.deepEqual(map2.last_change.added.map((x) => x.to), [2]);
    // 插頁後頁碼全變：對齊看內文（不含頁碼），舊第 3 頁對到新第 4 頁、只有畫面不同（頁碼）
    assert.deepEqual(map2.last_change.changed.map((x) => [x.from, x.to, x.kind]), [[2, 3, 'text'], [3, 4, 'image']]);
    assert.deepEqual(map2.last_change.same.map((x) => [x.from, x.to]), [[1, 1]]);
    // docs/18 第 2 階段：PDF 原檔備份在工作目錄的 sot/；原檔刪掉後重開 → 用備份、接回同一份、不重新轉換、側欄常駐標記
    assert.equal(fs.readFileSync(path.join(wsDir, 'sot', 'review.pdf')).equals(fs.readFileSync(pdf)), true, '備份的是目前的 PDF（v2）');
    fs.rmSync(path.dirname(pdf), { recursive: true });
    assert.equal(listProjects(path.join(home, 'MeetingWithAI'))[0].sot_state, 'backup');
    const s3 = run('c', [{ sot: 'look' }, { meeting: 'look' }]);
    const m3 = s3.find((x) => x.step === 'meeting');
    assert.equal(m3.dir, m1.dir);
    assert.match(m3.message, /原檔找不到.*改用工作目錄裡的備份/);
    assert.doesNotMatch(m3.message, /來源 PDF 更新了/, '備份與上次轉換的版本相同：不重新轉換');
    assert.equal(s3.find((x) => x.step === 'sot').banner.shown, true);
    assert.equal(fs.existsSync(path.join(home, 'MeetingWithAI', 'imports')), false, '不在 app 層產生 imports/');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
