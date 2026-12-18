// Live editing's part in the note (client/liveSession.ts, server/live.ts). What this window typed and the server hasn't taken
// yet waits here as steps. The others' steps come in on top of them, and they go on top again, each where it still
// fits, so that Ctrl Z takes back only what was typed here (ownUndo.ts). While the window has no connection, blocks
// (tables, equations, cells, diagrams, pictures) can't be changed: text goes on, and is sent when the server is back.
import { type Node, type NodeType, Slice } from "prosemirror-model";
import { isHistoryTransaction } from "prosemirror-history";
import { EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import {
  AddMarkStep,
  AttrStep,
  Mapping,
  RemoveMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
  type Step,
  Transform,
} from "prosemirror-transform";
import { Decoration, DecorationSet } from "prosemirror-view";
import { parse, schema, serialize } from "../../shared/noteDocument.ts";
import { mergeStep, towards } from "./mergeDoc.ts";
import { type Branch, type Item, historyOf, over, undoRanges } from "./ownUndo.ts";

/** A step made here that the server hasn't taken yet, and the step that takes it back. */
export type Unconfirmed = { step: Step; inverted: Step; undoText?: boolean };

/** What the session keeps of the note (client/liveSession.ts). */
export type LiveState = {
  /** The server's reading of the note that `version` counts in; 0 until the note is joined. */
  epoch: number;
  /** How many steps the server has, of `epoch`; -1 until the note is joined. */
  version: number;
  /** What was typed here and not yet taken, in order. */
  unconfirmed: Unconfirmed[];
  /** The version (of `epoch`) the server last wrote to the file; -1 until it has. */
  written: number;
  /** The window has no connection: blocks can't be changed. */
  closed: boolean;
};

/** What a transaction tells the note (as its `liveKey` meta); every other change of the note is typing. */
export type LiveMeta =
  | { joined: { epoch: number; version: number; unconfirmed: Unconfirmed[]; written: number } }
  | { ack: number; version: number }
  | { remote: { version: number; rebased?: Unconfirmed[] } }
  | { written: number }
  | { closed: boolean };

/** What the server tells of a note: its reading of it, and how many steps it has. */
export type Theirs = { epoch: number; version: number; text: string; doc?: unknown };

// The file supplies the original Markdown for untouched blocks. A live tree, when present, supplies
// the exact positions, including nodes with no Markdown representation. The orig Map isn't JSON.
function snapshot(theirs: Theirs) {
  const file = parse(theirs.text);
  if (!theirs.doc) return file;
  const doc = schema.nodeFromJSON(theirs.doc);
  return doc.type.create({ ...doc.attrs, orig: file.attrs.orig }, doc.content);
}

// Markdown drops leading spaces after Enter. Remove just those characters before comparing
// attributes, or several adjacent paragraphs can be replaced together, losing every position inside.
function trimParagraphs(tr: Transaction, doc: Node) {
  const before = tr.doc;
  if (before.childCount !== doc.childCount) return;
  let pos = before.content.size;
  for (let i = before.childCount - 1; i >= 0; i--) {
    const old = before.child(i),
      next = doc.child(i),
      extra = old.nodeSize - next.nodeSize;
    pos -= old.nodeSize;
    if (
      old.type === schema.nodes.paragraph &&
      next.type === old.type &&
      extra > 0 &&
      /^[ \t]+$/.test(old.textBetween(0, extra, "", "\ufffc")) &&
      old.content.cut(extra).eq(next.content)
    )
      tr.delete(pos + 1, pos + 1 + extra);
  }
}

function snapshotChange(state: EditorState, theirs: Theirs) {
  const text = serialize(state.doc),
    tr = mergeStep(state, text, theirs.text, false) ?? state.tr,
    doc = snapshot(theirs);
  if (!tr.doc.eq(doc)) {
    // mergeStep has already applied the peer's Markdown changes. Even when the files
    // differed, each remaining indentation change can be checked against its own paragraph.
    trimParagraphs(tr, doc);
    // A paragraph created by Enter acquires a gap and line ending when read back. Changing those
    // attributes must not replace the paragraph and invalidate the positions in its undo history.
    if (tr.doc.content.size === doc.content.size)
      doc.descendants((node, pos) => {
        if (node.isText) return;
        const old = tr.doc.nodeAt(pos);
        if (old?.type !== node.type || old.nodeSize !== node.nodeSize) return false;
        if (!old.sameMarkup(node))
          for (const key of Object.keys(node.attrs))
            if (JSON.stringify(old.attrs[key]) !== JSON.stringify(node.attrs[key]))
              tr.setNodeAttribute(pos, key, node.attrs[key]);
      });
    towards(tr, tr.doc, doc, 0);
    for (const key of Object.keys(doc.attrs))
      if (key !== "orig" && tr.doc.attrs[key] !== doc.attrs[key]) tr.setDocAttribute(key, doc.attrs[key]);
  }
  return tr.docChanged ? tr : null;
}

export const liveKey = new PluginKey<LiveState>("live");

/** The blocks that are closed without a connection: a table, an equation, a cell (a snippet), a diagram or picture
 *  (an embed), a picture in a line, and a block Malachite keeps as written. */
const BLOCKS: NodeType[] = ["code_block", "math_block", "table", "embed", "image", "raw"].map((n) => schema.nodes[n]);

const block = (n: Node) =>
  BLOCKS.includes(n.type) ||
  (n.type === schema.nodes.lit && n.attrs.kind === "wiki" && String(n.attrs.src).startsWith("![["));

const inSlice = (slice: Slice) => {
  let hit = false;
  slice.content.descendants((n) => {
    if (block(n)) hit = true;
    return !hit;
  });
  return hit;
};
/** Whether the node at `pos` is a block or stands in one. */
const inBlock = (doc: Node, pos: number) => {
  const $pos = doc.resolve(pos);
  if ($pos.nodeAfter && block($pos.nodeAfter)) return true;
  for (let d = $pos.depth; d > 0; d--) if (block($pos.node(d))) return true;
  return false;
};

/** Whether `tr` changes a block: one is put in or taken out, or its own words, marks or settings are changed. */
export function touchesBlock(tr: Transaction): boolean {
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i],
      doc = tr.docs[i];
    if (step instanceof AttrStep) {
      if (inBlock(doc, step.pos)) return true;
    } else if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      let hit = false;
      doc.nodesBetween(step.from, step.to, (n) => {
        if (block(n)) hit = true;
        return !hit;
      });
      if (hit) return true;
    } else if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
      if (inSlice(step.slice)) return true;
      // what the step takes out: the nodes in its range, but for the part a ReplaceAroundStep keeps (its gap)
      const gapFrom = step instanceof ReplaceAroundStep ? step.gapFrom : -1,
        gapTo = step instanceof ReplaceAroundStep ? step.gapTo : -1;
      let hit = false;
      doc.nodesBetween(step.from, step.to, (n, pos) => {
        if (block(n) && !(pos >= gapFrom && pos + n.nodeSize <= gapTo)) hit = true;
        return !hit;
      });
      if (hit) return true;
    }
  }
  return false;
}

