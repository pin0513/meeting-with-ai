// 不需要 Electron 的邊界測試：
//   1. 手寫的「不整齊」HTML（CRLF、大寫標籤、沒有引號的屬性、省略結束標籤、實體字元）上，各種操作的寫回是否仍然成立。
//   2. 反向測試：把元素插到 HTML 不允許的位置時，重新解析的核對必須抓得到。
//
//   node edge-test.mjs

import { parseStatic } from './lib/analysis.mjs';
import { planOps, editsFor, applyEdits, expectedTree, verifyAgainst, textExact, attrExact } from './lib/ops.mjs';

const fakeLive = (nodes) => nodes.map((n) => ({ sid: n.sid, tag: n.tag, a: n.attrs, t: n.t, tl: n.tl, path: n.path, sh: n.shadowDepth }));
let failed = 0;
const report = (label, ok, extra = '') => { if (!ok) failed += 1; console.log(`${ok ? '[通過]' : '[失敗]'} ${label}${extra ? `  ${extra}` : ''}`); };

// ───────────────────────── 1. 不整齊的 HTML ─────────────────────────

const messy = [
  '<!DOCTYPE html>',
  '<HTML lang=en>',
  '<head><title>t</title></head>',
  '<BODY class=a>',
  '<UL id=nav>',
  '  <LI>one &amp; <b>two</b>',
  '  <li class="x  y">three',
  "  <li title='q \"z\"'>four &lt;4&gt;",
  '</UL>',
  '<ul>',
  '<li>a</li><li>b</li><li>c &copy;</li>',
  '</ul>',
  '<ol><li>p<li>q<li>r</ol>',
  '<table><tr><td>c1<td class="n k">c2<tr><td data-k=v>c3<td>c4</table>',
  '<p class="lead  big">para one<p>para two <em>em</em>',
  '<div data-x="1" title="&quot;hi&quot;">div text</div>',
  '<h2>Head <span>s</span></h2>',
  '<h3 aria-label=lbl>h3 text</h3>',
  '<x-host><template shadowrootmode="open"><p>shadow text</p></template></x-host>',
  '</BODY></HTML>',
].join('\r\n');

for (const [name, src] of [['CRLF 換行', messy], ['LF 換行', messy.replace(/\r\n/g, '\n')], ['開頭有 BOM', `﻿${messy}`]]) {
  const { nodes } = parseStatic(src);
  const ops = planOps(src, nodes, fakeLive(nodes));
  const kinds = ops.map((o) => o.kind);
  console.log(`\n== 不整齊的 HTML（${name}）：挑到 ${ops.length} 個操作：${kinds.join('、')} ==`);
  for (const op of ops) {
    let ok = false;
    let why = '';
    try {
      const patched = applyEdits(src, editsFor(src, nodes, op));
      const v = verifyAgainst(expectedTree(nodes, [op]), patched);
      ok = v.ok;
      why = v.ok ? '' : v.reason;
      if (ok && op.kind.startsWith('text')) { ok = textExact(v.after, v.keys, op); why = ok ? '' : '文字沒有逐字相同'; }
      if (ok && op.kind.startsWith('attr')) { ok = attrExact(v.after, v.keys, op); why = ok ? '' : '屬性值沒有逐字相同'; }
    } catch (e) {
      why = `例外：${e.message}`;
    }
    report(`${op.kind}（${op.tag}）`, ok, why);
  }
  const patched = applyEdits(src, ops.flatMap((op) => editsFor(src, nodes, op)));
  const v = verifyAgainst(expectedTree(nodes, ops), patched);
  report('全部操作一起修補', v.ok, v.ok ? '' : v.reason);
}

// ───────────────────────── 2. 反向測試 ─────────────────────────

console.log('\n== 反向測試：插到 HTML 不允許的位置，核對必須判定不相符 ==');
const cases = [
  { name: '在 <p> 裡面放 <div>（瀏覽器會先把 <p> 關掉）', src: '<html><body><p>abc</p><p>def</p></body></html>', find: (n) => n.tag === 'p', op: { kind: 'insert-inline', html: '<div class="mwai-new-2">x</div>', cls: 'mwai-new-2', text: 'x', newTag: 'div' } },
  { name: '在 <tr> 後面直接放 <span>（瀏覽器會把它移到表格外面）', src: '<html><body><table><tbody><tr><td>a</td></tr></tbody></table></body></html>', find: (n) => n.tag === 'tr', op: { kind: 'insert-sibling', html: '<span class="mwai-new-1">x</span>', cls: 'mwai-new-1', text: 'x', children: [], tagOverride: 'span' } },
  { name: '在 <a> 裡面再放 <a>（瀏覽器會把外層拆開）', src: '<html><body><p><a href="#x">link</a> tail</p></body></html>', find: (n) => n.tag === 'a', op: { kind: 'insert-inline', html: '<a class="mwai-new-2" href="#y">x</a>', cls: 'mwai-new-2', text: 'x', newTag: 'a' } },
];
for (const c of cases) {
  const { nodes } = parseStatic(c.src);
  const target = nodes.find(c.find);
  const op = { id: c.op.kind, sid: target.sid, tag: c.op.tagOverride || target.tag, parentSid: target.parentSid, ...c.op };
  const patched = applyEdits(c.src, editsFor(c.src, nodes, op));
  const v = verifyAgainst(expectedTree(nodes, [op]), patched);
  report(c.name, v.ok === false, v.ok ? '核對沒有抓到' : `核對抓到：${v.reason}`);
}

console.log(`\n結果：${failed === 0 ? '全部通過' : `${failed} 項失敗`}`);
process.exit(failed ? 1 : 0);
