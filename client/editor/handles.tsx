// The blocks' handles: the block's own kind glyph in the margin (H1, ¶, ∑, the table, { },
// a file's icon) is its handle, no +. Drag it to move the block; click it for the block's menu (Add a block below,
// Delete, Duplicate, Move, Turn into). Blocks are selected with Esc, a Shift click on a handle or a drag down the
// margin; then Alt Shift ↑↓ moves them, Backspace deletes them, Ctrl D duplicates them. Each is one undo step.
import { Icon, Menu, panelOverlayOpen, type IconName, type MenuEntry } from "@paperboatlab/ui";
import { fileIconFor } from "@paperboatlab/ui/files";
import { baseName } from "@paperboatlab/ui/workspace";
import { keymap } from "prosemirror-keymap";
import { DOMSerializer, Fragment, type Node } from "prosemirror-model";
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { blockKinds, type BlockKind } from "./blocks.ts";
import { COPY_NONCE, blocksText, schema } from "../../shared/noteDocument.ts";

/** Selected blocks: from the start of the first to the end of the last, always whole top-level blocks. */
export type Range = { from: number; to: number };
const key = new PluginKey<Range | null>("blocks-selected");
export const selectedBlocks = (s: EditorState) => key.getState(s) ?? null;

/** The top-level blocks, each with its start. */
const tops = (doc: Node) => {
  const out: { pos: number; node: Node }[] = [];
  doc.forEach((node, pos) => out.push({ pos, node }));
  return out;
};
/** The range of blocks i to j (in either order). */
const span = (doc: Node, i: number, j: number): Range => {
  const t = tops(doc),
    a = t[Math.min(i, j)],
    b = t[Math.max(i, j)];
  return { from: a.pos, to: b.pos + b.node.nodeSize };
};
const indexOf = (doc: Node, pos: number) => tops(doc).findIndex((t) => t.pos <= pos && pos < t.pos + t.node.nodeSize);
/** The caret's block, as a range. */
const caretBlock = (s: EditorState): Range | null => {
  const i = indexOf(s.doc, s.selection.from);
  return i < 0 ? null : span(s.doc, i, i);
};

/** Shows the selected blocks (the kit's selected outline, --radius-sm); any other change or caret move ends it. */
export const blockSelection = new Plugin<Range | null>({
  key,
  state: {
    init: () => null,
    apply: (tr, v) => {
      const m = tr.getMeta(key) as Range | null | undefined;
      return m !== undefined ? m : v && (tr.docChanged || tr.selectionSet) ? null : v;
    },
  },
  props: {
    decorations(state) {
      const r = key.getState(state);
      if (!r) return null;
      const ds: Decoration[] = [];
      state.doc.forEach((n, pos) => {
        if (pos >= r.from && pos + n.nodeSize <= r.to)
          ds.push(Decoration.node(pos, pos + n.nodeSize, { class: "pm-bsel" }));
      });
      return DecorationSet.create(state.doc, ds);
    },
    attributes: (state): Record<string, string> => (key.getState(state) ? { class: "pm-bsel-on" } : {}),
    // Ctrl C / Ctrl X on selected blocks: them, whole (Markdown, each untouched one byte for byte; and HTML)
    handleDOMEvents: { copy: (view, e) => copyBlocks(view, e, false), cut: (view, e) => copyBlocks(view, e, true) },
  },
});
function copyBlocks(view: EditorView, e: ClipboardEvent, cut: boolean) {
  const r = key.getState(view.state);
  if (!r || !e.clipboardData) return false;
  const blocks: Node[] = [];
  view.state.doc.nodesBetween(r.from, r.to, (n, pos) => {
    if (pos >= r.from) blocks.push(n);
    return false;
  });
  const html = document.createElement("div");
  html.setAttribute("data-malachite-copy", COPY_NONCE); // ours: a paste here reads the Markdown
  html.append(DOMSerializer.fromSchema(schema).serializeFragment(Fragment.from(blocks)));
  e.clipboardData.setData("text/plain", blocksText(blocks));
  e.clipboardData.setData("text/html", html.outerHTML);
  e.preventDefault();
  if (cut) view.dispatch(deleteBlocks(view.state, r));
  return true;
}

