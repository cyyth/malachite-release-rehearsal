// A snippet's code coloured as the editor colours it (CodeMirror's highlighting): its
// language's grammar, the user's editor theme (the kit's highlightRanges). Each code block's tokens are kept by its
// node, so a keystroke colours again only the block it changed.
import { LANGUAGES, highlightRanges, type EditorPalette } from "@paperboatlab/ui/editor";
import type { Node } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { schema } from "../../shared/noteDocument.ts";

/** A fence's language by its name, a file ending or a whole name (julia, jl, py, toml, …), or none. */
const languageOf = (params: string) => {
  const id = params.split(/\s/)[0].toLowerCase();
  return id ? LANGUAGES.find((l) => l.id === id || l.extensions.includes(id) || l.names?.includes(id)) : undefined;
};

export const highlightKey = new PluginKey<DecorationSet>("code-highlight");
/** The code blocks highlighted with `palette()` (the app's editor theme now); a `highlightKey` meta draws them again. */
export function codeHighlight(palette: () => EditorPalette | undefined) {
  let cache = new WeakMap<Node, { from: number; to: number; cls: string }[]>(),
    was: EditorPalette | undefined;
  const find = (doc: Node) => {
    const p = palette(),
      out: Decoration[] = [];
    if (!p) return DecorationSet.empty;
    if (p !== was) {
      cache = new WeakMap();
      was = p;
    }
    doc.descendants((n, pos) => {
      if (n.type !== schema.nodes.code_block) return true;
      const lang = languageOf(n.attrs.params as string);
      if (!lang) return false;
      let r = cache.get(n);
      if (!r) cache.set(n, (r = highlightRanges(n.textContent, lang, p)));
      for (const t of r) out.push(Decoration.inline(pos + 1 + t.from, pos + 1 + t.to, { class: t.cls }));
      return false;
    });
    return DecorationSet.create(doc, out);
  };
  return new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: (_, st) => find(st.doc),
      apply: (tr, set, _, st) => (tr.docChanged || tr.getMeta(highlightKey) ? find(st.doc) : set),
    },
    props: { decorations: (st) => highlightKey.getState(st) },
  });
}
