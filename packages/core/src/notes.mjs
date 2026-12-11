// 筆記檔（notes/<id>.md）的內容，完全由讀模型決定；同一個狀態永遠產生同一份位元組。
import YAML from 'yaml';

export function renderNoteFile(note) {
  const fm = {
    schema: 'mwai.note/1',
    id: note.id,
    kind: note.kind,
    anchor: note.anchor,
    slide: note.slide,
    author: note.author,
    version: note.version,
    status: note.status,
  };
  if (note.reply_to) fm.reply_to = note.reply_to;
  fm.created_seq = note.created_seq;
  fm.updated_seq = note.updated_seq;
  const body = typeof note.body === 'string' ? note.body : `（內容在 blobs/${note.body.blob}）`;
  return `---\n${YAML.stringify(fm, { lineWidth: 0 })}---\n\n${body}\n`;
}

export function noteFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  return m ? YAML.parse(m[1]) : null;
}

// 不產生 notes/ 檔案、也不算一般筆記的種類：會議記錄條目投影到 minutes.md；助手記憶由 app 轉存到工作目錄的 MEMORY.md（docs/19）
export const NON_NOTE_KINDS = new Set(['minutes', 'memory']);
export const isUserNote = (n) => !NON_NOTE_KINDS.has(n.kind);
export const notesWithFiles = (state) => Object.values(state.notes).filter(isUserNote);

// 筆記檔的內文（frontmatter 之後）。renderNoteFile 寫成「---…---\n\n內文\n」；外部編輯器加的行原樣保留，只去掉結尾空白。
export function noteBodyOf(text) {
  const m = /^---\n[\s\S]*?\n---\n/.exec(text);
  if (!m) return null;
  return text.slice(m[0].length).replace(/^\n/, '').replace(/\s+$/, '');
}
