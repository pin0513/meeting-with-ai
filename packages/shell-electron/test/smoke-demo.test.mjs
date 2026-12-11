// 示範解說（第 1 層）：用專門的 2 頁測試簡報（fixtures/decks/demo-explain-2p.*）講一輪再往回翻，一次啟動涵蓋：
//   同頁換段、往後換頁、講完最後一段停下、往回換頁（回到上一頁的最後一段）、框出一般文字、框出表格格子、
//   重點不在投影片上時不框、投影片／引擎／側欄三處頁碼一致。
// 語音兩條路各啟動一次：fake（念的就是逐字稿、依序不重念）；fail（第一段念失敗 → 改靜音照字數計時，不會一路快轉）。
// 預期值從簡報與逐字稿推出來（parseTranscript 是解析，不是被測的換段邏輯），改測試資料不用改這個檔。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseTranscript } from '../../core/src/transcript.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const FX = path.join(ROOT, 'fixtures/decks/demo-explain-2p');
const HTML = fs.readFileSync(`${FX}.html`, 'utf8');
const PAGES = parseTranscript(fs.readFileSync(`${FX}.transcript.md`, 'utf8'));
// 每頁看得到的字（去掉標籤）；第 n 個 <section class="slide"> 是第 n 頁
const SLIDE_TEXT = HTML.split('<section class="slide">').slice(1).map((s) => s.split('</section>')[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ''));
const TD = [...HTML.matchAll(/<td>([^<]+)<\/td>/g)].map((m) => m[1]);
// 段落跟投影片有沒有 4 個字以上相同（框選的門檻是 4 個字）：有 → 至少框一個；沒有 → 不框
const shares4 = (text, slide) => [...text].some((_, i) => i + 4 <= text.length && slide.includes(text.slice(i, i + 4)));
const EXPECT = PAGES.flatMap((pg) => pg.paragraphs.map((p, i) => ({ page: pg.index, para: i, paras: pg.paragraphs.length, text: p.text, hit: shares4(p.text, SLIDE_TEXT[pg.index - 1]) })));
const LAST = EXPECT.at(-1);

function run(voice, extraEnv = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-demo-')));
  const deck = path.join(tmp, 'deck', 'demo-explain-2p.html');
  fs.mkdirSync(path.dirname(deck), { recursive: true });
  for (const ext of ['.html', '.transcript.md']) fs.copyFileSync(FX + ext, path.join(tmp, 'deck', `demo-explain-2p${ext}`));
  const out = path.join(tmp, 'smoke.json');
  // 講一輪 → 停在最後一段 → 往回按兩次：同頁上一段、再回到上一頁的最後一段
  fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([{ demo_run: true }, { demo_key: 'Left' }, { demo_key: 'Left' }]));
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
    '--home', path.join(tmp, 'home'), '--hidden', '--voice', voice, deck], { env, encoding: 'utf8', timeout: 60000 });
  try {
    assert.equal(r.error?.code, undefined, `${r.stdout}\n${r.stderr}`);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    return { d: res.steps.find((s) => s.step === 'demo_run'), keys: res.steps.filter((s) => s.step === 'demo_key') };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function checkRound({ d, keys }) {
  const all = JSON.stringify(d, null, 1);
  // 同一段畫兩次（例如語音失敗改靜音重畫）算一次
  const shown = d.trace.filter((x, i) => !x.paused && !(i > 0 && x.page === d.trace[i - 1].page && x.para === d.trace[i - 1].para));
  assert.deepEqual(shown.map((x) => [x.page, x.para, x.paras]), EXPECT.map((e) => [e.page, e.para, e.paras]), `一輪的順序\n${all}`);
  assert.deepEqual(shown.map((x) => x.text), EXPECT.map((e) => e.text), '每一段的字幕就是逐字稿那一段（粗體去掉）');
  shown.forEach((x, i) => assert.equal(x.keys > 0, EXPECT[i].hit, `第 ${x.page} 頁第 ${x.para + 1} 段：${EXPECT[i].hit ? '要框出元素' : '重點不在投影片上，不該框'}（框了 ${x.keys} 個）`));
  assert.equal(d.trace.filter((x, i) => i > 0 && x.page !== d.trace[i - 1].page).length, PAGES.length - 1, '往後只換頁 1 次，沒有跳頁或回頭');
  assert.deepEqual([d.trace.at(-1).page, d.trace.at(-1).para, d.trace.at(-1).paused], [LAST.page, LAST.para, true], '講完停在最後一段，不會繞回第 1 頁');
  assert.equal(d.engine_current, LAST.page);
  assert.equal(d.pages_agree_error, null, '講完之後投影片、引擎、側欄的頁碼一致');
  assert.match(d.subtitle, /暫停中/);
  // 往回：同頁上一段 → 上一頁的最後一段（不是第一段），翻頁後三處頁碼一致、側欄標的段落跟著走
  const [k1, k2] = keys;
  assert.deepEqual(k1.demo, { page: LAST.page, para: LAST.para - 1, paused: true }, JSON.stringify(k1.demo));
  const back = EXPECT.findLast((e) => e.page === LAST.page - 1);
  assert.deepEqual(k2.demo, { page: back.page, para: back.para, paused: true }, JSON.stringify(k2.demo));
  assert.equal(k2.engine_current, back.page);
  assert.equal(k2.unsettled ?? null, null);
  assert.match(k2.subtitle, new RegExp(back.text.slice(0, 6)));
  assert.match(String(k2.panel_cur_para), new RegExp(back.text.slice(0, 6)), '側欄逐字稿標的是這一段');
  assert.ok(k2.spot_texts.some((t) => TD.includes(t)), `表格格子也框得到：${JSON.stringify(k2.spot_texts)}`);
  return shown;
}

test('示範解說（語音）：2 頁講一輪再往回翻：換段、換頁、停下、回上一頁最後一段；框選命中與不框；念的就是逐字稿', { timeout: 70000 }, () => {
  const r = run('fake');
  checkRound(r);
  assert.deepEqual(r.d.spoken, EXPECT.map((e) => e.text), '依序交給語音念，沒有重念或漏念');
  assert.ok(r.d.ms < 15000, `一輪 ${r.d.ms} 毫秒`);
});

test('示範解說（語音失敗）：第一段念失敗就改靜音、照字數計時往下講，同樣的順序與換頁，不會一路快轉', { timeout: 70000 }, () => {
  const r = run('fail', { MWAI_DEMO_SPEED: '10' });
  checkRound(r);
  assert.deepEqual([r.d.voice.on, r.d.voice.kind], [false, 'fail'], JSON.stringify(r.d.voice));
  assert.match(r.d.voice.error, /語音程式失敗/);
  assert.ok(r.d.trace.filter((x) => !x.paused).slice(1).every((x) => /靜音/.test(x.meta)), '改靜音之後字幕標「靜音」');
  // 靜音計時：每段至少 2.5 秒 ÷ 10 倍速；比這快就是一路快轉
  const gaps = r.d.trace.filter((x) => !x.paused).map((x) => x.ms);
  assert.ok(r.d.ms >= (EXPECT.length - 1) * 250, `一輪 ${r.d.ms} 毫秒，太快：${JSON.stringify(gaps)}`);
});
