// The one-mode editor's line shortcuts, Notion's: at a line's start, # ## ### then a space make a
// heading, - * + a bulleted list, 1. or 1) a numbered one, [] [ ] [x] and - [ ] a to-do, > a quote, and the characters go. Backspace
// right after one brings the characters back as text (written escaped, \#, so the file reads as the note looks).
// On an empty line, --- or ___ make a separator.
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { closeHistory } from "prosemirror-history";
import {
  baseKeymap,
  chainCommands,
  joinBackward,
  joinForward,
  lift,
  liftEmptyBlock,
  selectNodeBackward,
  selectNodeForward,
  deleteSelection,
  setBlockType,
} from "prosemirror-commands";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { wrapIn } from "prosemirror-commands";
import { schema } from "../../shared/noteDocument.ts";
import { registerBlock } from "./blocks.ts";
import { ownHistory, undo, redo } from "./ownUndo.ts";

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

/** Backspace at the start of a heading, a list item or a quote: its kind goes, its words stay (Notion's). A nested to-do
 *  lifted into the list around it is still an item, so it keeps its box, and the caret goes after the box: what is typed
 *  next goes before the words, never before the box (QA M5). */
const toText: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || $cursor.parentOffset > 0) return false;
  if ($cursor.parent.type === s.heading) return setBlockType(s.paragraph)(state, dispatch);
  for (let d = $cursor.depth - 1; d > 0; d--) {
    const t = $cursor.node(d).type;
    if (t === s.list_item)
      return leaving(liftListItem(s.list_item))(state, dispatch && ((tr) => dispatch(afterBox(tr))));
    if (t === s.blockquote) return lift(state, dispatch);
  }
  return false;
};

/** The caret, at the start of a line that opens with a box, put after the box and its space. */
const afterBox = (tr: Transaction): Transaction => {
  const { $from, empty } = tr.selection;
  if (!empty || $from.parentOffset > 0 || !isBox($from.parent.firstChild)) return tr;
  return tr.setSelection(TextSelection.create(tr.doc, $from.pos + wordsAt($from.parent)));
};

/** Where a to-do's words start on its line: past the box and the space after it (`- [ ] words`). */
const wordsAt = (line: import("prosemirror-model").Node) => {
  const next = line.maybeChild(1);
  return 1 + (next?.isText && next.text!.startsWith(" ") ? 1 : 0);
};

/** Backspace with the caret just after a to-do's box (or its space): an empty to-do goes, as any empty item does (one
 *  Backspace, as from 0.5.1; QA M7), and one with words is taken out as from the start of its line. Deleting the space
 *  alone would write `- [ ]x`, which no other reader takes for a to-do. */
const todoBack: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || !inTodo($cursor) || $cursor.parentOffset === 0) return false;
  const line = $cursor.parent;
  if ($cursor.parentOffset > wordsAt(line)) return false;
  const bare = line.childCount === 1 || (line.childCount === 2 && line.child(1).isText && !line.child(1).text!.trim());
  if (bare && $cursor.node(-1).childCount > 1) {
    // an empty to-do that holds a list (Enter at the end of a to-do with children): its line goes, the caret to the end
    // of the line before, and what it held goes back under that line (QA R3)
    const prev = lineBefore(state, $cursor.before());
    if (prev === null || state.doc.resolve(prev).node(-1).type !== s.list_item) return false;
    if (dispatch) {
      const tr = state.tr.delete(prev, $cursor.end());
      dispatch(tr.setSelection(TextSelection.create(tr.doc, prev)).scrollIntoView());
    }
    return true;
  }
  if (bare && $cursor.node(-1).childCount === 1) {
    // its box and space go, then the empty item, with the caret to the line before it
    if (!dispatch) return true;
    const tr = state.tr.delete($cursor.start(), $cursor.end());
    tr.setSelection(TextSelection.create(tr.doc, $cursor.start()));
    return thenDo(state, tr, dropEmptyItem, dispatch);
  }
  // words after the box: as Backspace at the line's start (the box goes with the list, or stays in the list around it)
  const tr = state.tr.setSelection(TextSelection.create(state.doc, $cursor.start()));
  if (!dispatch) return toText(state.apply(tr));
  return thenDo(state, tr, toText, dispatch);
};

