#!/usr/bin/env node
// specs/tools/validate.mjs
// 驗證 specs/ 下的 schema、定義檔預設值、會議目錄樣板、工具定義、事件目錄、劇情腳本與需求涵蓋彼此一致。
// 執行：npm run validate:specs（從 repo 根目錄）。
//
// 輸出約定：
//   - 每一類印一行摘要：通過的受檢單位數／總數。
//   - 每一筆失敗印成一行：<檔案路徑>[:<行號>]  [<規則代號> <規則名稱>]  <原因>
//     檔案路徑相對於 repo 根目錄；行號在能定位時才有。
//   - 結束碼：0 全部通過；1 有任何一筆失敗；2 驗證腳本本身無法執行（缺相依套件或內部錯誤）。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const SPECS = resolve(dirname(SELF), '..');
const REPO = resolve(SPECS, '..');
const SCHEMAS = join(SPECS, 'schemas');
const DEFAULTS = join(SPECS, 'config-defaults');
const TEMPLATE = join(SPECS, 'meeting-template');
const SCENARIOS = join(SPECS, 'scenarios');
// 只在記憶體內使用的基底位址，讓 schema 之間的相對 $ref 可以解析；不寫進任何檔案。
const BASE = 'https://mwai.invalid/schemas/';

const RULES = {
  dependencies: '相依套件必須已安裝',
  'internal-error': '驗證腳本本身不得出錯',
  load: '檔案必須存在、可讀取且可解析',
  'schema-compile': 'schema 必須是可編譯的 JSON Schema draft 2020-12',
  'event-catalog': '事件目錄必須通過 schema 且內部一致',
  'event-data-schema': '每個 fact 必須有對應的 data schema',
  'tool-surface': '工具定義必須通過 schema',
  'tool-set': '必須剛好是指定的 19 個工具',
  'tool-rule': '工具必須符合讀寫規則',
  'schema-pointer': '定義檔第一行必須指向對應的 schema',
  'config-schema': '定義檔必須通過對應的 schema',
  'id-filename': 'id 必須與檔名相同',
  'expected-files': '應有的檔案必須存在，且不得有未對應 schema 的檔案',
  'override-merge': '覆寫檔與全域預設值合併後必須通過同一份 schema',
  'event-sample': '事件記錄樣本每行必須通過封包與 data 的 schema',
  'event-seq': 'seq 必須從 1 起連續，時間與階段不得倒退',
  'cross-ref': '定義檔引用的項目必須存在且一致',
  'anchor-weights': '定位點權重總和必須為 1，門檻順序正確',
  'safety-intent': '標了 guard 的 middleware 不得涵蓋安全類 intent',
  'hotkey-unique': '同一組按鍵不得綁到兩個動作',
  'detect-no-reveal': 'detect 不得使用 reveal',
  'scenario-schema': '劇情腳本必須通過 schema',
  'scenario-ref': '劇情腳本引用的 intent、fact、工具、動作、步驟必須存在',
  'scenario-set': '劇情腳本必須是 S01 到 S16 各一份',
  'invariant-coverage': 'I1 到 I16 每一條至少被一份腳本引用',
  'requirement-catalog': '需求目錄必須剛好是 R01 到 R29',
  'manual-checklist': '人工檢查表的 frontmatter 與內文必須一致',
  'requirement-coverage': 'R01 到 R29 每一條至少被腳本引用或列在人工檢查表',
  'portable-path': '不得出現絕對路徑',
  'banned-word': '不得出現禁字',
  'md-marker': 'Markdown 不得使用方括號英文標記',
};

const show = (p) => relative(REPO, p).split(sep).join('/');
const oneLine = (s) => String(s).split(/\r?\n/)[0].trim();
const formatFailure = (f) => `${show(f.file)}${f.line ? ':' + f.line : ''}  [${f.rule} ${RULES[f.rule] ?? ''}]  ${oneLine(f.reason)}`;

// ───────────────────────── 相依套件 ─────────────────────────

let Ajv2020;
let addFormats;
let YAML;
try {
  ({ default: Ajv2020 } = await import('ajv/dist/2020.js'));
  ({ default: addFormats } = await import('ajv-formats'));
  YAML = await import('yaml');
} catch (e) {
  console.log(formatFailure({ file: SELF, rule: 'dependencies', reason: `${oneLine(e.message)}；請先在 repo 根目錄執行 npm install` }));
  process.exit(2);
}

// ───────────────────────── 基本工具 ─────────────────────────

const readText = (p) => readFileSync(p, 'utf8');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const P = (reason, line, rule) => ({ reason, line, rule });

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const categories = [];
function category(name) {
  const c = { name, passed: 0, failed: 0, failures: [] };
  categories.push(c);
  return {
    // 一個受檢單位（檔案、行、腳本、或一條整體規則）。problems 為空就算通過。
    // problems 的元素是字串，或 { reason, line, rule }；rule 省略時用這個單位的預設規則。
    unit(file, rule, problems) {
      if (problems.length === 0) {
        c.passed += 1;
        return;
      }
      c.failed += 1;
      for (const p of problems) {
        const item = typeof p === 'string' ? { reason: p } : p;
        c.failures.push({ file, line: item.line, rule: item.rule ?? rule, reason: item.reason });
      }
    },
  };
}

// 帶行號資訊的來源。YAML 與 JSON 都用 YAML 解析器取得節點位置（JSON 是 YAML 的子集）。
class Source {
  constructor(file, text, lineOffset = 0) {
    this.file = file;
    this.lineOffset = lineOffset;
    this.lc = new YAML.LineCounter();
    this.doc = YAML.parseDocument(text, { lineCounter: this.lc });
  }

  errors() {
    return this.doc.errors.map((e) => P(`解析失敗：${oneLine(e.message)}`, e.linePos ? e.linePos[0].line + this.lineOffset : undefined, 'load'));
  }

  data() {
    return this.doc.errors.length > 0 ? undefined : this.doc.toJS();
  }

  // 回傳路徑所指節點的行號；路徑走不完時回傳走得到的最深一層。
  line(segs = []) {
    let cur = this.doc.contents;
    let range = null;
    for (const seg of segs) {
      if (YAML.isMap(cur)) {
        const pair = cur.items.find((it) => String(YAML.isScalar(it.key) ? it.key.value : it.key) === String(seg));
        if (!pair) break;
        range = pair.key?.range ?? range;
        cur = pair.value;
      } else if (YAML.isSeq(cur)) {
        const item = cur.items[Number(seg)];
        if (!item) break;
        range = item.range ?? range;
        cur = item;
      } else break;
    }
    if (!range) return undefined;
    return this.lc.linePos(range[0]).line + this.lineOffset;
  }
}

function deepMerge(base, over) {
  // 覆寫檔的合併規則：物件逐鍵合併，純量與陣列整個取代。
  if (!isObject(base) || !isObject(over)) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!m) return null;
  return { yaml: m[1], body: m[2] ?? '' };
}

// ───────────────────────── 載入 schema ─────────────────────────

const ajvOptions = { allErrors: true, strict: true, strictTypes: false, strictRequired: false };
const ajv = new Ajv2020(ajvOptions);
addFormats(ajv);

const schemaFiles = walk(SCHEMAS).filter((p) => p.endsWith('.schema.json'));
const schemaKey = (p) => BASE + relative(SCHEMAS, p).split(sep).join('/');
const schemaLoadErrors = new Map();
for (const p of schemaFiles) {
  try {
    const json = JSON.parse(readText(p));
    if (json.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
      schemaLoadErrors.set(p, P('$schema 必須是 https://json-schema.org/draft/2020-12/schema', 1));
      continue;
    }
    ajv.addSchema({ ...json, $id: schemaKey(p) });
  } catch (e) {
    schemaLoadErrors.set(p, P(`無法載入：${oneLine(e.message)}`));
  }
}

