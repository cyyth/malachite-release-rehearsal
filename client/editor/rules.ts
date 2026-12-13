// The one-mode editor's line shortcuts, Notion's: at a line's start, # ## ### then a space make a
// heading, - * + a bulleted list, 1. or 1) a numbered one, [] [ ] [x] and - [ ] a to-do, > a quote, and the characters go. Backspace
// right after one brings the characters back as text (written escaped, \#, so the file reads as the note looks).
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { history, redo, undo } from "prosemirror-history";
import {
  baseKeymap,
  chainCommands,
  joinBackward,
  lift,
  liftEmptyBlock,
  selectNodeBackward,
  deleteSelection,
  setBlockType,
} from "prosemirror-commands";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import {
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Plugin,
  type Transaction,
} from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { wrapIn } from "prosemirror-commands";
import { schema } from "./noteDocument.ts";
import { registerBlock } from "./blocks.ts";

const s = schema.nodes;
/** The to-do's box: a lit node, `[ ]` or `[x]`, drawn as a checkbox (the file keeps the Markdown). */
const box = (checked: boolean) => s.lit.create({ src: checked ? "[x]" : "[ ]", kind: "bracket" });

/** A to-do's box: the lit node `[ ]` or `[x]` that opens its line. */
const isBox = (n: import("prosemirror-model").Node | null | undefined) =>
  !!n && n.type === s.lit && /^\[[ xX]\]$/.test(n.attrs.src as string);

/** A to-do where the line is: a bulleted list whose item opens with the box, the caret after it. */
const todoLine = (state: EditorState, start: number, end: number, checked: boolean) => {
  const $start = state.doc.resolve(start);
  const item = s.list_item.create(null, s.paragraph.create(null, [box(checked), schema.text(" ")]));
  const from = $start.before(),
    to = $start.after();
  const rest = $start.parent.content.cut(end - $start.start());
  const para = item.firstChild!.copy(item.firstChild!.content.append(rest));
  const tr = state.tr.replaceWith(
    from,
    to,
    s.bullet_list.create({ tight: true, bullet: "-" }, s.list_item.create(null, para)),
  );
  return tr.setSelection(TextSelection.create(tr.doc, from + 5)); // after the box and its space
};

/** `[] `, `[ ] `, `[x] `, `[X] ` at a line's start: a to-do; inside a list, the box opens in that item. */
const todo = new InputRule(/^\[([ xX]?)\]\s$/, (state, m, start, end) => {
  const checked = /[xX]/.test(m[1]);
  const $start = state.doc.resolve(start);
  if ($start.depth > 1 && $start.node(-1).type === s.list_item)
    return state.tr.replaceWith(start, end, box(checked)).insertText(" ");
  return todoLine(state, start, end, checked);
});

/** `- [ ] `, `- [x] `, `- [X] ` at a line's start: the Markdown task syntax, a to-do all the same. */
const todoMd = new InputRule(/^-\s+\[([ xX])\]\s$/, (state, m, start, end) => {
  const $start = state.doc.resolve(start);
  if ($start.depth > 1) return null; // in a list, the "- " rule nests the line
  return todoLine(state, start, end, /[xX]/.test(m[1]));
});

/** Ctrl A: the block's text first (Notion's), then, pressed again, the whole note. */
const blockFirst: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return false;
  const a = $from.start(),
    b = $from.end();
  if ($from.pos === a && $to.pos === b) return false; // the block already: the note (baseKeymap's selectAll)
  if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, a, b)));
  return true;
};

/** Backspace at the start of a heading, a list item or a quote: its kind goes, its words stay (Notion's). */
const toText: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || $cursor.parentOffset > 0) return false;
  if ($cursor.parent.type === s.heading) return setBlockType(s.paragraph)(state, dispatch);
  for (let d = $cursor.depth - 1; d > 0; d--) {
    const t = $cursor.node(d).type;
    if (t === s.list_item) return leaving(liftListItem(s.list_item))(state, dispatch);
    if (t === s.blockquote) return lift(state, dispatch);
  }
  return false;
};

