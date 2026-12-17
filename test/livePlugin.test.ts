// Live editing's part in the note (client/editor/livePlugin.ts): what one window typed goes on top of what the others
// made, where it still fits; Ctrl Z takes back what was typed here and nothing else; without a connection blocks are
// closed and text goes on.
import assert from "node:assert/strict";
import test from "node:test";
import { redo as plainRedo, redoDepth, undo as plainUndo, undoDepth } from "prosemirror-history";
import { Fragment, type Node, Slice } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { ReplaceStep, type Step } from "prosemirror-transform";
import { type DecorationSet } from "prosemirror-view";
import { isClosed, type LiveMeta, liveKey, livePlugin, receive, resync, whole } from "../client/editor/livePlugin.ts";
import { ownHistory, redo, undo } from "../client/editor/ownUndo.ts";
import { parse, schema, serialize } from "../shared/noteDocument.ts";

const NOTE = "alpha\n\nbeta\n\ngamma\n\ndelta\n";

/** Where `word` stands in `doc`, `at` characters into it. */
function place(doc: Node, word: string, at = word.length): number {
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos < 0 && n.isText && n.text!.includes(word)) pos = p + n.text!.indexOf(word) + at;
  });
  assert.ok(pos >= 0, word + " is in the note");
  return pos;
}

/** One window on a note others edit too. */
class Win {
  state: EditorState;
  constructor(text = NOTE) {
    const state = EditorState.create({ doc: parse(text), plugins: [...ownHistory(200), livePlugin()] });
    this.state = state.apply(
      state.tr.setMeta(liveKey, { joined: { epoch: 1, version: 0, unconfirmed: [], written: 0 } } satisfies LiveMeta),
    );
  }
  get text() {
    return serialize(this.state.doc);
  }
  get live() {
    return liveKey.getState(this.state)!;
  }
  get depth() {
    return [undoDepth(this.state), redoDepth(this.state)];
  }
  apply = (tr: Transaction) => void (this.state = this.state.apply(tr));
  /** The caret after `word` (or `into` it), or at `pos`. */
  at(where: string | number, into = typeof where === "string" ? where.length : 0) {
    const pos = typeof where === "number" ? where : place(this.state.doc, where, into);
    this.apply(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos)));
    return this;
  }
  type = (words: string) => {
    this.apply(this.state.tr.insertText(words));
    return this;
  };
  /** The server took the first `n` steps of what was typed here: they are what the others have too. */
  ack = (n = this.live.unconfirmed.length) => {
    const took = this.live.unconfirmed.slice(0, n).map((u) => u.step);
    this.apply(this.state.tr.setMeta(liveKey, { ack: n, version: this.live.version + n } satisfies LiveMeta));
    return took;
  };
  /** The others' `steps` come in; what couldn't stay, as the note's text before, or null. */
  comes(steps: Step[]) {
    const got = receive(this.state, steps);
    if (!got) return null;
    this.apply(got.tr);
    return got.lost;
  }
  /** The server gives the note: its reading, `version` steps on. */
  given(theirs: { epoch?: number; version: number; text: string }) {
    const got = resync(this.state, { epoch: 1, ...theirs });
    this.apply(got.tr);
    return got.lost;
  }
  undo = () => undo(this.state, this.apply);
  redo = () => redo(this.state, this.apply);
  /** ProseMirror's own undo, then redo, to the end of each list. */
  unwind() {
    const was = this.text;
    while (this.depth[0]) plainUndo(this.state, this.apply);
    const bare = this.text;
    while (this.depth[1]) plainRedo(this.state, this.apply);
    return { was, bare, again: this.text };
  }
}

