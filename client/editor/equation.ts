// The equation block in place: drawn while the caret is elsewhere; a click (or the caret arriving)
// opens it where it is, its LaTeX on top and the drawn equation below, redrawn as you type. Esc, a click away or
// the arrows out close it; one left empty goes. The TeX is the block's own text, so typing in it undoes as typing.
import { loadMath, mathHtml, mathLoaded } from "@paperboatlab/ui";
import { keymap } from "prosemirror-keymap";
import type { Node } from "prosemirror-model";
import { Plugin, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { registerBlock } from "./blocks.ts";
import { GapCursor, gapValid } from "./gap.ts";
import { isClosed } from "./livePlugin.ts";
import { schema } from "../../shared/noteDocument.ts";

const M = schema.nodes.math_block;
/** KaTeX into `el`, now or once it has loaded. */
export function drawMath(el: HTMLElement, tex: string, display: boolean) {
  el.innerHTML = tex.trim() ? mathHtml(tex, display) : '<span class="pm-math-empty">An equation: type its LaTeX</span>';
  if (tex.trim() && !mathLoaded())
    void loadMath().then(
      (r) => {
        if (el.isConnected) el.innerHTML = r(tex, display);
      },
      () => {},
    );
}
/** The equation block the selection is in, as [from, node], or null. */
const editingIn = (state: EditorState): [number, Node] | null => {
  const $f = state.selection.$from;
  return $f.parent.type === M ? [$f.before(), $f.parent] : null;
};

const editing = (decorations: readonly Decoration[]) =>
  decorations.some((d) => (d.spec as { editing?: boolean }).editing);

export class EquationView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  preview: HTMLElement;
  node: Node;
  closed = false;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[] = []) {
    this.node = node;
    this.view = view;
    this.closed = isClosed(decorations);
    this.dom = document.createElement("div");
    this.dom.className = "pm-math";
    const src = document.createElement("div");
    src.className = "pm-math-src";
    src.setAttribute("aria-label", "LaTeX");
    this.contentDOM = document.createElement("code");
    src.appendChild(this.contentDOM);
    this.preview = document.createElement("div");
    this.preview.className = "pm-math-block";
    this.preview.contentEditable = "false";
    this.dom.append(src, this.preview);
    drawMath(this.preview, node.textContent, true);
    this.dom.classList.toggle("pm-editing", view.editable && !this.closed && editing(decorations)); // made with the caret in it ('/' Equation)
    // a click on the drawn equation opens it: the caret into its TeX, at the end
    this.preview.addEventListener("mousedown", (e) => {
      const at = getPos();
      if (at === undefined || !view.editable || this.closed || this.dom.classList.contains("pm-editing")) return; // read-only or closed: drawn only
      e.preventDefault();
      this.dom.classList.add("pm-editing");
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + 1 + this.node.content.size)));
      view.focus();
    });
  }
  update(node: Node, decorations: readonly Decoration[]) {
    if (node.type !== M) return false;
    if (node.textContent !== this.node.textContent) drawMath(this.preview, node.textContent, true);
    this.node = node;
    this.closed = isClosed(decorations);
    this.dom.classList.toggle("pm-editing", this.view.editable && !this.closed && editing(decorations));
    return true;
  }
  /** A press on the drawn equation is ours (it opens it), not ProseMirror's (which would select the node). */
  stopEvent(e: Event) {
    return (
      e.type === "mousedown" &&
      this.preview.contains(e.target as globalThis.Node) &&
      !this.dom.classList.contains("pm-editing")
    );
  }
  view: EditorView;
  ignoreMutation(m: { target: globalThis.Node; type: string }) {
    return !this.contentDOM.contains(m.target) && m.type !== "selection";
  }
}

/** Out of the equation: the caret on the line after it (or before it), else the gap cursor there (no line before a
 *  table, a snippet, an embed, or at the note's end); else a new empty line, which writes nothing unless typed in. */
const leave =
  (dir: 1 | -1): Command =>
  (state, dispatch) => {
    const at = editingIn(state);
    if (!at) return false;
    if (dispatch) {
      const [from, node] = at,
        tr = state.tr;
      let pos = dir > 0 ? from + node.nodeSize : from;
      const next = dir > 0 ? state.doc.resolve(pos).nodeAfter : state.doc.resolve(pos).nodeBefore;
      // a line to land on (an empty one writes nothing), no undo step of its own: Ctrl Z then takes back what was typed
      if (!next?.isTextblock && gapValid(state.doc.resolve(pos))) {
        dispatch(tr.setSelection(new GapCursor(state.doc.resolve(pos))).scrollIntoView());
        return true;
      }
      if (!next?.isTextblock) {
        tr.insert(pos, schema.nodes.paragraph.create()).setMeta("addToHistory", false);
        pos += 1;
      } else pos = dir > 0 ? pos + 1 : pos - 1;
      dispatch(tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView());
    }
    return true;
  };
/** ↓ on the equation's last line, ↑ on its first: out of it. */
const edge =
  (dir: 1 | -1): Command =>
  (state, dispatch) => {
    const at = editingIn(state),
      { $head } = state.selection;
    if (!at) return false;
    const text = at[1].textContent,
      off = $head.parentOffset;
    if (dir > 0 ? text.indexOf("\n", off) >= 0 : text.lastIndexOf("\n", off - 1) >= 0) return false;
    return leave(dir)(state, dispatch);
  };

/** The equation being edited is marked (its source shows); one left empty, the caret gone, is removed. */
export const equationPlugin = new Plugin({
  props: {
    decorations(state) {
      const at = editingIn(state);
      return at
        ? DecorationSet.create(state.doc, [Decoration.node(at[0], at[0] + at[1].nodeSize, {}, { editing: true })])
        : DecorationSet.empty;
    },
  },
  appendTransaction(trs, old, state) {
    if (!trs.some((t) => t.selectionSet || t.docChanged)) return null;
    const was = editingIn(old);
    if (!was || editingIn(state)?.[1] === state.doc.nodeAt(trs.reduce((p, t) => t.mapping.map(p), was[0]))) return null;
    const pos = trs.reduce((p, t) => t.mapping.map(p), was[0]),
      n = state.doc.nodeAt(pos);
    if (n?.type === M && !n.textContent.trim()) return state.tr.delete(pos, pos + n.nodeSize);
    return null;
  },
});
export const equationKeys = keymap({ Escape: leave(1), ArrowDown: edge(1), ArrowUp: edge(-1) });

registerBlock({
  id: "math",
  label: "Equation",
  group: "Math & code",
  icon: "equation",
  is: (n) => n.type === schema.nodes.math_block,
  shortcut: "$$",
  keys: "latex math formula tex",
  insert(view) {
    const { $from } = view.state.selection,
      para = $from.parent,
      at = $from.before();
    // the empty line it was asked on becomes the equation; else it goes under the line
    const tr = para.content.size
      ? view.state.tr.insert($from.after(), M.create())
      : view.state.tr.replaceWith(at, at + para.nodeSize, M.create());
    const pos = para.content.size ? $from.after() : at;
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)));
    view.focus();
  },
});
