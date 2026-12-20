// The one-mode editor: a note drawn as it reads and edited in place, no Markdown syntax showing.
// ProseMirror over the document of noteDocument.ts: every change is the note's text again (`serialize`), untouched
// blocks byte for byte. Blocks Malachite can't draw yet are `raw`, a quiet card kept as written.
import {
  describe,
  ActionKey,
  ActionMenu,
  CursorIndicator,
  FormatBar,
  Search,
  loadMath,
  mathHtml,
  mathLoaded,
  pageZoom,
  useDismiss,
  type CursorRect,
  type FormatBarEntry,
  type MenuEntry,
  type SearchItem,
} from "@paperboatlab/ui";
import type { LiveSession } from "../liveSession.ts";
import { DOMSerializer, type Node } from "prosemirror-model";
import { closeHistory, redoDepth, undoDepth } from "prosemirror-history";
import {
  EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { keydownHandler, keymap } from "prosemirror-keymap";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ICONS, type IconName } from "@paperboatlab/ui";
import { SnippetView, insertSnippet, snippetKeys, type CellSlots } from "./snippet.ts";
import { blockKinds, type BlockKind } from "./blocks.ts";
import { MARKER, calloutOf, callouts, toggleFold } from "./calloutBlock.ts";
import { codeHighlight, highlightKey } from "./highlight.ts";
import { FindBar, findMarks } from "./find.tsx";
import { mergeStep } from "./mergeDoc.ts";
import { redo, undo } from "./ownUndo.ts";
import { attachRichTextPresence } from "@paperboatlab/collab/rich-text/presence";
import { notePresence } from "./peers.ts";
import { roles } from "./roles.ts";
import type { DocStates, EditorPalette } from "@paperboatlab/ui/editor";
import { calloutKind } from "../../shared/reader/callouts.ts";
import { wikiLink } from "../../shared/wikilink.ts";
import { icon } from "../../shared/reader/render.ts";
import {
  COPY_NONCE,
  isOwnCopy,
  litWords,
  mathSrc,
  parse,
  pastedMarkdown,
  schema,
  serialize,
  sliceText,
  textSlice,
} from "../../shared/noteDocument.ts";
import { plugins } from "./rules.ts";
import { GapCursor, gapKeys, gapPlugins } from "./gap.ts";
import { EquationView, equationKeys, equationPlugin } from "./equation.ts";
import { GridView, gridKeys, gridPaste, gridPlugins, setGridSay } from "./tableBlock.tsx";
import type { TableOptions } from "../SourceTableBar.tsx";
import { Handles, blockEscape, blockKeys, blockSelection, overlayEscape, selectedBlocks } from "./handles.tsx";
import {
  cursorBadgesFor,
  handleInlineText,
  inlineFormatKeys,
  inlineFormatPlugin,
  selectionInlineMarks,
  toggleInlineMark,
  type CursorBadgeInfo,
} from "./inlineFormat.ts";
import { mediaOf } from "../files.tsx";
import {
  EmbedView,
  inlineMedia,
  insertEmbed,
  pickEmbed,
  type EmbedSlot,
  type EmbedSlots,
  type LinkActs,
} from "./embedBlock.ts";
import { linkMenu } from "../blockLinks.ts";
import { TocView, isToc, tocKey, tocKeys, tocPlugin, type TocLook } from "./toctreeBlock.ts";

/** A note, a section of one, or a file the embed picker offers. */
/** `choose`: a file from elsewhere (From this computer…), its target once it is in the hub, null when none was. */
export type EmbedTarget = {
  id: string;
  label: string;
  group: string;
  icon?: IconName;
  detail?: string;
  target: string;
  part: string;
  wiki: boolean;
  choose?: () => Promise<string | null>;
};
/** What a file pasted or dropped into the note becomes, once it is in the hub: an embed block, or a [[link]]. */
export type Dropped = { target: string; embed: boolean };
/** Still an embed with nothing picked in the note: the picker closed without a pick takes it away. */
const pickedNothing = (v: EditorView) => {
  let left = false;
  v.state.doc.forEach((n) => {
    if (n.type.name === "embed" && n.attrs.draft && !n.attrs.target && (n.attrs.wiki || n.attrs.accept)) left = true;
  });
  return left;
};

/** ProseMirror's clipboard HTML, marked as this page's own copy (a hidden span with the nonce, after the content). */
const plain = DOMSerializer.fromSchema(schema);
const ownCopies = Object.assign(Object.create(plain) as DOMSerializer, {
  serializeFragment(...a: Parameters<DOMSerializer["serializeFragment"]>) {
    const out = plain.serializeFragment(...a),
      doc = a[1]?.document ?? document,
      mark = doc.createElement("span");
    mark.setAttribute("data-malachite-copy", COPY_NONCE);
    out.appendChild(mark);
    return out;
  },
});
/** Links not written yet, drawn dashed with what a click does (a [[link]] and a Markdown link alike): looked at again
 *  as the note changes and when the hub's files do (a `missingKey` meta). */
const missingKey = new PluginKey<DecorationSet>("missing-links");
function missingLinks(look: (target: string, wiki: boolean) => string | undefined) {
  const find = (doc: Node) => {
    const out: Decoration[] = [],
      link = schema.marks.link;
    doc.descendants((n, pos) => {
      if (n.type === schema.nodes.lit && n.attrs.kind === "wiki" && !(n.attrs.src as string).startsWith("!")) {
        const m = wikiLink("", { bang: "", empty: true, start: true }).exec(n.attrs.src as string),
          title = m ? look(m[2].trim(), true) : undefined;
        if (title) out.push(Decoration.node(pos, pos + n.nodeSize, { class: "miss", title }));
      }
      const mk = n.isText ? n.marks.find((x) => x.type === link) : undefined,
        title = mk && look(mk.attrs.href as string, false);
      if (title) out.push(Decoration.inline(pos, pos + n.nodeSize, { class: "miss", title }));
    });
    return DecorationSet.create(doc, out);
  };
  return new Plugin<DecorationSet>({
    key: missingKey,
    state: {
      init: (_, st) => find(st.doc),
      apply: (tr, set, _, st) => (tr.docChanged || tr.getMeta(missingKey) ? find(st.doc) : set),
    },
    props: { decorations: (st) => missingKey.getState(st) },
  });
}
/** What the app reaches in the note: its properties, a '/' kind made, links looked at again, its undo and redo. */
export type BlockApi = {
  setFront: (front: string) => void;
  insert: (kind: string) => void;
  refresh: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  /** The caret where the screen point is (a right click's Note menu inserts there). */
  caretAt: (x: number, y: number) => void;
  /** Ctrl F's bar (Edit › Find and replace, the window's: a read-only note takes no keys of its own). */
  find: () => void;
  /** A note just made (New note, From a template): the focus in it, the caret at the end of its title (its first
   *  block, a heading), else at the start of its body. */
  start: () => void;
  /** The note changed on disk while it shows (git, another editor): its text drawn again in place, as one step
   *  Ctrl Z takes back. Returns whether anything changed. */
  reload: (text: string) => boolean;
  /** Typed here (`mine`) and changed elsewhere in other lines (malachite#523): the other side's changes put in, the
   *  caret and the history kept. `step`: as a step Ctrl Z takes back. */
  merge: (mine: string, merged: string, step: boolean) => void;
};

/** What a note leaves in the window's DocStates: its ProseMirror state, history and all. */
type KeptBlocks = { state: EditorState };

/** The step that makes `state` read `text`: only the part that differs is replaced, so the caret stays outside it;
 *  a step of its own in the history (closeHistory), marked `reload` so it isn't saved back as typing. */
export function reloadStep(state: EditorState, text: string): Transaction | null {
  const next = parse(text),
    tr = state.tr;
  const start = state.doc.content.findDiffStart(next.content);
  if (start !== null) {
    let { a, b } = state.doc.content.findDiffEnd(next.content)!;
    const overlap = start - Math.min(a, b);
    if (overlap > 0) {
      a += overlap;
      b += overlap;
    }
    tr.replace(start, a, next.slice(start, b));
  }
  if (next.attrs.front !== state.doc.attrs.front) tr.setDocAttribute("front", next.attrs.front);
  if (!tr.docChanged) return null;
  return closeHistory(tr).setMeta("reload", true);
}
type CursorUiState = {
  caret: CursorRect | null;
  bounds: CursorRect | null;
  info: CursorBadgeInfo | null;
  selection: CursorRect | null;
  marks: { bold: boolean; italic: boolean; strike: boolean; code: boolean };
  sameParent: boolean;
  selectionKey: string;
};

