// 載入 specs/schemas 的全部 JSON Schema。引擎寫入每一筆事實、讀入每一份定義檔都以它驗證。
import fs from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const BASE = 'https://mwai.local/schemas/';

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else if (e.name.endsWith('.schema.json')) out.push(full);
  }
  return out;
}

const cache = new Map();

export function loadSchemas(schemasDir) {
  if (cache.has(schemasDir)) return cache.get(schemasDir);
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false });
  addFormats(ajv);
  const rels = [];
  for (const p of walk(schemasDir)) {
    const json = JSON.parse(fs.readFileSync(p, 'utf8'));
    const rel = path.relative(schemasDir, p).split(path.sep).join('/');
    rels.push(rel);
    ajv.addSchema({ ...json, $id: BASE + rel });
  }
  // M3C：全部 schema 在載入時就編譯。ajv 的 getSchema 第一次呼叫才編譯；放著不編，成本會落在
  // 第一次寫入某種事實的使用者動作上（rev.proposed 冷編譯 17～24 毫秒，S05 release 的上限是 50 毫秒）。
  const validators = new Map();
  for (const rel of rels) {
    const fn = ajv.getSchema(BASE + rel);
    if (fn) validators.set(rel, fn);
  }
  const api = {
    // 回傳錯誤字串陣列；空陣列表示通過
    validate(rel, data) {
      let fn = validators.get(rel);
      if (!fn) {
        fn = ajv.getSchema(BASE + rel);
        if (!fn) throw new Error(`找不到 schema：${rel}`);
        validators.set(rel, fn);
      }
      if (fn(data)) return [];
      return fn.errors.map((e) => `${e.instancePath || '/'} ${e.message}${e.params?.additionalProperty ? `：${e.params.additionalProperty}` : ''}${e.params?.allowedValue !== undefined ? `：${JSON.stringify(e.params.allowedValue)}` : ''}`);
    },
    has: (rel) => Boolean(ajv.getSchema(BASE + rel)),
    compiled: new Set(validators.keys()), // 載入時已編譯的 schema（相對路徑）
    catalog: JSON.parse(fs.readFileSync(path.join(schemasDir, 'event-catalog.json'), 'utf8')),
  };
  cache.set(schemasDir, api);
  return api;
}
