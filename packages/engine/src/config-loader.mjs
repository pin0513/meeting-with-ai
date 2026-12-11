// 定義檔載入：內建預設 → 全域（設定目錄）→ 會議的 overrides/。規則見 docs/08-config-reference.md。
// 檔案不合法：該檔退回下一層的值，並記一筆錯誤（每個檔最多一筆，訊息列出全部原因）。
import path from 'node:path';
import YAML from 'yaml';
import { mergeLayers, sha256 } from '../../core/src/index.mjs';

// 定義檔的種類（docs/08 的總表，扣掉每場會議自己的 meeting.yaml、MEETING.md）。
// 這是引擎認得的檔案格式清單，不是使用者可改的行為；檔案的內容才是行為。
export const KINDS = [
  { match: /^app\.yaml$/, schema: 'config/app.schema.json', key: 'app' },
  { match: /^hotkeys\.yaml$/, schema: 'config/hotkeys.schema.json', key: 'hotkeys' },
  { match: /^quick-actions\.yaml$/, schema: 'config/quick-actions.schema.json', key: 'quick_actions_file' },
  { match: /^anchors\.yaml$/, schema: 'config/anchors.schema.json', key: 'anchors', extra: weightsSumToOne },
  { match: /^extensions\.yaml$/, schema: 'config/extensions.schema.json', key: 'extensions' },
  { match: /^env\.(darwin|win32|linux)\.yaml$/, schema: 'config/env.schema.json', key: 'env', platformOnly: true },
  { match: /^deck-profiles\/([a-z0-9-]+)\.yaml$/, schema: 'config/deck-profile.schema.json', dir: 'deck_profiles', idMustMatch: true },
  { match: /^agents\/([a-z0-9-]+)\.yaml$/, schema: 'config/agent.schema.json', dir: 'agents', idMustMatch: true },
  { match: /^roles\/([a-z0-9-]+)\.md$/, schema: 'config/role-frontmatter.schema.json', dir: 'roles', idMustMatch: true, markdown: true },
  { match: /^bots\/([a-z0-9-]+)\.yaml$/, schema: 'config/bot.schema.json', dir: 'bots', idMustMatch: true },
];

function weightsSumToOne(v) {
  const errs = [];
  const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
  if (v?.weights && Math.abs(sum(v.weights) - 1) > 1e-9) errs.push(`weights 總和是 ${sum(v.weights)}，應為 1`);
  if (v?.text_blend && Math.abs(sum(v.text_blend) - 1) > 1e-9) errs.push(`text_blend 總和是 ${sum(v.text_blend)}，應為 1`);
  return errs;
}

export const kindOf = (rel) => KINDS.find((k) => k.match.test(rel)) || null;

function parseFile(text, kind) {
  if (kind.markdown) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
    if (!m) throw new Error('缺少 frontmatter');
    return { ...YAML.parse(m[1]), body: (m[2] || '').trim() };
  }
  return YAML.parse(text);
}

function checkValue(schemas, kind, rel, value) {
  const errs = [];
  const forSchema = kind.markdown ? (({ body, ...fm }) => fm)(value || {}) : value;
  errs.push(...schemas.validate(kind.schema, forSchema));
  if (kind.extra) errs.push(...kind.extra(value));
  if (kind.idMustMatch) {
    const id = kind.match.exec(rel)[1];
    if (value?.id !== id) errs.push(`id 應等於檔名 ${id}`);
  }
  return errs;
}

// 讀一層。回傳 Map(rel → { value, errors, sha256 })
function readLayer(fs, schemas, dir, platform) {
  const out = new Map();
  if (!dir || !fs.exists(dir)) return out;
  for (const rel of fs.listFiles(dir)) {
    const kind = kindOf(rel);
    if (!kind) continue;
    if (kind.platformOnly && rel !== `env.${platform}.yaml`) continue;
    const text = fs.readText(path.join(dir, rel));
    let value = null;
    let errors = [];
    try { value = parseFile(text, kind); } catch (e) { errors = [`無法解析：${e.message.split('\n')[0]}`]; }
    out.set(rel, { value, errors, sha256: sha256(text), text });
  }
  return out;
}

// layers：[{ name: 'builtin'|'global'|'meeting', dir }]，依優先順序由低到高。
// 回傳 { config, files, errors, loaded }：
//   config：生效值；deck_profiles、agents、roles 是 id → 值
//   files：每個檔的生效來源（rel → { layer, valid, overridden, sha256 }）
//   loaded：實際讀入的檔案集合（I7 用）
export function loadConfig({ fs, schemas, layers, platform }) {
  const read = layers.map((l) => ({ ...l, files: readLayer(fs, schemas, l.dir, platform) }));
  const rels = new Set(read.flatMap((l) => [...l.files.keys()]));
  const config = { deck_profiles: {}, agents: {}, roles: {}, bots: {} };
  const files = {};
  const errors = [];
  const loaded = [];
  for (const rel of [...rels].sort()) {
    const kind = kindOf(rel);
    let effective;
    let source = null;
    let overridden = false;
    for (const l of read) {
      const f = l.files.get(rel);
      if (!f) continue;
      loaded.push({ file: rel, layer: l.name });
      // 覆寫層只寫要改的鍵：先合併，合併結果再驗證
      const candidate = l.name === 'meeting' && effective !== undefined && !f.errors.length ? mergeLayers(effective, f.value) : f.value;
      const errs = f.errors.length ? f.errors : checkValue(schemas, kind, rel, candidate);
      if (errs.length) {
        if (l.name !== 'builtin') errors.push({ file: rel, layer: l.name, message: `${rel}（${l.name}）不合法：${errs.join('；')}。這個檔退回使用${source ? `${source} 層` : '內建預設'}的值。` });
        else throw new Error(`內建預設 ${rel} 不合法：${errs.join('；')}`);
        continue;
      }
      if (l.name === 'meeting' && effective !== undefined) overridden = true;
      effective = candidate;
      source = l.name;
    }
    files[rel] = { layer: source ?? 'none', valid: !errors.some((e) => e.file === rel), overridden };
    if (effective === undefined) continue;
    if (kind.dir) config[kind.dir][kind.match.exec(rel)[1]] = effective;
    else config[kind.key] = effective;
  }
  config.quick_actions = config.quick_actions_file?.actions ?? [];
  return { config, files, errors, loaded };
}

// 設定目錄與 overrides 目錄的檔案雜湊，用來偵測 app 以外的程式改了哪些檔（模擬檔案監看）。
export function hashTree(fs, dir) {
  const out = {};
  if (!dir || !fs.exists(dir)) return out;
  for (const rel of fs.listFiles(dir)) if (kindOf(rel)) out[rel] = sha256(fs.readText(path.join(dir, rel)));
  return out;
}
