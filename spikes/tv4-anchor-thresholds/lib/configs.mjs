// 要比較的設定。順序固定，run.mjs 的輸出依這個順序排。

const SPEC = { text: 0.45, css: 0.2, table: 0.2, struct: 0.15 };  // specs/config-defaults/anchors.yaml 的起始值
const BLEND = [0.6, 0.2, 0.2];                                    // 文字這一項內部：原文、前文、後文（文件沒有規定，這裡自訂）
const cfg = (name, about, over = {}) => ({ name, about, w: SPEC, mode: 'renorm', blend: BLEND, emptyText: 'na', ...over });

export const CONFIGS = [
  cfg('spec-literal', '起始權重；不適用的訊號當成 0 分（照文件字面）', { mode: 'literal' }),
  cfg('spec-renorm', '起始權重；不適用的訊號把權重分給其餘訊號'),
  cfg('spec-agree', '起始權重；不適用的訊號當成滿分', { mode: 'agree' }),
  cfg('renorm-ctx', '起始權重；沒有文字的元素改用前後文', { emptyText: 'ctx' }),
  cfg('text-heavy', '文字 0.60、路徑 0.15、表格 0.15、結構 0.10', { w: { text: 0.6, css: 0.15, table: 0.15, struct: 0.1 } }),
  cfg('path-heavy', '文字 0.30、路徑 0.35、表格 0.20、結構 0.15', { w: { text: 0.3, css: 0.35, table: 0.2, struct: 0.15 } }),
  cfg('no-struct', '文字 0.50、路徑 0.25、表格 0.25、結構 0', { w: { text: 0.5, css: 0.25, table: 0.25, struct: 0 } }),
  cfg('no-css', '文字 0.55、路徑 0、表格 0.25、結構 0.20', { w: { text: 0.55, css: 0, table: 0.25, struct: 0.2 } }),
  cfg('text-only', '只看文字與前後文', { w: { text: 1, css: 0, table: 0, struct: 0 }, emptyText: 'ctx' }),
  cfg('css-only', '只看路徑', { w: { text: 0, css: 1, table: 0, struct: 0 } }),
  cfg('even', '四項各 0.25', { w: { text: 0.25, css: 0.25, table: 0.25, struct: 0.25 } }),
  cfg('exact-blend', '起始權重；文字這一項只看原文，不看前後文', { blend: [1, 0, 0] }),
  cfg('context-blend', '起始權重；文字這一項：原文 0.4、前文 0.3、後文 0.3', { blend: [0.4, 0.3, 0.3], emptyText: 'ctx' }),
];

/** 主要的做法：自動認出依位置編號的頁 id；找不到範圍時在整份文件裡找；穩定屬性（id 與 data-*）唯一命中直接得 1.0；標題相同的頁有好幾個時都當成範圍。 */
export const POLICY = { posIds: 'auto', noScope: 'doc', stable: 'all', tie: 'union', scope: 'hard' };

const at = (name) => CONFIGS.findIndex((c) => c.name === name);
const DOCS = { ...POLICY, posIds: 'trust', tie: 'index' };
/** 其他做法：各用一組設定比較。前三個是「照文件現在寫的做」。 */
export const VARIANTS = [
  { name: 'docs-literal', about: '照文件：不適用的訊號當成 0 分', config: at('spec-literal'), policy: DOCS },
  { name: 'docs-renorm', about: '照文件：不適用的訊號把權重分給其餘訊號', config: at('spec-renorm'), policy: DOCS },
  { name: 'docs-agree', about: '照文件：不適用的訊號當成滿分', config: at('spec-agree'), policy: DOCS },
  { name: 'tie-index', about: '標題相同的頁用頁碼挑一頁', config: at('spec-renorm'), policy: { ...POLICY, tie: 'index' } },
  { name: 'trust-slide-id', about: '頁的 id 一律當成穩定', config: at('spec-renorm'), policy: { ...POLICY, posIds: 'trust' } },
  { name: 'strict-scope', about: '找不到範圍就直接當成找不到', config: at('spec-renorm'), policy: { ...POLICY, noScope: 'strict' } },
  { name: 'stable-id-only', about: '只有 id 唯一命中才直接得 1.0', config: at('spec-renorm'), policy: { ...POLICY, stable: 'id' } },
  { name: 'stable-off', about: '不用穩定屬性的捷徑', config: at('spec-renorm'), policy: { ...POLICY, stable: 'off' } },
  { name: 'no-scope', about: '完全不看是哪一頁，整份文件裡找', config: at('spec-renorm'), policy: { ...POLICY, scope: 'none' } },
];

/** 不先選定一頁：整份文件的同標籤元素都是候選，「所在的頁像不像」當成評分的一項。 */
export const SOFT_POLICY = { ...POLICY, scope: 'none' };
const soft = (name, page, over = {}) => { const k = 1 - page; return cfg(name, `頁 ${page.toFixed(2)}，其餘四項照起始比例縮小`, { w: { text: SPEC.text * k, css: SPEC.css * k, table: SPEC.table * k, struct: SPEC.struct * k, page }, ...over }); };
export const SOFT = [
  soft('soft-15', 0.15),
  soft('soft-25', 0.25),
  soft('soft-35', 0.35),
  soft('soft-15-ctx', 0.15, { blend: [0.4, 0.3, 0.3], emptyText: 'ctx' }),
  soft('soft-25-ctx', 0.25, { blend: [0.4, 0.3, 0.3], emptyText: 'ctx' }),
  soft('soft-35-ctx', 0.35, { blend: [0.4, 0.3, 0.3], emptyText: 'ctx' }),
];

export const CATS = ['heading', 'cell', 'item', 'leaf', 'block', 'notext', 'svg'];
export const CAT_NAMES = { heading: '標題', cell: '表格的格子', item: '清單項目', leaf: '只有文字的元素', block: '有文字也有子元素的區塊', notext: '沒有文字的元素', svg: 'SVG 內部的元素' };