const EMPTY_CURSOR_UI: CursorUiState = {
  caret: null,
  bounds: null,
  info: null,
  selection: null,
  marks: { bold: false, italic: false, strike: false, code: false },
  sameParent: false,
  selectionKey: "",
};

const sameRect = (a: CursorRect | null, b: CursorRect | null): boolean =>
  a === b || (!!a && !!b && a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right);

const sameBadgeInfo = (a: CursorBadgeInfo | null, b: CursorBadgeInfo | null): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.tone === b.tone &&
    a.announce === b.announce &&
    a.badges.length === b.badges.length &&
    a.badges.every(
      (x, i) =>
        x.id === b.badges[i].id &&
        x.label === b.badges[i].label &&
        x.style === b.badges[i].style &&
        x.tone === b.badges[i].tone,
    ));

const sameCursorUi = (a: CursorUiState, b: CursorUiState): boolean =>
  sameRect(a.caret, b.caret) &&
  sameRect(a.bounds, b.bounds) &&
  sameBadgeInfo(a.info, b.info) &&
  sameRect(a.selection, b.selection) &&
  a.marks.bold === b.marks.bold &&
  a.marks.italic === b.marks.italic &&
  a.marks.strike === b.marks.strike &&
  a.marks.code === b.marks.code &&
  a.sameParent === b.sameParent &&
  a.selectionKey === b.selectionKey;

const isOutside = (rect: CursorRect, bounds: CursorRect | null): boolean =>
  !!bounds &&
  (rect.bottom < bounds.top || rect.top > bounds.bottom || rect.right < bounds.left || rect.left > bounds.right);

/** Viewport rect of the current non-empty ProseMirror text selection, or null when unmeasurable. */
function measureSelection(v: EditorView, from: number, to: number): CursorRect | null {
  const domSel = typeof window !== "undefined" ? window.getSelection() : null;
  if (domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) {
    const range = domSel.getRangeAt(0);
    if (v.dom.contains(range.commonAncestorContainer)) {
      const r = range.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    }
  }
  try {
    const a = v.coordsAtPos(from);
    const b = v.coordsAtPos(to);
    return {
      top: Math.min(a.top, b.top),
      bottom: Math.max(a.bottom, b.bottom),
      left: Math.min(a.left, b.left),
      right: Math.max(a.right, b.right),
    };
  } catch {
    return null;
  }
}

/** Snapshot of caret/selection geometry and active formatting state for CursorIndicator and FormatBar. */
function readCursorUi(v: EditorView): CursorUiState {
  if (v.isDestroyed || !v.editable || !v.hasFocus()) return EMPTY_CURSOR_UI;
  const { state } = v;
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return EMPTY_CURSOR_UI;
  if (selectedBlocks(state) !== null) return EMPTY_CURSOR_UI;

  if (selection.empty) {
    const info = cursorBadgesFor(state);
    if (!info) return EMPTY_CURSOR_UI;
    const scrollEl = v.dom.closest(".edit") ?? v.dom.parentElement;
    const sr = scrollEl?.getBoundingClientRect();
    const bounds: CursorRect | null =
      sr && sr.width > 0 && sr.height > 0 ? { top: sr.top, bottom: sr.bottom, left: sr.left, right: sr.right } : null;
    let caret: CursorRect | null = null;
    try {
      const c = v.coordsAtPos(selection.from);
      const rect: CursorRect = { top: c.top, bottom: c.bottom, left: c.left, right: c.right };
      if (!isOutside(rect, bounds)) caret = rect;
    } catch {
      caret = null;
    }
    if (!caret) return EMPTY_CURSOR_UI;
    return {
      ...EMPTY_CURSOR_UI,
      caret,
      bounds,
      info,
    };
  }

  const { $from, $to, from, to } = selection;
  if ($from.parent.type.spec.code || $to.parent.type.spec.code) return EMPTY_CURSOR_UI;
  const scrollEl = v.dom.closest(".edit") ?? v.dom.parentElement;
  const sr = scrollEl?.getBoundingClientRect();
  const bounds: CursorRect | null =
    sr && sr.width > 0 && sr.height > 0 ? { top: sr.top, bottom: sr.bottom, left: sr.left, right: sr.right } : null;
  const measured = measureSelection(v, from, to);
  const selRect = measured && !isOutside(measured, bounds) ? measured : null;
  if (!selRect) return EMPTY_CURSOR_UI;
  return {
    caret: null,
    bounds,
    info: null,
    selection: selRect,
    marks: selectionInlineMarks(state),
    sameParent: $from.sameParent($to),
    selectionKey: `${from}:${to}`,
  };
}

/** Isolated overlay leaf for CursorIndicator + FormatBar so caret/selection updates never re-render BlockEditor. */
function CursorOverlays({
  view,
  readOnly,
  popoverOpen,
  hasLinks,
  onLink,
  onMath,
  dismissRef,
  syncRef,
}: {
  view: EditorView | null;
  readOnly: boolean;
  popoverOpen: boolean;
  hasLinks: boolean;
  onLink: (v: EditorView, from: number, to: number, selected: string | undefined) => void;
  onMath: (v: EditorView, from: number, to: number) => void;
  dismissRef: { current: () => boolean };
  syncRef: { current: (v: EditorView) => void };
}) {
  const [ui, setUi] = useState<CursorUiState>(EMPTY_CURSOR_UI);
  const [dismissed, setDismissed] = useState(false);
  const uiRef = useRef<CursorUiState>(EMPTY_CURSOR_UI);
  const popoverRef = useRef(popoverOpen);
  popoverRef.current = popoverOpen;

  const sync = (v: EditorView) => {
    const next = popoverRef.current ? EMPTY_CURSOR_UI : readCursorUi(v);
    if (next.selectionKey !== uiRef.current.selectionKey) setDismissed(false);
    if (!sameCursorUi(uiRef.current, next)) {
      uiRef.current = next;
      setUi(next);
    }
  };
  syncRef.current = sync;

  useEffect(() => {
    if (view && !view.isDestroyed) sync(view);
  }, [view, popoverOpen, readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const formatBarOpen = !readOnly && !popoverOpen && !dismissed && ui.selection !== null;
  dismissRef.current = () => {
    if (!formatBarOpen) return false;
    setDismissed(true);
    return true;
  };

  const formatItems: FormatBarEntry[] = formatBarOpen
    ? [
        {
          id: "bold",
          label: "B",
          title: "Bold",
          style: "bold",
          active: ui.marks.bold,
          onSelect: () => {
            if (view && !view.isDestroyed) toggleInlineMark(view, "bold");
          },
        },
        {
          id: "italic",
          label: "I",
          title: "Italic",
          style: "italic",
          active: ui.marks.italic,
          onSelect: () => {
            if (view && !view.isDestroyed) toggleInlineMark(view, "italic");
          },
        },
        {
          id: "strike",
          label: "S",
          title: "Strikethrough",
          style: "strike",
          active: ui.marks.strike,
          onSelect: () => {
            if (view && !view.isDestroyed) toggleInlineMark(view, "strike");
          },
        },
        {
          id: "code",
          label: "</>",
          title: "Inline code",
          style: "mono",
          active: ui.marks.code,
          onSelect: () => {
            if (view && !view.isDestroyed) toggleInlineMark(view, "code");
          },
        },
        ...(ui.sameParent
          ? ([
              "-",
              ...(hasLinks
                ? [
                    {
                      id: "link",
                      label: "[[",
                      title: "Link",
                      style: "mono" as const,
                      onSelect: () => {
                        if (!view || view.isDestroyed) return;
                        const { from, to } = view.state.selection;
                        const selected = view.state.doc.textBetween(from, to, " ").trim();
                        onLink(view, from, to, selected || undefined);
                      },
                    },
                  ]
                : []),
              {
                id: "math",
                label: "$",
                title: "Inline math",
                style: "mono" as const,
                onSelect: () => {
                  if (!view || view.isDestroyed) return;
                  const { from, to } = view.state.selection;
                  onMath(view, from, to);
                },
              },
            ] satisfies FormatBarEntry[])
          : []),
      ]
    : [];

  return (
    <>
      <CursorIndicator
        anchor={ui.caret}
        badges={ui.info?.badges}
        tone={ui.info?.tone ?? "accent"}
        visible={!readOnly && !popoverOpen && !formatBarOpen && Boolean(ui.caret && ui.info)}
        placement={ui.bounds ? { bounds: ui.bounds } : undefined}
        announce={!readOnly && !popoverOpen && !formatBarOpen && ui.info ? ui.info.announce : undefined}
      />
      <FormatBar anchor={ui.selection} items={formatItems} visible={formatBarOpen} onClose={() => setDismissed(true)} />
    </>
  );
}

type Rect = { top: number; bottom: number; left: number; limit?: number };
/** Where a popover opens at the caret: its line's top and bottom, the caret's left, the pane's bottom. */
function caretAt(v: EditorView, pos: number): Rect {
  const c = v.coordsAtPos(pos);
  return {
    top: c.top,
    bottom: c.bottom,
    left: c.left,
    limit: (v.dom.closest(".edit") ?? v.dom).getBoundingClientRect().bottom,
  };
}
/** Backspace right after a formula or a link selects it first (a second deletes it); Enter on one selected opens it,
 *  as a click does. */
const isInline = (n: Node | null | undefined) =>
  !!n &&
  n.type === schema.nodes.lit &&
  (n.attrs.kind === "math" || (n.attrs.kind === "wiki" && !(n.attrs.src as string).startsWith("!")));
const inlineKeys = (act: { current: InlineActs }) =>
  keymap({
    Backspace: (state, dispatch) => {
      const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
      if (!$cursor || !isInline($cursor.nodeBefore)) return false;
      dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, $cursor.pos - 1)));
      return true;
    },
    Enter: (state) => {
      const sel = state.selection;
      if (!(sel instanceof NodeSelection) || sel.node.type !== schema.nodes.lit) return false;
      if (sel.node.attrs.kind === "math") {
        act.current.math(sel.from);
        return true;
      }
      if (sel.node.attrs.kind === "wiki" && !(sel.node.attrs.src as string).startsWith("!")) {
        act.current.link(sel.from);
        return true;
      }
      return false;
    },
  });
