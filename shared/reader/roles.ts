// The roles a note marks keys and menu paths with (malachite#441), MyST-style, so GitHub reads them as plain inline code:
// `{kbd}`Ctrl Shift Enter`` is a pill for each key, `{menu}`Edit > Undo`` the items with › between them. One place says
// what a role's words are, for the page (render.ts), the search text (book.ts) and the editor's view.

/** A role's token: its name and the words in its code. */
export type Role = { type: "role"; raw: string; role: string; words: string };

/** The role markup in text: `{kbd}` or `{menu}` before a code span. */
export const ROLE = /\{(?:kbd|menu)\}(?=`)/g;

const KEY_SEP = /\s+|(?<=\S)\+(?=\S)/g;
const ITEM_SEP = /\s*[>›]\s*/g;

/** Where each key or item sits in a role's words: the gaps between its separators, trimmed, none empty. */
export function spansOf(role: string, words: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let at = 0;
  const add = (from: number, to: number) => {
    const t = words.slice(from, to),
      lead = t.length - t.trimStart().length;
    if (t.trim()) out.push({ from: from + lead, to: from + lead + t.trim().length });
  };
  for (const m of words.matchAll(role === "kbd" ? KEY_SEP : ITEM_SEP)) {
    add(at, m.index);
    at = m.index + m[0].length;
  }
  add(at, words.length);
  return out;
}

/** The keys of `{kbd}` words: apart at spaces, and at a + between two keys (`Ctrl+Z`); a + alone is a key. */
export const keysOf = (words: string): string[] => spansOf("kbd", words).map((s) => words.slice(s.from, s.to));

/** The items of `{menu}` words: apart at > (or ›), each trimmed. */
export const itemsOf = (words: string): string[] => spansOf("menu", words).map((s) => words.slice(s.from, s.to));

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A role as HTML: keys as `<kbd>` pills with a muted + between them, a menu path as pills with › between them. */
export function roleHtml(role: string, words: string): string {
  if (role === "kbd") {
    const keys = keysOf(words);
    if (!keys.length) return "";
    return `<span class="keys">${keys.map((k) => `<kbd class="kbd">${esc(k)}</kbd>`).join('<span class="role-sep">+</span>')}</span>`;
  }
  const items = itemsOf(words);
  if (!items.length) return "";
  return `<span class="menu-path">${items.map((k) => `<span class="kbd role-item">${esc(k)}</span>`).join('<span class="role-sep">›</span>')}</span>`;
}
