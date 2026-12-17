// Another window's or program's changes (malachite#523) put into the note being typed in. What differs between the
// text as typed (`mine`) and the merged one, both as read, is put in block by block (inside a block item by item, and
// in a line only the words), so the caret stays where it is and Ctrl Z still takes back what was typed here.
import { Fragment, type Node } from "prosemirror-model";
import { closeHistory } from "prosemirror-history";
import type { EditorState, Transaction } from "prosemirror-state";
import type { Transform } from "prosemirror-transform";
import { diff } from "../merge.ts";
import { learn, parse, serialize } from "../../shared/noteDocument.ts";

/** What no file holds: an empty line made here, a diagram not drawn yet. It stays where it is. */
const unwritten = (n: Node) =>
  (n.type.name === "paragraph" && !n.content.size) || (n.type.name === "embed" && !!n.attrs.draft);
/** A node as what it says, whatever the lines around it (`gap`, `eol`: each block's own blank lines). */
const said = (n: Node) =>
  JSON.stringify(n.toJSON(), (k, v) => (k === "gap" || k === "eol" || k === "orig" ? undefined : v));
const same = (a: Node, b: Node) => said(a) === said(b);

type Kid = { node: Node; pos: number };
/** A node's children that a file holds, each at its position; `start`: where its content begins. */
function kidsOf(n: Node, start: number): Kid[] {
  const out: Kid[] = [];
  n.forEach((node, offset) => {
    if (!unwritten(node)) out.push({ node, pos: start + offset });
  });
  return out;
}

/** The attributes `b` changed from `a`, over what the node has now. */
function attrs(tr: Transaction, pos: number, cur: Node, a: Node, b: Node) {
  const next: Record<string, unknown> = { ...cur.attrs };
  let changed = false;
  for (const k of Object.keys(b.attrs))
    if (JSON.stringify(a.attrs[k]) !== JSON.stringify(b.attrs[k])) {
      next[k] = b.attrs[k];
      changed = true;
    }
  if (changed) tr.setNodeMarkup(pos, undefined, next);
}

/** `cur` (its content at `start`) takes what `b` changed from `a`. The last change first: the ones before stay put. */
function rebase(tr: Transaction, cur: Node, start: number, a: Node, b: Node) {
  const mine = kidsOf(cur, start),
    was = kidsOf(a, 0).map((k) => k.node),
    now = kidsOf(b, 0).map((k) => k.node);
  // the file as typed reads as other blocks than the editor's (a list that joins the next): the editor's then
  const before = mine.length === was.length ? was : mine.map((k) => k.node);
  const hunks = diff(before, now, same);
  // the blocks between two changes: only their blank lines may have moved
  let i = before.length,
    j = now.length;
  const unchanged = (to: number) => {
    while (i > to) {
      i--;
      j--;
      attrs(tr, mine[i].pos, mine[i].node, before[i], now[j]);
    }
  };
  for (const h of hunks.reverse()) {
    unchanged(h.to);
    const old = mine.slice(h.from, h.to);
    if (old.length === h.with.length && old.every((k, n) => k.node.type === h.with[n].type))
      for (let n = old.length - 1; n >= 0; n--) change(tr, old[n], before[h.from + n], h.with[n]);
    else {
      // where they start, else after the block before them
      const at = mine[h.from]?.pos ?? (mine.length ? mine.at(-1)!.pos + mine.at(-1)!.node.nodeSize : start);
      for (let n = old.length - 1; n >= 0; n--) tr.delete(old[n].pos, old[n].pos + old[n].node.nodeSize);
      if (h.with.length) tr.insert(at, Fragment.from(h.with));
    }
    i = h.from;
    j -= h.with.length;
  }
  unchanged(0);
}

/** A line's characters and inline nodes, each one position wide, with their marks. */
function tokens(n: Node) {
  const out: string[] = [];
  n.content.forEach((c) => {
    const rest = JSON.stringify(c.marks.map((m) => m.toJSON()));
    if (c.isText) for (let i = 0; i < c.text!.length; i++) out.push(c.text![i] + rest);
    else out.push(JSON.stringify(c.toJSON()));
  });
  return out;
}

/** What `b` changed in a line from `a`, each change on its own (the caret between two stays between them), at its
 *  place in the line as typed (`cur`, at `start`). */