/** The formula's popover (Notion's): the LaTeX on top, drawn below, the line updated as it is typed; Enter or a click
 *  away puts it in, Esc on an empty one keeps a '$'. Under the caret, or over it when there's no room below. */
function MathPop({
  at,
  tex,
  onTex,
  onClose,
}: {
  at: Rect;
  tex: string;
  onTex: (tex: string) => void;
  onClose: (how: "done" | "escape") => void;
}) {
  const box = useRef<HTMLDivElement>(null),
    out = useRef<HTMLDivElement>(null),
    z = pageZoom();
  useDismiss(box, (r) => onClose(r === "escape" ? "escape" : "done"));
  useEffect(() => {
    if (out.current) math(out.current, tex.trim() || "\\square", false);
  }, [tex]);
  // the side is chosen once, as it opens: over the line, the field is at the bottom touching it and the drawn formula
  // grows upward (column-reverse), so typing never moves the field (the kit Search's rule)
  const [below] = useState(() => (at.limit ?? window.innerHeight) - at.bottom > 120);
  return (
    <div
      ref={box}
      className={`pm-mathpop ${below ? "below" : "above"}`}
      data-own-keys
      style={
        below
          ? { left: at.left / z, top: (at.bottom + 4) / z }
          : { left: at.left / z, bottom: (window.innerHeight - at.top + 4) / z }
      }
    >
      <input
        autoFocus
        className="pm-mathin"
        aria-label="LaTeX"
        placeholder="LaTeX, e.g. \frac{a}{b}"
        value={tex}
        spellCheck={false}
        onChange={(e) => onTex(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onClose("done");
          }
        }}
      />
      <div ref={out} className="pm-mathout" aria-live="polite" />
    </div>
  );
}

/** What was dropped, under the top-level block at `at` (the caret's, without one); an empty line it fell on is replaced. */
function dropIn(v: EditorView, got: Dropped[], at: number | null) {
  const S = schema.nodes,
    { doc } = v.state,
    $at = doc.resolve(Math.min(at ?? v.state.selection.from, doc.content.size));
  const top = $at.depth ? $at.before(1) : $at.pos,
    block = doc.nodeAt(top),
    empty = block?.type === S.paragraph && !block.content.size;
  const nodes = got.map((d) =>
    d.embed
      ? S.embed.create({ wiki: false, target: d.target })
      : S.paragraph.create(null, S.lit.create({ src: `[[${d.target}]]`, kind: "wiki" })),
  );
  const tr = empty
    ? v.state.tr.replaceWith(top, top + block!.nodeSize, nodes)
    : v.state.tr.insert(block ? top + block.nodeSize : top, nodes);
  v.dispatch(tr.scrollIntoView());
}

/** `fn` run against a stand-in for the view whose dispatches are gathered into one transaction: a '/' pick (the '/'
 *  removed, the kind made, in as many steps as it takes) is one change, so one undo takes it back. */
function oneStep(view: EditorView, fn: (v: EditorView) => void) {
  let state = view.state;
  const tr = state.tr;
  const stand = {
    get state() {
      return state;
    },
    dispatch(t: Transaction) {
      for (const step of t.steps) tr.step(step);
      if (t.selectionSet) tr.setSelection(Selection.fromJSON(tr.doc, t.selection.toJSON()));
      if (t.storedMarksSet) tr.setStoredMarks(t.storedMarks);
      state = state.apply(t);
    },
    focus() {},
    get editable() {
      return view.editable;
    },
  } as unknown as EditorView;
  fn(stand);
  view.dispatch(closeHistory(tr).scrollIntoView()); // its own undo step, apart from the typing before it
  view.focus();
}