/** The end of the text in a block: its last line's end (a list: its last item's line). */
const textEnd = (at: number, node: import("prosemirror-model").Node): number => {
  if (node.isTextblock) return at + 1 + node.content.size;
  const last = node.lastChild;
  if (!last) return at;
  return textEnd(at + 1 + (node.content.size - last.nodeSize), last);
};

/** A to-do that has left its list keeps no box: the line where the caret is, outside any list item, loses the box that
 *  opens it and the space after it (the box is the list item's, and alone it is a checkbox with nothing to check). */
const unbox = (tr: Transaction): Transaction => {
  const { $from } = tr.selection;
  if (!$from.parent.isTextblock || !isBox($from.parent.firstChild)) return tr;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === s.list_item) return tr; // still an item: still a to-do
  const next = $from.parent.maybeChild(1),
    start = $from.start();
  return tr.delete(start, start + 1 + (next?.isText && next.text!.startsWith(" ") ? 1 : 0));
};
/** `command`, and a to-do it takes out of its list loses its box (one transaction: one undo step). */
const leaving =
  (command: Command): Command =>
  (state, dispatch) =>
    command(state, dispatch && ((tr) => dispatch(unbox(tr))));

/** Backspace at the start of an empty list item: the item goes, the caret to the end of the line before it, so a
 *  second Backspace edits that line instead of the empty item coming back (it used to be lifted out of the list,
 *  and the next Backspace pulled it straight back in). */
const dropEmptyItem: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || $cursor.parentOffset > 0) return false;
  const d = $cursor.depth;
  if (d < 2 || $cursor.node(d - 1).type !== s.list_item) return false;
  const item = $cursor.node(d - 1);
  // only an item whose line is empty (one with a list in it is left to the other commands)
  if (item.childCount !== 1 || item.firstChild!.type !== s.paragraph || item.firstChild!.content.size > 0) return false;
  const list = $cursor.node(d - 2);
  const index = $cursor.index(d - 2); // the item's place in the list
  const parent = $cursor.node(d - 3);
  if (!dispatch) return true;
  const tr = state.tr;
  if (index > 0) {
    // a line before it in the same list: the item goes, the caret to the end of that line
    const before = $cursor.before(d - 1),
      prev = list.child(index - 1);
    tr.delete(before, $cursor.after(d - 1));
    tr.setSelection(Selection.near(tr.doc.resolve(textEnd(before - prev.nodeSize, prev)), -1));
  } else if (list.childCount === 1 && parent.childCount === 1) {
    // the note would be left with nothing: the item is lifted out of the list instead (a plain line)
    return liftListItem(s.list_item)(state, dispatch);
  } else {
    // the first item of the list: it goes (the list with it, if it was the only item), the caret to the line before
    const listStart = $cursor.before(d - 2),
      listIndex = $cursor.index(d - 3); // the list's place in its parent
    if (list.childCount === 1) tr.delete(listStart, $cursor.after(d - 2));
    else tr.delete($cursor.before(d - 1), $cursor.after(d - 1));
    const before = listIndex > 0 ? parent.child(listIndex - 1) : null;
    const at = before && !before.isAtom ? textEnd(listStart - before.nodeSize, before) : listStart; // after a leaf block (hr, diagram, embed) the caret goes beside it, not inside it
    tr.setSelection(Selection.near(tr.doc.resolve(at), listIndex > 0 ? -1 : 1));
  }
  dispatch(tr);
  return true;
};

/** Whether the caret is in the first line of a to-do item (a list item whose line opens with a box). */
const inTodo = ($pos: import("prosemirror-model").ResolvedPos) => {
  const d = $pos.depth;
  if (d < 2 || $pos.parent.type !== s.paragraph) return false;
  const item = $pos.node(d - 1);
  return item.type === s.list_item && item.firstChild === $pos.parent && isBox($pos.parent.firstChild);
};