/** The caret into the first block of `r`, its selection ended. */
const into = (tr: Transaction, at: number) =>
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(at + 1, tr.doc.content.size)))).setMeta(key, null);

/** The blocks moved one block up or down: still selected (or the caret kept where it was in them). */
export function moveBlocks(state: EditorState, r: Range, dir: -1 | 1, keep: boolean): Transaction | null {
  const t = tops(state.doc),
    i = t.findIndex((x) => x.pos === r.from),
    j = t.findIndex((x) => x.pos + x.node.nodeSize === r.to);
  if (i < 0 || j < 0 || (dir < 0 ? i === 0 : j === t.length - 1)) return null;
  return moveTo(state, r, dir < 0 ? i - 1 : j + 2, keep);
}
/** The blocks moved to before block `k` (k = the count: the end). */
export function moveTo(state: EditorState, r: Range, k: number, keep: boolean): Transaction | null {
  const t = tops(state.doc),
    i = t.findIndex((x) => x.pos === r.from),
    j = t.findIndex((x) => x.pos + x.node.nodeSize === r.to);
  if (i < 0 || j < 0 || (k >= i && k <= j + 1)) return null;
  const content = state.doc.slice(r.from, r.to).content,
    caret = state.selection.from - r.from;
  const tr = state.tr.delete(r.from, r.to),
    at = tr.mapping.map(k < t.length ? t[k].pos : state.doc.content.size, -1);
  tr.insert(at, content);
  if (keep) return tr.setMeta(key, { from: at, to: at + content.size });
  return tr
    .setSelection(TextSelection.near(tr.doc.resolve(Math.min(at + Math.max(caret, 1), tr.doc.content.size))))
    .setMeta(key, null);
}
/** The blocks deleted; a note left with none keeps an empty line. */
export function deleteBlocks(state: EditorState, r: Range): Transaction {
  const tr = state.tr.delete(r.from, r.to);
  if (!tr.doc.childCount) tr.insert(0, schema.nodes.paragraph.create());
  return into(tr, Math.min(r.from, tr.doc.content.size - 1));
}
/** The blocks again, right after them; the copies selected (or the caret into the copy). */
export function duplicateBlocks(state: EditorState, r: Range, keep: boolean): Transaction {
  const content = state.doc.slice(r.from, r.to).content,
    tr = state.tr.insert(r.to, content);
  return keep ? tr.setMeta(key, { from: r.to, to: r.to + content.size }) : into(tr, r.to);
}