/** The line a menu opens on, on screen: the textblock the caret is in, the text's left edge, the pane's bottom. */
export function lineAt(view: EditorView, pos: number) {
  let el = view.domAtPos(pos).node as HTMLElement | null;
  if (el && el.nodeType !== 1) el = el.parentElement;
  const block = el?.closest("p, h1, h2, h3, h4, h5, h6, li, blockquote") ?? view.dom,
    r = block.getBoundingClientRect();
  const left = r.left + (parseFloat(getComputedStyle(block).paddingLeft) || 0);
  return {
    top: r.top,
    bottom: r.bottom,
    left,
    limit: (view.dom.closest(".edit") ?? view.dom).getBoundingClientRect().bottom,
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** KaTeX into `el`, now or once it has loaded (the kit loads it with the first math). */
// a note repeats its formulas: each drawn and parsed once, then cloned (KaTeX's markup is the slow part of a long paste)
const drawn = new Map<string, DocumentFragment>();
function math(el: HTMLElement, tex: string, display: boolean) {
  const key = `${display ? "D" : "I"}${tex}`;
  let made = drawn.get(key);
  if (!made) {
    const t = document.createElement("template");
    t.innerHTML = mathHtml(tex, display);
    made = t.content;
    if (mathLoaded()) {
      if (drawn.size > 4000) drawn.clear();
      drawn.set(key, made);
    }
  }
  el.replaceChildren(made.cloneNode(true));
  if (!mathLoaded())
    void loadMath().then(
      () => {
        if (el.isConnected) math(el, tex, display);
      },
      () => {},
    ); // drawn again, from the cache
}
/** What a click on inline math or a link does: the formula's popover, the link's picker (to edit it), follow it. */
type InlineActs = {
  math: (pos: number) => void;
  link: (pos: number) => void;
  follow: (target: string, part: string, wiki?: boolean) => void;
};
/** What a lit node shows: a link's words, the drawn math, the escaped character, a to-do's box; never its syntax. */
function litView(
  node: Node,
  view: EditorView,
  getPos: () => number | undefined,
  act?: InlineActs,
  embeds?: EmbedSlots,
  acts?: LinkActs,
): NodeView {
  const src = node.attrs.src as string,
    kind = node.attrs.kind as string;
  if (kind === "bracket" && /^\[[ xX]\]$/.test(src)) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "pm-check";
    box.checked = src !== "[ ]";
    box.setAttribute("aria-label", "Done");
    box.onmousedown = (e) => e.preventDefault();
    box.onclick = () => {
      const p = getPos();
      if (p !== undefined && view.editable)
        view.dispatch(view.state.tr.setNodeMarkup(p, undefined, { ...node.attrs, src: box.checked ? "[x]" : "[ ]" }));
    };
    return { dom: box, stopEvent: () => true };
  }
  const el = document.createElement("span");
  const at = () => getPos();
  // a callout's [!kind] (calloutKinds.ts): its icon, and the kind's name when the title line has nothing else; a click on
  // a folding one's icon folds or unfolds it
  const callout = kind === "bracket" && MARKER.exec(src);
  if (callout) {
    const k = calloutKind(callout[1]);
    el.className = "pm-callout-mark";
    el.contentEditable = "false";
    // the kind's name shows while the title line is empty (calloutBlock.ts marks it `untitled`)
    el.innerHTML =
      icon(k.icon, "callout-icon") +
      icon("chevron-right", "callout-fold") +
      `<span class="pm-callout-kind">${esc(k.kind[0].toUpperCase() + k.kind.slice(1))}</span>`;
    el.onmousedown = (e) => {
      const now = at(),
        $n = now !== undefined ? view.state.doc.resolve(now) : null; // where it is now
      if (!$n || $n.depth < 2 || !calloutOf($n.node(-1))?.fold) return;
      e.preventDefault();
      view.dispatch(toggleFold(view.state, $n.before(-1), !el.closest(".pm-callout")?.classList.contains("folded")));
    };
    return { dom: el, stopEvent: (e) => e.type === "mousedown" };
  }
  if (kind === "math") {
    el.className = "pm-imath";
    math(el, src.slice(1, -1), false);
    // a click on a formula opens its popover (not in read-only)
    el.onmousedown = (e) => {
      const p = at();
      if (!view.editable || !act || p === undefined) return;
      e.preventDefault();
      act.math(p);
    };
    return { dom: el, stopEvent: (e) => e.type === "mousedown" && view.editable };
  }
  if (kind === "wiki") {
    const m = wikiLink("", { empty: true, start: true, end: true }).exec(src);
    // a picture, a video or a sound embedded mid-sentence: drawn in its line (a note or a file embedded so: its link)
    if (m?.[1] && embeds && mediaOf(m[2].trim()))
      return inlineMedia(embeds, { wiki: true, target: m[2].trim(), alt: (m[4] ?? "").trim() }, acts, view.editable);
    el.className = m?.[1] ? "pm-embed-link" : "cm-lp-link cm-lp-wiki";
    el.textContent = litWords(src, kind);
    if (!m || !act) return { dom: el };
    const embed = !!m[1],
      target = m[2].trim();
    // a click follows the link; Alt-click or the pen on hover edits it in the picker
    const pick = () => {
      const p = at();
      if (p !== undefined) act.link(p);
    };
    const edit = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      pick();
    };
    // the ⋯ on hover, and the same menu at a right-click (malachite#327); never in a note that can't change
    const key = document.createElement("span");
    key.className = "pm-lacts";
    // an embed in a line is only its link: no picker opens under a word in a sentence
    const get = () => linkMenu({ target, embed, edit: embed ? undefined : pick });
    if (view.editable) {
      if (!embed) {
        const pen = document.createElement("button");
        pen.type = "button";
        pen.className = "pm-lpen";
        pen.setAttribute("aria-label", "Edit link");
        pen.textContent = "✎";
        pen.onmousedown = edit;
        el.append(pen);
      }
      el.append(key);
      acts?.mount(key, get, target, embed);
      el.oncontextmenu = (e) => {
        if (!acts) return;
        e.preventDefault();
        e.stopPropagation();
        acts.open(get, { x: e.clientX, y: e.clientY }, target, embed);
      };
    }
    el.onmousedown = (e) => {
      if (e.button !== 0 || embed || (e.target as Element).closest(".pm-lpen, .pm-lacts")) return;
      if (e.altKey && view.editable) edit(e);
      else {
        e.preventDefault();
        act.follow(target, (m[3] ?? "").slice(1).trim());
      }
    };
    return {
      dom: el,
      // the ⋯ is the app's (its presses and its keys); an embed's link takes the caret as any word does
      stopEvent: (e) => !!(e.target as Element).closest?.(".pm-lacts") || (e.type === "mousedown" && !embed),
      ignoreMutation: () => true, // the ⋯ is drawn in it by React
      destroy: () => acts?.unmount(key),
    };
  }
  if (kind === "escape") el.textContent = src.slice(1);
  else {
    el.className = "pm-bracket";
    el.textContent = src;
  }
  return { dom: el };
}
const views = (
  cells?: CellSlots,
  embeds?: EmbedSlots,
  act?: InlineActs,
  toc?: () => TocLook | undefined,
  acts?: LinkActs,
) => ({
  lit: (node: Node, view: EditorView, getPos: () => number | undefined) =>
    litView(node, view, getPos, act, embeds, acts),
  // a Markdown picture mid-sentence (![alt](path)): the file drawn there, from the hub
  image: (node: Node) =>
    inlineMedia(embeds, { wiki: false, target: node.attrs.src as string, alt: (node.attrs.alt as string) ?? "" }),
  raw: (node: Node): NodeView => {
    const el = document.createElement("div");
    el.className = "pm-raw";
    el.contentEditable = "false";
    el.innerHTML = `<span class="pm-raw-tag">kept as written</span><pre>${esc(node.attrs.src as string)}</pre>`;
    el.title = `Malachite doesn't draw this block yet: it is kept exactly as written (change it in its source: ${describe("Ctrl K")} › Edit source)`;
    return { dom: el };
  },
  math_block: (node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]) =>
    new EquationView(node, view, getPos, decorations),
  // a toctree block is the Contents card (toctreeBlock.ts); any other fence a snippet
  code_block: (node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]) =>
    isToc(node)
      ? new TocView(node, view, getPos, decorations, toc ?? (() => undefined), (t, part) => act?.follow(t, part, true))
      : new SnippetView(node, view, getPos, cells, decorations),
  table: (node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]) =>
    new GridView(node, view, getPos, decorations),
  embed: (node: Node, view: EditorView, getPos: () => number | undefined, decorations: readonly Decoration[]) =>
    new EmbedView(node, view, getPos, embeds, acts, decorations),
});