/** The end of the line just before `pos` (a block's start), or null when something that is not a line (a rule, a
 *  diagram) or nothing is there. */
const lineBefore = (state: EditorState, pos: number): number | null => {
  const $pos = state.doc.resolve(pos);
  const text = Selection.findFrom($pos, -1, true),
    any = Selection.findFrom($pos, -1);
  return text instanceof TextSelection && any instanceof TextSelection && text.from === any.from ? text.from : null;
};

/** Delete at the end of a list item's line when the next line is a to-do's: that line's words join this one, its box
 *  goes (never `[ ] beta` written as text under this line), and the items under it stay, now under this line. As
 *  Backspace takes a to-do's box with it, so does Delete (QA R1). */
const todoForward: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || $cursor.parentOffset < $cursor.parent.content.size) return false;
  if ($cursor.depth < 2 || $cursor.node(-1).type !== s.list_item) return false; // a line above a list: unbox (QA M6)
  const after = state.doc.resolve($cursor.after());
  const text = Selection.findFrom(after, 1, true),
    any = Selection.findFrom(after, 1);
  if (!(text instanceof TextSelection) || !(any instanceof TextSelection) || text.from !== any.from) return false;
  const $next = text.$from;
  if ($next.parentOffset > 0 || !inTodo($next)) return false;
  if (dispatch) {
    const tr = state.tr.delete($cursor.pos, $next.pos + wordsAt($next.parent));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, $cursor.pos)).scrollIntoView());
  }
  return true;
};

/** Delete with the caret before a to-do's box: the box goes with its space (a plain item), never leaving ` words`. */
const boxForward: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || $cursor.parentOffset > 0 || !inTodo($cursor)) return false;
  if (dispatch) dispatch(state.tr.delete($cursor.pos, $cursor.pos + wordsAt($cursor.parent)).scrollIntoView());
  return true;
};

/** Backspace at the start of a paragraph outside any list, right after a to-do's line: its words join that line, as
 *  they would join a paragraph's (it used to join the list as a plain bullet, `- Outro.`). */
const joinToTodo: Command = (state, dispatch) => {
  const { $cursor } = state.selection as { $cursor?: import("prosemirror-model").ResolvedPos };
  if (!$cursor || $cursor.parentOffset > 0 || $cursor.parent.type !== s.paragraph) return false;
  for (let d = $cursor.depth - 1; d > 0; d--) if ($cursor.node(d).type === s.list_item) return false;
  const prev = lineBefore(state, $cursor.before());
  if (prev === null || !inTodo(state.doc.resolve(prev))) return false;
  if (dispatch) {
    const tr = state.tr.delete(prev, $cursor.pos);
    // the paragraph's words are on the to-do's line now: lists it stood between are one list again
    const $gap = tr.doc.resolve(tr.mapping.map($cursor.after(), -1)),
      [x, y] = [$gap.nodeBefore, $gap.nodeAfter];
    if (x && y && x.type === y.type && (x.type === s.bullet_list || x.type === s.ordered_list)) tr.join($gap.pos);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, prev)).scrollIntoView());
  }
  return true;
};

/** Tab: an item nested in a new list makes it as tight as the one it was in (a new list is loose by default, which
 *  wrote a blank line between a to-do and the items under it). A list it joins is left as it is. */
const sinkTight: Command = (state, dispatch) =>
  sinkListItem(s.list_item)(
    state,
    dispatch &&
      ((tr) => {
        const { $from } = tr.selection;
        for (let d = $from.depth; d > 0; d--) {
          const list = $from.node(d);
          if (list.type !== s.bullet_list && list.type !== s.ordered_list) continue;
          const around = d > 2 ? $from.node(d - 2) : null;
          if (around?.type === list.type && around.attrs.tight && !list.attrs.tight && list.childCount === 1)
            tr.setNodeMarkup($from.before(d), null, { ...list.attrs, tight: true });
          break;
        }
        dispatch(tr);
      }),
  );