/** `step` on `tr`; false when it doesn't fit the note as it is now. */
const put = (tr: Transaction, step: Step) => {
  try {
    return !tr.maybeStep(step).failed;
  } catch {
    return false; // a step made for another note: it has no place here
  }
};
/** A step that put words in: they are gone for good when it can't be put on the note again. */
const puts = (step: Step) => (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) && step.slice.size > 0;

/** Takes `mine` back on `tr`, the last one first, so that the note is what it was before it was typed here. False:
 *  one of them doesn't fit the note, which can't be. */
function back(tr: Transaction, mine: Unconfirmed[]): boolean {
  for (let i = mine.length - 1; i >= 0; i--) if (!put(tr, mine[i].inverted)) return false;
  return true;
}

// A change of marks can split a single word across several text nodes.
function wordBefore(doc: Node, pos: number) {
  const { parent, parentOffset } = doc.resolve(pos);
  return parent.textBetween(0, parentOffset, " ", " ").match(/(?:^|\s)(\S+)$/)?.[1];
}

/**
 * Puts `mine` on `tr` again, each step where it still fits, and makes the history follow (settle). `tr` has taken
 * what was typed here back, and has the others' steps on it. `lost`: the note's text before this, when words typed
 * here have no place any more (somebody else deleted the paragraph they stood in: liveSession.ts keeps them as a
 * version).
 */
