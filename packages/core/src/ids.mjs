// 可重現的識別字：ULID（時間 + 種子亂數）與「字首 + 流水號」。
// 亂數來源由呼叫端提供，引擎重啟時沿用同一個來源，才不會產生重複的 ULID。

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

// mulberry32：小而可重現的種子亂數。
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function ulid(timeMs, random) {
  let t = Math.floor(timeMs);
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[Math.floor(random() * 32)];
  return time + rand;
}

// a_0001、n_0001、r_0001、t_0001
export const localId = (prefix, n) => `${prefix}_${String(n).padStart(4, '0')}`;
export const localIdNumber = (id) => Number(String(id).split('_')[1]);
