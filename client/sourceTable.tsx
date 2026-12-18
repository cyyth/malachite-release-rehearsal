// A table in the source: the note's pipe text, with the cell under the cursor marked and the same toolbar as
// Blocks' above the table while the cursor is in it. Tab, Shift Tab and Enter go to the next cell, the one before and
// the one below (a row more past the end), and write the table back aligned; so does every key of the toolbar.
import { Prec, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from "@codemirror/view";
import { createRoot, type Root } from "react-dom/client";
import * as T from "../shared/pipeTable.ts";
import { TableBar, write, type TableOptions } from "./SourceTableBar.tsx";

type At = { from: number; to: number; first: number; text: string; r: number; c: number };

/** The table the cursor is in: its text, its first line, and the cell (r -1 is the header row). */
function tableAt(state: EditorState): At | null {
  if (state.readOnly) return null;
  const head = state.selection.main.head,
    line = state.doc.lineAt(head);
  if (!line.text.includes("|")) return null;
  const lines = state.doc.toString().split("\n");
  const t = T.findTables(lines).find((x) => x.from + 1 <= line.number && line.number <= x.to + 1);
  const k = t ? line.number - 1 - t.from : 1;
  if (!t || k === 1) return null; // the delimiter row
  const from = state.doc.line(t.from + 1).from,
    to = state.doc.line(t.to + 1).to;
  return {
    from,
    to,
    first: t.from + 1,
    text: state.sliceDoc(from, to),
    r: k === 0 ? -1 : k - 2,
    c: T.cellAt(line.text, head - line.from),
  };
}

const roots = new WeakMap<HTMLElement, Root>();
class Bar extends WidgetType {
  readonly at: At;
  readonly o: TableOptions;
  constructor(at: At, o: TableOptions) {
    super();
    this.at = at;
    this.o = o;
  }
  eq(w: Bar) {
    return w.at.text === this.at.text && w.at.r === this.at.r && w.at.c === this.at.c;
  }
  private draw(el: HTMLElement, view: EditorView) {
    const t = T.parseTable(this.at.text.split("\n"));
    roots.get(el)!.render(
      <TableBar
        t={t}
        cur={{ r: this.at.r, c: this.at.c }}
        say={this.o.say}
        hint="Tab · Shift Tab · Enter"
        commit={(n, next) => {
          commitText(view, n, next ?? { r: this.at.r, c: this.at.c });
          view.focus();
        }}
        remove={() => {
          const a = tableAt(view.state);
          if (a)
            view.dispatch({
              changes: { from: a.from, to: Math.min(a.to + 1, view.state.doc.length) },
              userEvent: "delete.table",
            });
          view.focus();
        }}
      />,
    );
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "cm-tbar";
    roots.set(el, createRoot(el));
    this.draw(el, view);
    return el;
  }
  updateDOM(el: HTMLElement, view: EditorView) {
    if (!roots.has(el)) return false;
    this.draw(el, view);
    return true;
  }
  destroy(el: HTMLElement) {
    const r = roots.get(el);
    roots.delete(el);
    queueMicrotask(() => r?.unmount());
  }
  ignoreEvent() {
    return true;
  }
}

/** The table at the cursor written back aligned as `n`, the cursor at the end of the cell `next`'s text. */
function commitText(view: EditorView, n: T.Table, next: { r: number; c: number }) {
  const a = tableAt(view.state);
  if (!a) return;
  write(view, a.from, a.text, T.formatTable(n));
  const line = view.state.doc.line(a.first + (next.r < 0 ? 0 : next.r + 2)),
    // the cursor past a long row's last column: its words are in that column now
    [, end] = T.cellSpan(line.text, Math.min(next.c, n.head.length - 1));
  view.dispatch({ selection: { anchor: line.from + end } });
}

/** Tab, Shift Tab, Enter in a table: the next cell, the one before, the one below; past the end a row more. */
function step(view: EditorView, dr: number, dc: number): boolean {
  const a = tableAt(view.state);
  if (!a) return false;
  const t = T.parseTable(a.text.split("\n")),
    R = t.rows.length,
    C = t.head.length,
    top = t.header ? -1 : 0;
  let { r, c } = a;
  if (dc) {
    c += dc;
    if (c >= C) {
      c = 0;
      r++;
    }
    if (c < 0) {
      c = C - 1;
      r--;
    }
  } else r += dr;
  if (r < top) return true;
  commitText(view, r >= R ? T.insertRow(t, R) : t, { r, c });
  return true;
}

/** The source's tables (pass with the note's source editor, memoised). */
export function tableEdit(o: TableOptions): Extension {
  const field = StateField.define<{ at: At | null; deco: DecorationSet }>({
    create: (s) => deco(s, o),
    update: (v, tr) => (tr.docChanged || tr.selection ? deco(tr.state, o) : v),
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
  return [
    field,
    Prec.high(
      keymap.of([
        { key: "Tab", run: (v) => step(v, 0, 1) },
        { key: "Shift-Tab", run: (v) => step(v, 0, -1) },
        { key: "Enter", run: (v) => step(v, 1, 0) },
      ]),
    ),
  ];
}

function deco(state: EditorState, o: TableOptions): { at: At | null; deco: DecorationSet } {
  const at = tableAt(state);
  if (!at) return { at, deco: Decoration.none };
  const line = state.doc.lineAt(state.selection.main.head),
    [a, b] = T.cellSpan(line.text, at.c);
  return {
    at,
    deco: Decoration.set(
      [
        Decoration.widget({ widget: new Bar(at, o), block: true, side: -1 }).range(at.from),
        Decoration.mark({ class: "cm-tcell" }).range(
          line.from + Math.max(0, a - 1),
          line.from + Math.min(line.length, b + 1),
        ),
      ],
      true,
    ),
  };
}