const splitItem = splitListItem(s.list_item, { number: null }); // a new item counts on: it has no number of its own

/** `first` and then `next` on the state it leaves, as one transaction (one undo step). */
const thenDo = (state: EditorState, first: Transaction, next: Command, dispatch: (tr: Transaction) => void) => {
  let done = false;
  next(state.apply(first), (after) => {
    done = true;
    for (const step of after.steps) first.step(step);
    first.setSelection(TextSelection.create(first.doc, after.selection.from, after.selection.to));
    dispatch(first.scrollIntoView());
  });
  return done;
};

/** Enter: a new list item that counts on; in a to-do, the new item is a to-do too, unticked. An item left with only its
 *  box ends the list as an empty bullet does (the box goes: the line is plain text). */
const enter: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if (!inTodo($from)) return splitItem(state, dispatch);
  const line = $from.parent;
  const bare =
    state.selection.empty && line.childCount <= 2 && (line.childCount === 1 || !line.child(1).textContent.trim());
  if (bare) {
    // only the box on the line: its words go, then the empty item leaves its list (or its nest) as any empty item does
    if (!dispatch) return true;
    const tr = state.tr.delete($from.start(), $from.end());
    tr.setSelection(TextSelection.create(tr.doc, $from.start()));
    return thenDo(state, tr, chainCommands(splitItem, liftEmptyBlock), dispatch);
  }
  return splitItem(
    state,
    dispatch &&
      ((tr) => {
        // the caret is at the start of the new item's line: it gets a box (the old line's text after the caret moved
        // there); the item above it, when the caret was before the box and nothing stayed there, gets one too
        const from = tr.steps.length,
          $h = tr.selection.$from,
          d = $h.depth,
          fresh = $h.parent,
          at = $h.start(),
          had = isBox(fresh.firstChild),
          lead = !had && fresh.firstChild?.isText && /^\s/.test(fresh.firstChild.text!); // " one": the space is there
        if (!had) tr.insert(at, lead ? [box(false)] : [box(false), schema.text(" ")]);
        const list = $h.node(d - 2),
          i = $h.index(d - 2),
          above = i > 0 ? list.child(i - 1) : null;
        if (above?.firstChild?.type === s.paragraph && above.firstChild.content.size === 0)
          tr.insert($h.before(d - 1) - above.nodeSize + 2, [box(false), schema.text(" ")]);
        // the caret stays before a box that was there; after the new box and its space otherwise
        const m = tr.mapping.slice(from);
        tr.setSelection(TextSelection.create(tr.doc, had ? m.map(at, -1) : m.map(at, 1) + (lead ? 1 : 0)));
        dispatch(tr);
      }),
  );
};

/** Tab: the key is eaten, so the focus never leaves the note (a list's item still nests). */
const stay: Command = () => true;

export const lineRules = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,3})\s$/, s.heading, (m) => ({ level: m[1].length })),
    todo,
    todoMd,
    wrappingInputRule(/^\s*([-+*])\s$/, s.bullet_list, (m) => ({ bullet: m[1], tight: true })),
    wrappingInputRule(
      /^(\d+)([.)])\s$/,
      s.ordered_list,
      (m) => ({ order: +m[1], delim: m[2], tight: true }),
      (m, node) => node.childCount + (node.attrs.order as number) === +m[1],
    ),
    wrappingInputRule(/^\s*>\s$/, s.blockquote),
  ],
});

/** The editor's plugins: the shortcuts, history, and the keys (Enter continues a list, Tab nests an item). */
export function plugins(): Plugin[] {
  return [
    lineRules,
    history({ depth: 200 }), // kept per note across switches
    keymap({
      "Mod-z": undo,
      "Mod-Shift-z": redo,
      "Mod-y": redo,
      "Mod-a": blockFirst,
      Backspace: chainCommands(undoInputRule, deleteSelection, dropEmptyItem, toText, joinBackward, selectNodeBackward),
      Enter: enter,
      Tab: chainCommands(sinkListItem(s.list_item), stay),
      "Shift-Tab": chainCommands(leaving(liftListItem(s.list_item)), stay),
    }),
    keymap(baseKeymap),
  ];
}