const pointerSegs = (pointer) =>
  pointer
    .split('/')
    .slice(1)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

// 以 schema 驗證資料；回傳的每一筆都帶原因與（能定位時的）行號。
function check(schemaRel, data, src, prefix = '') {
  let fn;
  try {
    fn = ajv.getSchema(BASE + schemaRel);
  } catch (e) {
    return [P(`schema ${schemaRel} 無法編譯：${oneLine(e.message)}`)];
  }
  if (!fn) return [P(`找不到 schema：${schemaRel}`)];
  if (fn(data)) return [];
  return fn.errors.map((e) => {
    const segs = pointerSegs(e.instancePath);
    if (e.keyword === 'additionalProperties' && e.params?.additionalProperty) segs.push(e.params.additionalProperty);
    const params = e.params && Object.keys(e.params).length > 0 ? ' ' + JSON.stringify(e.params) : '';
    return P(`${prefix}${e.instancePath || '/'} ${e.message}${params}`, src?.line(segs));
  });
}

// 定義檔內的 schema 指標：YAML 檔在第一行，Markdown 檔在 frontmatter 的第一行。
const MODELINE = /^# yaml-language-server: \$schema=(\S+)\s*$/;
function checkModeline(file, firstLine, schemaRel, line) {
  const m = MODELINE.exec(firstLine ?? '');
  if (!m) return [P('第一行必須是「# yaml-language-server: $schema=<相對路徑>」', line, 'schema-pointer')];
  const target = resolve(dirname(file), m[1]);
  const expected = join(SCHEMAS, schemaRel);
  if (target !== expected) return [P(`schema 指標指向 ${show(target)}，應為 ${show(expected)}`, line, 'schema-pointer')];
  return [];
}

function loadYamlFile(file, schemaRel) {
  const text = readText(file);
  const src = new Source(file, text);
  const problems = [...checkModeline(file, text.split(/\r?\n/)[0], schemaRel, 1), ...src.errors()];
  return { data: src.data(), src, problems };
}

function loadFrontmatterFile(file, schemaRel) {
  const text = readText(file);
  const fm = splitFrontmatter(text);
  if (!fm) return { data: undefined, src: null, body: '', problems: [P('找不到 frontmatter（檔案必須以 --- 開頭）', 1, 'load')] };
  const src = new Source(file, fm.yaml, 1);
  const problems = [...checkModeline(file, fm.yaml.split(/\r?\n/)[0], schemaRel, 2), ...src.errors()];
  if (fm.body.trim() === '') problems.push(P('內文不得為空', undefined, 'load'));
  return { data: src.data(), src, body: fm.body, problems };
}

function loadJsonFile(file) {
  if (!existsSync(file)) return { data: undefined, src: null, problems: [P('找不到檔案', undefined, 'load')] };
  const text = readText(file);
  try {
    return { data: JSON.parse(text), src: new Source(file, text), problems: [] };
  } catch (e) {
    return { data: undefined, src: null, problems: [P(`JSON 解析失敗：${oneLine(e.message)}`, undefined, 'load')] };
  }
}