/** The note as the server has it: the others' steps are made on it. */
class Others {
  state = EditorState.create({ doc: parse(NOTE) });
  get text() {
    return serialize(this.state.doc);
  }
  /** The server took a window's `steps`: they are in what the others have. */
  took(steps: Step[]) {
    for (const s of steps) this.state = this.state.apply(this.state.tr.step(s));
  }
  /** They type `words` after `word` (`into` it), or at `pos`; the steps, as a window gets them. */
  type(words: string, where: string | number = "alpha", into?: number) {
    return this.typeAt(words, typeof where === "number" ? where : place(this.state.doc, where, into ?? where.length));
  }
  /** They type `words` at `pos`. */
  typeAt(words: string, pos: number) {
    const tr = this.state.tr.insertText(words, pos);
    this.state = this.state.apply(tr);
    return [...tr.steps];
  }
  /** They delete the block whose text is `word`. */
  drop(word: string) {
    let from = -1,
      to = -1;
    this.state.doc.forEach((n, at) => {
      if (from < 0 && n.textContent.includes(word)) [from, to] = [at, at + n.nodeSize];
    });
    const tr = this.state.tr.delete(from, to);
    this.state = this.state.apply(tr);
    return [...tr.steps];
  }
}

test("the others' steps come in on top of what was typed here, which goes on again where it still fits", () => {
  const w = new Win(),
    o = new Others();
  w.at("alpha").type(" one");
  w.at("gamma").type(" two");
  assert.equal(w.live.unconfirmed.length, 2);
  assert.equal(w.comes(o.type(" first", "beta")), null);
  assert.equal(w.text, "alpha one\n\nbeta first\n\ngamma two\n\ndelta\n");
  assert.equal(w.live.unconfirmed.length, 2);
  assert.equal(w.live.version, 1);
  // their next step comes while this window's first is still unsent
  assert.equal(w.comes(o.type(" second", "delta")), null);
  assert.equal(w.text, "alpha one\n\nbeta first\n\ngamma two\n\ndelta second\n");
  // the server took the first step; the second is still to come
  o.took(w.ack(1));
  assert.deepEqual([w.live.version, w.live.unconfirmed.length], [3, 1]);
  // Ctrl Z to the end takes back what was typed here, the first words too: what the others have is what is left
  assert.equal(w.unwind().bare, "alpha\n\nbeta first\n\ngamma\n\ndelta second\n");
});

test("a letter typed inside the words this window typed and hasn't sent stays between them", () => {
  const w = new Win(),
    o = new Others();
  w.at("alpha", 0).type("a").type("c");
  w.at(2).type("b"); // between the a and the c
  assert.equal(w.text, "abcalpha\n\nbeta\n\ngamma\n\ndelta\n");
  w.comes(o.type("X", "beta"));
  assert.equal(w.text, "abcalpha\n\nbetaX\n\ngamma\n\ndelta\n");
  w.comes(o.type("Y", "alpha", 0));
  assert.equal(w.text, "Yabcalpha\n\nbetaX\n\ngamma\n\ndelta\n");
  assert.equal(w.unwind().bare, o.text);
  // at the very place where this window's first letter went: theirs is first, this window's after it
  const v = new Win(),
    p = new Others();
  v.at("alpha", 0).type("a").type("c");
  v.at(2).type("b");
  v.comes(p.type("R", 1));
  assert.equal(v.text, "Rabcalpha\n\nbeta\n\ngamma\n\ndelta\n");
  // what was deleted here, and typed over, goes on the same way
  const x = new Win(),
    q = new Others();
  x.at("beta", 0).type("new ");
  x.at("new beta", 0).type("my ");
  const mine = place(x.state.doc, "my ");
  x.apply(x.state.tr.delete(mine - 3, mine));
  const beta = place(x.state.doc, "beta", 0);
  x.apply(x.state.tr.replaceWith(beta, beta + 4, schema.text("B")));
  assert.equal(x.text, "alpha\n\nnew B\n\ngamma\n\ndelta\n");
  x.comes(q.type("Z", "alpha"));
  assert.equal(x.text, "alphaZ\n\nnew B\n\ngamma\n\ndelta\n");
  assert.equal(x.unwind().bare, q.text);
});

