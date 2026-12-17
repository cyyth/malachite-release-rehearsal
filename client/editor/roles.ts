// {kbd}`Ctrl Z` and {menu}`Edit > Undo` in the editor (malachite#441): the note keeps its text as written (what GitHub
// reads as plain inline code); the view draws each key or item as a pill, a muted + between keys, and the role's name
// small and muted before them. One place (shared/reader/roles.ts) says what the words are.
import { Mark, type Node } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { spansOf } from "../../shared/reader/roles.ts";
import { schema } from "../../shared/noteDocument.ts";

/** The role before a code span, as the text before it ends: `{kbd}` or `{menu}`. */
const BEFORE = /\{(kbd|menu)\}$/;

/** What the view draws for the roles in a document: ranges (document positions) of a role's name, its code span, its
 *  keys or items, and a `+` to draw between two keys. */
export type RoleView = {
  tag: { from: number; to: number };
  code: { from: number; to: number };
  items: { from: number; to: number }[];
  /** What lies between two items: its spaces (drawn with no width) and its separator characters (+ or >, drawn
   *  with room on both sides); `plus` where a + is to be drawn because the words only have spaces there. */
  gaps: { spaces: { from: number; to: number }[]; marks: { from: number; to: number }[]; plus?: number }[];
};

export function roleViews(doc: Node): RoleView[] {
  const out: RoleView[] = [],
    code = schema.marks.code;
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    let before: { text: string; from: number; marks: readonly Mark[] } | undefined;
    block.forEach((n, off) => {
      const at = pos + 1 + off,
        isCode = n.isText && n.marks.some((m) => m.type === code),
        // the role and its code in the same emphasis or link, as the reader reads them
        same =
          before &&
          Mark.sameSet(
            before.marks,
            n.marks.filter((x) => x.type !== code),
          ),
        m = before && isCode && same ? BEFORE.exec(before.text) : null;
      if (m && before) {
        const role = m[1],
          words = n.text ?? "",
          items = spansOf(role, words).map((s) => ({ from: at + s.from, to: at + s.to }));
        out.push({
          tag: { from: before.from + before.text.length - m[0].length, to: before.from + before.text.length },
          code: { from: at, to: at + n.nodeSize },
          items,
          gaps: items.slice(1).map((next, i) => {
            const from = items[i].to,
              gap: RoleView["gaps"][number] = { spaces: [], marks: [] };
            for (let k = from; k < next.from; k++) {
              const ch = words[k - at],
                r = { from: k, to: k + 1 };
              (/\s/.test(ch) ? gap.spaces : gap.marks).push(r);
            }
            if (role === "kbd" && !gap.marks.length) gap.plus = next.from;
            return gap;
          }),
        });
      }
      before = n.isText && !isCode ? { text: n.text ?? "", from: at, marks: n.marks } : undefined;
    });
    return false;
  });
  return out;
}

const sep = () => {
  const s = document.createElement("span");
  s.className = "role-sep";
  s.textContent = "+";
  return s;
};

export const rolesKey = new PluginKey<DecorationSet>("roles");
/** The roles drawn as pills; the text is untouched, so a caret in it edits it as written. */
export const roles = new Plugin<DecorationSet>({
  key: rolesKey,
  state: {
    init: (_, st) => find(st.doc),
    apply: (tr, set, _, st) => (tr.docChanged ? find(st.doc) : set),
  },
  props: { decorations: (st) => rolesKey.getState(st) },
});

function find(doc: Node): DecorationSet {
  const out: Decoration[] = [];
  for (const v of roleViews(doc)) {
    out.push(Decoration.inline(v.tag.from, v.tag.to, { class: "role-tag" }));
    out.push(Decoration.inline(v.code.from, v.code.to, { class: "role-code" }));
    for (const i of v.items) out.push(Decoration.inline(i.from, i.to, { class: "kbd role-pill" }));
    for (const g of v.gaps) {
      for (const r of g.spaces) out.push(Decoration.inline(r.from, r.to, { class: "role-gap" }));
      for (const r of g.marks) out.push(Decoration.inline(r.from, r.to, { class: "role-sep" }));
      if (g.plus !== undefined) out.push(Decoration.widget(g.plus, sep, { side: -1, ignoreSelection: true }));
    }
  }
  return DecorationSet.create(doc, out);
}
