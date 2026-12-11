// 雜湊與雜湊鏈。node:crypto 只做計算、不做 I/O，所以 core 可以用。
import { createHash } from 'node:crypto';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// 雜湊鏈的起點：第一筆的「前一筆 sum」。
// 依據：specs/meeting-template/events.sample.ndjson 前 5 行以這個起點重算全部相符（G2 的推定做法，見 packages/core/test/hash.test.mjs）。
export const GENESIS_SUM = '0000000000000000';

// sum = sha256(前一筆的 sum + 本筆去掉 sum 之後的 JSON 字串) 的前 16 個十六進位字元。
export function chainSum(prevSum, envelopeWithoutSum) {
  const body = typeof envelopeWithoutSum === 'string' ? envelopeWithoutSum : JSON.stringify(envelopeWithoutSum);
  return sha256((prevSum ?? GENESIS_SUM) + body).slice(0, 16);
}

// 鍵排序後的 JSON，用來算摘要，讓結果不受物件建立順序影響。
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