test("Ctrl Z takes back what was typed here and only that, whatever came in between", () => {
  const w = new Win(),
    o = new Others();
  w.at("alpha").type(" one");
  w.comes(o.type(" A", "beta"));
  w.at("gamma").type(" two");
  w.comes(o.type(" B", "delta"));
  w.at("alpha", 0).type("zero ");
  const all = "zero alpha one\n\nbeta A\n\ngamma two\n\ndelta B\n";
  assert.equal(w.text, all);
  const { bare, again } = w.unwind();
  assert.equal(bare, o.text);
  assert.equal(again, all);
  // the app's own undo: the others' words are in the note at every step
  while (w.depth[0]) {
    w.undo();
    assert.match(w.text, /^beta A$/m);
    assert.match(w.text, /^delta B$/m);
  }
  assert.equal(w.text, o.text);
  while (w.depth[1]) {
    w.redo();
    assert.match(w.text, /^beta A$/m);
    assert.match(w.text, /^delta B$/m);
  }
  assert.equal(w.text, all);
});

test("a paragraph somebody else deletes while this window types in it: the deletion wins, the words are kept", () => {
  const w = new Win(),
    o = new Others();
  w.at("beta").type(" mine");
  const before = w.text;
  assert.equal(w.comes(o.drop("beta")), before);
  assert.equal(w.text, o.text);
  assert.equal(w.live.unconfirmed.length, 0);
  assert.equal(w.unwind().bare, o.text);
  // the words typed in a paragraph that is still there stay
  const v = new Win(),
    p = new Others();
  v.at("alpha").type(" one");
  v.at("gamma").type(" two");
  assert.equal(v.comes(p.drop("beta")), null);
  assert.equal(v.text, "alpha one\n\ngamma two\n\ndelta\n");
  assert.equal(v.unwind().bare, p.text);
});

test("a step of the others that doesn't fit the note at all: null, and nothing is changed", () => {
  const w = new Win();
  w.at("alpha").type(" one");
  const text = w.text;
  assert.equal(receive(w.state, [new ReplaceStep(900, 900, new Slice(Fragment.from(schema.text("x")), 0, 0))]), null);
  assert.equal(
    receive(w.state, [new ReplaceStep(2, 2, new Slice(Fragment.from(schema.nodes.paragraph.create()), 0, 0))]),
    null,
  );
  assert.equal(receive(w.state, [new ReplaceStep(1, 900, Slice.empty)]), null);
  assert.equal(w.text, text);
  assert.equal(w.live.unconfirmed.length, 1);
});

test("the server gives the note: what was typed here goes on top of its text", () => {
  const w = new Win(),
    o = new Others();
  o.type(" first", "beta");
  o.type(" second", "delta");
  w.at("alpha").type(" one");
  assert.equal(w.given({ version: 2, text: o.text }), null);
  assert.equal(w.text, "alpha one\n\nbeta first\n\ngamma\n\ndelta second\n");
  assert.deepEqual([w.live.version, w.live.unconfirmed.length], [2, 1]);
  assert.equal(w.unwind().bare, o.text);
  // nothing typed here: the difference is none of this window's
  const v = new Win();
  v.at("alpha").type(" one");
  v.ack();
  const depth = v.depth[0];
  v.given({ version: 2, text: o.text });
  assert.equal(v.text, o.text);
  assert.equal(v.depth[0], depth);
  assert.equal(v.live.unconfirmed.length, 0);
  // the server has what this window had before it typed: the words typed here are still to be sent
  const x = new Win();
  x.at("alpha").type(" one");
  x.given({ version: 0, text: NOTE });
  assert.equal(x.text, "alpha one\n\nbeta\n\ngamma\n\ndelta\n");
  assert.equal(x.live.unconfirmed.length, 1);
  // words with no place any more
  const y = new Win();
  y.at("beta").type(" mine");
  const before = y.text;
  assert.equal(y.given({ version: 3, text: "alpha\n\ngamma\n\ndelta\n" }), before);
  assert.equal(y.text, "alpha\n\ngamma\n\ndelta\n");
  assert.equal(y.live.unconfirmed.length, 0);
  // and in another reading of the note, with what the file has
  const z = new Win();
  z.at("alpha").type(" one");
  z.given({ epoch: 2, version: 0, text: o.text });
  assert.equal(z.text, "alpha one\n\nbeta first\n\ngamma\n\ndelta second\n");
  assert.deepEqual([z.live.epoch, z.live.version, z.live.written], [2, 0, 0]);
});