function again(state: EditorState, tr: Transaction, mine: Unconfirmed[], source: "steps" | "snapshot" | "kept") {
  const n = mine.length,
    server = tr.doc,
    maps = tr.mapping.maps,
    // each step that went on again, with the one that took it back
    pairs: number[] = [],
    starts: number[] = [],
    rebased: Unconfirmed[] = [];
  let lost = false;
  for (let k = 0; k < n; k++) {
    // step k was made on the note as it was after the first k steps: from there, all that came after them in this
    // transaction takes it to where it goes on again; what one of them took back, its pair puts back
    const { step: original, undoText } = mine[k],
      mapping = new Mapping(maps, pairs, n - k, maps.length),
      steps = undoText && original instanceof ReplaceStep ? undoRanges(original, mapping) : [original.map(mapping)];
    starts.push(tr.steps.length);
    // Another insertion can split a word between its already sent prefix and the letters
    // still waiting here. Both insertions fit, but only a version can keep the intact word.
    if (
      original instanceof ReplaceStep &&
      original.from === original.to &&
      /^\S/.test(original.slice.content.firstChild?.text ?? "") &&
      /\S$/.test(tr.docs[n - 1 - k].resolve(original.from).nodeBefore?.text ?? "")
    ) {
      const left = mapping.mapResult(original.from, -1),
        right = mapping.map(original.from, 1);
      // Even an acknowledged prefix may never have reached disk. A snapshot diff can
      // match just its last letters, leaving the insertion point in a different word.
      if (
        source !== "steps" &&
        (left.deleted ||
          left.pos !== right ||
          wordBefore(tr.docs[n - 1 - k], original.from) !== wordBefore(tr.doc, right))
      ) {
        lost = true;
        continue;
      }
      if (left.pos !== right) lost = true;
    }
    for (const step of steps) {
      if (!step || !put(tr, step)) {
        lost = lost || puts(original);
        continue;
      }
      if (steps.length === 1) pairs.push(n - 1 - k, tr.steps.length - 1);
      rebased.push({ step, inverted: step.invert(tr.docs[tr.steps.length - 1]), undoText });
    }
  }
  // Follow the caret through each step that went out and back in, even if a different
  // step needs recovery. Without the pairs, a whole pending run maps to its end.
  const mapping = new Mapping(maps, pairs);
  tr.setSelection(state.selection.map(tr.doc, mapping));
  if (lost && state.selection.empty && mapping.mapResult(state.selection.head, -1).deleted)
    tr.setMeta("liveLostCaret", true);
  if (source === "kept") resetHistory(state, tr, server, rebased);
  else settle(state, tr, mine, pairs, starts);
  return { rebased, lost: lost ? serialize(state.doc) : null };
}

/**
 * The history follows the note, so that Ctrl Z still takes back what was typed here, and only that. When the end of
 * the undo list is what is still to be sent (fits), ProseMirror's own rebasing moves it on: its last steps are
 * replaced by the ones that went on again, with the others' maps before them. Else (an undo or redo changed the
 * lists while steps were unsent) both lists are moved on over the whole transaction, each step knowing the one it
 * took back.
 */
