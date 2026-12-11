// M2 的純計算：declarative shadow DOM、長文件分節、定位點（節、shadow、表格座標）、重新綁定、版面、時間軸、筆記內文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  parseHtml, querySelectorAll, detectProfile, slidesOf, buildAnchor, resolveAnchor, rebindAnchor, applyOps,
  textContent, composedText, layoutPanels, intersects, inside, timelineModel, noteBodyOf, renderNoteFile,
} from '../src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const profiles = fs.readdirSync(path.join(ROOT, 'specs/config-defaults/deck-profiles'))
  .map((f) => YAML.parse(read(`specs/config-defaults/deck-profiles/${f}`)));
const ANCHORS = YAML.parse(read('specs/config-defaults/anchors.yaml'));
const CTX = ANCHORS.text_context;
const LONG = read('fixtures/decks/long-scroll-shadow.html');
const REGEN = read('fixtures/decks/long-scroll-shadow.regen.html');
const profileOf = (doc) => detectProfile(doc, profiles);

test('declarative shadow root：不算 light DOM 的子元素與文字，composedText 看得到', () => {
  const doc = parseHtml('<div id="h"><template shadowrootmode="open"><b>內</b></template>外</div>');
  const host = querySelectorAll(doc, '#h')[0];
  assert.equal(textContent(host), '外');
  assert.equal(composedText(host), '內');
  assert.equal(querySelectorAll(doc, 'b').length, 0, 'selector 不穿進 shadow root（與瀏覽器相同）');
  assert.equal(host.shadowRoot.shadow, 'open');
});

test('長文件：辨識成 long-scroll，依 h1、h2 分成 6 節，節的標題路徑依層級', () => {
  const doc = parseHtml(LONG);
  const p = profileOf(doc);
  assert.equal(p.id, 'long-scroll');
  const secs = slidesOf(doc, p);
  assert.equal(secs.length, 6);
  assert.deepEqual(secs[2].section_path, ['服務月報', '二、回應時間']);
  assert.deepEqual(secs[0].section_path, ['服務月報']);
});

test('定位點：一般段落、shadow DOM、表格儲存格（含列標題與欄標題）', () => {
  const doc = parseHtml(LONG);
  const p = profileOf(doc);
  const slides = slidesOf(doc, p);
  const mk = (text) => buildAnchor({ deckRev: 1, slides, text, stableAttrs: p.stable_attrs, context: CTX });
  const para = mk('回應時間中位數較上月增加');
  assert.equal(para.scope.kind, 'section');
  assert.equal(para.host_chain.length, 0);
  const shadow = mk('p95 480 ms');
  assert.equal(shadow.host_chain.length, 1);
  assert.equal(shadow.target.tag, 'span');
  const cell = mk('1,204');
  assert.deepEqual(cell.target.role, { kind: 'table_cell', row_header: '工單', col_header: '本月' });
  for (const a of [para, shadow, cell]) assert.ok(resolveAnchor(doc, p, { ...a, id: 'a_0001' }), `精確解析 ${a.target.text.exact}`);
});

test('set_style 寫回 shadow DOM 內的元素，其他位元組不動', () => {
  const doc = parseHtml(LONG);
  const p = profileOf(doc);
  const a = { ...buildAnchor({ deckRev: 1, slides: slidesOf(doc, p), text: 'p95 480 ms', stableAttrs: p.stable_attrs, context: CTX }), id: 'a_0001' };
  const out = applyOps(LONG, [{ op: 'set_style', target: { anchor: 'a_0001' }, prop: 'font-weight', before: null, after: '700' }], { anchors: { a_0001: a }, profile: p });
  assert.equal(out.replace(' style="font-weight: 700"', ''), LONG);
  assert.match(out, /<span class="v" style="font-weight: 700">p95 480 ms<\/span>/);
});

test('重新綁定：id 與 class 順序改變時三個標記都綁回，分數過門檻', () => {
  const doc = parseHtml(LONG);
  const p = profileOf(doc);
  const slides = slidesOf(doc, p);
  const regen = parseHtml(REGEN);
  for (const text of ['回應時間中位數較上月增加', 'p95 480 ms', '1,204']) {
    const a = { ...buildAnchor({ deckRev: 1, slides, text, stableAttrs: p.stable_attrs, context: CTX }), id: 'a_0001' };
    const r = rebindAnchor({ doc: regen, profile: p, anchor: a, deckRev: 2, cfg: ANCHORS });
    assert.equal(r.status, 'rebound', text);
    assert.ok(r.score >= ANCHORS.thresholds.auto_bind_min_score && r.margin >= ANCHORS.thresholds.auto_bind_min_margin);
    assert.equal(r.anchor.deck_rev, 2);
    assert.ok(resolveAnchor(regen, p, r.anchor), `新定位點在新版精確解析 ${text}`);
  }
});

