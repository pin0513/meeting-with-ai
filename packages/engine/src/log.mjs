// events.ndjson：唯一事實來源。只增不改、單一寫入者、seq 連續、每行帶雜湊鏈。
//
// 「完整的行」定義為以 LF 結尾的行。尾端沒有 LF 的那一段一律視為寫到一半，開啟時截掉。
// 一個 intent 產生的多筆事實以 batch 標示；尾端若只剩半組 batch，也一起截掉（docs/03 保證 4：批次原子性）。
import { chainSum, GENESIS_SUM } from '../../core/src/index.mjs';

export class LogCorrupt extends Error {
  constructor(msg) { super(`記錄檔損毀：${msg}`); this.code = 'log_corrupt'; }
}

// 檢查一份記錄檔的文字。回傳：完整的事實、可保留的位元組長度、截掉的原因、違反 I3 的項目。
export function inspectLog(text, { validateEnvelope } = {}) {
  const problems = [];
  const facts = [];
  let goodBytes = 0;
  let pos = 0;
  let prevSum = GENESIS_SUM;
  let tail = null;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) { tail = { reason: 'incomplete_line', from: pos }; break; }
    const line = text.slice(pos, nl);
    let f;
    try { f = JSON.parse(line); } catch {
      problems.push(`第 ${facts.length + 1} 行不是合法的 JSON`);
      break;
    }
    if (f.seq !== facts.length + 1) problems.push(`seq 不連續：第 ${facts.length + 1} 行的 seq 是 ${f.seq}`);
    const { sum, ...rest } = f;
    if (chainSum(prevSum, rest) !== sum) problems.push(`雜湊鏈在 seq ${f.seq} 斷開`);
    if (validateEnvelope) for (const e of validateEnvelope(f)) problems.push(`seq ${f.seq}：${e}`);
    prevSum = sum;
    facts.push(f);
    pos = nl + 1;
    goodBytes = Buffer.byteLength(text.slice(0, pos));
  }
  // 半組 batch：退回到這組的第一筆之前
  const last = facts[facts.length - 1];
  if (last?.batch && last.batch.i < last.batch.n) {
    const keep = facts.length - last.batch.i;
    const keptFacts = facts.slice(0, keep);
    const keptText = keptFacts.map((x) => `${JSON.stringify(x)}\n`).join('');
    return { facts: keptFacts, goodBytes: Buffer.byteLength(keptText), tail: { reason: 'partial_batch' }, problems, totalBytes: Buffer.byteLength(text) };
  }
  return { facts, goodBytes, tail, problems, totalBytes: Buffer.byteLength(text) };
}

export class EventLog {
  constructor({ fs, file }) {
    this.fs = fs;
    this.file = file;
    this.facts = [];
    this.lastSum = GENESIS_SUM;
  }

  // 開啟並修復尾端。回傳被截掉的位元組數。
  open({ validateEnvelope } = {}) {
    if (!this.fs.exists(this.file)) return { truncated: 0, created: true };
    const r = inspectLog(this.fs.readText(this.file), { validateEnvelope });
    if (r.problems.length) throw new LogCorrupt(r.problems.join('；'));
    let truncated = 0;
    if (r.goodBytes < r.totalBytes) {
      truncated = r.totalBytes - r.goodBytes;
      this.fs.truncate(this.file, r.goodBytes);
      // 截斷之後再量一次：沒有生效就不開，避免把新的事實接在半行後面
      if (this.fs.size(this.file) !== r.goodBytes) throw new LogCorrupt(`尾端的 ${truncated} 個位元組截不掉`);
    }
    this.facts = r.facts;
    this.lastSum = r.facts.length ? r.facts[r.facts.length - 1].sum : GENESIS_SUM;
    return { truncated, created: false };
  }

  get head() { return this.facts.length; }

  // envelopes：還沒有 seq 與 sum 的封包（鍵的順序依封包 schema）。一次 append 寫入，失敗時記憶體狀態不變。
  append(envelopes) {
    let prev = this.lastSum;
    const out = [];
    let text = '';
    envelopes.forEach((e, i) => {
      const withSeq = { v: e.v, seq: this.facts.length + i + 1, ...e };
      const sum = chainSum(prev, withSeq);
      const fact = { ...withSeq, sum };
      prev = sum;
      out.push(fact);
      text += `${JSON.stringify(fact)}\n`;
    });
    this.fs.append(this.file, text);
    this.facts.push(...out);
    this.lastSum = prev;
    return out;
  }
}
