// M3C：schema 在載入時就全部編譯，不在第一次寫入某種事實時才編譯。
// 原因（已量測）：rev.proposed 的 schema 冷編譯 17～24 毫秒，S05 release 那一步（上限 50 毫秒）第一次出現 rev.* 事實，
// 編譯成本落在使用者動作的路徑上；高負載下被放大就超時。編譯搬到引擎啟動（啟動沒有時間上限）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadSchemas, DEFAULT_SPECS_DIR } from '../src/index.mjs';

test('loadSchemas 之後每一份 schema 都已編譯，第一次驗證不再編譯', () => {
  const dir = path.join(DEFAULT_SPECS_DIR, 'schemas');
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.schema.json')).map((f) => f.split(path.sep).join('/')).sort();
  const s = loadSchemas(dir);
  assert.ok(files.length > 50, `schema 檔數量不對：${files.length}`);
  assert.deepEqual([...s.compiled].sort(), files);
});