function settle(state: EditorState, tr: Transaction, mine: Unconfirmed[], pairs: number[], starts: number[]) {
  const h = historyOf(state);
  if (!h) return;
  const { done, undone, prevRanges, prevTime, prevComposition } = h.hist;
  const next =
    mine.length && fits(done, mine)
      ? done.rebased({ mapping: new Mapping(tr.mapping.maps, pairs), steps: tr.steps, docs: tr.docs }, mine.length)
      : over(done, tr, pairs);
  tr.setMeta(h.key, {
    historyState: new h.hist.constructor(
      next,
      mine.some((u) => u.undoText) && fits(undone, mine)
        ? redoAfterUndo(undone, tr, starts, pairs)
        : over(undone, tr, pairs),
      prevRanges && moved(prevRanges, tr.mapping),
      prevTime,
      prevComposition,
    ),
  });
}

// A pending undo can become several deletions around a peer's text. Redo has to put the pieces
// back on either side of that text. Branch.rebased only handles one replacement per old step.
function redoAfterUndo(branch: Branch, tr: Transaction, starts: number[], pairs: number[]) {
  const n = starts.length,
    offset = branch.items.length - n,
    Bare = branch.items.get(offset).constructor,
    mapping = new Mapping(tr.mapping.maps, pairs),
    items: Item[] = mapping.maps.slice(n, starts[0]).map((map) => new Bare(map));
  let count = branch.eventCount,
    selection: Item["selection"];
  for (let k = 0; k < n; k++) {
    const item = branch.items.get(offset + k),
      end = starts[k + 1] ?? tr.steps.length;
    if (item.selection) {
      selection = item.selection.map(mapping.slice(n - k, starts[k]));
      count--;
    }
    for (let i = starts[k]; i < end; i++) {
      items.push(new Bare(mapping.maps[i], tr.steps[i].invert(tr.docs[i]), selection));
      if (selection) count++;
      selection = undefined;
    }
  }
  return new branch.constructor(branch.items.slice(0, offset).append(items), count);
}

const alike = (a: Step, b: Step) => JSON.stringify(a.toJSON()) === JSON.stringify(b.toJSON());

/** Whether the end of the undo list is what was typed here and is still to be sent: its last steps, as this window
 *  has them. */
function fits(done: Branch, mine: Unconfirmed[]): boolean {
  const n = mine.length,
    end = done.items.length;
  if (end < n) return false;
  for (let k = 0; k < n; k++) {
    const step = done.items.get(end - n + k).step;
    if (!step || !alike(step, mine[k].inverted)) return false;
  }
  return true;
}

/** Where the last changes were made, moved on with the note. */
function moved(ranges: number[], mapping: Mapping): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < ranges.length; i += 2) {
    const from = mapping.map(ranges[i], 1),
      to = mapping.map(ranges[i + 1], -1);
    if (from <= to) out.push(from, to);
  }
  return out;
}

/**
 * The transaction that takes the note to what the server has after `steps`, made by the others: what was typed here
 * goes out, theirs comes in, and what was typed here goes on top again, each step where it still fits. `lost`: the
 * note's text before this, when words typed here have no place any more. null: a step doesn't fit at all, and the
 * note has to be read from the server again.
 */
export function receive(state: EditorState, steps: Step[]): { tr: Transaction; lost: string | null } | null {
  const live = liveKey.getState(state);
  if (!live) return null;
  const tr = state.tr;
  if (!back(tr, live.unconfirmed)) return null;
  for (const s of steps) if (!put(tr, s)) return null;
  const { rebased, lost } = again(state, tr, live.unconfirmed, "steps");
  tr.setMeta("addToHistory", false).setMeta(liveKey, {
    remote: { version: live.version + steps.length, rebased },
  } satisfies LiveMeta);
  return { tr, lost };
}

/**
 * The transaction that makes the note what the server says it is (`theirs`). With nothing typed here the difference
 * comes in as one change that is none of this window's. With words typed here, they go out, the server's text comes
 * in, and they go on top again where they still fit; `lost` is the note's text before this when some of them have no
 * place any more. After a successful keep, only the typing after that prefix belongs to the new note.
 */