/** The end of the text in a block: its last line's end (a list: its last item's line). */
const textEnd = (at: number, node: import("prosemirror-model").Node): number => {
  if (node.isTextblock) return at + 1 + node.content.size;
  const last = node.lastChild;
  if (!last) return at;
  return textEnd(at + 1 + (node.content.size - last.nodeSize), last);
};

/** A to-do that has left its list keeps no box: each line the transaction touched (or the caret is in) that is outside
 *  any list item loses the box that opens it and the space after it (the box is the list item's, and alone it is a
 *  checkbox with nothing to check). Backspace, Delete (QA M6), Shift Tab and the '/' kinds. */
const unbox = (tr: Transaction): Transaction => {
  const near: [number, number][] = [[tr.selection.from, tr.selection.to]];
  tr.mapping.maps.forEach((m, i) => {
    const rest = tr.mapping.slice(i + 1);
    m.forEach((_a, _b, from, to) => near.push([rest.map(from, -1), rest.map(to, 1)]));
  });
  const lines = new Set<number>();
  for (const [a, b] of near)
    tr.doc.nodesBetween(Math.max(0, a - 1), Math.min(tr.doc.content.size, b + 1), (n, pos) => {
      if (n.isTextblock) {
        if (isBox(n.firstChild)) lines.add(pos);
        return false;
      }
      return n.type !== s.list_item; // a line in a list item is still a to-do
    });
  for (const pos of [...lines].sort((x, y) => y - x)) {
    const line = tr.doc.nodeAt(pos)!;
    tr.delete(pos + 1, pos + 1 + wordsAt(line));
  }
  return tr;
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
    // a nested one is lifted as Shift-Tab lifts it, the items after it now under it (QA R2); a top-level one ends its list
    const nested = $from.depth > 3 && $from.node(-3).type === s.list_item;
    const out = nested ? liftListItem(s.list_item) : chainCommands(splitItem, liftEmptyBlock);
    return thenDo(state, tr, reboxed(out), dispatch);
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

/** `command`, and the line it leaves the caret on, empty and still an item's own line (a nested to-do lifted into the
 *  list around it), gets a box: a to-do it was, a to-do it stays (QA L1). A line that is not its item's first is a
 *  paragraph under it, where a box would be written as text: it gets none (QA R2). */
const reboxed =
  (command: Command): Command =>
  (state, dispatch) =>
    command(
      state,
      dispatch &&
        ((tr) => {
          const { $from } = tr.selection;
          const own = $from.depth > 1 && $from.node(-1).type === s.list_item && $from.index(-1) === 0;
          if ($from.parent.content.size === 0 && own) tr.insert($from.pos, [box(false), schema.text(" ")]);
          dispatch(tr);
        }),
    );

/** Typing at a to-do's line before its box, or right after the box with no space: the words go after the box and its
 *  space, so the file never says `- X[ ] words` or `- [ ]x` (QA M5, M7). */
const typing = new Plugin({
  props: {
    handleTextInput(view, from, to, text) {
      const $from = view.state.doc.resolve(from);
      if (from !== to || !inTodo($from) || $from.parentOffset > 1) return false;
      const line = $from.parent,
        spaced = wordsAt(line) === 2,
        at = $from.start() + 1 + (spaced ? 1 : 0);
      const tr = view.state.tr.insertText(spaced ? text : ` ${text}`, at);
      view.dispatch(
        tr.setSelection(TextSelection.create(tr.doc, at + text.length + (spaced ? 0 : 1))).scrollIntoView(),
      );
      return true;
    },
  },
});

/** The separator's marks: `---` and `___` typed on an empty line (`***` starts bold italic; existing `***` in files still parses and round-trips as a separator). */
const SEPARATOR = new Set(["-", "_"]);
/** Whether the separator was just made by typing and nothing has happened since (no edit, no move of the caret):
 *  Backspace then takes it back, as it does a line shortcut's. */
const justMade = new PluginKey<boolean>("separator");

/** The empty line `at` (a top-level paragraph of `size`) made a separator with a new empty line under it, the caret
 *  there: the separator is a block of its own, written `---` between blank lines (noteDocument.ts serialize). */
const separatorIn = (state: EditorState, at: number, line: import("prosemirror-model").Node): Transaction => {
  const eol = line.attrs.eol as string | null;
  const tr = state.tr.replaceWith(at, at + line.nodeSize, [
    s.horizontal_rule.create({ eol }),
    s.paragraph.create({ eol }),
  ]);
  return tr.setSelection(TextSelection.create(tr.doc, at + 2));
};

/** `---` or `___` typed on an empty line of the note (not in a list or a quote, where it is the item's words):
 *  the third character is typed, then the line becomes a separator as a step of its own, so one undo gives the
 *  three characters back (and Backspace right after does, as it does for a heading's `# `). */
const separators = new Plugin({
  key: justMade,
  state: {
    init: () => false,
    apply: (tr, v) => (tr.getMeta(justMade) as boolean | undefined) ?? (tr.docChanged || tr.selectionSet ? false : v),
  },
  props: {
    handleTextInput(view, from, to, text) {
      if (from !== to || !SEPARATOR.has(text)) return false;
      const $from = view.state.doc.resolve(from),
        line = $from.parent;
      if ($from.depth !== 1 || line.type !== s.paragraph || line.childCount !== 1 || !line.firstChild!.isText)
        return false;
      if (line.textContent !== text + text || $from.parentOffset !== 2 || line.firstChild!.marks.length) return false;
      view.dispatch(view.state.tr.insertText(text, from, to));
      const typed = view.state.doc.nodeAt($from.before())!;
      view.dispatch(
        closeHistory(separatorIn(view.state, $from.before(), typed))
          .setMeta(justMade, true)
          .scrollIntoView(),
      );
      return true;
    },
  },
});
/** Backspace right after a separator was made by typing: the characters typed, as text again. */
const undoSeparator: Command = (state, dispatch) => (justMade.getState(state) ? undo(state, dispatch) : false);

/** The Separator of the '/' menu: an empty line (the '/' taken out) becomes it, else it goes under the line's block. */
const insertSeparator = (view: EditorView) => {
  const line = view.state.selection.$from.parent;
  if (!line.content.size) {
    // out of any list or quote first, as the other kinds: an empty item is the line that becomes it
    toKind((state, dispatch) => {
      const { $from } = state.selection;
      if ($from.depth !== 1 || $from.parent.type !== s.paragraph) return false;
      dispatch?.(separatorIn(state, $from.before(), $from.parent));
      return true;
    })(view);
    return;
  }
  const { $from } = view.state.selection,
    after = $from.after(1),
    top = $from.node(1);
  const tr = view.state.tr.insert(after, s.paragraph.create({ eol: top.attrs.eol }));
  // the line under it first, then the separator before that: the caret goes to the line
  tr.insert(after, s.horizontal_rule.create({ eol: top.attrs.eol }));
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 2)).scrollIntoView());
  view.focus();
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
export function plugins(live = false): Plugin[] {
  return [
    lineRules,
    typing,
    separators,
    ...(live ? [] : ownHistory(200)), // kept per note across switches
    keymap({
      "Mod-z": undo,
      "Mod-Shift-z": redo,
      "Mod-y": redo,
      "Mod-a": blockFirst,
      Backspace: chainCommands(
        undoSeparator,
        undoInputRule,
        deleteSelection,
        dropEmptyItem,
        todoBack,
        toText,
        joinToTodo,
        leaving(joinBackward),
        selectNodeBackward,
      ),
      // a to-do pulled out of its list by Delete at the end of the line before it keeps no box (QA M6)
      Delete: chainCommands(deleteSelection, boxForward, todoForward, leaving(joinForward), selectNodeForward),
      Enter: enter,
      Tab: chainCommands(sinkTight, stay),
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
  {
    id: "separator",
    // the menu's filter matches the label alone, so the words it is found by are in it: "divider", "line", "hr"
    label: "Separator (divider, line, hr)",
    group: "Insert",
    glyph: "—",
    is: (n) => n.type === s.horizontal_rule,
    shortcut: "---",
    keys: "divider line hr rule horizontal",
    insert: insertSeparator,
  },
);
