// FsPort、ClockPort、IdPort 的 Node 實作。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { seededRandom, ulid } from '../../../core/src/index.mjs';

export class WriteOutsideRoots extends Error {
  constructor(p) { super(`不允許寫入會議目錄與設定目錄以外的路徑：${p}`); this.code = 'write_denied'; }
}
export class LockHeld extends Error {
  constructor(p) { super(`會議目錄已有另一個引擎在寫入（${p}）`); this.code = 'lock_held'; }
}

// 同一個 Node 行程裡持有中的鎖。被強制終止的引擎（模擬）不會釋放鎖，下一個引擎以「持有者已不存在」接手。
const liveLocks = new Map(); // 鎖檔路徑 → 持有者 token

export function createNodeFs({ writeRoots }) {
  const roots = () => writeRoots.map((r) => path.resolve(r));
  const assertWritable = (p) => {
    const abs = path.resolve(p);
    if (!roots().some((r) => abs === r || abs.startsWith(r + path.sep))) throw new WriteOutsideRoots(abs);
  };
  return {
    addWriteRoot(r) { writeRoots.push(r); },
    exists: (p) => fs.existsSync(p),
    readText: (p) => fs.readFileSync(p, 'utf8'),
    readBytes: (p) => fs.readFileSync(p),
    size: (p) => fs.statSync(p).size,
    mkdirp(p) { assertWritable(p); fs.mkdirSync(p, { recursive: true }); },
    // mode：只有本人可讀寫的檔（例如連線 token）傳 0o600，暫存檔一建立就是這個權限
    writeAtomic(p, data, mode) {
      assertWritable(p);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
      if (mode) fs.chmodSync(tmp, mode);
      fs.renameSync(tmp, p);
    },
    append(p, text) {
      assertWritable(p);
      fs.appendFileSync(p, text);
    },
    truncate(p, size) { assertWritable(p); fs.truncateSync(p, size); },
    remove(p) { assertWritable(p); fs.rmSync(p, { force: true, recursive: true }); },
    listFiles(dir) {
      const out = [];
      const visit = (d, prefix) => {
        if (!fs.existsSync(d)) return;
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory()) visit(path.join(d, e.name), `${prefix}${e.name}/`);
          else out.push(`${prefix}${e.name}`);
        }
      };
      visit(dir, '');
      return out.sort();
    },
    lock(p) {
      assertWritable(p);
      const abs = path.resolve(p);
      if (liveLocks.has(abs)) throw new LockHeld(abs);
      if (fs.existsSync(abs)) {
        let holder = null;
        try { holder = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { holder = null; }
        if (holder && holder.pid !== process.pid && pidAlive(holder.pid)) throw new LockHeld(abs);
        // 其餘情況：持有者已不存在（強制終止後留下的鎖），接手
      }
      const token = randomUUID();
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, JSON.stringify({ pid: process.pid, token }));
      liveLocks.set(abs, token);
      return {
        release() {
          if (liveLocks.get(abs) === token) {
            liveLocks.delete(abs);
            fs.rmSync(abs, { force: true });
          }
        },
        // 模擬行程消失：鎖檔留著，但不再有持有者
        abandon() { if (liveLocks.get(abs) === token) liveLocks.delete(abs); },
      };
    },
  };
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// start：RFC 3339 字串，時區沿用它的位移（例如 +08:00）。虛擬時鐘每讀一次前進 1 毫秒，讓每筆事實的時間嚴格遞增。
export function createClock({ mode, start }) {
  const m = /([+-]\d{2}):?(\d{2})$|Z$/.exec(start);
  const offsetMin = m && m[1] ? Math.sign(Number(m[1])) * (Math.abs(Number(m[1])) * 60 + Number(m[2])) : 0;
  let now = Date.parse(start);
  const format = (ms) => {
    const d = new Date(ms + offsetMin * 60000);
    const iso = d.toISOString().replace('Z', '');
    const sign = offsetMin >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMin);
    return `${iso}${offsetMin === 0 ? 'Z' : `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`}`;
  };
  if (mode === 'real') return { nowMs: () => Date.now(), format, advance() {}, offsetMin };
  return {
    nowMs: () => (now += 1),
    peekMs: () => now,
    format,
    advance(ms) { now += ms; },
    offsetMin,
  };
}

export function createIds(seed) {
  const random = seededRandom(seed);
  return { random, ulidAt: (ms) => ulid(ms, random) };
}
