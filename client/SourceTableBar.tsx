// A note's tables in its source (Ctrl K › Edit source): the toolbar the table under the caret shows (TableBar,
// for sourceTable.tsx), the writes it makes through the editor (so Ctrl Z is the editor's), and a new table.
import type { MessageId, Values } from "../shared/messages.ts";
import type { EditorView } from "@codemirror/view";
import { Key, Menu, type MenuEntry } from "@paperboatlab/ui";
import { useState } from "react";
import * as T from "../shared/pipeTable.ts";

export type TableOptions = {
  /** A cell's Markdown as HTML (links, code, emphasis), for the cells not being typed in. */
  inline: (md: string) => string;
  /** A toast (a paste, a copy) or why the table can't be edited, as the catalogue says it (shared/messages.ts). */
  say: (id: MessageId, values?: Values) => void;
  /** Why the note can't be changed (an example), for a click on its table. */
  locked: () => string | undefined;
};

type Cur = { r: number; c: number };
/** A cell to focus once its table is drawn (a table just inserted, a grid drawn again after an edit). */

/** The table's text into the editor, as the smallest change, so the caret and the history map through it. */
/** `event`: a key typed in a cell is "input.type.table", which CodeMirror's history joins like typed text; a row,
 *  a column, a sort or a paste is one step of its own. */