test("the note is read from the file again: the note is the server's, and nothing of what was typed here is left to take back", () => {
  const w = new Win(),
    o = new Others();
  w.at("alpha").type(" one");
  o.took(w.ack());
  w.at("gamma").type(" two");
  o.type(" first", "beta");
  w.apply(whole(w.state, { epoch: 2, version: 0, text: o.text }));
  assert.equal(w.text, o.text);
  assert.deepEqual([w.live.epoch, w.live.version, w.live.unconfirmed.length, w.live.written], [2, 0, 0, 0]);
  // the note is another one now: what was typed before is not in it to be taken back
  assert.deepEqual(w.depth, [0, 0]);
  assert.equal(w.unwind().bare, o.text);
  // typed again, it is kept, and taken back
  w.at("delta").type(" three");
  assert.equal(w.undo(), true);
  assert.equal(w.text, o.text);
});

for (const before of [false, true])
  test(`undoing a replacement keeps a peer letter received ${before ? "before" : "after"} undo`, () => {
    const w = new Win(),
      o = new Others();
    w.apply(w.state.tr.insertText("abc", 1, 6));
    o.took(w.ack());
    const peer = o.type("X", "abc", 1);
    if (before) w.comes(peer);
    w.undo();
    if (!before) w.comes(peer);
    assert.equal(w.text, NOTE.replace("alpha", "alphaX"));
    o.took(w.ack());
    assert.equal(o.text, w.text);
    w.redo();
    assert.equal(w.text, NOTE.replace("alpha", "aXbc"));
  });

test("a letter inside confirmed text survives undo on either side of its arrival", () => {
  for (const before of [true, false]) {
    const w = new Win(),
      o = new Others();
    w.at("alpha").type("abc");
    o.took(w.ack());
    const peer = o.type("X", "abc", 1);
    if (before) w.comes(peer);
    w.undo();
    if (!before) w.comes(peer);
    assert.equal(w.text, NOTE.replace("alpha", "alphaX"));
    o.took(w.ack());
    assert.equal(w.text, o.text);
    w.redo();
    assert.equal(w.text, NOTE.replace("alpha", "alphaaXbc"));
  }
});

test("an undo while steps are unsent, and then the others' steps: nothing is doubled, redo brings back the words", () => {
  const w = new Win(),
    o = new Others();
  w.at("alpha").type(" one");
  o.took(w.ack());
  w.type(" two"); // one undo step with the words before it
  assert.equal(w.undo(), true);
  assert.equal(w.text, NOTE);
  assert.ok(w.live.unconfirmed.length > 0);
  w.comes(o.type(" A", "beta"));
  assert.equal(w.text, "alpha\n\nbeta A\n\ngamma\n\ndelta\n");
  w.comes(o.type(" B", "gamma"));
  assert.equal(w.text, "alpha\n\nbeta A\n\ngamma B\n\ndelta\n");
  assert.equal(w.redo(), true);
  assert.equal(w.text, "alpha one two\n\nbeta A\n\ngamma B\n\ndelta\n");
  w.comes(o.type(" C", "delta"));
  assert.equal(w.text, "alpha one two\n\nbeta A\n\ngamma B\n\ndelta C\n");
  // what came in between the words of one undo step: the undo goes around it, and the others' steps still come in
  const v = new Win(),
    p = new Others();
  v.at("alpha").type("one");
  p.took(v.ack());
  v.comes(p.type("X", "alpha"));
  v.type("two");
  assert.equal(v.text, "alphaXonetwo\n\nbeta\n\ngamma\n\ndelta\n");
  assert.equal(v.undo(), true);
  assert.equal(v.text, "alphaX\n\nbeta\n\ngamma\n\ndelta\n");
  v.comes(p.type("Z", "alpha"));
  assert.equal(v.text, "alphaZX\n\nbeta\n\ngamma\n\ndelta\n");
  assert.equal(v.redo(), true);
  assert.equal(v.text, "alphaZXonetwo\n\nbeta\n\ngamma\n\ndelta\n");
});