// the line kinds in the '/' menu: the line where the caret is becomes the kind (its words kept)
const toKind = (make: Command) => (view: EditorView) => {
  let st = view.state;
  // out of any list or quote first, so a heading isn't left inside a list
  while (liftListItem(s.list_item)(st, (tr) => view.dispatch(tr)) || lift(st, (tr) => view.dispatch(tr)))
    st = view.state;
  // a to-do taken out of its list keeps no box (the to-do kind puts a new one in)
  const bare = unbox(view.state.tr);
  if (bare.docChanged) view.dispatch(bare);
  make(view.state, (tr) => view.dispatch(tr), view);
  view.focus();
};
const firstIsBox = (n: import("prosemirror-model").Node) => {
  const c = n.firstChild?.firstChild?.firstChild;
  return !!c && c.type === s.lit && /^\[[ xX]\]$/.test(c.attrs.src as string);
};
registerBlock(
  {
    id: "text",
    label: "Text",
    group: "Basic",
    glyph: "¶",
    is: (n) => n.type === s.paragraph,
    insert: toKind(setBlockType(s.paragraph)),
  },
  {
    id: "h1",
    label: "Heading 1",
    group: "Basic",
    icon: "heading-1",
    is: (n) => n.type === s.heading && n.attrs.level === 1,
    shortcut: "#",
    keys: "title",
    insert: toKind(setBlockType(s.heading, { level: 1 })),
  },
  {
    id: "h2",
    label: "Heading 2",
    group: "Basic",
    icon: "heading-2",
    is: (n) => n.type === s.heading && n.attrs.level === 2,
    shortcut: "##",
    keys: "subtitle",
    insert: toKind(setBlockType(s.heading, { level: 2 })),
  },
  {
    id: "h3",
    label: "Heading 3",
    group: "Basic",
    icon: "heading-3",
    is: (n) => n.type === s.heading && (n.attrs.level as number) >= 3,
    shortcut: "###",
    insert: toKind(setBlockType(s.heading, { level: 3 })),
  },
  {
    id: "ul",
    label: "Bulleted list",
    group: "Basic",
    icon: "list-unordered",
    is: (n) => n.type === s.bullet_list && !firstIsBox(n),
    shortcut: "-",
    keys: "bullet",
    insert: toKind(wrapIn(s.bullet_list, { tight: true, bullet: "-" })),
  },
  {
    id: "ol",
    label: "Numbered list",
    group: "Basic",
    glyph: "1.",
    is: (n) => n.type === s.ordered_list,
    shortcut: "1.",
    keys: "ordered",
    insert: toKind(wrapIn(s.ordered_list, { tight: true, order: 1, delim: "." })),
  },
  {
    id: "todo",
    // the menu's filter matches the label alone, so the words it is found by are in it: "to-do", "task", "checkbox"
    label: "To-do (checkbox, task)",
    group: "Basic",
    icon: "tasklist",
    is: (n) => n.type === s.bullet_list && firstIsBox(n),
    shortcut: "[]",
    keys: "task check",
    insert: (view) => {
      toKind(wrapIn(s.bullet_list, { tight: true, bullet: "-" }))(view);
      const st = view.state;
      view.dispatch(
        st.tr.insert(st.selection.$from.start(), [s.lit.create({ src: "[ ]", kind: "bracket" }), schema.text(" ")]),
      );
    },
  },
  {
    id: "quote",
    label: "Quote",
    group: "Basic",
    icon: "quote",
    is: (n) => n.type === s.blockquote,
    shortcut: ">",
    insert: toKind(wrapIn(s.blockquote)),
  },
);