function words(tr: Transaction, cur: Node, start: number, a: Node, b: Node) {
  const was = tokens(a),
    typed = diff(was, tokens(cur)),
    theirs = diff(was, tokens(b));
  // where each change stands in `b`, and in the line as typed (which may hold what the file doesn't: a space at its end)
  let grown = 0;
  const placed = theirs.map((h) => {
    const inB = h.from + grown;
    grown += h.with.length - (h.to - h.from);
    const shift = typed.reduce((n, t) => (t.to <= h.from ? n + t.with.length - (t.to - t.from) : n), 0);
    return { from: start + h.from + shift, to: start + h.to + shift, slice: b.slice(inB, inB + h.with.length) };
  });
  for (const p of placed.reverse()) tr.replace(p.from, p.to, p.slice);
}

/** One block (or item, row, cell) changed into another of its kind. */
function change(tr: Transaction, { node: cur, pos }: Kid, a: Node, b: Node) {
  if (cur.isLeaf || cur.isAtom) {
    tr.replaceWith(pos, pos + cur.nodeSize, b);
    return;
  }
  if (cur.isTextblock) words(tr, cur, pos + 1, a, b);
  else rebase(tr, cur, pos + 1, a, b);
  attrs(tr, pos, cur, a, b);
}

/** The changes that make `a` (its content at `start`) into `b`, each where the two differ: what is the same in both is
 *  in none of them. */
export function towards(tr: Transform, a: Node, b: Node, start: number) {
  const kids = (n: Node) => Array.from({ length: n.childCount }, (_, i) => n.child(i)),
    was = kids(a);
  const at = (i: number) => was.slice(0, i).reduce((n, k) => n + k.nodeSize, start);
  for (const h of diff(was, kids(b), (x, y) => x.eq(y)).reverse()) {
    const old = was.slice(h.from, h.to);
    // a block becomes the one of its kind that has most of it; the others of the change go, or come, whole
    const pair = old.length && h.with.length ? h.with.findIndex((n) => n.hasMarkup(old[0].type, old[0].attrs)) : -1;
    if (pair < 0 || old[0].isLeaf || old[0].isAtom) {
      tr.replaceWith(at(h.from), at(h.to), h.with);
      continue;
    }
    if (at(h.from + 1) < at(h.to) || pair + 1 < h.with.length)
      tr.replaceWith(at(h.from + 1), at(h.to), h.with.slice(pair + 1));
    const pos = at(h.from),
      to = h.with[pair];
    if (old[0].isTextblock) {
      const from = old[0].content.findDiffStart(to.content),
        end = old[0].content.findDiffEnd(to.content);
      if (from !== null && end) {
        const over = Math.max(0, from - Math.min(end.a, end.b));
        tr.replace(pos + 1 + from, pos + 1 + end.a + over, to.slice(from, end.b + over));
      }
    } else towards(tr, old[0], to, pos + 1);
    if (pair) tr.insert(pos, h.with.slice(0, pair));
  }
}

/** The step that brings `merged`'s changes from `mine` into `state`, marked `reload` so it isn't saved back as typing
 *  and, unless `step`, left out of the history (Ctrl Z takes back only what was typed here). */
export function mergeStep(state: EditorState, mine: string, merged: string, step: boolean): Transaction | null {
  const a = parse(mine),
    b = parse(merged),
    tr = state.tr;
  rebase(tr, state.doc, 0, a, b);
  for (const k of ["front", "lead", "tail"]) if (a.attrs[k] !== b.attrs[k]) tr.setDocAttribute(k, b.attrs[k]);
  learn(tr.doc, b); // a block changed in place is written as the other side wrote it
  // never less than the merged text: where the blocks placed don't read as it does, what still differs is put in
  if (!same(parse(serialize(tr.doc)), b)) {
    towards(tr, tr.doc, b, 0);
    for (const k of ["front", "lead", "tail", "orig"]) tr.setDocAttribute(k, b.attrs[k]);
  }
  if (!tr.docChanged) return null;
  // a step is one of its own, apart from the typing before it
  return (step ? closeHistory(tr) : tr.setMeta("addToHistory", false)).setMeta("reload", true);
}