const BLOCKS = [
  "alpha",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "```julia",
  "x = 1",
  "```",
  "",
  "$$",
  "x^2",
  "$$",
  "",
  "<div>raw</div>",
  "",
  "a ![pic](p.png) b ![[p.png]]",
  "",
  "![whole](p.png)",
  "",
  "beta",
  "",
].join("\n");

test("without a connection blocks are closed: text goes on, a block can't be changed in any way", () => {
  const w = new Win(BLOCKS);
  const at = (type: string) => {
    let pos = -1;
    w.state.doc.descendants((n, p) => {
      if (pos < 0 && n.type.name === type) pos = p;
    });
    assert.ok(pos >= 0, "a " + type + " is in the note");
    return pos;
  };
  const node = (type: string) => w.state.doc.nodeAt(at(type))!;
  const kinds = ["table", "code_block", "math_block", "raw", "embed", "image", "lit"];
  const changes: [string, (s: EditorState) => Transaction][] = [
    ["typing in a table cell", (s) => s.tr.insertText("x", place(s.doc, "1"))],
    ["typing in a code block", (s) => s.tr.insertText("x", place(s.doc, "x = 1"))],
    ["deleting an inline wiki picture", (s) => s.tr.delete(at("lit"), at("lit") + node("lit").nodeSize)],
    ["deleting a block", (s) => s.tr.delete(at("table"), at("table") + node("table").nodeSize)],
    ["putting a block in", (s) => s.tr.replaceWith(0, 0, schema.nodes.code_block.createAndFill()!)],
    [
      "a block's settings",
      (s) => s.tr.setNodeMarkup(at("math_block"), undefined, { ...node("math_block").attrs, line: true }),
    ],
    [
      "an image's source",
      (s) => s.tr.setNodeMarkup(at("image"), undefined, { ...node("image").attrs, src: "other.png" }),
    ],
    ["a mark in a cell", (s) => s.tr.addMark(place(s.doc, "1") - 1, place(s.doc, "1"), schema.marks.em.create())],
  ];
  // with a connection every one of them is a change
  for (const [what, make] of changes) assert.notEqual(w.state.apply(make(w.state)), w.state, what);
  // a text read from disk is never put over the note
  assert.equal(w.state.apply(w.state.tr.insertText("x", 1).setMeta("reload", true)), w.state);
  const told = w.state.tr
    .insertText("x", 1)
    .setMeta("reload", true)
    .setMeta(liveKey, { written: 0 } satisfies LiveMeta);
  assert.notEqual(w.state.apply(told), w.state);

  w.apply(w.state.tr.setMeta(liveKey, { closed: true } satisfies LiveMeta));
  for (const [what, make] of changes) assert.equal(w.state.apply(make(w.state)), w.state, what);
  // text goes on, and waits to be sent
  w.at("alpha").type(" one");
  assert.equal(w.live.unconfirmed.length, 1);
  assert.equal(
    w.state.apply(w.state.tr.insert(0, schema.nodes.paragraph.create())).doc.childCount,
    w.state.doc.childCount + 1,
  );
  // an undo that would change a block does nothing
  const v = new Win(BLOCKS);
  v.apply(v.state.tr.insertText("x", place(v.state.doc, "1")));
  const typed = v.text;
  v.apply(v.state.tr.setMeta(liveKey, { closed: true } satisfies LiveMeta));
  v.undo();
  assert.equal(v.text, typed);
  assert.equal(v.depth[0], 1);
  // each block is marked, and told so
  const plugin = livePlugin(),
    marked = plugin.props.decorations!.call(plugin, w.state) as DecorationSet;
  for (const type of kinds) {
    const pos = at(type);
    assert.equal(isClosed(marked.find(pos, pos + node(type).nodeSize).filter((d) => d.from === pos)), true, type);
  }
  // the words between the blocks are not
  assert.equal(isClosed(marked.find(1, w.state.doc.child(0).nodeSize - 1)), false);
  w.apply(w.state.tr.setMeta(liveKey, { closed: false } satisfies LiveMeta));
  const open = plugin.props.decorations!.call(plugin, w.state) as DecorationSet;
  assert.equal(open.find().length, 0);
  // with the connection back the block can be changed again
  assert.notEqual(w.state.apply(w.state.tr.insertText("x", place(w.state.doc, "1"))), w.state);
});

