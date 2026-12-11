// 工具定義（specs/tools/tool-surface.json）的載入與輸入驗證。
// app 啟動的 session 與經 MCP 接入的 session 用同一份定義（docs/07「工具（17 個）」），所以只在這裡驗一次。
import fs from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { sha256 } from '../../../core/src/index.mjs';

const cache = new Map();

export function loadToolSurface(specsDir) {
  const file = path.join(specsDir, 'tools', 'tool-surface.json');
  if (cache.has(file)) return cache.get(file);
  const text = fs.readFileSync(file, 'utf8');
  const surface = JSON.parse(text);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const tools = new Map();
  for (const t of surface.tools) tools.set(t.name, { ...t, validate: ajv.compile(t.input_schema) });
  const api = {
    sha256: sha256(text),
    names: [...tools.keys()],
    get: (name) => tools.get(name) ?? null,
    // 回傳錯誤字串陣列；空陣列表示通過
    check(name, args) {
      const t = tools.get(name);
      if (!t) return [`沒有工具 ${name}`];
      if (t.validate(args)) return [];
      return t.validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}${e.params?.additionalProperty ? `：${e.params.additionalProperty}` : ''}`);
    },
    isWrite: (name) => tools.get(name)?.access === 'write',
  };
  cache.set(file, api);
  return api;
}

// 工具執行失敗：code 進 ai.tool.called 的 error.code
export class ToolError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
