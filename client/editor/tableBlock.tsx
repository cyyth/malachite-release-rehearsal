// A table in place: Malachite's grid, its cells edited where they are, Tab to the next, Enter down
// a column (on the last row, a new row); while the caret is in it, the table toolbar (TableBar: the size,
// + Row, + Column, the column's alignment, sort, the header, copy as tab-separated, delete), a column's edge dragged
// for its width, a spreadsheet's rows pasted in. On disk: pipeTable.ts's aligned GFM pipe table, its widths comment after.
import { keymap } from "prosemirror-keymap";
import type { Node } from "prosemirror-model";
import { Plugin, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { TableMap, addRowAfter, goToNextCell, isInTable, selectedRect, tableEditing } from "prosemirror-tables";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { registerBlock } from "./blocks.ts";
import { createRoot, type Root } from "react-dom/client";
import * as T from "../../shared/pipeTable.ts";
import { TableBar, type TableOptions } from "../SourceTableBar.tsx";
import { schema, tableNode, tableOf } from "../../shared/noteDocument.ts";
import { isClosed, liveKey } from "./livePlugin.ts";

const S = schema.nodes;
/** Whether the live note has no connection: its blocks are closed. */
const liveClosed = (state: EditorState) => !!liveKey.getState(state)?.closed;
/** The table the caret is in: [its position, the node], or null. */
function tableAt(state: EditorState): [number, Node] | null {
  const $f = state.selection.$from;
  for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === S.table) return [$f.before(d), $f.node(d)];
  return null;
}
/** Enter in a cell: the cell below; on the last row, a new row first. */
const down: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (liveClosed(state)) return true; // closed: no new row
  const rect = selectedRect(state);
  let st = state,
    tr = state.tr;
  if (rect.bottom >= rect.map.height) {
    addRowAfter(state, (t) => {
      tr = t;
    });
    st = state.apply(tr);
  }
  const r2 = selectedRect(st),
    map = TableMap.get(r2.table),
    cell = r2.tableStart + map.map[Math.min(rect.bottom, map.height - 1) * map.width + rect.left];
  dispatch?.(tr.setSelection(TextSelection.create(tr.doc, cell + 1 + st.doc.nodeAt(cell)!.content.size)));
  return true;
};
export const gridKeys = keymap({ Tab: goToNextCell(1), "Shift-Tab": goToNextCell(-1), Enter: down });
/** The table the caret is in shows its toolbar. */
export const gridPlugins = [
  tableEditing(),
  new Plugin({
    props: {
      decorations(state) {
        const at = tableAt(state);
        // the caret's cell in it too: a move to another cell redraws the toolbar for that cell's column and row
        const c = at && curOf(state);
        return at
          ? DecorationSet.create(state.doc, [
              Decoration.node(at[0], at[0] + at[1].nodeSize, {}, { gridOn: true, cell: `${c!.r}:${c!.c}` }),
            ])
          : DecorationSet.empty;
      },
    },
  }),
];

/** Toasts from a table's toolbar (a copy, a delete): the app's, once it gives them (BlockEditor's `say`). */
let say: TableOptions["say"] = () => {};
export const setGridSay = (f: TableOptions["say"]) => {
  say = f;
};
/** The caret's cell as pipeTable.ts counts it: the header row -1, the body rows from 0. */
function curOf(state: EditorState): { r: number; c: number } {
  if (!isInTable(state)) return { r: -1, c: 0 };
  const rect = selectedRect(state);
  return { r: rect.top - 1, c: rect.left };
}
/** The table at `at` made `t` (pipeTable.ts's model, so every edit the toolbar offers: sort, header, widths, a paste), one
 *  undo step, the caret then in the cell `cur` names. */
