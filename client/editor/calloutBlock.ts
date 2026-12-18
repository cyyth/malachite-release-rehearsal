// Obsidian's callouts in the note (their kinds in calloutKinds.ts): a quote whose first line starts `[!kind]` is drawn
// as that kind's callout, its icon and colour, its first line the title (`[!tip]+ Title`: `+` or `-` makes it fold,
// `-` folded at first; a click on its icon folds or unfolds it, in the view only).
import type { Node } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { calloutKind } from "../../shared/reader/callouts.ts";
import { schema } from "../../shared/noteDocument.ts";

export const MARKER = /^\[!([\w-]+)\]$/;
/** The callout a block is, or null: its kind and whether it folds (`+`, `-`). */
export function calloutOf(n: Node): { kind: string; fold: "" | "+" | "-" } | null {
  const p = n.type === schema.nodes.blockquote ? n.firstChild : null,
    lit = p?.type === schema.nodes.paragraph ? p.firstChild : null;
  const m =
    lit && lit.type === schema.nodes.lit && lit.attrs.kind === "bracket" ? MARKER.exec(lit.attrs.src as string) : null;
  if (!m || !p) return null;
  const after = p.childCount > 1 && p.child(1).isText ? p.child(1).text! : "";
  return { kind: m[1], fold: (/^[+-]/.exec(after)?.[0] ?? "") as "" | "+" | "-" };
}

const key = new PluginKey<{ open: Set<number>; shut: Set<number> }>("callouts");
/** The view's folds: callouts opened or shut by a click, by their position (mapped as the note changes). */
export const toggleFold = (state: EditorState, pos: number, folded: boolean) => state.tr.setMeta(key, { pos, folded });

export const callouts = new Plugin<{ open: Set<number>; shut: Set<number> }>({
  key,
  state: {
    init: () => ({ open: new Set(), shut: new Set() }),
    apply(tr, v) {
      const map = (s: Set<number>) => new Set([...s].map((p) => tr.mapping.map(p)));
      const next = tr.docChanged ? { open: map(v.open), shut: map(v.shut) } : v;
      const m = tr.getMeta(key) as { pos: number; folded: boolean } | undefined;
      if (!m) return next;
      const open = new Set(next.open),
        shut = new Set(next.shut);
      if (m.folded) {
        shut.add(m.pos);
        open.delete(m.pos);
      } else {
        open.add(m.pos);
        shut.delete(m.pos);
      }
      return { open, shut };
    },
  },
  props: {
    decorations(state) {
      const folds = key.getState(state)!,
        out: Decoration[] = [];
      state.doc.descendants((n, pos) => {
        const c = calloutOf(n);
        if (!c) return n.type !== schema.nodes.paragraph;
        const k = calloutKind(c.kind),
          folded = c.fold && !folds.open.has(pos) && (c.fold === "-" || folds.shut.has(pos));
        out.push(
          Decoration.node(
            pos,
            pos + n.nodeSize,
            {
              class: `callout ${k.role} pm-callout${c.fold ? " folds" : ""}${folded ? " folded" : ""}`,
              "data-callout": k.kind,
            },
            { callout: true },
          ),
        );
        // the title: the first line, up to its first line break (the next lines of that paragraph are the body)
        const p = n.firstChild!,
          at = pos + 1;
        let end = p.content.size,
          title = "";
        p.forEach((ch, off, i) => {
          if (end === p.content.size && ch.type === schema.nodes.lit && ch.attrs.kind === "break") end = off;
          else if (end === p.content.size && i > 0) title += ch.textContent;
        });
        const untitled = !title.replace(/^[+-]?\s*/, "").trim();
        out.push(Decoration.node(at, at + p.nodeSize, { class: `pm-callout-first${untitled ? " untitled" : ""}` }));
        if (end > p.child(0).nodeSize)
          out.push(Decoration.inline(at + 1 + p.child(0).nodeSize, at + 1 + end, { class: "callout-title-text" }));
        if (end < p.content.size)
          out.push(Decoration.inline(at + 1 + end, at + 1 + p.content.size, { class: "pm-callout-body" }));
        // the fold's + or -: what it does shows (the marker's chevron), not the character
        if (c.fold)
          out.push(
            Decoration.inline(at + 1 + p.child(0).nodeSize, at + 2 + p.child(0).nodeSize, { class: "pm-fold-mark" }),
          );
        return true;
      });
      return DecorationSet.create(state.doc, out);
    },
  },
});