export function resync(
  state: EditorState,
  theirs: Theirs,
  kept?: number,
  reopened = false,
): { tr: Transaction; lost: string | null } {
  const live = liveKey.getState(state);
  if (!live) throw new Error("live editing: the note has no live state");
  const mine = live.unconfirmed.slice(kept),
    joined = (unconfirmed: Unconfirmed[]): LiveMeta => ({
      joined: {
        epoch: theirs.epoch,
        version: theirs.version,
        unconfirmed,
        // the note was read from the file again: what the server has is what the file has
        written: theirs.epoch === live.epoch ? live.written : theirs.version,
      },
    });
  if (!mine.length) {
    const tr = snapshotChange(state, theirs) ?? state.tr;
    return { tr: tr.setMeta("addToHistory", false).setMeta(liveKey, joined([])), lost: null };
  }
  const out = state.tr;
  if (!back(out, mine)) return { tr: whole(state, theirs), lost: serialize(state.doc) };
  // what the server has that this window's base hasn't: its changes, as steps on the note without what was typed here
  let came = snapshotChange(EditorState.create({ doc: out.doc }), theirs);
  // Enter can be saved in the live tree but have no Markdown on disk. If a new session
  // lost that empty paragraph, send it ahead of the typing that depends on it. A deletion
  // in the same session (even beyond its step log) still wins.
  if (reopened && came && state.selection.empty && state.selection.$head.parent.textContent) {
    const at = out.doc.resolve(out.mapping.map(state.selection.head));
    if (
      at.depth === 1 &&
      at.parent.type === schema.nodes.paragraph &&
      !at.parent.content.size &&
      out.doc.childCount > 1 &&
      came.mapping.mapResult(at.pos).deletedAcross
    ) {
      const inverted = new ReplaceStep(at.before(), at.after(), Slice.empty);
      mine.unshift({ step: inverted.invert(out.doc), inverted });
      out.step(inverted);
      came = snapshotChange(EditorState.create({ doc: out.doc }), theirs);
    }
  }
  // the server has what this window had before it typed: the words typed here are still to be sent
  if (!came && kept === undefined)
    return { tr: state.tr.setMeta("addToHistory", false).setMeta(liveKey, joined(mine)), lost: null };
  for (const s of came?.steps ?? []) out.step(s);
  const { rebased, lost } = again(state, out, mine, kept === undefined ? "snapshot" : "kept");
  out.setMeta("addToHistory", false).setMeta(liveKey, joined(rebased));
  return { tr: out, lost };
}

/**
 * The note becomes what the server says it is (`theirs`), and nothing of what was typed here is put on it: the
 * server read the note from the file again, and the session has kept what was typed here as a version of its own
 * first.
 */
export function whole(state: EditorState, theirs: Theirs): Transaction {
  const live = liveKey.getState(state);
  if (!live) throw new Error("live editing: the note has no live state");
  return become(state, snapshot(theirs), {
    joined: { epoch: theirs.epoch, version: theirs.version, unconfirmed: [], written: theirs.version },
  });
}

/**
 * The window gives up what it typed and the server hasn't taken: the transaction that takes it back, so that the note
 * is what the others have. null: the note has no live state, or one of the steps doesn't fit (which can't be).
 */
export function giveUp(state: EditorState): Transaction | null {
  const live = liveKey.getState(state);
  if (!live) return null;
  const out = state.tr;
  if (!back(out, live.unconfirmed)) return null;
  return become(state, out.doc, {
    joined: { epoch: live.epoch, version: live.version, unconfirmed: [], written: live.written },
  });
}

/** The note becomes `doc`, and nothing of what was typed here is put on it: the session has kept what was typed here
 *  as a version of its own first (`whole`), or gives it up (`giveUp`). */