test("what the session tells the note: taken, written, closed", () => {
  const w = new Win(),
    o = new Others();
  w.at("alpha").type(" one").type(" two");
  assert.deepEqual([w.live.version, w.live.unconfirmed.length, w.live.written], [0, 2, 0]);
  w.ack(1);
  assert.deepEqual([w.live.version, w.live.unconfirmed.length], [1, 1]);
  w.apply(w.state.tr.setMeta(liveKey, { written: 1 } satisfies LiveMeta));
  assert.equal(w.live.written, 1);
  // a step of the others, with nothing typed here on top of it
  w.ack();
  w.comes(o.type(" A", "beta"));
  assert.deepEqual([w.live.version, w.live.unconfirmed.length], [3, 0]);
  w.apply(w.state.tr.setMeta(liveKey, { closed: true } satisfies LiveMeta));
  assert.equal(w.live.closed, true);
  // selection and marks outside blocks are none of the note's business
  w.at("alpha");
  w.apply(w.state.tr.addMark(1, 6, schema.marks.em.create()));
  assert.equal(w.live.unconfirmed.length, 1);
});

test("two windows typing at once in the same words: nothing is lost or doubled, and Ctrl Z takes back only this window's", () => {
  let seed = 20261217;
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  type Side = "own" | "rest";
  const MINE = /mike|november|oscar|papa|quebec|romeo/g,
    THEIRS = /sierra|tango|uniform|victor|whiskey|xray/g,
    mine = ["mike", "november", "oscar", "papa", "quebec", "romeo"],
    theirs = ["sierra", "tango", "uniform", "victor", "whiskey", "xray"];
  const BARE = "alpha\n\nbeta\n\ngamma\n\ndelta";
  // the places between two of the note's own characters where a word can go: not at a line break
  const gaps = [...Array(BARE.length + 1).keys()].filter((g) => BARE[g] !== "\n" && BARE[g - 1] !== "\n");
  /** The note with the words of `own` in their places, and `other`'s before them where both have one. */
  const text = (own: (string | null)[], other: (string | null)[] = []) =>
    [...Array(BARE.length + 1).keys()].map((g) => (other[g] ?? "") + (own[g] ?? "") + (BARE[g] ?? "")).join("") + "\n";
  const without = (t: string, words: RegExp) => t.replace(words, "");
  for (let round = 0; round < 120; round++) {
    const w = new Win(),
      o = new Win(),
      own: (string | null)[] = Array(BARE.length + 1).fill(null),
      rest: (string | null)[] = Array(BARE.length + 1).fill(null),
      // the places each side typed at, in the order they were typed, and how many letters of each word the server has
      order: Record<Side, number[]> = { own: [], rest: [] },
      taken: Record<Side, number[]> = { own: Array(BARE.length + 1).fill(0), rest: Array(BARE.length + 1).fill(0) };
    /** What the window of `side` has at each place: the words it typed, and of the other's what the server has taken. */
    const has = (side: Side) => {
      const out: (string | null)[] = Array(BARE.length + 1).fill(null),
        words = side === "own" ? own : rest,
        others = side === "own" ? rest : own,
        got = taken[side === "own" ? "rest" : "own"];
      for (const g of gaps) out[g] = words[g] ?? others[g]?.slice(0, got[g]) ?? null;
      return out;
    };
    /** Where the place `g` is in the note of the window of `side`: after the note's own characters and the words
     *  at the places before it. */
    const at = (side: Side, g: number) => {
      const there = has(side);
      return 1 + g + gaps.reduce((n, h) => n + (h < g ? (there[h]?.length ?? 0) : 0), 0);
    };
    /** The server has taken `n` more steps of what `side` typed: the first ones it hadn't. */
    const took = (side: Side, n: number) => {
      for (const g of order[side]) {
        const k = Math.min((side === "own" ? own[g]! : rest[g]!).length - taken[side][g], n);
        taken[side][g] += k;
        n -= k;
      }
      assert.equal(n, 0, "round " + round + ": the steps the server took");
    };
    const check = (what: string) => {
      assert.equal(w.text, text(has("own")), what + ": the note");
      assert.equal(o.text, text(has("rest")), what + ": the note in the other window");
    };
    /** The server takes `n` of the steps `win` hasn't sent yet: the other window has them, as it would. */
    const send = (win: Win, side: Side, n: number, what: string) => {
      const other = win === w ? o : w;
      assert.equal(other.comes(win.live.unconfirmed.slice(0, n).map((u) => u.step)), null, what);
      win.ack(n);
      took(side, n);
      check(what);
    };
    for (let i = 0; i < 14; i++) {
      const side: Side = rnd(2) ? "rest" : "own",
        // a place where neither side has a word yet: what stands in a place is then never in question
        free = gaps.filter((g) => !own[g] && !rest[g]),
        g = free[rnd(free.length)],
        word = (side === "own" ? mine : theirs)[rnd(6)],
        what = "round " + round + ", step " + i,
        win = side === "own" ? w : o;
      (side === "own" ? own : rest)[g] = word;
      order[side].push(g);
      // letter by letter, as it is typed
      win.at(at(side, g));
      for (const c of word) win.type(c);
      check(what + ", typed");
      // what was typed goes to the server as it comes: some of the steps, a word or a part of one
      if (rnd(4) === 0 && win.live.unconfirmed.length) send(win, side, 1 + rnd(win.live.unconfirmed.length), what);
    }
    for (const [win, side] of [
      [w, "own"],
      [o, "rest"],
    ] as [Win, Side][]) {
      const n = win.live.unconfirmed.length;
      if (n) send(win, side, n, "round " + round + ", the end");
    }
    const all = text(own, rest);
    assert.equal(w.text, all, "round " + round + ": the note");
    assert.equal(o.text, all, "round " + round + ": the note in the other window");
    assert.equal(without(w.text, THEIRS), text(own), "round " + round + ": what was typed here");
    assert.equal(without(w.text, MINE), text(rest), "round " + round + ": what the others typed");
    assert.equal(without(o.text, THEIRS), text(own), "round " + round + ": what was typed here, in the other window");
    assert.equal(without(o.text, MINE), text(rest), "round " + round + ": what the others typed, in the other window");
    const here = w.unwind(),
      there = o.unwind();
    assert.equal(here.bare, text(rest), "round " + round + ": Ctrl Z to the end");
    assert.equal(here.again, all, "round " + round + ": Ctrl Shift Z to the end");
    assert.equal(there.bare, text(own), "round " + round + ": Ctrl Z to the end, in the other window");
    assert.equal(there.again, all, "round " + round + ": Ctrl Shift Z to the end, in the other window");
  }
});
