// 設定的分層合併與範本代換。規則見 docs/08-config-reference.md：物件逐鍵合併，純量與清單整個取代。
export function mergeLayers(base, override) {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) out[k] = mergeLayers(base[k], v);
  return out;
}
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// {{a.b}} 代換成 vars 的值；沒有的變數代換成空字串。
export function renderTemplate(template, vars) {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const v = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), vars);
    return v == null ? '' : String(v);
  });
}

// 範本的字面段落（變數以外的文字），I13 用它檢查送出的 prompt 確實由範本產生。
export const templateLiterals = (template) => template.split(/\{\{\s*[\w.]+\s*\}\}/).filter((s) => s.length > 0);

export function promptFromTemplate(prompt, template) {
  let at = 0;
  for (const lit of templateLiterals(template)) {
    const i = prompt.indexOf(lit, at);
    if (i < 0) return false;
    at = i + lit.length;
  }
  return true;
}

export function getPath(obj, path) {
  if (path === '' || path == null) return obj;
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj, path, value) {
  const keys = String(path).split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = value;
}