function become(state: EditorState, doc: Node, joined: LiveMeta): Transaction {
  const tr = state.tr.replaceWith(0, state.doc.content.size, doc.content);
  for (const name of Object.keys(schema.nodes.doc.spec.attrs ?? {}))
    if (JSON.stringify(state.doc.attrs[name]) !== JSON.stringify(doc.attrs[name]))
      tr.setDocAttribute(name, doc.attrs[name]);
  tr.setMeta("addToHistory", false).setMeta(liveKey, joined);
  resetHistory(state, tr, doc, []);
  return tr;
}

// An outside replacement starts a fresh history. Only typing that followed the kept version can be undone.
function resetHistory(state: EditorState, tr: Transaction, doc: Node, pending: Unconfirmed[]) {
  const h = historyOf(state);
  if (!h) return;
  const bare = (branch: Branch) => new branch.constructor(branch.items.slice(0, 0), 0);
  let done = bare(h.hist.done);
  if (pending.length) {
    const typed = new Transform(doc);
    for (const u of pending) typed.step(u.step);
    const before = tr.selection.getBookmark().map(typed.mapping.invert());
    done = done.addTransform(typed, before, h.plugin.spec.config, true);
  }
  tr.setMeta(h.key, { historyState: new h.hist.constructor(done, bare(h.hist.undone), null, 0, -1) });
}

/** While blocks are closed each one is marked, and its view is told (`isClosed`). */
function closedBlocks(state: EditorState) {
  const live = liveKey.getState(state);
  if (!live?.closed) return DecorationSet.empty;
  const out: Decoration[] = [];
  state.doc.descendants((n, pos) => {
    if (!block(n)) return true;
    out.push(Decoration.node(pos, pos + n.nodeSize, { class: "pm-closed", inert: "" }, { closed: true }));
    return false;
  });
  return DecorationSet.create(state.doc, out);
}
/** Whether a block's decorations say it is closed (the window has no connection). */
export const isClosed = (decorations: readonly Decoration[]) =>
  decorations.some((d) => (d.spec as { closed?: boolean }).closed);

/** The plugin a live note's state carries (one for each note's session). */
export function livePlugin(): Plugin<LiveState> {
  return new Plugin<LiveState>({
    key: liveKey,
    historyPreserveItems: true,
    state: {
      init: () => ({ epoch: 0, version: -1, unconfirmed: [], written: -1, closed: false }),
      apply(tr, live) {
        const meta = tr.getMeta(liveKey) as LiveMeta | undefined;
        if (meta) {
          if ("joined" in meta) return { ...live, ...meta.joined };
          if ("ack" in meta) return { ...live, version: meta.version, unconfirmed: live.unconfirmed.slice(meta.ack) };
          if ("remote" in meta)
            return { ...live, version: meta.remote.version, unconfirmed: meta.remote.rebased ?? live.unconfirmed };
          if ("written" in meta) return live.written === meta.written ? live : { ...live, written: meta.written };
          return live.closed === meta.closed ? live : { ...live, closed: meta.closed };
        }
        if (!tr.docChanged) return live;
        return {
          ...live,
          unconfirmed: live.unconfirmed.concat(
            tr.steps.map((step, i) => {
              const inverted = step.invert(tr.docs[i]);
              const undoText =
                isHistoryTransaction(tr) &&
                step instanceof ReplaceStep &&
                (!step.slice.size || step.slice.content.firstChild?.isText) &&
                inverted instanceof ReplaceStep &&
                inverted.slice.content.firstChild?.isText;
              return { step, inverted, undoText };
            }),
          ),
        };
      },
    },
    filterTransaction(tr, state) {
      const live = liveKey.getState(state);
      if (!live || tr.getMeta(liveKey)) return true;
      // the server writes the file and says what the note is: a text read from disk is never put over the note
      if (tr.getMeta("reload")) return false;
      return !live.closed || !touchesBlock(tr);
    },
    props: { decorations: closedBlocks },
  });
}
