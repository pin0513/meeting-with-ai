// 劇情腳本的比對條件（specs/schemas/scenario.schema.json 的 matcher）。回傳 null 表示成立，否則回傳原因。
import { getPath } from '../config.mjs';

const OPS = new Set(['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'contains', 'matches', 'in', 'exists', 'length']);
const show = (v) => (v === undefined ? '（不存在）' : JSON.stringify(v));
const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function isOperatorObject(m) {
  return m !== null && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length > 0 && Object.keys(m).every((k) => OPS.has(k));
}

export function checkMatcher(actual, matcher) {
  if (!isOperatorObject(matcher)) {
    return deepEqual(actual ?? null, matcher) && actual !== undefined ? null : `應為 ${show(matcher)}，實際 ${show(actual)}`;
  }
  for (const [op, want] of Object.entries(matcher)) {
    let ok;
    switch (op) {
      case 'equals': ok = actual !== undefined && deepEqual(actual, want); break;
      case 'not_equals': ok = !deepEqual(actual, want); break;
      case 'gt': ok = typeof actual === 'number' && actual > want; break;
      case 'gte': ok = typeof actual === 'number' && actual >= want; break;
      case 'lt': ok = typeof actual === 'number' && actual < want; break;
      case 'lte': ok = typeof actual === 'number' && actual <= want; break;
      case 'contains':
        ok = Array.isArray(actual)
          ? (Array.isArray(want) ? want : [want]).every((w) => actual.some((a) => deepEqual(a, w)))
          : typeof actual === 'string' && (Array.isArray(want) ? want : [want]).every((w) => actual.includes(w));
        break;
      case 'matches': ok = typeof actual === 'string' && new RegExp(want).test(actual); break;
      case 'in': ok = want.some((w) => deepEqual(w, actual)); break;
      case 'exists': ok = (actual !== undefined && actual !== null) === want; break;
      case 'length': ok = (Array.isArray(actual) || typeof actual === 'string') && actual.length === want; break;
      default: ok = false;
    }
    if (!ok) return `${op} ${show(want)} 不成立，實際 ${show(actual)}`;
  }
  return null;
}

// where：{ 'data.to': matcher, ... }。路徑不存在而比對值是 null 時不算成立（null 要真的寫在事實裡）。
export function checkWhere(obj, where = {}) {
  for (const [path, m] of Object.entries(where)) {
    const reason = checkMatcher(getPath(obj, path), m);
    if (reason) return `${path}：${reason}`;
  }
  return null;
}