export function write(view: EditorView, from: number, old: string, next: string, event = "input.table") {
  if (old === next) return;
  let a = 0,
    b = 0;
  while (a < old.length && a < next.length && old[a] === next[a]) a++;
  while (b < old.length - a && b < next.length - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
  view.dispatch({
    changes: { from: from + a, to: from + old.length - b, insert: next.slice(a, next.length - b) },
    userEvent: event,
  });
}

/** The toolbar over a table while a cell has the focus (in the note's source): its size, a row or a column
 *  more, the column's alignment, sort (again: reversed), the header, and ⋮ (rows, columns, a copy, delete). */
export function TableBar({
  t,
  cur,
  commit,
  remove,
  say,
  hint,
}: {
  t: T.Table;
  cur: Cur;
  commit: (n: T.Table, next?: Cur) => void;
  remove: () => void;
  say: TableOptions["say"];
  hint: string;
}) {
  const [more, setMore] = useState(false);
  const R = t.rows.length,
    C = t.head.length,
    top = t.header ? -1 : 0,
    r0 = Math.min(cur.r, R - 1),
    col = Math.min(cur.c, C - 1);
  const asc =
    JSON.stringify(T.sortBy(t, col, 1).rows) === JSON.stringify(t.rows) &&
    JSON.stringify(T.sortBy(t, col, -1).rows) !== JSON.stringify(t.rows);
  const items: MenuEntry[] = [
    {
      id: "above",
      label: "Insert a row above",
      icon: "arrow-up",
      run: () => commit(T.insertRow(t, Math.max(r0, 0)), { r: Math.max(r0, 0), c: col }),
    },
    {
      id: "below",
      label: "Insert a row below",
      icon: "arrow-down",
      run: () => commit(T.insertRow(t, r0 + 1), { r: r0 + 1, c: col }),
    },
    {
      id: "delrow",
      label: "Delete the row",
      icon: "trash",
      disabled: r0 < 0 || R < 2,
      why: r0 < 0 ? "The header" : "The only row",
      run: () => commit(T.deleteRow(t, r0), { r: Math.min(r0, R - 2), c: col }),
    },
    "-",
    {
      id: "left",
      label: "Insert a column left",
      icon: "add",
      run: () => commit(T.insertCol(t, col), { r: r0, c: col }),
    },
    {
      id: "right",
      label: "Insert a column right",
      icon: "add",
      run: () => commit(T.insertCol(t, col + 1), { r: r0, c: col + 1 }),
    },
    {
      id: "delcol",
      label: "Delete the column",
      icon: "trash",
      disabled: C < 2,
      why: "The only column",
      run: () => commit(T.deleteCol(t, col), { r: r0, c: Math.min(col, C - 2) }),
    },
    // a column given a width (its edge dragged): back to fitting its text
    ...(t.width[col]
      ? [{ id: "fit", label: "Width: fit the text", run: () => commit(T.setWidth(t, col, 0), { r: r0, c: col }) }]
      : []),
    "-",
    {
      id: "tsv",
      label: "Copy as tab-separated",
      icon: "copy",
      run: () => {
        void navigator.clipboard?.writeText(T.toTsv(t)).then(
          () => say("malachite.msg.table-copied", { rows: R + (t.header ? 1 : 0) }),
          () => say("malachite.msg.table-not-copied"),
        );
      },
    },
    {
      id: "deltable",
      label: "Delete the table",
      icon: "trash",
      run: () => {
        remove();
        say("malachite.msg.table-deleted");
      },
    },
  ];
  const AL: [T.Align, string, string][] = [
    ["l", "Left", "Align the column left  :---"],
    ["c", "Center", "Center the column  :---:"],
    ["r", "Right", "Align the column right  ---:"],
  ];
  return (
    <div
      className="tbar"
      role="toolbar"
      aria-label="Table"
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest(".tmenu")) e.preventDefault();
      }}
    >
      <span className="tsz">
        {R + 1} × {C}
      </span>
      <Key
        size="sm"
        kind="quiet"
        icon="add"
        title="Add a row below this one (Enter on the last row)"
        onClick={() => commit(T.insertRow(t, r0 + 1), { r: r0 + 1, c: col })}
      >
        Row
      </Key>
      <Key
        size="sm"
        kind="quiet"
        icon="add"
        title="Add a column right of this one"
        onClick={() => commit(T.insertCol(t, col + 1), { r: r0, c: col + 1 })}
      >
        Column
      </Key>
      <span className="sep" />
      {AL.map(([a, label, title]) => (
        <Key
          key={a}
          size="sm"
          kind="quiet"
          aria-pressed={t.align[col] === a}
          title={title}
          onClick={() => commit(T.align(t, col, t.align[col] === a ? "" : a))}
        >
          {label}
        </Key>
      ))}
      <span className="sep" />
      <Key
        size="sm"
        kind="quiet"
        icon="sort-precedence"
        aria-pressed={asc}
        title="Sort the rows by this column; again to reverse"
        onClick={() => commit(T.sortBy(t, col, asc ? -1 : 1), { r: top, c: col })}
      >
        {asc ? "Sort Z–A" : "Sort A–Z"}
      </Key>
      <Key
        size="sm"
        kind="quiet"
        aria-pressed={t.header}
        title="The first row is the header"
        onClick={() => commit(T.toggleHeader(t), { r: t.header ? Math.max(r0 + 1, 0) : Math.max(r0 - 1, -1), c: col })}
      >
        Header
      </Key>
      <span className="menuw">
        <Key size="sm" kind="quiet" icon="kebab-vertical" round label="More" onClick={() => setMore(!more)} />
        {more && (
          <div className="tmenu">
            <Menu label="Table" items={items} onClose={() => setMore(false)} />
          </div>
        )}
      </span>
      <span className="thint">{hint}</span>
    </div>
  );
}

/** A new table on the line at `pos` (below it, unless it is blank), its first header cell focused. */
export function insertTable(view: EditorView, pos: number, rows = 3, cols = 3) {
  const line = view.state.doc.lineAt(pos),
    blank = !line.text.trim();
  const from = blank ? line.from : line.to,
    lead = blank ? "" : "\n\n",
    text = T.formatTable(T.newTable(rows, cols));
  const after = view.state.doc.length > (blank ? line.to : from) ? "" : "\n";
  view.dispatch({ changes: { from, to: blank ? line.to : from, insert: `${lead}${text}${after}` } });
}