function commitTable(view: EditorView, at: number, t: T.Table, cur?: { r: number; c: number }) {
  const old = view.state.doc.nodeAt(at);
  if (!old || !view.editable || liveClosed(view.state)) return;
  const node = tableNode(t, old.attrs),
    tr = view.state.tr.replaceWith(at, at + old.nodeSize, node);
  const ri = Math.min(Math.max((cur?.r ?? -1) + 1, 0), node.childCount - 1),
    row = node.child(ri),
    ci = Math.min(cur?.c ?? 0, row.childCount - 1);
  let pos = at + 1;
  for (let i = 0; i < ri; i++) pos += node.child(i).nodeSize;
  pos += 1;
  for (let j = 0; j < ci; j++) pos += row.child(j).nodeSize;
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1 + row.child(ci).content.size)).scrollIntoView());
  view.focus();
}
/** A spreadsheet's rows pasted into a cell (a tab or a line break in the text): filled in from that cell, the table
 *  growing to hold them. */
export const gridPaste = new Plugin({
  props: {
    handlePaste(view, e) {
      const at = tableAt(view.state),
        grid = at && T.tsv(e.clipboardData?.getData("text/plain") ?? "");
      if (!at || !grid || !view.editable || liveClosed(view.state)) return false;
      const { r, c } = curOf(view.state),
        p = T.paste(tableOf(at[1]), r, c, grid),
        wide = Math.max(...grid.map((g) => g.length));
      commitTable(view, at[0], p.table, { r: r + grid.length - 1, c: c + wide - 1 }); // the caret in the last cell filled
      say("malachite.msg.table-pasted", {
        rows: grid.length,
        cols: wide,
        grew: p.rows || p.cols ? `the table grew by ${p.rows} rows and ${p.cols} columns · ` : "",
      });
      return true;
    },
  },
});