// none in read-only: nothing to move, delete or select there
const run =
  (f: (s: EditorState) => Transaction | null): Command =>
  (state, dispatch, view) => {
    if (view && !view.editable) return false;
    const tr = f(state);
    if (!tr) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
/** The keys: Esc selects the caret's block (again: back to the caret); with blocks selected, ↑↓ another, Shift ↑↓ more,
 *  Backspace or Delete deletes them, Enter edits the first; Alt Shift ↑↓ moves and Ctrl D duplicates, selected or not. */
export const blockKeys = keymap({
  Enter: run((s) => {
    const r = selectedBlocks(s);
    return r && into(s.tr, r.from);
  }),
  Backspace: run((s) => {
    const r = selectedBlocks(s);
    return r && deleteBlocks(s, r);
  }),
  Delete: run((s) => {
    const r = selectedBlocks(s);
    return r && deleteBlocks(s, r);
  }),
  ArrowUp: run((s) => step(s, -1, false)),
  ArrowDown: run((s) => step(s, 1, false)),
  "Shift-ArrowUp": run((s) => step(s, -1, true)),
  "Shift-ArrowDown": run((s) => step(s, 1, true)),
  "Alt-Shift-ArrowUp": run((s) => {
    const r = selectedBlocks(s);
    const c = r ?? caretBlock(s);
    return c && moveBlocks(s, c, -1, !!r);
  }),
  "Alt-Shift-ArrowDown": run((s) => {
    const r = selectedBlocks(s);
    const c = r ?? caretBlock(s);
    return c && moveBlocks(s, c, 1, !!r);
  }),
  "Mod-d": run((s) => {
    const r = selectedBlocks(s);
    const c = r ?? caretBlock(s);
    return c && duplicateBlocks(s, c, !!r);
  }),
});
/** Esc: the caret's block selected; again, back to the caret (after the equation's own Esc, which leaves it). */
export const blockEscape = keymap({
  Escape: run((s) => {
    const r = selectedBlocks(s);
    if (r) return into(s.tr, r.from);
    const c = caretBlock(s);
    return c && s.tr.setMeta(key, c);
  }),
});
/** While Files or Links lies over the note (a narrow window, the kit's usePanelFit), Esc is the panel's first: the
 *  editor leaves it alone (no block selected, no parent node) and the panel folds; the next Esc comes to the editor.
 *  The kit's canvas keys do the same. First among the editor's plugins. */
export const overlayEscape = new Plugin({
  props: { handleDOMEvents: { keydown: (_v, e) => e.key === "Escape" && !e.defaultPrevented && panelOverlayOpen() } },
});
/** With blocks selected: the one before or after (or, with Shift, the selection grown by it). */
function step(s: EditorState, dir: -1 | 1, grow: boolean): Transaction | null {
  const r = selectedBlocks(s);
  if (!r) return null;
  const t = tops(s.doc),
    i = indexOf(s.doc, r.from),
    j = indexOf(s.doc, r.to - 1);
  const k = Math.max(0, Math.min(t.length - 1, (dir < 0 ? i : j) + dir));
  return s.tr.setMeta(key, grow ? span(s.doc, dir < 0 ? k : i, dir < 0 ? j : k) : span(s.doc, k, k));
}

/** A block's kind, for its glyph: the registered kind that says it is one, else an embed's file icon. */
function kindOf(n: Node): { label: string; icon?: IconName; glyph?: string; kind?: BlockKind } {
  const k = blockKinds().find((x) => x.is?.(n));
  if (k) return { label: k.label, icon: k.icon, glyph: k.glyph, kind: k };
  if (n.type === schema.nodes.embed) {
    const t = n.attrs.target as string;
    return { label: `Embedded ${t || "file"}`, icon: fileIconFor(baseName(t) || "file", "file", false).icon };
  }
  return { label: "Kept as written", glyph: "<>" };
}

type Shown = { pos: number; node: Node; top: number; left: number };
/** The handle in front of the block under the pointer, its menu, and the drag that moves blocks. */
export function Handles({
  view,
  readOnly,
  addBelow,
  turn,
}: {
  view: EditorView;
  readOnly: boolean;
  /** Add a block below: an empty line under `pos`'s block with the '/' menu open on it. */
  addBelow: (end: number) => void;
  /** Turn into: the block made `k` (its words kept), as one step. */
  turn: (pos: number, k: BlockKind) => void;
}) {
  const [shown, setShown] = useState<Shown | null>(null),
    [opened, setMenu] = useState<Shown | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const host = view.dom.parentElement!;
  // where block `pos`'s handle sits: on its first line, in the margin before it
  const place = (pos: number): Shown | null => {
    const n = view.state.doc.nodeAt(pos),
      el = view.nodeDOM(pos) as HTMLElement | null;
    if (!n || !el?.getBoundingClientRect) return null;
    const h = host.getBoundingClientRect(),
      r = el.getBoundingClientRect(),
      first = Selection.findFrom(view.state.doc.resolve(pos), 1, true);
    let mid = r.top + 13;
    if (first && first.from < pos + n.nodeSize && n.type !== schema.nodes.table) {
      const c = view.coordsAtPos(first.from);
      mid = (c.top + c.bottom) / 2;
    }
    return { pos, node: n, top: mid - h.top - 11, left: r.left - h.left - 34 };
  };
  // the block at a height: a binary search over the blocks (in order down the page), a few rects read, not every one
  const rectOf = (pos: number) => (view.nodeDOM(pos) as HTMLElement | null)?.getBoundingClientRect?.();
  const blockAtY = (y: number) => {
    const t = tops(view.state.doc);
    let lo = 0,
      hi = t.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1,
        r = rectOf(t[mid].pos);
      if (!r) return null;
      if (y < r.top - 6) hi = mid - 1;
      else if (y >= r.bottom + 6) lo = mid + 1;
      else return t[mid].pos;
    }
    return null;
  };
  useEffect(() => {
    const zone = host.closest(".livecol") ?? host.parentElement ?? host;
    // a move that didn't move (the browser's own, after the page changed under a still pointer) changes nothing
    let last = "";
    const move = (e: MouseEvent) => {
      const at = `${e.clientX},${e.clientY}`;
      if (drag.current || at === last) return;
      last = at;
      const p = blockAtY(e.clientY);
      setShown(p === null ? null : place(p));
    };
    const leave = () => {
      if (!drag.current) setShown(null);
    };
    zone.addEventListener("mousemove", move as EventListener);
    zone.addEventListener("mouseleave", leave);
    // typing hides the handle (Notion's), and draws nothing else: no re-render, no measuring, per keystroke
    const typing = (e: KeyboardEvent) => {
      if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete" || e.key === "Enter")
        setShown((v) => (v ? null : v));
    }; // not Shift for a Shift click
    view.dom.addEventListener("keydown", typing);
    return () => {
      zone.removeEventListener("mousemove", move as EventListener);
      zone.removeEventListener("mouseleave", leave);
      view.dom.removeEventListener("keydown", typing);
    };
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // a press on a handle: a click opens the menu (Shift: grows the selection to it); a drag moves the blocks
  const drag = useRef<{ x: number; y: number; pos: number; moving: boolean } | null>(null);
  /** Where a drop at height `y` lands: before the first block whose middle is under it (a binary search). */
  const boundary = (y: number) => {
    const t = tops(view.state.doc);
    let lo = 0,
      hi = t.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1,
        r = rectOf(t[mid].pos)!;
      if (y < r.top + r.height / 2) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const lineY = (k: number) => {
    const t = tops(view.state.doc),
      h = host.getBoundingClientRect();
    const r = (view.nodeDOM(t[Math.min(k, t.length - 1)].pos) as HTMLElement).getBoundingClientRect();
    return (k < t.length ? r.top - 4 : r.bottom + 4) - h.top;
  };
  const down = (e: ReactPointerEvent, pos: number) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, pos, moving: false };
  };
  const moveP = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moving && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moving = true;
    setDrop(boundary(e.clientY));
  };
  const up = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setDrop(null);
    if (!d) return;
    const s = view.state,
      sel = selectedBlocks(s),
      i = indexOf(s.doc, d.pos);
    const mine = sel && d.pos >= sel.from && d.pos < sel.to ? sel : span(s.doc, i, i);
    if (d.moving) {
      const tr = moveTo(s, mine, boundary(e.clientY), true);
      if (tr) view.dispatch(tr);
      view.focus();
      return;
    }
    if (e.shiftKey) {
      // grows the selection (or the caret's block) to this block
      const from = sel ?? caretBlock(s),
        a = from ? indexOf(s.doc, from.from) : i,
        b = from ? indexOf(s.doc, from.to - 1) : i;
      view.dispatch(s.tr.setMeta(key, span(s.doc, Math.min(a, i), Math.max(b, i))));
      view.focus();
      return;
    }
    view.dispatch(s.tr.setMeta(key, mine));
    setMenu(place(d.pos));
  };

  // a drag down the margin (not on a handle) selects the blocks it crosses
  useEffect(() => {
    const zone = host.closest(".livecol") ?? host.parentElement ?? host;
    let anchor: number | null = null;
    const start = (e: PointerEvent) => {
      if (
        !view.editable ||
        e.button !== 0 ||
        (e.target as Element).closest(".pm-handle, .menu") ||
        e.clientX >= view.dom.getBoundingClientRect().left
      )
        return;
      const p = blockAtY(e.clientY);
      if (p === null) return;
      anchor = indexOf(view.state.doc, p);
      e.preventDefault();
      view.dispatch(view.state.tr.setMeta(key, span(view.state.doc, anchor, anchor)));
      view.focus();
    };
    const over = (e: PointerEvent) => {
      if (anchor === null) return;
      const p = blockAtY(e.clientY);
      if (p !== null)
        view.dispatch(view.state.tr.setMeta(key, span(view.state.doc, anchor, indexOf(view.state.doc, p))));
    };
    const end = () => {
      anchor = null;
    };
    zone.addEventListener("pointerdown", start as EventListener);
    window.addEventListener("pointermove", over);
    window.addEventListener("pointerup", end);
    return () => {
      zone.removeEventListener("pointerdown", start as EventListener);
      window.removeEventListener("pointermove", over);
      window.removeEventListener("pointerup", end);
    };
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = (at: number): MenuEntry[] => {
    const s = view.state,
      n = s.doc.nodeAt(at),
      sel = selectedBlocks(s) ?? span(s.doc, indexOf(s.doc, at), indexOf(s.doc, at));
    const act = (f: (st: EditorState) => Transaction | null) => () => {
      const tr = f(view.state);
      if (tr) view.dispatch(tr.scrollIntoView());
      view.focus();
    };
    const turns = n && kindOf(n).kind?.group === "Basic" ? blockKinds().filter((k) => k.group === "Basic") : [];
    return [
      { id: "add", label: "Add a block below", icon: "add", shortcut: "/", run: () => addBelow(sel.to) },
      "-",
      { id: "del", label: "Delete", icon: "trash", shortcut: "Del", run: act((st) => deleteBlocks(st, sel)) },
      {
        id: "dup",
        label: "Duplicate",
        icon: "copy",
        shortcut: "Ctrl D",
        run: act((st) => duplicateBlocks(st, sel, true)),
      },
      {
        id: "up",
        label: "Move up",
        icon: "arrow-up",
        shortcut: "Alt Shift ↑",
        run: act((st) => moveBlocks(st, sel, -1, true)),
      },
      {
        id: "down",
        label: "Move down",
        icon: "arrow-down",
        shortcut: "Alt Shift ↓",
        run: act((st) => moveBlocks(st, sel, 1, true)),
      },
      ...(turns.length
        ? [
            {
              id: "turn",
              label: "Turn into",
              icon: "symbol-keyword" as IconName,
              run: () => {},
              sub: turns.map((k) => ({
                id: `turn-${k.id}`,
                label: k.label,
                icon: k.icon,
                checked: k.is?.(n!),
                run: () => turn(at, k),
              })),
            },
          ]
        : []),
    ];
  };

  const glyph = (n: Node) => {
    const k = kindOf(n);
    return { k, body: k.icon ? <Icon name={k.icon} /> : <span className="pm-glyph">{k.glyph}</span> };
  };
  // A live replacement can remove the block under a stationary pointer or an open menu.
  const { doc } = view.state,
    current = (v: Shown | null) => (v && v.pos < doc.content.size && doc.nodeAt(v.pos) === v.node ? v : null),
    menu = current(opened),
    sel = selectedBlocks(view.state),
    at = menu ?? current(shown) ?? (sel ? place(sel.from) : null),
    g = at && glyph(at.node);
  return (
    <>
      {at && g && !readOnly && (
        <button
          type="button"
          className={`pm-handle${menu ? " on" : ""}${drop !== null ? " lifted" : ""}`}
          tabIndex={-1}
          style={{ top: at.top, left: at.left }}
          title={`${g.k.label} · drag to move · click for its menu`}
          aria-label={`${g.k.label}: drag to move, click for its menu`}
          onPointerDown={(e) => down(e, at.pos)}
          onPointerMove={moveP}
          onPointerUp={up}
        >
          {g.body}
        </button>
      )}
      {drop !== null && <div className="pm-dropline" style={{ top: lineY(drop) }} />}
      {menu && (
        <div className="pm-bmenu" style={{ top: menu.top + 26, left: menu.left }}>
          <Menu
            label="Block"
            items={items(menu.pos)}
            onClose={() => {
              setMenu(null);
              view.focus();
            }}
          />
        </div>
      )}
    </>
  );
}