/** The note's text, edited in one mode. `onChange` gets the whole text again after every change. */
/** `cells`: the languages the hub runs, and how a snippet in one draws its cell (Run, output) under its code. */
export function BlockEditor({
  text,
  session,
  readOnly,
  ariaLabel,
  onChange,
  cells,
  embeds,
  links,
  toc,
  onReady,
  say,
  palette,
  onRunAll,
  path,
  states,
}: {
  text: string;
  session?: LiveSession;
  readOnly: boolean;
  ariaLabel: string;
  onChange: (text: string) => void;
  /** The note's path: with `states`, its history and caret are kept while other files show (`path#blocks`). */
  path?: string;
  states?: DocStates;
  cells?: {
    langs: readonly string[];
    names: readonly string[];
    render: (lang: string, code: string) => ReactNode;
    convert?: (src: string) => Promise<string | null>;
  };
  /** How a line that is only an embed is drawn, and where a new diagram goes ('/' Diagram). */
  embeds?: {
    render: (e: EmbedSlot) => ReactNode;
    newDiagram?: () => string;
    targets?: (e: EmbedSlot) => Promise<EmbedTarget[]>;
    creatable?: (name: string) => boolean;
    create?: (name: string) => Promise<string | null>;
    upload?: (files: File[]) => Promise<Dropped[]>;
  };
  /** What [[ offers (the embed picker's notes, sections and files), Create “…”, and where a click on a link goes. */
  /** The editor's own changes from outside it: the properties table's (the front matter), a step that undoes. */
  /** The editor theme's colours (Settings › Editor › Theme, light or dark as the app): a snippet's code in them. */
  palette?: EditorPalette;
  /** Ctrl Shift Enter in the note: every cell runs (the Note menu's Run all cells, as the source's keys have it). */
  onRunAll?: () => void;
  /** A toast from a part of the note (a table's copy or delete). */
  say?: TableOptions["say"];
  onReady?: (api: BlockApi) => void;
  /** A toctree block's Contents card: its lines' notes and titles, the hub's contents' checks, Add here's link. */
  toc?: TocLook;
  /** `look`: a link not written yet, what its hover says (else undefined): drawn dashed. */
  links?: {
    targets: () => Promise<EmbedTarget[]>;
    follow: (target: string, part: string, wiki?: boolean) => void;
    look?: (target: string, wiki: boolean) => string | undefined;
    creatable?: (name: string) => boolean;
    create?: (name: string) => Promise<string | null>;
  };
}) {
  // inline: '$' opens the formula's popover at the caret; '[[' the link picker (the kit's Search, at the caret)
  const [mathPop, setMathPop] = useState<{ pos: number; has: boolean; tex: string; at: Rect; typed?: boolean } | null>(
    null,
  );
  const [linkPop, setLinkPop] = useState<{
    from: number;
    to: number;
    at: Rect;
    edit: boolean;
    /** `![[`: what is picked is embedded, the '!' in front of the brackets part of it. */
    embed: boolean;
    /** True when opened by typing '[[' or '![[' (Esc restores the second '['). */
    typed: boolean;
    /** Optional alias from a FormatBar text selection. */
    alias?: string;
    targets: EmbedTarget[];
  } | null>(null);
  const linked = useRef(false),
    linksRef = useRef(links),
    tocRef = useRef(toc);
  linksRef.current = links;
  tocRef.current = toc;
  const openLink = (
    v: EditorView,
    from: number,
    to: number,
    edit: boolean,
    embed = false,
    typed = true,
    alias?: string,
  ) => {
    linked.current = false;
    void (linksRef.current?.targets() ?? Promise.resolve([])).then((targets) =>
      setLinkPop({ from, to, edit, embed, typed, alias, targets, at: caretAt(v, from) }),
    );
  };
  const act = useRef<InlineActs>({ math: () => {}, link: () => {}, follow: () => {} });
  act.current = {
    math: (pos) => {
      const v = viewRef.current,
        n = v?.state.doc.nodeAt(pos);
      if (v && n) setMathPop({ pos, has: true, tex: (n.attrs.src as string).slice(1, -1), at: caretAt(v, pos) });
    },
    link: (pos) => {
      const v = viewRef.current;
      if (v && linksRef.current)
        openLink(v, pos, pos + 1, true, (v.state.doc.nodeAt(pos)?.attrs.src as string | undefined)?.startsWith("!"));
    },
    follow: (t, part, wiki) => linksRef.current?.follow(t, part, wiki),
  };
  // the embed picker: under the block, the hub's notes, their sections and files, Create “…” for a name nothing has
  const [pick, setPick] = useState<{ e: EmbedSlot; line: ReturnType<typeof lineAt>; targets: EmbedTarget[] } | null>(
    null,
  );
  const embedsRef = useRef(embeds);
  embedsRef.current = embeds;
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  const runAllRef = useRef(onRunAll);
  runAllRef.current = onRunAll;
  const [finding, setFinding] = useState(false); // Ctrl F's bar
  // the theme changed (Settings, or the app's light and dark): the code coloured again
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  useEffect(() => {
    const v = viewRef.current;
    if (v && !v.isDestroyed) v.dispatch(v.state.tr.setMeta(highlightKey, true));
  }, [palette]);
  useEffect(() => {
    if (say) setGridSay(say);
  }, [say]);
  const kindsRef = useRef<BlockKind[]>([]); // what '/' offers now: the Note menu's Insert … makes one by its id
  // the backticks typed one after another at the caret: '```' at the start of an empty paragraph is a code block
  const ticks = useRef(0);
  const choosing = useRef(false); // a Create on its way: the picker has closed, the block waits for the file
  const [embedSlots, setEmbedSlots] = useState<{ el: HTMLElement; e: EmbedSlot }[]>([]);
  // the ⋯ on each link and embed, drawn by this tree in the element its node view made (malachite#327), and the
  // menu a right-click opened at the pointer
  const [linkSlots, setLinkSlots] = useState<
    { id: number; el: HTMLElement; get: () => MenuEntry[]; title: string; embed: boolean }[]
  >([]);
  const [ctx, setCtx] = useState<{
    get: () => MenuEntry[];
    point: { x: number; y: number };
    title: string;
    embed: boolean;
  } | null>(null);
  const [slots, setSlots] = useState<{ el: HTMLElement; lang: string; code: string }[]>([]);
  const host = useRef<HTMLDivElement>(null),
    change = useRef(onChange),
    viewRef = useRef<EditorView | null>(null),
    [view, setView] = useState<EditorView | null>(null);
  change.current = onChange;
  // the '/' menu: typed at a line's start or after a space, it opens on the line; a pick removes the '/' and makes the
  // block; Esc keeps the '/' as typed
  const [slash, setSlash] = useState<{ at: number; line: ReturnType<typeof lineAt> } | null>(null);
  const dismissFormatBarRef = useRef<() => boolean>(() => false);
  const syncCursorUiRef = useRef<(v: EditorView) => void>(() => {});
  const drop = (v: EditorView, files: File[], at: number | null) => {
    const up = embedsRef.current?.upload;
    if (!files.length || !up || readOnly) return false;
    void up(files).then(
      (got) => {
        if (got.length && !v.isDestroyed) dropIn(v, got, at);
      },
      () => {},
    );
    return true;
  };
  useEffect(() => {
    const kept = !session && path && states ? states.take<KeptBlocks>(`${path}#blocks`, text) : undefined;
    const runAllKeys = {
      "Mod-Shift-Enter": () => {
        runAllRef.current?.();
        return !!runAllRef.current;
      },
    };
    const cursorSyncPlugin = new Plugin({
      props: {
        handleDOMEvents: {
          focus: (v) => {
            syncCursorUiRef.current(v);
            return false;
          },
          blur: (v) => {
            syncCursorUiRef.current(v);
            return false;
          },
        },
      },
      view(editorView) {
        let raf = 0;
        const schedule = () => {
          if (raf) cancelAnimationFrame(raf);
          raf = requestAnimationFrame(() => {
            raf = 0;
            if (!editorView.isDestroyed) syncCursorUiRef.current(editorView);
          });
        };
        const scrollEl = editorView.dom.closest(".edit") ?? editorView.dom.parentElement;
        scrollEl?.addEventListener("scroll", schedule, { passive: true });
        addEventListener("resize", schedule);
        return {
          update(v) {
            if (raf) {
              cancelAnimationFrame(raf);
              raf = 0;
            }
            syncCursorUiRef.current(v);
          },
          destroy() {
            if (raf) cancelAnimationFrame(raf);
            scrollEl?.removeEventListener("scroll", schedule);
            removeEventListener("resize", schedule);
          },
        };
      },
    });
    const mounted = [
      overlayEscape,
      keymap(runAllKeys),
      findMarks,
      codeHighlight(() => paletteRef.current),
      callouts,
      roles,
      missingLinks((t, w) => linksRef.current?.look?.(t, w)),
      blockSelection,
      blockKeys,
      ...gapPlugins,
      gapKeys,
      inlineKeys(act),
      snippetKeys,
      gridKeys,
      gridPaste,
      ...gridPlugins,
      equationKeys,
      equationPlugin,
      tocKeys,
      tocPlugin,
      inlineFormatKeys(() => dismissFormatBarRef.current()),
      inlineFormatPlugin,
      cursorSyncPlugin,
      blockEscape,
      ...plugins(!!session),
    ];
    // the history kept for this note: this mount's plugins over the kept state (prosemirror-history's field carries
    // over by its key); a note changed on disk meanwhile comes in as one more step
    let linkId = 0;
    const acts: LinkActs = {
      mount: (el, get, title, embed) =>
        setLinkSlots((l) => [...l.filter((x) => x.el !== el), { id: linkId++, el, get, title, embed }]),
      unmount: (el) => setLinkSlots((l) => l.filter((x) => x.el !== el)),
      open: (get, point, title, embed) => setCtx({ get, point, title, embed }),
    };
    let state = session
      ? session.mounted(mounted)
      : kept
        ? kept.data.state.reconfigure({ plugins: mounted })
        : EditorState.create({ doc: parse(text), plugins: mounted });
    if (kept && !kept.same) {
      const tr = reloadStep(state, text);
      if (tr) state = state.apply(tr);
    }
    const view = new EditorView(host.current!, {
      state,
      editable: () => !readOnly,
      nodeViews: views(
        cells && {
          langs: cells.langs,
          convert: (src) => cellsRef.current?.convert?.(src) ?? Promise.resolve(null), // the app's now (its files)
          mount: (el, c) => setSlots((l) => [...l.filter((x) => x.el !== el), { el, ...c }]),
          unmount: (el) => setSlots((l) => l.filter((x) => x.el !== el)),
        },
        embeds && {
          mount: (el, e) => setEmbedSlots((l) => [...l.filter((x) => x.el !== el), { el, e }]),
          unmount: (el) => setEmbedSlots((l) => l.filter((x) => x.el !== el)),
          pick: (el, e) => {
            const r = el.getBoundingClientRect(),
              limit = (el.closest(".edit") ?? el).getBoundingClientRect().bottom;
            // a click on one drawn: what it embeds now comes first, chosen, so Enter keeps it
            const now = (t: EmbedTarget) => !e.draft && t.wiki === e.wiki && t.target === e.target && t.part === e.part;
            void (embedsRef.current?.targets?.(e) ?? Promise.resolve([])).then((all) => {
              const targets = [
                ...all.filter(now).map((t) => ({ ...t, group: "Embedded now" })),
                ...all.filter((t) => !now(t)),
              ];
              setPick({ e, targets, line: { top: r.top, bottom: r.bottom, left: r.left, limit } });
            });
          },
        },
        {
          math: (p) => act.current.math(p),
          link: (p) => act.current.link(p),
          follow: (t, part, wiki) => act.current.follow(t, part, wiki),
        },
        () => tocRef.current,
        acts,
      ),
      // a long note (hundreds of blocks) draws only what is on screen (app.css .pm-long)
      attributes: (st) => ({
        class: `pm-doc doc${st.doc.childCount > 400 ? " pm-long" : ""}`,
        "aria-label": ariaLabel,
        role: "textbox",
        "aria-multiline": "true",
        // a note that can't be edited (an example, a sealed note) still takes the focus on a click, so its keys (Run all
        // cells) are heard; a note that can be edited is focusable already
        ...(readOnly ? { tabindex: "-1", "aria-readonly": "true" } : {}),
      }),
      // a key that isn't a character ends a run of backticks (a fence is typed one after another)
      handleKeyDown(_v, e) {
        if (e.key.length !== 1) ticks.current = 0;
        return false;
      },
      handleTextInput(v, from, to, text) {
        if (readOnly) return false;
        if (text !== "`") ticks.current = 0; // a run of backticks ends
        // at the gap cursor: a line there, the text typed in it ('/', '$' and '[[' as on any line); on a block an
        // arrow selected (an embed, a diagram): a line after it, never in its place (QA 0.4.0 N2)
        const sel = v.state.selection,
          block = sel instanceof NodeSelection && sel.node.isBlock;
        if (sel instanceof GapCursor || block) {
          if (block) from = sel.to;
          const tr = v.state.tr.insert(from, schema.nodes.paragraph.create());
          v.dispatch(tr.setSelection(TextSelection.create(tr.doc, ++from)));
          if ("*~".includes(text)) {
            if (handleInlineText(v, from, from, text)) return true;
            v.dispatch(v.state.tr.insertText(text).scrollIntoView());
            return true;
          }
          if (!"/$[`".includes(text)) {
            v.dispatch(v.state.tr.insertText(text).scrollIntoView());
            return true;
          }
        }
        if (!"/$[`".includes(text)) return false;
        const $from = v.state.doc.resolve(from),
          before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
        // '`': an inline code span (the code mark), as the '$' and the '[[' are: the text typed after the first
        // backtick is code, the second one ends it and the text after that is plain again
        if (text === "`") {
          if ($from.parent.type.spec.code) return false; // in a snippet: as typed
          if (/\\$/.test(before)) return false; // an escaped one: as typed
          const codeType = schema.marks.code,
            code = codeType.create(),
            after = $from.nodeAfter,
            // the marks the text typed here gets: the ones stored by the opening backtick, else the ones at the caret
            activeMarks = v.state.storedMarks ?? $from.marks(),
            // in a code span, at its end (not in the middle of one: that backtick is the text's)
            inCode =
              activeMarks.some((m) => m.type === codeType) && !(after && after.marks.some((m) => m.type === codeType));
          // '```' at the start of an empty paragraph: a code block, as the '/' menu's Code block makes one
          // (the second backtick closed an empty span: this third one is the fence's)
          if (!$from.parent.content.size && ticks.current === 2) {
            ticks.current = 0;
            insertSnippet(v, "");
            return true;
          }
          if (inCode) {
            // the span ends: the text after it is plain again; on an empty line that was its second backtick
            ticks.current = !$from.parent.content.size && ticks.current === 1 ? 2 : 0;
            v.dispatch(v.state.tr.removeStoredMark(code));
            return true;
          }
          ticks.current = !$from.parent.content.size ? ticks.current + 1 : 1;
          // the opening one: the text typed after it is code (a selection: it becomes the code span)
          if (!v.state.selection.empty) {
            const tr = v.state.tr.addMark(from, to, code);
            v.dispatch(tr.setSelection(TextSelection.create(tr.doc, to)).removeStoredMark(code));
            return true;
          }
          v.dispatch(v.state.tr.addStoredMark(code));
          return true;
        }
        if ($from.parent.type.spec.code || (v.state.storedMarks ?? $from.marks()).some((m) => m.type.spec.code))
          return false; // in code or an equation: as typed
        // '$' (not escaped, not a second one): the formula's popover, the '$' not typed
        if (text === "$") {
          if (/[\\$]$/.test(before)) return false;
          setTimeout(() => setMathPop({ pos: from, has: false, tex: "", at: caretAt(v, from), typed: true }));
          return true;
        }
        // '[[': the link picker, over the first '[' (the second isn't typed); '![[': the same picker, over the '!' and
        // the first '[' (what it picks is embedded), after a word too, as the reader reads `Look![[x]]`
        if (text === "[") {
          if (!before.endsWith("[") || !linksRef.current) return false;
          const embed = before.endsWith("![");
          openLink(v, from - (embed ? 2 : 1), from, false, embed);
          return true;
        }
        if (before && !/\s$/.test(before)) return false; // a/b, a URL: just a slash
        setTimeout(() => {
          if (viewRef.current) setSlash({ at: from, line: lineAt(viewRef.current, from) });
        });
        return false;
      },
      // copied: Markdown as the text (HTML as ProseMirror writes it); pasted text is read as Markdown, outside code
      clipboardTextSerializer: (slice) => sliceText(slice.content),
      clipboardSerializer: ownCopies,
      clipboardTextParser: (text, $at, plain) => (plain || $at.parent.type.spec.code ? null! : textSlice(text)),
      // files pasted or dropped anywhere in the note: copied in beside it, each a block under the line where they fell
      // a click on a Markdown link follows it, as on a [[link]] (its text is edited by the keys)
      handleDOMEvents: {
        // ProseMirror hands no key to a note that can't be edited (an example, a sealed note), but Run all cells isn't
        // an edit: that key is heard there too
        ...(readOnly ? { keydown: keydownHandler(runAllKeys) } : {}),
        mousedown: (v, e) => {
          const a = (e.target as Element).closest?.("a[href]");
          if (!a || e.button !== 0 || !v.dom.contains(a) || a.closest('[contenteditable="false"]')) return false;
          e.preventDefault();
          act.current.follow(a.getAttribute("href")!, "", false);
          return true;
        },
      },
      handlePaste: (v, e) => {
        if (drop(v, [...(e.clipboardData?.files ?? [])], null)) return true;
        // a Malachite copy: its Markdown. This page's own (by its nonce) comes back byte for byte; another tab's (or one
        // only claiming to be) is read as anyone's text, written afresh, so its [[links]] survive and nothing unsafe
        // does. Anyone else's HTML is read by the schema, which keeps no literal and no unsafe link from it, unless it
        // only colours Markdown source (below)
        const html = e.clipboardData?.getData("text/html") ?? "",
          text = e.clipboardData?.getData("text/plain") ?? "";
        if (!text || v.state.selection.$from.parent.type.spec.code) return false;
        if (html.includes("data-malachite-copy=")) {
          v.dispatch(v.state.tr.replaceSelection(textSlice(text, isOwnCopy(html))).scrollIntoView());
          return true;
        }
        // Markdown copied from a code editor, a text page or a terminal comes with HTML that only colours it: the text
        // is what was copied, read as Markdown, as it is when the clipboard has the text alone
        let mode = "";
        try {
          mode = String(JSON.parse(e.clipboardData?.getData("vscode-editor-data") || "{}").mode ?? "");
        } catch {
          /* not VS Code's, or not JSON: no language said */
        }
        if (!pastedMarkdown(html, text, mode)) return false;
        v.dispatch(v.state.tr.replaceSelection(textSlice(text)).scrollIntoView());
        return true;
      },
      handleDrop: (v, e) =>
        drop(
          v,
          [...((e as DragEvent).dataTransfer?.files ?? [])],
          v.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY })?.pos ?? null,
        ),
      dispatchTransaction(tr) {
        if (tr.selectionSet) ticks.current = 0; // the caret moved: a run of backticks ends
        const was = view.state.doc;
        if (session) session.apply(tr);
        else view.updateState(view.state.apply(tr));
        const next = view.state;
        if (next.doc !== was && !tr.getMeta("reload")) change.current(serialize(next.doc)); // a plugin's appended change counts too; the disk's own text isn't typing
      },
    });
    session?.attach(view);
    const hidePeers = session?.socket && attachRichTextPresence(view, session, session.socket, notePresence);
    viewRef.current = view;
    setView(view);
    onReady?.({
      // (each a no-op once the note is closed: the app may still hold this api a moment)
      setFront: (front) => {
        if (view.isDestroyed) return;
        if (front !== view.state.doc.attrs.front) view.dispatch(view.state.tr.setDocAttribute("front", front));
        view.focus();
      },
      // a kind made where the caret is, as its '/' item makes it (the Note menu's Insert …): one undo step
      insert: (id) => {
        // a cell in a language the hub doesn't run yet (the Note menu offers Julia and Python always): its snippet
        const k =
          kindsRef.current.find((x) => x.id === id) ??
          (id.startsWith("snippet-") ? { insert: (v: EditorView) => insertSnippet(v, id.slice(8)) } : null);
        if (k && !view.isDestroyed && view.editable) oneStep(view, k.insert);
      },
      refresh: () => {
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(missingKey, true).setMeta(tocKey, true));
      },
      // Edit › Undo and Redo: the note's own history (what Ctrl Z and Ctrl Shift Z take back), greyed when it is empty
      undo: () => {
        if (!view.isDestroyed && view.editable) {
          undo(view.state, view.dispatch);
          view.focus();
        }
      },
      redo: () => {
        if (!view.isDestroyed && view.editable) {
          redo(view.state, view.dispatch);
          view.focus();
        }
      },
      canUndo: () => !view.isDestroyed && view.editable && undoDepth(view.state) > 0,
      canRedo: () => !view.isDestroyed && view.editable && redoDepth(view.state) > 0,
      caretAt: (x, y) => {
        const p = view.isDestroyed ? null : view.posAtCoords({ left: x, top: y });
        if (p) view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(p.pos))));
        view.focus();
      },
      find: () => setFinding(true),
      start: () => {
        if (view.isDestroyed) return;
        const first = view.state.doc.firstChild;
        const at = first?.type.name === "heading" ? first.nodeSize - 1 : 1;
        view.dispatch(
          view.state.tr
            .setSelection(Selection.near(view.state.doc.resolve(Math.min(at, view.state.doc.content.size))))
            .scrollIntoView(),
        );
        view.focus();
      },
      reload: (t) => {
        if (view.isDestroyed) return false;
        const tr = reloadStep(view.state, t);
        if (tr) view.dispatch(tr);
        return !!tr;
      },
      merge: (mine, merged, step) => {
        if (view.isDestroyed) return;
        const tr = mergeStep(view.state, mine, merged, step);
        if (!tr) return;
        view.dispatch(tr);
        // a menu open at the caret moves with its line
        setSlash((s) => s && { ...s, at: tr.mapping.map(s.at) });
        setMathPop((m) => m && { ...m, pos: tr.mapping.map(m.pos) });
        setLinkPop((l) => l && { ...l, from: tr.mapping.map(l.from), to: tr.mapping.map(l.to) });
      },
    });
    if (kept) view.dispatch(view.state.tr.scrollIntoView()); // the caret where it was, in sight
    // live in the window's store while it shows: a rename moves it, a trash means it keeps nothing as its tab closes
    const detach =
      !session && path && states
        ? states.attach(`${path}#blocks`, () => ({
            text: serialize(view.state.doc),
            data: { state: view.state } satisfies KeptBlocks,
          }))
        : undefined;
    return () => {
      hidePeers?.();
      session?.detach();
      detach?.();
      viewRef.current = null;
      view.destroy();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the note's key remounts it
  // a snippet in each language the hub runs, by its name (not its other names: jl is julia)
  const runnable = (cells?.names ?? []).map((l) => ({
    id: `snippet-${l}`,
    label: `${l[0].toUpperCase()}${l.slice(1)} snippet`,
    group: "Math & code",
    shortcut: "```" + l,
    keys: "code cell run",
    icon: (`lang-${l}` in ICONS ? `lang-${l}` : "file-code") as IconName,
    insert: (v: EditorView) => insertSnippet(v, l),
  }));
  // a new diagram: a draft embed where it is asked for, its drawing surface open; Done writes the .diagram.svg
  const diagram: BlockKind[] = embeds?.newDiagram
    ? [
        {
          id: "diagram",
          label: "Diagram",
          group: "Insert",
          icon: "edit",
          keys: "draw flowchart svg",
          insert: (v) => insertEmbed(v, { wiki: false, target: embeds.newDiagram!(), alt: "Diagram", draft: true }),
        },
      ]
    : [];
  const embed: BlockKind[] = embeds?.targets
    ? [
        {
          id: "embed",
          label: "Note or file",
          group: "Insert",
          icon: "file",
          keys: "embed transclude psf pst flow section link",
          insert: (v) => insertEmbed(v, { wiki: true, target: "", draft: true }),
        },
      ]
    : [];
  const media: BlockKind[] = embeds?.targets
    ? (
        [
          ["image", "Image", "file-media", "picture photo png jpg"],
          ["video", "Video", "file-media", "movie clip mp4 webm"],
          ["audio", "Audio", "volume", "sound wav mp3 ogg"],
        ] as const
      ).map(([accept, label, icon, keys]) => ({
        id: accept,
        label,
        group: "Insert",
        icon,
        keys,
        insert: (v: EditorView) => insertEmbed(v, { wiki: false, target: "", draft: true, accept }),
      }))
    : [];
  const inlineExtras: BlockKind[] = [
    {
      id: "inline-math",
      label: "Math",
      group: "Inline",
      glyph: "$",
      shortcut: "$",
      keys: "latex formula",
      insert: (b) => {
        const pos = b.state.selection.from;
        setTimeout(() => {
          const real = viewRef.current;
          if (real && !real.isDestroyed) setMathPop({ pos, has: false, tex: "", at: caretAt(real, pos), typed: false });
        });
      },
    },
    ...(links
      ? [
          {
            id: "inline-link",
            label: "Link",
            group: "Inline",
            glyph: "[[",
            shortcut: "[[",
            keys: "wikilink note",
            insert: (b: EditorView) => {
              const pos = b.state.selection.from;
              setTimeout(() => {
                const real = viewRef.current;
                if (real && !real.isDestroyed) openLink(real, pos, pos, false, false, false);
              });
            },
          },
          {
            id: "inline-embed",
            label: "Embed",
            group: "Inline",
            icon: "file" as IconName,
            shortcut: "![[",
            keys: "transclude",
            insert: (b: EditorView) => {
              const pos = b.state.selection.from;
              setTimeout(() => {
                const real = viewRef.current;
                if (real && !real.isDestroyed) openLink(real, pos, pos, false, true, false);
              });
            },
          },
        ]
      : []),
  ];
  const kinds: BlockKind[] = [...blockKinds(), ...inlineExtras, ...embed, ...media, ...diagram, ...runnable];
  kindsRef.current = kinds;
  const items: SearchItem[] = kinds.map((k: BlockKind) => ({
    id: k.id,
    label: k.label,
    group: k.group,
    icon: k.icon,
    shortcut: k.shortcut,
    glyph: k.glyph ? <span className="pm-glyph">{k.glyph}</span> : undefined,
    run: () => {
      const v = viewRef.current,
        at = slash?.at;
      if (!v || at === undefined) return;
      oneStep(v, (b) => {
        // the '/' goes (for block kinds, with the space typed before it; inline kinds preserve the preceding space)
        if (b.state.doc.textBetween(at, at + 1) === "/") {
          const $at = b.state.doc.resolve(at),
            keepSpace = k.group === "Inline",
            from = !keepSpace && $at.parentOffset > 0 && b.state.doc.textBetween(at - 1, at) === " " ? at - 1 : at;
          b.dispatch(b.state.tr.delete(from, at + 1));
        }
        k.insert(b);
      });
    },
  }));
  /** The link picked: in place of the '[[' (or of the link edited); null takes the link away, its words kept. */
  const linkTo = (target: string | null) => {
    const v = viewRef.current,
      l = linkPop;
    linked.current = true;
    if (!v || !l) return;
    if (l.embed && !l.edit && target) {
      pickEmbed(v, l.from, l.to, target);
      return;
    }
    const old = l.edit ? v.state.doc.nodeAt(l.from) : null,
      words = old ? ((v.nodeDOM(l.from) as HTMLElement | null)?.firstChild?.textContent ?? "") : "";
    const alias = old
      ? /\|([^\]]*)\]\]$/.exec(old.attrs.src as string)?.[1]
      : l.alias && l.alias !== target
        ? l.alias
        : undefined; // a re-picked link keeps its words; a selection becomes the alias
    const node = target
      ? schema.nodes.lit.create({
          src: `${l.embed ? "!" : ""}[[${target}${alias !== undefined ? `|${alias}` : ""}]]`,
          kind: "wiki",
        })
      : words
        ? schema.text(words)
        : null;
    const tr = node ? v.state.tr.replaceWith(l.from, l.to, node) : v.state.tr.delete(l.from, l.to);
    v.dispatch(tr.setSelection(TextSelection.create(tr.doc, l.from + (node?.nodeSize ?? 0))));
    v.focus();
  };
  /** Nothing picked: the '[[' as typed. */
  const restore = (l = linkPop) => {
    const v = viewRef.current;
    if (v && l && !l.edit && l.typed) {
      const tr = v.state.tr.insertText("[", l.to);
      v.dispatch(tr.setSelection(TextSelection.create(tr.doc, l.to + 1)));
    }
  };
  const popoverOpen = Boolean(slash || linkPop || pick || mathPop || ctx || finding);
  return (
    <>
      {finding && view && (
        <FindBar
          view={view}
          readOnly={readOnly}
          onClose={() => {
            setFinding(false);
            view.focus();
          }}
        />
      )}
      <div ref={host} className="pm-editor" />
      {view &&
        createPortal(
          <Handles
            view={view}
            readOnly={readOnly}
            addBelow={(end) => {
              // an empty line under the block, the '/' menu open on it
              const tr = view.state.tr.insert(end, schema.nodes.paragraph.create(null, schema.text("/")));
              view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 2)));
              view.focus();
              setSlash({ at: end + 1, line: lineAt(view, end + 1) });
            }}
            turn={(pos, k) => {
              view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos + 1))));
              oneStep(view, k.insert);
            }}
          />,
          host.current!,
        )}
      {slots.map((s) => cells && createPortal(cells.render(s.lang, s.code), s.el, `cell-${slots.indexOf(s)}`))}
      {linkSlots.map((s) => {
        const entries = s.get();
        return entries.length
          ? createPortal(
              <ActionKey
                entries={entries}
                title={s.title}
                label={s.embed ? "Embed actions" : "Link actions"}
                className="pm-lkey"
                onOpenChange={(open) => s.el.classList.toggle("open", open)} // stays while its menu is open
              />,
              s.el,
              String(s.id),
            )
          : null;
      })}
      {ctx && (
        <ActionMenu
          open
          onClose={() => {
            setCtx(null);
            viewRef.current?.focus();
          }}
          entries={ctx.get()}
          point={ctx.point}
          title={ctx.title}
          aria-label={ctx.embed ? "Embed actions" : "Link actions"}
        />
      )}
      {embedSlots.map((s, i) => embeds && createPortal(embeds.render(s.e), s.el, `embed-${i}`))}
      {pick && (
        <Search
          line={pick.line}
          action="embed"
          placeholder={
            pick.e.wiki
              ? "A note, a section, a flow, a file…"
              : `Pick ${pick.e.accept ?? "a picture, a video or a sound"}`
          }
          items={pick.targets.map((t) => ({
            id: t.id,
            label: t.label,
            group: t.group,
            icon: t.icon,
            detail: t.detail,
            run: () => {
              const set = (target: string) =>
                pick.e.set({
                  target,
                  part: t.part,
                  alt: t.wiki ? "" : pick.e.alt,
                  wiki: t.wiki,
                  draft: false,
                  accept: null,
                });
              if (!t.choose) {
                set(t.target);
                viewRef.current?.focus();
                return;
              }
              choosing.current = true; // the picker closes while the file is chosen and copied in: the block waits for it
              void t.choose().then((target) => {
                choosing.current = false;
                if (target) set(target);
                else if (pickedNothing(viewRef.current!)) pick.e.remove();
                viewRef.current?.focus();
              });
            },
          }))}
          extra={(q) =>
            pick.e.wiki &&
            embeds?.create &&
            embeds.creatable?.(q) &&
            !pick.targets.some((t) => t.label.toLowerCase().includes(q.trim().toLowerCase()))
              ? [
                  {
                    id: "create",
                    label: `Create “${q.trim()}”`,
                    group: "New",
                    icon: "new-file",
                    run: () => {
                      // the line is written once the file is made, with the name it was made under; else the block goes
                      choosing.current = true;
                      void embeds.create!(q).then((name) => {
                        choosing.current = false;
                        if (name) pick.e.set({ target: name, part: "", alt: "", wiki: true, draft: false });
                        else if (viewRef.current && pickedNothing(viewRef.current)) pick.e.remove();
                        viewRef.current?.focus();
                      });
                    },
                  },
                ]
              : []
          }
          onClose={() => {
            if (pick.e.draft && !pick.e.target)
              setTimeout(() => {
                const v = viewRef.current;
                if (v && !choosing.current && pickedNothing(v)) pick.e.remove();
              });
            setPick(null);
          }}
        />
      )}
      {mathPop && (
        <MathPop
          at={mathPop.at}
          tex={mathPop.tex}
          onTex={(tex) => {
            const v = viewRef.current;
            if (!v) return;
            const src = mathSrc(tex),
              m = mathPop;
            if (src)
              v.dispatch(
                m.has
                  ? v.state.tr.setNodeMarkup(m.pos, undefined, { src, kind: "math" })
                  : v.state.tr.insert(m.pos, schema.nodes.lit.create({ src, kind: "math" })),
              );
            else if (m.has) v.dispatch(v.state.tr.delete(m.pos, m.pos + 1));
            setMathPop({ ...m, tex, has: !!src });
          }}
          onClose={(how) => {
            const v = viewRef.current,
              m = mathPop;
            setMathPop(null);
            if (!v) return;
            // Esc on an empty one: the '$' as typed, written \$
            if (!m.has && how === "escape" && m.typed !== false)
              v.dispatch(v.state.tr.insert(m.pos, schema.nodes.lit.create({ src: "\\$", kind: "escape" })));
            const after = m.pos + (m.has || (how === "escape" && m.typed !== false) ? 1 : 0);
            v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, after)));
            v.focus();
          }}
        />
      )}
      {linkPop && (
        <Search
          line={linkPop.at}
          action="link"
          placeholder="Link to a note or a section…"
          items={[
            ...(linkPop.edit
              ? [
                  {
                    id: "unlink",
                    label: "Remove the link",
                    group: "Link",
                    icon: "trash" as IconName,
                    run: () => linkTo(null),
                  },
                ]
              : []),
            ...linkPop.targets
              .filter((t) => t.wiki && !t.choose)
              .map((t) => ({
                id: t.id,
                label: t.label,
                group: t.group,
                icon: t.icon,
                detail: t.detail,
                run: () => linkTo(`${t.target}${t.part ? `#${t.part}` : ""}`),
              })),
          ]}
          extra={(q) =>
            links?.create &&
            links.creatable?.(q) &&
            !linkPop.targets.some((t) => t.label.toLowerCase().includes(q.trim().toLowerCase()))
              ? [
                  {
                    id: "create",
                    label: `Create “${q.trim()}”`,
                    group: "New",
                    icon: "new-file",
                    run: () => {
                      linked.current = true;
                      void links.create!(q).then((name) => {
                        if (name) linkTo(name);
                        else linkPop.edit || restore();
                      });
                    },
                  },
                ]
              : []
          }
          onClose={() => {
            const was = linkPop;
            setLinkPop(null);
            setTimeout(() => {
              if (!linked.current && !was.edit) restore(was);
              viewRef.current?.focus();
            });
          }}
        />
      )}
      {slash && (
        <Search
          items={items}
          line={slash.line}
          action="insert"
          placeholder="Type to filter blocks"
          onClose={() => {
            setSlash(null);
            viewRef.current?.focus();
          }}
        />
      )}
      <CursorOverlays
        view={view}
        readOnly={readOnly}
        popoverOpen={popoverOpen}
        hasLinks={Boolean(links)}
        onLink={(v, from, to, selected) => openLink(v, from, to, false, false, false, selected)}
        onMath={(v, from, to) => {
          const raw = v.state.doc.textBetween(from, to, " ");
          const src = mathSrc(raw);
          if (src) {
            const tr = v.state.tr.replaceWith(from, to, schema.nodes.lit.create({ src, kind: "math" }));
            v.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 1)));
            setMathPop({ pos: from, has: true, tex: src.slice(1, -1), at: caretAt(v, from), typed: false });
          } else {
            setMathPop({ pos: to, has: false, tex: "", at: caretAt(v, to), typed: false });
          }
        }}
        dismissRef={dismissFormatBarRef}
        syncRef={syncCursorUiRef}
      />
    </>
  );
}