async function main() {
  // ───────────────────────── 1. schema 本身 ─────────────────────────

  {
    const cat = category('schema 本身可編譯（JSON Schema draft 2020-12）');
    for (const p of schemaFiles) {
      const problems = [];
      if (schemaLoadErrors.has(p)) problems.push(schemaLoadErrors.get(p));
      else {
        try {
          if (!ajv.getSchema(schemaKey(p))) problems.push('編譯後取不到驗證函式');
        } catch (e) {
          problems.push(`編譯失敗：${oneLine(e.message)}`);
        }
      }
      cat.unit(p, 'schema-compile', problems);
    }
  }

  // ───────────────────────── 2. 事件目錄 ─────────────────────────

  const catalogPath = join(SCHEMAS, 'event-catalog.json');
  const catalogFile = loadJsonFile(catalogPath);
  const catalog = isObject(catalogFile.data) ? catalogFile.data : {};
  const catalogIntents = isObject(catalog.intents) ? catalog.intents : {};
  const catalogFacts = isObject(catalog.facts) ? catalog.facts : {};
  const INTENTS = new Set(Object.keys(catalogIntents));
  const FACTS = new Set(Object.keys(catalogFacts));
  const SIGNALS = new Set(Array.isArray(catalog.signals) ? catalog.signals : []);
  const SAFETY = new Set(Array.isArray(catalog.safety_intents) ? catalog.safety_intents : []);
  const matchesPattern = (pattern, name) => (pattern.endsWith('.*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name);
  const matchAny = (pattern, set) => [...set].some((n) => matchesPattern(pattern, n));

  {
    const cat = category('事件目錄（event-catalog.json）');
    const csrc = catalogFile.src;
    cat.unit(catalogPath, 'event-catalog', [...catalogFile.problems, ...(catalogFile.data === undefined ? [] : check('event-catalog.schema.json', catalog, csrc))]);

    const problems = [];
    const domains = new Set(Array.isArray(catalog.domains) ? catalog.domains : []);
    for (const [name, def] of Object.entries(catalogIntents)) {
      const line = csrc?.line(['intents', name]);
      if (!domains.has(def?.domain)) problems.push(P(`intent ${name} 的 domain「${def?.domain}」不在 domains`, line));
      for (const f of def?.facts ?? []) {
        if (!FACTS.has(f)) problems.push(P(`intent ${name} 指向不存在的 fact ${f}`, line));
        else if (catalogFacts[f]?.intent !== name) problems.push(P(`intent ${name} → fact ${f}，但該 fact 的 intent 是 ${catalogFacts[f]?.intent}`, line));
      }
    }
    for (const [name, def] of Object.entries(catalogFacts)) {
      const line = csrc?.line(['facts', name]);
      if (!domains.has(def?.domain)) problems.push(P(`fact ${name} 的 domain「${def?.domain}」不在 domains`, line));
      if (def?.intent !== null && def?.intent !== undefined) {
        if (!INTENTS.has(def.intent)) problems.push(P(`fact ${name} 指向不存在的 intent ${def.intent}`, line));
        else if (!(catalogIntents[def.intent]?.facts ?? []).includes(name)) problems.push(P(`fact ${name} → intent ${def.intent}，但該 intent 的 facts 沒有列出它`, line));
      }
      if (INTENTS.has(name) || SIGNALS.has(name)) problems.push(P(`名稱 ${name} 同時出現在 fact 與其他種類`, line));
    }
    for (const s of SAFETY) if (!INTENTS.has(s)) problems.push(P(`安全類 intent ${s} 不在 intents`, csrc?.line(['safety_intents'])));
    for (const s of SIGNALS) if (INTENTS.has(s)) problems.push(P(`名稱 ${s} 同時出現在 signal 與 intent`, csrc?.line(['signals'])));
    cat.unit(catalogPath, 'event-catalog', problems);

    // 每個 fact 都要有 data 形狀；每份 events/*.schema.json 都要對應到一個 fact。
    const eventsDir = join(SCHEMAS, 'events');
    const eventSchemaNames = new Set(schemaFiles.filter((p) => dirname(p) === eventsDir).map((p) => basename(p, '.schema.json')));
    for (const f of FACTS) {
      const expected = join(eventsDir, `${f}.schema.json`);
      cat.unit(expected, 'event-data-schema', eventSchemaNames.has(f) ? [] : [`fact ${f} 沒有對應的 data schema（缺少這個檔案）`]);
    }
    for (const n of eventSchemaNames) {
      if (!FACTS.has(n)) cat.unit(join(eventsDir, `${n}.schema.json`), 'event-data-schema', ['這份 schema 不對應事件目錄內的任何 fact']);
    }
  }

  // ───────────────────────── 3. 工具定義 ─────────────────────────

  const toolSurfacePath = join(SPECS, 'tools', 'tool-surface.json');
  const toolFile = loadJsonFile(toolSurfacePath);
  const toolSurface = isObject(toolFile.data) ? toolFile.data : {};
  const toolList = Array.isArray(toolSurface.tools) ? toolSurface.tools.filter(isObject) : [];
  const TOOLS = new Map(toolList.map((t) => [t.name, t]));
  const EXPECTED_TOOLS = {
    read: ['meeting_snapshot', 'events_read', 'deck_outline', 'deck_slide', 'deck_search', 'deck_goto', 'context_list', 'context_read', 'context_search', 'notes_list', 'note_get', 'anchor_resolve'],
    write: ['note_create', 'note_reply', 'rev_propose', 'agent_ready', 'minutes_append', 'memory_note', 'answer_submit'],
  };

  {
    const cat = category('工具定義（tools/tool-surface.json）');
    const tsrc = toolFile.src;
    cat.unit(toolSurfacePath, 'tool-surface', [...toolFile.problems, ...(toolFile.data === undefined ? [] : check('tool-surface.schema.json', toolSurface, tsrc))]);

    const setProblems = [];
    const toolsLine = tsrc?.line(['tools']);
    if (toolList.length !== 19) setProblems.push(P(`工具數量是 ${toolList.length}，應為 19`, toolsLine));
    if (TOOLS.size !== toolList.length) setProblems.push(P('工具名稱重複', toolsLine));
    for (const [access, names] of Object.entries(EXPECTED_TOOLS)) {
      for (const n of names) {
        if (!TOOLS.has(n)) setProblems.push(P(`缺少工具 ${n}`, toolsLine));
        else if (TOOLS.get(n).access !== access) setProblems.push(P(`工具 ${n} 的 access 應為 ${access}`, tsrc?.line(['tools', toolList.indexOf(TOOLS.get(n)), 'access'])));
      }
    }
    const expectedAll = new Set([...EXPECTED_TOOLS.read, ...EXPECTED_TOOLS.write]);
    for (const n of TOOLS.keys()) if (!expectedAll.has(n)) setProblems.push(P(`多出未預期的工具 ${n}`, tsrc?.line(['tools', toolList.indexOf(TOOLS.get(n))])));
    cat.unit(toolSurfacePath, 'tool-set', setProblems);

    const toolAjv = new Ajv2020(ajvOptions);
    addFormats(toolAjv);
    toolList.forEach((t, i) => {
      const at = (...segs) => tsrc?.line(['tools', i, ...segs]);
      const problems = [];
      try {
        toolAjv.compile(t.input_schema ?? {});
      } catch (e) {
        problems.push(P(`工具 ${t.name} 的 input_schema 不是合法的 JSON Schema：${oneLine(e.message)}`, at('input_schema')));
      }
      // 部分模型供應商的工具介面不接受最上層的組合關鍵字。
      for (const k of ['oneOf', 'anyOf', 'allOf']) {
        if (k in (t.input_schema ?? {})) problems.push(P(`工具 ${t.name} 的 input_schema 最上層不得使用 ${k}`, at('input_schema', k)));
      }
      if (t.access === 'write') {
        if (!t.input_schema?.required?.includes('base_seq')) problems.push(P(`寫入類工具 ${t.name} 的 required 必須含 base_seq`, at('input_schema', 'required')));
        if (!t.input_schema?.properties?.base_seq) problems.push(P(`寫入類工具 ${t.name} 必須定義 base_seq`, at('input_schema', 'properties')));
        if (!FACTS.has(t.fact)) problems.push(P(`工具 ${t.name} 的 fact「${t.fact}」不在事件目錄`, at('fact')));
        if (t.intent !== undefined) {
          if (!INTENTS.has(t.intent)) problems.push(P(`工具 ${t.name} 的 intent「${t.intent}」不在事件目錄`, at('intent')));
          else if (!(catalogIntents[t.intent]?.facts ?? []).includes(t.fact)) problems.push(P(`工具 ${t.name}：intent ${t.intent} 不會產生 fact ${t.fact}`, at('fact')));
        }
      }
      if (t.name === 'events_read') {
        const props = t.input_schema?.properties ?? {};
        for (const k of ['after_seq', 'limit', 'types', 'wait_ms']) if (!props[k]) problems.push(P(`events_read 缺少參數 ${k}`, at('input_schema', 'properties')));
        if (props.wait_ms?.maximum !== 25000) problems.push(P(`events_read.wait_ms 的上限是 ${props.wait_ms?.maximum}，應為 25000`, at('input_schema', 'properties', 'wait_ms')));
      }
      if (t.name === 'agent_ready') {
        for (const k of ['role', 'context', 'capability', 'assumptions', 'blockers', 'next']) {
          if (!t.input_schema?.required?.includes(k)) problems.push(P(`agent_ready 的 required 缺少 kickoff 項目 ${k}`, at('input_schema', 'required')));
        }
      }
      cat.unit(toolSurfacePath, 'tool-rule', problems);
    });
  }

  // ───────────────────────── 4. config-defaults ─────────────────────────

  const loaded = { profiles: new Map(), roles: new Map(), agents: new Map(), bots: new Map() };
  const defaults = new Map(); // 相對路徑 → { data, src, file }

  function configSchemaFor(relInDefaults) {
    const single = {
      'app.yaml': 'config/app.schema.json',
      'hotkeys.yaml': 'config/hotkeys.schema.json',
      'quick-actions.yaml': 'config/quick-actions.schema.json',
      'anchors.yaml': 'config/anchors.schema.json',
      'extensions.yaml': 'config/extensions.schema.json',
      'env.darwin.yaml': 'config/env.schema.json',
      'env.win32.yaml': 'config/env.schema.json',
    };
    if (single[relInDefaults]) return { schema: single[relInDefaults], kind: 'yaml' };
    if (/^deck-profiles\/[a-z0-9-]+\.yaml$/.test(relInDefaults)) return { schema: 'config/deck-profile.schema.json', kind: 'yaml', group: 'profiles' };
    if (/^roles\/[a-z0-9-]+\.md$/.test(relInDefaults)) return { schema: 'config/role-frontmatter.schema.json', kind: 'frontmatter', group: 'roles' };
    if (/^agents\/[a-z0-9-]+\.yaml$/.test(relInDefaults)) return { schema: 'config/agent.schema.json', kind: 'yaml', group: 'agents' };
    if (/^bots\/[a-z0-9-]+\.yaml$/.test(relInDefaults)) return { schema: 'config/bot.schema.json', kind: 'yaml', group: 'bots' };
    return null;
  }

  const EXPECTED_DEFAULTS = [
    'app.yaml', 'hotkeys.yaml', 'quick-actions.yaml', 'anchors.yaml', 'extensions.yaml', 'env.darwin.yaml', 'env.win32.yaml',
    ...['stage-hash', 'retro-display', 'scroll-snap', 'class-toggle', 'marp', 'long-scroll', 'generic'].map((n) => `deck-profiles/${n}.yaml`),
    ...['scribe', 'responder', 'editor'].map((n) => `roles/${n}.md`),
    ...['claude-managed', 'claude-external', 'codex-external', 'gemini-external', 'mock', 'acp-claude', 'acp-gemini', 'acp-codex', 'acp-demo'].map((n) => `agents/${n}.yaml`),
    'bots/presenter.yaml', 'bots/demo.yaml',
  ];

  {
    const cat = category('定義檔預設值（config-defaults/**）通過對應的 schema');
    const seen = new Set();
    for (const file of walk(DEFAULTS)) {
      const r = relative(DEFAULTS, file).split(sep).join('/');
      seen.add(r);
      const map = configSchemaFor(r);
      if (!map) {
        cat.unit(file, 'expected-files', ['沒有對應的 schema（未預期的檔案）']);
        continue;
      }
      const { data, src, problems } = map.kind === 'yaml' ? loadYamlFile(file, map.schema) : loadFrontmatterFile(file, map.schema);
      if (data !== undefined) {
        problems.push(...check(map.schema, data, src));
        defaults.set(r, { data, src, file });
        const stem = basename(r, extname(r));
        if (map.group) {
          loaded[map.group].set(stem, { data, src, file });
          if (data?.id !== stem) problems.push(P(`id「${data?.id}」必須與檔名「${stem}」相同`, src?.line(['id']), 'id-filename'));
        }
        if (r.startsWith('env.') && data?.platform !== r.split('.')[1]) problems.push(P(`platform「${data?.platform}」必須與檔名相同`, src?.line(['platform']), 'id-filename'));
      }
      cat.unit(file, 'config-schema', problems);
    }
    for (const r of EXPECTED_DEFAULTS) cat.unit(join(DEFAULTS, r), 'expected-files', seen.has(r) ? [] : ['缺少這個檔案']);
  }

  // ───────────────────────── 5. meeting-template ─────────────────────────

  let meeting = null; // { data, src, file }
  const noteFiles = new Map();
  {
    const cat = category('會議目錄樣板（meeting-template/**）通過對應的 schema');
    const seen = new Set();
    for (const file of walk(TEMPLATE)) {
      const r = relative(TEMPLATE, file).split(sep).join('/');
      seen.add(r);
      if (r === 'events.sample.ndjson') continue; // 另由「事件記錄樣本」檢查
      let problems = [];
      let rule = 'config-schema';
      if (r === 'meeting.yaml') {
        const res = loadYamlFile(file, 'config/meeting.schema.json');
        problems = res.problems;
        if (res.data !== undefined) {
          problems.push(...check('config/meeting.schema.json', res.data, res.src));
          meeting = { data: res.data, src: res.src, file };
        }
      } else if (r === 'MEETING.md') {
        const res = loadFrontmatterFile(file, 'config/meeting-md-frontmatter.schema.json');
        problems = res.problems;
        if (res.data !== undefined) problems.push(...check('config/meeting-md-frontmatter.schema.json', res.data, res.src));
      } else if (r.startsWith('overrides/')) {
        // 覆寫檔只寫要改的鍵：與同名的全域預設值合併後，再用同一份 schema 驗證。
        rule = 'override-merge';
        const target = r.slice('overrides/'.length);
        const map = configSchemaFor(target);
        if (!map || !defaults.has(target)) problems.push(`找不到同名的全域定義檔 ${show(join(DEFAULTS, target))}`);
        else if (map.kind !== 'yaml') problems.push('只支援 YAML 定義檔的覆寫');
        else {
          const res = loadYamlFile(file, map.schema);
          problems = res.problems;
          if (res.data !== undefined) {
            const merged = deepMerge(defaults.get(target).data, res.data);
            problems.push(...check(map.schema, merged, res.src, '（合併後）'));
            defaults.set(`overrides/${target}`, { data: merged, src: res.src, file });
          }
        }
      } else if (r === 'handoff/meta.json') {
        const res = loadJsonFile(file);
        problems = res.problems;
        if (res.data !== undefined) problems.push(...check('handoff-meta.schema.json', res.data, res.src));
      } else if (r === 'handoff/handoff.md') {
        // handoff.md 沒有 frontmatter，中繼資料在 meta.json；這裡只確認它確實沒有 frontmatter 且內文不是空的。
        const text = readText(file);
        if (splitFrontmatter(text)) problems.push(P('handoff.md 不應有 frontmatter（中繼資料放 meta.json）', 1));
        if (text.trim() === '') problems.push(P('內文不得為空', undefined, 'load'));
      } else if (/^notes\/n_[0-9]{4,}\.md$/.test(r)) {
        const res = loadFrontmatterFile(file, 'note-frontmatter.schema.json');
        problems = res.problems;
        if (res.data !== undefined) {
          problems.push(...check('note-frontmatter.schema.json', res.data, res.src));
          const stem = basename(r, '.md');
          if (res.data?.id !== stem) problems.push(P(`id「${res.data?.id}」必須與檔名「${stem}」相同`, res.src?.line(['id']), 'id-filename'));
          noteFiles.set(stem, { data: res.data, src: res.src, file });
        }
      } else {
        rule = 'expected-files';
        problems.push('沒有對應的 schema（未預期的檔案）');
      }
      cat.unit(file, rule, problems);
    }
    const required = ['meeting.yaml', 'MEETING.md', 'handoff/meta.json', 'handoff/handoff.md', 'notes/n_0001.md', 'events.sample.ndjson'];
    for (const r of required) cat.unit(join(TEMPLATE, r), 'expected-files', seen.has(r) ? [] : ['缺少這個檔案']);
    cat.unit(join(TEMPLATE, 'overrides'), 'expected-files', [...seen].some((r) => r.startsWith('overrides/')) ? [] : ['overrides/ 下至少要有一個示範覆寫']);
  }

  // ───────────────────────── 6. 事件記錄樣本 ─────────────────────────

  const sampleEvents = [];
  {
    const cat = category('事件記錄樣本（events.sample.ndjson）');
    const file = join(TEMPLATE, 'events.sample.ndjson');
    const rawLines = existsSync(file) ? readText(file).split('\n') : [];
    let phase = 'setup';
    let prevMono = -1;
    let prevTs = -Infinity;
    let count = 0;
    const ids = new Set();
    rawLines.forEach((raw, idx) => {
      if (raw.trim() === '') return;
      const lineNo = idx + 1;
      count += 1;
      let ev;
      try {
        ev = JSON.parse(raw);
      } catch (e) {
        cat.unit(file, 'event-sample', [P(`JSON 解析失敗：${oneLine(e.message)}`, lineNo, 'load')]);
        return;
      }
      sampleEvents.push({ ev, lineNo });
      const here = (reason, rule) => P(reason, lineNo, rule);
      const problems = check('event-envelope.schema.json', ev).map((p) => here(p.reason));
      if (ev.seq !== count) problems.push(here(`seq 是 ${ev.seq}，應為 ${count}（從 1 起連續）`, 'event-seq'));
      if (!FACTS.has(ev.type)) problems.push(here(`type「${ev.type}」不在事件目錄的 fact`));
      else {
        const expected = `${ev.type}@${catalogFacts[ev.type]?.version}`;
        if (ev.schema !== expected) problems.push(here(`schema 是「${ev.schema}」，應為「${expected}」`));
        problems.push(...check(`events/${ev.type}.schema.json`, ev.data, undefined, 'data').map((p) => here(p.reason)));
      }
      if (ids.has(ev.id)) problems.push(here(`id ${ev.id} 重複`));
      ids.add(ev.id);
      if (ev.cause?.parent && !ids.has(ev.cause.parent)) problems.push(here(`cause.parent ${ev.cause.parent} 不是先前任何一行的 id`));
      if (typeof ev.mono === 'number') {
        if (ev.mono < prevMono) problems.push(here(`mono ${ev.mono} 小於前一行的 ${prevMono}`, 'event-seq'));
        prevMono = ev.mono;
      }
      const t = Date.parse(ev.ts);
      if (!Number.isNaN(t)) {
        if (t < prevTs) problems.push(here('ts 早於前一行', 'event-seq'));
        prevTs = t;
      }
      if (ev.type === 'meeting.phase.changed') {
        if (ev.data?.from !== phase) problems.push(here(`data.from 是 ${ev.data?.from}，但前一個階段是 ${phase}`, 'event-seq'));
        phase = ev.data?.to;
      }
      if (ev.phase !== phase) problems.push(here(`phase 是 ${ev.phase}，依先前的 fact 推得應為 ${phase}`, 'event-seq'));
      if (meeting && ev.meeting !== meeting.data?.id) problems.push(here(`meeting「${ev.meeting}」與 meeting.yaml 的 id 不同`));
      cat.unit(file, 'event-sample', problems);
    });
    const shape = [];
    if (count < 8 || count > 12) shape.push(`共 ${count} 行，應為 8 到 12 行`);
    if (sampleEvents[0] && sampleEvents[0].ev.type !== 'log.opened') shape.push(P('第 1 行必須是 log.opened', sampleEvents[0].lineNo));
    cat.unit(file, 'event-seq', shape);
  }

  // ───────────────────────── 7. 交叉引用 ─────────────────────────

  {
    const cat = category('定義檔之間的交叉引用');
    const roleIds = new Set(loaded.roles.keys());
    const agentIds = new Set(loaded.agents.keys());
    const profileIds = new Set(loaded.profiles.keys());
    const qa = defaults.get('quick-actions.yaml');
    const hk = defaults.get('hotkeys.yaml');
    const qaActions = Array.isArray(qa?.data?.actions) ? qa.data.actions.filter(isObject) : [];
    const hkActions = isObject(hk?.data?.actions) ? hk.data.actions : {};

    // quick-actions.yaml：id 不重複、target_role 存在、四個按鈕都在
    if (qa) {
      const problems = [];
      const seenIds = new Set();
      qaActions.forEach((a, i) => {
        if (seenIds.has(a.id)) problems.push(P(`按鈕 id「${a.id}」重複`, qa.src?.line(['actions', i, 'id'])));
        seenIds.add(a.id);
        if (!roleIds.has(a.target_role)) problems.push(P(`按鈕 ${a.id} 的 target_role「${a.target_role}」不在 roles/`, qa.src?.line(['actions', i, 'target_role'])));
      });
      for (const label of ['?', '!', 'why', 'how to better']) {
        if (!qaActions.some((a) => a.label === label)) problems.push(P(`缺少標籤為「${label}」的按鈕`, qa.src?.line(['actions'])));
      }
      cat.unit(qa.file, 'cross-ref', problems);
    }

    // hotkeys.yaml 加 quick-actions 的 hotkey：同一個按鍵組合不得綁到兩個動作
    if (hk) {
      const hkProblems = [];
      const qaProblems = [];
      const used = new Map();
      const claim = (combo, owner, line, sink) => {
        if (combo === null || combo === undefined) return;
        const combos = typeof combo === 'string' ? [combo] : Object.values(combo).filter(Boolean);
        for (const c of new Set(combos)) {
          if (used.has(c)) sink.push(P(`按鍵 ${c} 同時綁到 ${used.get(c)} 與 ${owner}`, line, 'hotkey-unique'));
          else used.set(c, owner);
        }
      };
      for (const [id, a] of Object.entries(hkActions)) {
        if (!isObject(a)) continue;
        claim(a.keys, id, hk.src?.line(['actions', id, 'keys']), hkProblems);
        if (a.intent && !INTENTS.has(a.intent)) hkProblems.push(P(`動作 ${id} 的 intent「${a.intent}」不在事件目錄`, hk.src?.line(['actions', id, 'intent'])));
      }
      qaActions.forEach((a, i) => claim(a.hotkey, `quick-action:${a.id}`, qa?.src?.line(['actions', i, 'hotkey']), qaProblems));
      cat.unit(hk.file, 'cross-ref', hkProblems);
      if (qa) cat.unit(qa.file, 'hotkey-unique', qaProblems);
    }

    // anchors.yaml（預設值與合併後的覆寫）
    for (const key of ['anchors.yaml', 'overrides/anchors.yaml']) {
      const a = defaults.get(key);
      if (!a) continue;
      const problems = [];
      const sum = Object.values(a.data?.weights ?? {}).reduce((s, v) => s + v, 0);
      if (Math.abs(sum - 1) > 1e-9) problems.push(P(`四個權重的總和是 ${Number(sum.toFixed(6))}，應為 1`, a.src?.line(['weights'])));
      const blend = Object.values(a.data?.text_blend ?? {}).reduce((s, v) => s + v, 0);
      if (a.data?.text_blend && Math.abs(blend - 1) > 1e-9) problems.push(P(`text_blend 的總和是 ${Number(blend.toFixed(6))}，應為 1`, a.src?.line(['text_blend'])));
      const t = a.data?.thresholds ?? {};
      if (!(t.auto_bind_min_score >= t.ambiguous_min_score)) problems.push(P('auto_bind_min_score 不得小於 ambiguous_min_score', a.src?.line(['thresholds'])));
      cat.unit(a.file, 'anchor-weights', problems);
    }

    // roles/*.md
    for (const [, role] of loaded.roles) {
      const d = role.data ?? {};
      const at = (...segs) => role.src?.line(segs);
      const tools = Array.isArray(d.tools) ? d.tools : [];
      const intents = Array.isArray(d.intents) ? d.intents : [];
      const problems = [];
      tools.forEach((t, i) => {
        if (!TOOLS.has(t)) problems.push(P(`工具「${t}」不在 tool-surface.json`, at('tools', i)));
        const intent = TOOLS.get(t)?.intent;
        if (intent && !intents.includes(intent)) problems.push(P(`工具「${t}」會發出 ${intent}，但 intents 沒有列出`, at('tools', i)));
      });
      intents.forEach((it, i) => {
        if (!INTENTS.has(it)) problems.push(P(`intent「${it}」不在事件目錄`, at('intents', i)));
        else if (!tools.some((t) => TOOLS.get(t)?.intent === it)) problems.push(P(`intent「${it}」沒有任何可用工具會發出`, at('intents', i)));
      });
      (d.digest ?? []).forEach((pat, i) => {
        if (!matchAny(pat, FACTS)) problems.push(P(`digest「${pat}」沒有對應到任何 fact`, at('digest', i)));
      });
      (d.triggers ?? []).forEach((tr, i) => {
        if (!matchAny(tr?.fact ?? '', FACTS)) problems.push(P(`triggers 的「${tr?.fact}」沒有對應到任何 fact`, at('triggers', i)));
      });
      if (!tools.includes('agent_ready')) problems.push(P('每個角色都必須能呼叫 agent_ready 回報 kickoff', at('tools')));
      cat.unit(role.file, 'cross-ref', problems);
    }

    // extensions.yaml
    {
      const ext = defaults.get('extensions.yaml');
      if (ext) {
        const problems = [];
        const exts = Array.isArray(ext.data?.extensions) ? ext.data.extensions.filter(isObject) : [];
        const seenIds = new Set();
        exts.forEach((e, i) => {
          if (seenIds.has(e.id)) problems.push(P(`擴充 id「${e.id}」重複`, ext.src?.line(['extensions', i, 'id'])));
          seenIds.add(e.id);
          (e.on ?? []).forEach((pat, j) => {
            const line = ext.src?.line(['extensions', i, 'on', j]);
            const pool = e.kind === 'middleware' ? INTENTS : FACTS;
            if (!matchAny(pat, pool)) problems.push(P(`${e.id} 的 on「${pat}」沒有對應到任何 ${e.kind === 'middleware' ? 'intent' : 'fact'}`, line));
            if (e.kind === 'middleware' && e.guard === true) {
              for (const s of SAFETY) if (matchesPattern(pat, s)) problems.push(P(`${e.id} 標了 guard，on「${pat}」不得涵蓋安全類 intent ${s}`, line, 'safety-intent'));
            }
          });
        });
        cat.unit(ext.file, 'cross-ref', problems);
      }
    }

    // deck-profiles/*.yaml
    {
      const profiles = [...loaded.profiles.values()];
      const problems = [];
      const catchAll = profiles.filter((p) => Object.keys(p.data?.detect ?? {}).length === 0);
      if (catchAll.length !== 1) problems.push(`detect 留空的規則有 ${catchAll.length} 份，應剛好 1 份`);
      const byPriority = new Map();
      for (const p of profiles) byPriority.set(p.data?.priority, [...(byPriority.get(p.data?.priority) ?? []), p.data?.id]);
      for (const [prio, idsAt] of byPriority) if (idsAt.length > 1) problems.push(`priority ${prio} 重複（${idsAt.join('、')}），辨識順序不確定`);
      cat.unit(join(DEFAULTS, 'deck-profiles'), 'cross-ref', problems);
      for (const p of profiles) {
        const own = [];
        if (catchAll.length === 1 && catchAll[0] === p && p.data?.priority !== 0) own.push(P('接住其餘格式的規則，priority 必須是 0', p.src?.line(['priority']), 'cross-ref'));
        for (const group of ['all', 'any', 'none']) {
          (p.data?.detect?.[group] ?? []).forEach((c, i) => {
            if (/reveal/.test(c?.selector ?? '')) own.push(P(`detect 的 selector「${c.selector}」使用了 reveal`, p.src?.line(['detect', group, i])));
          });
        }
        cat.unit(p.file, 'detect-no-reveal', own);
      }
    }

    // agents/*.yaml
    for (const a of loaded.agents.values()) {
      const d = a.data ?? {};
      const problems = [];
      const groups = [
        [['install', 'steps'], d.install?.steps],
        [['wiring', 'register'], d.wiring?.register],
        [['wiring', 'unregister'], d.wiring?.unregister],
      ];
      for (const [segs, steps] of groups) {
        (steps ?? []).forEach((s, i) => {
          if (Array.isArray(s) && s[0] === 'TODO-VERIFY' && s.length !== 2) {
            problems.push(P('待查證步驟必須是兩個元素：["TODO-VERIFY", "<要查證什麼>"]', a.src?.line([...segs, i])));
          }
        });
      }
      if (d.adapter !== 'mock' && (d.fallback?.disables ?? []).length === 0) problems.push(P('非 mock 的接法，fallback.disables 不得為空', a.src?.line(['fallback', 'disables'])));
      // 由 app 啟動的接法，模型必須明確指定：實測省略時用的是最貴的模型。
      if (d.adapter === 'claude-managed' && !d.model) problems.push(P('adapter 是 claude-managed 時，model 必須明確指定', a.src?.line(['model']) ?? a.src?.line(['adapter'])));
      for (const r of Object.keys(d.model_by_role ?? {})) {
        if (!roleIds.has(r)) problems.push(P(`model_by_role 的角色「${r}」不在 config-defaults/roles/`, a.src?.line(['model_by_role', r])));
      }
      cat.unit(a.file, 'cross-ref', problems);
    }

    // bots/*.yaml（docs/13）：接法要存在而且是 acp；角色要存在
    for (const b of loaded.bots.values()) {
      const d = b.data ?? {};
      const problems = [];
      const ag = loaded.agents.get(d.agent)?.data;
      if (!ag) problems.push(P(`agent「${d.agent}」不在 config-defaults/agents/`, b.src?.line(['agent'])));
      else if (ag.adapter !== 'acp') problems.push(P(`agent「${d.agent}」的 adapter 是 ${ag.adapter}，助手只能用 acp`, b.src?.line(['agent'])));
      if (!roleIds.has(d.role)) problems.push(P(`角色「${d.role}」不在 config-defaults/roles/`, b.src?.line(['role'])));
      cat.unit(b.file, 'cross-ref', problems);
    }

    // meeting.yaml
    if (meeting) {
      const d = meeting.data ?? {};
      const at = (...segs) => meeting.src?.line(segs);
      const problems = [];
      const pids = new Set((d.participants ?? []).map((p) => p?.id));
      if (!pids.has(d.operator)) problems.push(P(`operator「${d.operator}」不在 participants`, at('operator')));
      (d.agents ?? []).forEach((a, i) => {
        if (!agentIds.has(a?.definition)) problems.push(P(`definition「${a?.definition}」不在 config-defaults/agents/`, at('agents', i, 'definition')));
        (a?.roles ?? []).forEach((r, j) => {
          if (!roleIds.has(r)) problems.push(P(`角色「${r}」不在 config-defaults/roles/`, at('agents', i, 'roles', j)));
        });
      });
      const profile = d.deck?.profile;
      if (profile !== 'auto' && !profileIds.has(profile)) problems.push(P(`deck.profile「${profile}」不是 auto，也不在 deck-profiles/`, at('deck', 'profile')));
      if (!existsSync(join(TEMPLATE, d.context ?? ''))) problems.push(P(`context「${d.context}」不存在`, at('context')));
      cat.unit(meeting.file, 'cross-ref', problems);
    }

    // notes/*.md 與事件記錄樣本
    for (const [id, note] of noteFiles) {
      const d = note.data ?? {};
      const at = (...segs) => note.src?.line(segs);
      const problems = [];
      const created = sampleEvents.find(({ ev }) => ev.type === 'note.created' && ev.subject?.note === id)?.ev;
      if (!created) problems.push(P('事件記錄樣本內沒有對應的 note.created', at('id')));
      else {
        if (d.created_seq !== created.seq) problems.push(P(`created_seq 是 ${d.created_seq}，樣本內 note.created 的 seq 是 ${created.seq}`, at('created_seq')));
        if ((d.anchor ?? undefined) !== created.subject?.anchor) problems.push(P('anchor 與 note.created 的 subject.anchor 不同', at('anchor')));
        if (d.author?.id !== created.actor?.id) problems.push(P('author.id 與 note.created 的 actor.id 不同', at('author')));
        if (d.kind !== created.data?.kind) problems.push(P('kind 與 note.created 的 data.kind 不同', at('kind')));
      }
      cat.unit(note.file, 'cross-ref', problems);
    }
  }

  // ───────────────────────── 8. 劇情腳本 ─────────────────────────

  const INVARIANTS = Array.from({ length: 16 }, (_, i) => `I${i + 1}`);
  const coveredInvariants = new Map(INVARIANTS.map((i) => [i, []]));

  // 需求目錄：劇情腳本與人工檢查表只能引用這裡的編號。
  const reqCatalogPath = join(SCHEMAS, 'requirement-catalog.json');
  const reqFile = loadJsonFile(reqCatalogPath);
  const reqCatalog = isObject(reqFile.data) ? reqFile.data : {};
  const REQUIREMENTS = (Array.isArray(reqCatalog.requirements) ? reqCatalog.requirements : []).map((r) => r?.id);
  const coveredByScript = new Map(REQUIREMENTS.map((r) => [r, []]));
  const coveredByManual = new Map(REQUIREMENTS.map((r) => [r, []]));

  const envelopeFile = loadJsonFile(join(SCHEMAS, 'event-envelope.schema.json'));
  const envelopeProps = new Set(Object.keys(envelopeFile.data?.properties ?? {}));
  const eventDataProps = new Map();
  for (const f of FACTS) {
    const res = loadJsonFile(join(SCHEMAS, 'events', `${f}.schema.json`));
    if (res.data) eventDataProps.set(f, new Set(Object.keys(res.data.properties ?? {})));
  }

  let stepTotal = 0;
  let stepUi = 0;
  let scenarioCount = 0;
  {
    const cat = category('劇情腳本（scenarios/*.scenario.yaml）');
    const files = walk(SCENARIOS).filter((p) => p.endsWith('.scenario.yaml'));
    scenarioCount = files.length;
    const numbers = new Map();
    for (const file of files) {
      const name = basename(file);
      const m = /^S(\d{2})-[a-z0-9-]+\.scenario\.yaml$/.exec(name);
      const { data, src, problems } = loadYamlFile(file, 'scenario.schema.json');
      const ref = (reason, line) => P(reason, line, 'scenario-ref');
      if (!m) problems.push(P('檔名必須是 S<兩位數>-<ASCII 名稱>.scenario.yaml', undefined, 'scenario-set'));
      else {
        if (numbers.has(m[1])) problems.push(P(`編號 S${m[1]} 與 ${numbers.get(m[1])} 重複`, undefined, 'scenario-set'));
        numbers.set(m[1], name);
      }
      if (data !== undefined) {
        problems.push(...check('scenario.schema.json', data, src));
        if (m && typeof data?.id === 'string' && !data.id.startsWith(`s${m[1]}-`)) problems.push(P(`id「${data.id}」必須以 s${m[1]}- 開頭`, src.line(['id']), 'id-filename'));
        const label = m ? `S${m[1]}` : name;
        for (const inv of data?.covers?.invariants ?? []) coveredInvariants.get(inv)?.push(label);
        (data?.covers?.requirements ?? []).forEach((r, i) => {
          if (!coveredByScript.has(r)) problems.push(ref(`需求編號「${r}」不在 requirement-catalog.json`, src.line(['covers', 'requirements', i])));
          else coveredByScript.get(r).push(label);
        });

        const cast = isObject(data?.cast) ? data.cast : {};
        const operators = Object.values(cast).filter((c) => c?.operator === true);
        if (operators.length !== 1) problems.push(ref(`cast 內標 operator: true 的有 ${operators.length} 位，應剛好 1 位`, src.line(['cast'])));

        const hotkeyActions = isObject(defaults.get('hotkeys.yaml')?.data?.actions) ? defaults.get('hotkeys.yaml').data.actions : {};
        const netResponses = Array.isArray(data?.fixtures?.net?.responses) ? data.fixtures.net.responses : [];
        const netUrls = new Set(netResponses.map((r) => r?.url));
        const seenSteps = new Set();
        const visit = (step, segs) => {
          if (!isObject(step)) return;
          const line = src.line(segs);
          if (seenSteps.has(step.id)) problems.push(ref(`步驟 id「${step.id}」重複`, line));
          seenSteps.add(step.id);
          if (Array.isArray(step.steps)) {
            step.steps.forEach((s, j) => visit(s, [...segs, 'steps', j]));
            return;
          }
          stepTotal += 1;
          if (step.via === 'ui') stepUi += 1;
          const at = `步驟 ${step.id}`;
          if (step.as !== undefined && !(step.as in cast)) problems.push(ref(`${at}：as「${step.as}」不在 cast`, src.line([...segs, 'as'])));
          const d = isObject(step.do) ? step.do : {};
          const doLine = src.line([...segs, 'do']);
          if (d.intent !== undefined && !INTENTS.has(d.intent)) problems.push(ref(`${at}：intent「${d.intent}」不在事件目錄`, doLine));
          if (d.tool !== undefined && !TOOLS.has(d.tool)) problems.push(ref(`${at}：工具「${d.tool}」不在 tool-surface.json`, doLine));
          if (d.ui !== undefined && typeof d.target?.action === 'string') {
            const action = d.target.action;
            if (!action.startsWith('quick-action:') && !(action in hotkeyActions)) {
              problems.push(ref(`${at}：動作「${action}」不在 hotkeys.yaml，也不是 quick-action:<id>`, doLine));
            }
          }
          // 腳本不得真的對外連線：動作裡出現的網址都必須由 fixtures.net 的假 NetFetch 回應。
          for (const u of new Set(JSON.stringify(d).match(/https?:\/\/[^"\s\\]+/g) ?? [])) {
            if (!netUrls.has(u)) problems.push(ref(`${at}：網址 ${u} 沒有列在 fixtures.net.responses`, doLine));
          }
          // 引用只能指向較早的步驟。
          for (const r of new Set(JSON.stringify(step).match(/\$steps\.[a-z][a-z0-9_]*/g) ?? [])) {
            const target = r.slice('$steps.'.length);
            if (target === step.id || !seenSteps.has(target)) problems.push(ref(`${at}：引用 ${r} 指向不存在或尚未執行的步驟`, line));
          }
          (Array.isArray(step.expect) ? step.expect : []).forEach((e, idx) => {
            if (!isObject(e?.fact)) return;
            const f = e.fact;
            const eLine = src.line([...segs, 'expect', idx]);
            if (!FACTS.has(f.type)) {
              problems.push(ref(`${at}：expect[${idx}] 的 fact「${f.type}」不在事件目錄`, eLine));
              return;
            }
            for (const path of Object.keys(isObject(f.where) ? f.where : {})) {
              const [head, second] = path.split('.');
              if (!envelopeProps.has(head)) problems.push(ref(`${at}：expect[${idx}] 的路徑「${path}」開頭不是封包欄位`, eLine));
              else if (head === 'data' && second && eventDataProps.has(f.type) && !eventDataProps.get(f.type).has(second)) {
                problems.push(ref(`${at}：expect[${idx}] 的路徑「${path}」不在 ${f.type} 的 data 形狀內`, eLine));
              }
            }
          });
        };
        (Array.isArray(data?.steps) ? data.steps : []).forEach((s, i) => visit(s, ['steps', i]));
      }
      cat.unit(file, 'scenario-schema', problems);
    }

    const setProblems = [];
    for (let i = 1; i <= 20; i += 1) {
      const n = String(i).padStart(2, '0');
      if (!numbers.has(n)) setProblems.push(`缺少 S${n}`);
    }
    for (const n of numbers.keys()) if (Number(n) < 1 || Number(n) > 20) setProblems.push(`多出未預期的編號 S${n}`);
    cat.unit(SCENARIOS, 'scenario-set', setProblems);

    const uncovered = INVARIANTS.filter((i) => coveredInvariants.get(i).length === 0).map((i) => `${i} 沒有被任何腳本引用`);
    cat.unit(SCENARIOS, 'invariant-coverage', uncovered);
  }

  // ───────────────────────── 9. 需求涵蓋 ─────────────────────────

  {
    const cat = category('需求涵蓋（R01 到 R29：劇情腳本或人工檢查表）');

    // 需求目錄本身
    {
      const problems = [...reqFile.problems, ...(reqFile.data === undefined ? [] : check('requirement-catalog.schema.json', reqCatalog, reqFile.src))];
      const expected = Array.from({ length: 29 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`);
      if (REQUIREMENTS.join(',') !== expected.join(',')) problems.push(P('需求編號必須剛好是 R01 到 R29，依序各一個', reqFile.src?.line(['requirements'])));
      cat.unit(reqCatalogPath, 'requirement-catalog', problems);
    }

    // 人工檢查表
    const manualPath = join(SCENARIOS, 'manual-checklist.md');
    {
      const problems = [];
      if (!existsSync(manualPath)) problems.push(P('找不到檔案', undefined, 'load'));
      else {
        const res = loadFrontmatterFile(manualPath, 'manual-checklist-frontmatter.schema.json');
        problems.push(...res.problems);
        if (res.data !== undefined) {
          problems.push(...check('manual-checklist-frontmatter.schema.json', res.data, res.src));
          const items = Array.isArray(res.data?.items) ? res.data.items.filter(isObject) : [];
          const seenIds = new Set();
          const textLines = readText(manualPath).split('\n');
          const headings = new Map();
          textLines.forEach((l, i) => {
            const h = /^## (M[0-9]{2})(?=\s)/.exec(l);
            if (h) headings.set(h[1], i + 1);
          });
          items.forEach((it, i) => {
            const line = res.src.line(['items', i]);
            if (seenIds.has(it.id)) problems.push(P(`檢查項目 id「${it.id}」重複`, line));
            seenIds.add(it.id);
            if (!headings.has(it.id)) problems.push(P(`項目 ${it.id} 在內文沒有對應的「## ${it.id} …」段落`, line));
            (it.requirements ?? []).forEach((r, j) => {
              if (!coveredByManual.has(r)) problems.push(P(`項目 ${it.id} 的需求編號「${r}」不在 requirement-catalog.json`, res.src.line(['items', i, 'requirements', j])));
              else coveredByManual.get(r).push(it.id);
            });
          });
          for (const [h, line] of headings) if (!seenIds.has(h)) problems.push(P(`內文的段落 ${h} 沒有列在 frontmatter 的 items`, line));
        }
      }
      cat.unit(manualPath, 'manual-checklist', problems);
    }

    const uncovered = REQUIREMENTS.filter((r) => coveredByScript.get(r).length === 0 && coveredByManual.get(r).length === 0).map(
      (r) => `${r} 沒有被任何劇情腳本引用，也不在人工檢查表`,
    );
    cat.unit(SCENARIOS, 'requirement-coverage', uncovered);
  }

  // ───────────────────────── 10–12. 可攜、禁字、標記 ─────────────────────────

  const TEXT_EXT = new Set(['.md', '.yaml', '.yml', '.json', '.ndjson', '.mjs', '.js', '.txt']);
  const textFiles = walk(SPECS).filter((p) => TEXT_EXT.has(extname(p)));

  function scan(cat, rule, files, patterns) {
    for (const file of files) {
      const problems = [];
      readText(file).split('\n').forEach((line, i) => {
        for (const { label, re } of patterns) if (re.test(line)) problems.push(P(`出現${label}`, i + 1));
      });
      cat.unit(file, rule, problems);
    }
  }

  // 樣式以片段組合，避免這支腳本自己被掃到。
  scan(category('可攜檢查（specs/ 內不得出現絕對路徑）'), 'portable-path', textFiles, [
    { label: '使用者家目錄的絕對路徑', re: new RegExp('/' + 'Users' + '/') },
    { label: ' Windows 磁碟機代號路徑', re: new RegExp('[A-Za-z]:' + '\\\\') },
    { label: '以波浪號開頭的路徑', re: new RegExp('~' + '/') },
  ]);

  {
    // 禁字以 Unicode 碼位與片段儲存，避免這支腳本自己被掃到。
    const cp = (...points) => String.fromCodePoint(...points);
    const words = [
      cp(0x5408, 0x7406),
      'trade' + '-off',
      'out-of' + '-scope',
      cp(0x63a5, 0x53d7) + ' ' + 'residual',
      cp(0x81ea, 0x7136) + ' ' + 'migrate',
      cp(0x901a, 0x5e38),
      cp(0x61c9, 0x8a72, 0x6c92, 0x554f, 0x984c),
    ];
    const patterns = words.map((w) => ({ label: `禁字「${w}」`, re: new RegExp(w.replace(/[-\s]/g, (c) => (c === '-' ? '\\-' : '\\s')), 'i') }));
    scan(category('禁字檢查（specs/ 全部文字檔，含註解）'), 'banned-word', textFiles, patterns);
  }

  {
    const re = new RegExp('\\[!?(' + ['NOTE', 'TIP', 'INFO', 'WARNING', 'IMPORTANT', 'CAUTION', 'TODO', 'FIXME'].join('|') + ')\\]');
    scan(category('Markdown 標記（只用 ⓘ、►、? 標記，不用方括號英文標記）'), 'md-marker', textFiles.filter((p) => extname(p) === '.md'), [
      { label: '方括號英文標記', re },
    ]);
  }

  // ───────────────────────── 輸出 ─────────────────────────

  console.log('MeetingWithAI specs 驗證');
  console.log('='.repeat(60));
  categories.forEach((c, i) => {
    console.log(`${c.failed === 0 ? '[通過]' : '[失敗]'} ${i + 1}. ${c.name}：${c.passed}/${c.passed + c.failed}`);
  });
  console.log('-'.repeat(60));

  // 參考資訊：不影響結果。
  const countMarker = (marker) => {
    const out = [];
    for (const file of textFiles) {
      if (file === SELF) continue;
      const n = readText(file).split(marker).length - 1;
      if (n > 0) out.push(`${show(file)}（${n}）`);
    }
    return out;
  };
  const todoVerify = countMarker('TODO-' + 'VERIFY');
  const todoPaul = countMarker('TODO(' + 'Paul)');
  const cover = (map, r) => map.get(r) ?? [];
  const scriptOnly = REQUIREMENTS.filter((r) => cover(coveredByScript, r).length > 0 && cover(coveredByManual, r).length === 0);
  const manualOnly = REQUIREMENTS.filter((r) => cover(coveredByScript, r).length === 0 && cover(coveredByManual, r).length > 0);
  const both = REQUIREMENTS.filter((r) => cover(coveredByScript, r).length > 0 && cover(coveredByManual, r).length > 0);
  const neither = REQUIREMENTS.filter((r) => cover(coveredByScript, r).length === 0 && cover(coveredByManual, r).length === 0);
  const showReq = (list, f) => list.map((r) => `${r}←${f(r)}`).join('  ') || '無';
  console.log(`invariant 覆蓋：${INVARIANTS.map((i) => `${i}←${coveredInvariants.get(i).join('/') || '無'}`).join('  ')}`);
  console.log(`需求涵蓋（共 ${REQUIREMENTS.length} 條）`);
  console.log(`  只由劇情腳本涵蓋（${scriptOnly.length}）：${showReq(scriptOnly, (r) => cover(coveredByScript, r).join('/'))}`);
  console.log(`  只由人工檢查涵蓋（${manualOnly.length}）：${showReq(manualOnly, (r) => cover(coveredByManual, r).join('/'))}`);
  console.log(`  腳本與人工檢查都有（${both.length}）：${showReq(both, (r) => `${cover(coveredByScript, r).join('/')}＋${cover(coveredByManual, r).join('/')}`)}`);
  console.log(`  沒有涵蓋（${neither.length}）：${neither.join('、') || '無'}`);
  console.log(`劇情腳本：${scenarioCount} 份，共 ${stepTotal} 步，其中標 via: ui 的 ${stepUi} 步（${stepTotal ? Math.round((stepUi / stepTotal) * 100) : 0}%）`);
  console.log(`待查證（TODO-VERIFY）出現在 ${todoVerify.length} 個檔案：${todoVerify.join('、') || '無'}`);
  console.log(`留給 Paul 填寫（TODO(Paul)）出現在 ${todoPaul.length} 個檔案：${todoPaul.join('、') || '無'}`);
  console.log('-'.repeat(60));

  const allFailures = categories.flatMap((c) => c.failures);
  const failedCategories = categories.filter((c) => c.failed > 0).length;
  if (allFailures.length > 0) {
    console.log(`失敗明細（${allFailures.length} 筆，一行一筆：檔案路徑[:行號]  [規則代號 規則名稱]  原因）`);
    for (const f of allFailures) console.log(formatFailure(f));
    console.log('-'.repeat(60));
    console.log(`結果：失敗。${categories.length} 類中有 ${failedCategories} 類未通過，共 ${allFailures.length} 筆。`);
    return 1;
  }
  console.log(`結果：全部通過（${categories.length} 類）。`);
  return 0;
}

let exitCode;
try {
  exitCode = await main();
} catch (e) {
  // 驗證腳本本身出錯時也要照同樣的格式印出，並以非 0 結束，不得被當成通過。
  console.log(formatFailure({ file: SELF, rule: 'internal-error', reason: `${e?.name ?? 'Error'}: ${oneLine(e?.message ?? e)}` }));
  exitCode = 2;
}
process.exit(exitCode);
