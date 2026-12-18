// Markdown snapshots and offline block policy for the shared ProseMirror adapter.
import { type Node, type NodeType, type Slice } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import { AddMarkStep, AttrStep, RemoveMarkStep, ReplaceAroundStep, ReplaceStep } from "prosemirror-transform";
import { Decoration, DecorationSet } from "prosemirror-view";
import { liveKey, livePlugin as sharedPlugin, type Theirs, type RichTextOptions } from "@paperboatlab/collab/rich-text";
import { parse, schema, serialize } from "../../shared/noteDocument.ts";
import { mergeStep, towards } from "./mergeDoc.ts";

export {
  liveKey,
  giveUp,
  receive,
  resync,
  whole,
  type LiveMeta,
  type LiveState,
  type Theirs,
  type Unconfirmed,
} from "@paperboatlab/collab/rich-text";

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

export const noteCodec: RichTextOptions = {
  serialize,
  snapshot,
  changes: snapshotChange,
  offline: (tr) => !touchesBlock(tr),
  decorations: closedBlocks,
  restoreEmptyParagraph: true,
};
export const livePlugin = () => sharedPlugin(noteCodec);