export class GridView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  bar: HTMLElement;
  wrap: HTMLElement;
  table: HTMLTableElement;
  cols: HTMLElement;
  grips: HTMLElement;
  node: Node;
  view: EditorView;
  getPos: () => number | undefined;
  root: Root;
  on = false;
  closed = false;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[] = []) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.dom = document.createElement("div");
    this.dom.className = "cm-table pm-grid";
    this.wrap = document.createElement("div");
    this.wrap.className = "tbw ed";
    // the toolbar (TableBar), the caret's cell its column and row
    this.bar = document.createElement("div");
    this.bar.className = "pm-tbar";
    this.bar.contentEditable = "false";
    this.root = createRoot(this.bar);
    this.table = document.createElement("table");
    this.table.className = "gt ed";
    this.cols = document.createElement("colgroup");
    this.contentDOM = document.createElement("tbody");
    this.table.append(this.cols, this.contentDOM);
    // each column's edge, dragged: its width (in characters), kept in the comment after the table
    this.grips = document.createElement("div");
    this.grips.className = "pm-grips";
    this.grips.contentEditable = "false";
    const box = document.createElement("div");
    box.className = "pm-tbox";
    box.append(this.table, this.grips);
    this.wrap.append(this.bar, box);
    this.dom.appendChild(this.wrap);
    this.draw(decorations);
  }
  model() {
    return tableOf(this.node);
  }
  commit = (t: T.Table, cur?: { r: number; c: number }) => {
    if (this.closed) return;
    const at = this.getPos();
    if (at !== undefined) commitTable(this.view, at, t, cur);
  };
  draw(decorations: readonly Decoration[]) {
    const t = this.model();
    this.closed = isClosed(decorations);
    // the columns' widths; a table without a header (all its header cells blank, as GFM writes it) shows none
    this.cols.replaceChildren(
      ...t.width.map((w) => {
        const c = document.createElement("col");
        if (w) c.style.width = `${w}ch`;
        return c;
      }),
    );
    this.table.classList.toggle("pm-nohead", !t.header);
    this.on = this.view.editable && !this.closed && decorations.some((d) => (d.spec as { gridOn?: boolean }).gridOn);
    this.wrap.classList.toggle("on", this.on);
    if (!this.on) {
      this.root.render(null);
      this.grips.replaceChildren();
      return;
    }
    const cur = curOf(this.view.state),
      at = this.getPos();
    this.root.render(
      <TableBar
        t={t}
        cur={{ r: Math.min(cur.r, t.rows.length - 1), c: Math.min(cur.c, t.head.length - 1) }}
        say={say}
        hint="Tab · Shift Tab · Enter"
        commit={this.commit}
        remove={() => {
          if (at === undefined || this.closed) return;
          const tr = this.view.state.tr.delete(at, at + this.node.nodeSize);
          this.view.dispatch(tr);
          this.view.focus();
        }}
      />,
    );
    requestAnimationFrame(() => this.placeGrips());
  }
  /** A grip on each column's right edge, from the first row's cells. */
  placeGrips() {
    if (!this.on || this.closed || !this.dom.isConnected) return;
    const first = this.contentDOM.querySelector("tr"),
      box = this.grips.parentElement!.getBoundingClientRect();
    if (!first) return;
    this.grips.replaceChildren(
      ...[...first.children].map((cell, c) => {
        const g = document.createElement("span"),
          r = cell.getBoundingClientRect();
        g.className = "rsz";
        g.title = "Drag to resize the column";
        g.style.left = `${r.right - box.left - 3}px`;
        g.onpointerdown = (e) => this.resize(e, c, cell as HTMLElement);
        return g;
      }),
    );
  }
  resize(e: PointerEvent, c: number, cell: HTMLElement) {
    if (this.closed) return;
    e.preventDefault();
    e.stopPropagation();
    const cs = getComputedStyle(cell),
      m = document.createElement("span");
    m.style.font = cs.font;
    m.textContent = "0".repeat(20);
    document.body.appendChild(m);
    const ch = m.getBoundingClientRect().width / 20;
    m.remove();
    const x0 = e.clientX,
      w0 = cell.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const t = this.model(),
      col = this.cols.children[c] as HTMLElement;
    let w = t.width[c],
      moved = false;
    // a press that doesn't move (4 px, as a handle's drag) is a click: nothing changes
    const mv = (ev: PointerEvent) => {
      if (this.closed || (!moved && Math.abs(ev.clientX - x0) < 4)) return;
      moved = true;
      w = Math.max(3, Math.round((w0 + ev.clientX - x0) / ch));
      col.style.width = `${w}ch`;
    };
    const up = () => {
      removeEventListener("pointermove", mv);
      removeEventListener("pointerup", up);
      if (!this.closed && moved && w !== t.width[c]) this.commit(T.setWidth(t, c, w), curOf(this.view.state));
    };
    addEventListener("pointermove", mv);
    addEventListener("pointerup", up);
  }
  update(node: Node, decorations: readonly Decoration[]) {
    if (node.type !== S.table) return false;
    this.node = node;
    this.draw(decorations);
    return true;
  }
  ignoreMutation(m: { target: globalThis.Node; type: string }) {
    return (
      this.bar.contains(m.target) ||
      this.grips.contains(m.target) ||
      this.cols.contains(m.target) ||
      m.target === this.cols ||
      (m.type === "attributes" && (m.target === this.wrap || m.target === this.table))
    );
  }
  stopEvent(e: Event) {
    return this.bar.contains(e.target as globalThis.Node) || this.grips.contains(e.target as globalThis.Node);
  }
  destroy() {
    const r = this.root;
    queueMicrotask(() => r.unmount());
  }
}

registerBlock({
  id: "table",
  label: "Table",
  group: "Insert",
  icon: "table",
  is: (n) => n.type === S.table,
  shortcut: "|",
  keys: "grid gfm",
  insert(view) {
    const cells = (header: boolean) =>
      [1, 2, 3].map((c) => (header ? S.table_header.create(null, schema.text(`Column ${c}`)) : S.table_cell.create()));
    const table = S.table.create(null, [
      S.table_row.create(null, cells(true)),
      S.table_row.create(null, cells(false)),
      S.table_row.create(null, cells(false)),
    ]);
    const { $from } = view.state.selection,
      para = $from.parent,
      at = $from.before();
    const tr = para.content.size
      ? view.state.tr.insert($from.after(), table)
      : view.state.tr.replaceWith(at, at + para.nodeSize, table);
    const start = (para.content.size ? $from.after() : at) + 3; // the first header cell's text
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start, start + "Column 1".length)));
    view.focus();
  },
});
