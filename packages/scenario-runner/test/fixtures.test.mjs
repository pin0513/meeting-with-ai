// 樣本與規格一致：設定樣本不會悄悄偏離 specs/config-defaults；卡帶符合格式、工具定義雜湊是最新的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSchemas, createAdapterFactory } from '../../engine/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const list = (dir) => {
  const out = [];
  const visit = (d, pre) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? visit(path.join(d, e.name), `${pre}${e.name}/`) : out.push(`${pre}${e.name}`); };
  visit(dir, '');
  return out.sort();
};

for (const [name, extra] of [['default', []], ['s16', ['agents/mock-alt.yaml']]]) {
  test(`fixtures/config/${name} = specs/config-defaults${extra.length ? ` + ${extra.join('、')}` : ''}`, () => {
    const spec = path.join(ROOT, 'specs/config-defaults');
    const fx = path.join(ROOT, 'fixtures/config', name);
    assert.deepEqual(list(fx), [...list(spec), ...extra].sort());
    for (const rel of list(spec)) assert.equal(fs.readFileSync(path.join(fx, rel), 'utf8'), fs.readFileSync(path.join(spec, rel), 'utf8'), rel);
  });
}

test('mock-alt.yaml 符合 agent schema', async () => {
  const YAML = (await import('yaml')).default;
  const s = loadSchemas(path.join(ROOT, 'specs/schemas'));
  assert.deepEqual(s.validate('config/agent.schema.json', YAML.parse(fs.readFileSync(path.join(ROOT, 'fixtures/config/s16/agents/mock-alt.yaml'), 'utf8'))), []);
});

// M4：mock 與其他接法同一個介面（start(spec) → session）。重播一輪，收集事件與工具呼叫。
function replayTurn(cassette, { role, ...msg }) {
  const a = createAdapterFactory({ cassettePath: path.join(ROOT, cassette) })({ adapter: 'mock' });
  const events = [];
  const calls = [];
  const s = a.start({ role, callTool: (tool, args) => { calls.push({ tool, args }); return { ok: true, result: {} }; } });
  s.onEvent((e) => events.push(e));
  s.send({ turn: 't_0001', role, prompt: '', ...msg });
  return { events, calls, stop: events.find((e) => e.type === 'completed')?.stop ?? null };
}

test('S16 的卡帶每一行符合 cassette schema，工具定義雜湊與 tool-surface.json 相同', () => {
  assert.equal(replayTurn('cassettes/s16.cassette.ndjson', { trigger: 'ai.asked', role: 'responder', quick_action: 'risk' }).stop, 'end');
});

test('M4：每一捲卡帶都符合 cassette schema，工具定義雜湊與目前的 tool-surface.json 相同', () => {
  const dir = path.join(ROOT, 'cassettes');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson'));
  assert.ok(files.length >= 6, `卡帶只有 ${files.length} 捲`);
  for (const f of files) assert.doesNotThrow(() => createAdapterFactory({ cassettePath: path.join(dir, f) })({ adapter: 'mock' }), f);
});

test('做壞的卡帶：工具定義雜湊過期時以「需要重錄」失敗', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-cassette-'));
  try {
    const p = path.join(tmp, 'x.ndjson');
    fs.writeFileSync(p, fs.readFileSync(path.join(ROOT, 'cassettes/s16.cassette.ndjson'), 'utf8').replace(/"tool_surface_sha256":"[0-9a-f]{64}"/, `"tool_surface_sha256":"${'0'.repeat(64)}"`));
    assert.throws(() => createAdapterFactory({ cassettePath: p })({ adapter: 'mock' }), /需要重錄/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('fixtures/config/with-faulty-extension = default，只多一個故障擴充（extensions.yaml 多一筆、extensions/ 多一個檔）', async () => {
  const YAML = (await import('yaml')).default;
  const def = path.join(ROOT, 'fixtures/config/default');
  const fx = path.join(ROOT, 'fixtures/config/with-faulty-extension');
  assert.deepEqual(list(fx), [...list(def), 'extensions/faulty-sleep-throw.mjs'].sort());
  for (const rel of list(def).filter((r) => r !== 'extensions.yaml')) assert.equal(fs.readFileSync(path.join(fx, rel), 'utf8'), fs.readFileSync(path.join(def, rel), 'utf8'), rel);
  const a = YAML.parse(fs.readFileSync(path.join(def, 'extensions.yaml'), 'utf8'));
  const b = YAML.parse(fs.readFileSync(path.join(fx, 'extensions.yaml'), 'utf8'));
  assert.deepEqual(b.extensions.slice(0, -1), a.extensions);
  assert.equal(b.extensions.at(-1).id, 'test.faulty-sleep-throw');
  const s = loadSchemas(path.join(ROOT, 'specs/schemas'));
  assert.deepEqual(s.validate('config/extensions.schema.json', b), []);
});

test('S07 的卡帶每一行符合 cassette schema，工具定義雜湊與 tool-surface.json 相同', () => {
  const r = replayTurn('cassettes/s07.cassette.ndjson', { trigger: 'ai.asked', role: 'editor', prompt: '把這個數字改成「逾期 12 件（含上週延續 5 件）」' });
  assert.equal(r.stop, 'end');
  assert.equal(r.calls[0].tool, 'rev_propose');
});