test('重新綁定會擋：文字被刪掉時不是 rebound；兩個一模一樣的候選時是 ambiguous', () => {
  const doc = parseHtml(LONG);
  const p = profileOf(doc);
  const a = { ...buildAnchor({ deckRev: 1, slides: slidesOf(doc, p), text: '回應時間中位數較上月增加', stableAttrs: p.stable_attrs, context: CTX }), id: 'a_0001' };
  const removed = parseHtml(LONG.replace('<p id="p-a4" class="body note">回應時間中位數較上月增加 8%，主因是週一尖峰。</p>', ''));
  assert.notEqual(rebindAnchor({ doc: removed, profile: p, anchor: a, deckRev: 2, cfg: ANCHORS }).status, 'rebound');
  // 同一段落複製一份（複本的 id 是 p-a4b）：兩個候選文字相同。
  // M3B 起依 docs/05「穩定屬性唯一命中直接得 1.0」綁回原本 id 的那一段，不論複本在前或在後；絕不綁到複本。
  // （M2 原本斷言這裡是 ambiguous：當時 id 規則沒有實作、各項訊號只有 0 或 1。）
  const para = '<p id="p-a4" class="body note">回應時間中位數較上月增加 8%，主因是週一尖峰。</p>';
  for (const html of [`${para}\n${para.replace('p-a4', 'p-a4b')}`, `${para.replace('p-a4', 'p-a4b')}\n${para}`]) {
    const r = rebindAnchor({ doc: parseHtml(LONG.replace(para, html)), profile: p, anchor: a, deckRev: 2, cfg: ANCHORS });
    assert.equal(r.status, 'rebound');
    assert.equal(r.anchor.target.stable.id, 'p-a4');
  }
});

test('版面：小助手、抽屜、時間軸都推開投影片，不與投影片區域相交；蓋在上面的版面會被判出相交', () => {
  const vp = { w: 1280, h: 720 };
  for (const assistant of [{ collapsed: true }, { collapsed: false }]) {
    for (const drawerOpen of [false, true]) {
      for (const timelineOpen of [false, true]) {
        const l = layoutPanels({ viewport: vp, assistant, drawerOpen, timelineOpen });
        for (const k of ['assistant', 'drawer', 'timeline']) assert.equal(intersects(l[k], l.deck), false, `${k} 與投影片相交`);
        for (const k of ['deck', 'assistant', 'drawer', 'timeline']) if (l[k].w > 0 && l[k].h > 0) assert.ok(inside(l[k], { x: 0, y: 0, ...vp }), `${k} 超出視窗`);
      }
    }
  }
  // 反例：浮動在投影片右下角的小助手一定會被判出相交
  const l = layoutPanels({ viewport: vp });
  assert.equal(intersects({ x: l.deck.w - 200, y: l.deck.h - 120, w: 180, h: 100 }, l.deck), true);
});

test('時間軸：泳道依「頁、人、AI、存檔點」排序', () => {
  const f = (seq, type, actor) => ({ seq, type, mono: seq, actor });
  const paul = { kind: 'human', id: 'paul' };
  const tl = timelineModel([f(1, 'deck.navigated', paul), f(2, 'note.created', { ...paul, on_behalf_of: 'azhe' }), f(3, 'engine.started', { kind: 'engine', id: 'engine' })]);
  assert.deepEqual(tl.lanes, ['slides', 'human:paul', 'checkpoints']);
  assert.equal(tl.events.length, 2);
});

test('筆記檔內文：外部編輯器加的行保留，frontmatter 去掉', () => {
  const n = { id: 'n_0001', kind: 'note', anchor: null, slide: null, author: { kind: 'human', id: 'paul', display: 'Paul' }, version: 1, status: 'open', body: '第一行', created_seq: 1, updated_seq: 1 };
  const text = `${renderNoteFile(n)}\n補充一行。\n`;
  assert.equal(noteBodyOf(text), '第一行\n\n補充一行。');
  assert.equal(noteBodyOf('沒有 frontmatter'), null);
});
