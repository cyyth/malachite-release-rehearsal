// Undo and redo in one window while another person's changes come in (malachite#559): they take back, and bring back,
// only what was typed here; the other's words are in the text at every step, in Blocks (client/editor/ownUndo.ts) and
// in Edit source.
import assert from "node:assert/strict";
import test from "node:test";
import { history as sourceHistory, redo as sourceRedo, undo as sourceUndo } from "@codemirror/commands";
import { EditorState as Source } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { splitBlock } from "prosemirror-commands";
import { closeHistory, redoDepth, undoDepth } from "prosemirror-history";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { splitListItem } from "prosemirror-schema-list";
import { mergeStep } from "../client/editor/mergeDoc.ts";
import { parse, schema, serialize } from "../client/editor/noteDocument.ts";
import { ownHistory, redo, undo } from "../client/editor/ownUndo.ts";
import { merge3 } from "../client/merge.ts";
import { mergeView } from "../client/mergeView.ts";

/** One window in Blocks on a file another person saves into. */
class Blocks {
  base: string;
  state: EditorState;
  constructor(file: string) {
    this.base = file;
    this.state = EditorState.create({ doc: parse(file), plugins: ownHistory(200) });
  }
  apply = (tr: Transaction) => void (this.state = this.state.apply(tr));
  get text() {
    return serialize(this.state.doc);
  }
  get depth() {
    return [undoDepth(this.state), redoDepth(this.state)];
  }
  undo = () => undo(this.state, this.apply);
  redo = () => redo(this.state, this.apply);
  /** The caret after `words`, or at `pos`. */
  at(where: string | number) {
    let pos = typeof where === "number" ? where : -1;
    if (typeof where === "string")
      this.state.doc.descendants((n, p) => {
        if (pos < 0 && n.isText && n.text!.includes(where)) pos = p + n.text!.indexOf(where) + where.length;
      });
    this.apply(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos)));
  }
  /** Every place to type at but inside one of the other's words. */
  places() {
    const out: number[] = [];
    this.state.doc.descendants((n, pos) => {
      if (!n.isTextblock) return;
      const text = n.textBetween(0, n.content.size, "", "￼"),
        words = [...text.matchAll(/Q\w+Q/g)];
      for (let i = 0; i <= text.length; i++)
        if (!words.some((w) => i > w.index && i < w.index + w[0].length)) out.push(pos + 1 + i);
    });
    return out;
  }
  type = (words: string) => this.apply(this.state.tr.insertText(words));
  enter() {
    if (!splitListItem(schema.nodes.list_item)(this.state, this.apply)) splitBlock(this.state, this.apply);
  }
  pause = () => this.apply(closeHistory(this.state.tr));
  /** The other saved `their`; false: in the lines changed here too, which asks. */
  comes(their: string) {
    const mine = this.text,
      { text, clashes } = merge3(this.base, mine, their);
    if (clashes) return false;
    const tr = mergeStep(this.state, mine, text, false);
    if (tr) this.apply(tr);
    this.base = text;
    return true;
  }
}

/** As Blocks, in Edit source. */
class Lines {
  base: string;
  state: Source;
  constructor(file: string) {
    this.base = file;
    this.state = Source.create({ doc: file, extensions: [sourceHistory({ minDepth: 200 })] });
  }
  view = (() => {
    const of = () => this.state,
      set = (s: Source) => void (this.state = s);
    return {
      get state() {
        return of();
      },
      dispatch(spec: Parameters<Source["update"]>[0]) {
        set(of().update(spec).state);
      },
    } as unknown as EditorView;
  })();
  get text() {
    return this.state.doc.toString();
  }
  dispatch = (tr: { state: Source }) => void (this.state = tr.state);
  undo = () => sourceUndo({ state: this.state, dispatch: this.dispatch });
  redo = () => sourceRedo({ state: this.state, dispatch: this.dispatch });
  at = (pos: number) => void (this.state = this.state.update({ selection: { anchor: pos } }).state);
  places() {
    const words = [...this.text.matchAll(/Q\w+Q/g)];
    return Array.from({ length: this.text.length + 1 }, (_, i) => i).filter(
      (i) => !words.some((w) => i > w.index && i < w.index + w[0].length),
    );
  }
  type(words: string) {
    const { head } = this.state.selection.main;
    this.state = this.state.update({
      changes: { from: head, insert: words },
      selection: { anchor: head + words.length },
      userEvent: "input.type",
    }).state;
  }
  enter = () => this.type("\n\n");
  pause() {}
  comes(their: string) {
    const { text, clashes } = merge3(this.base, this.text, their);
    if (clashes) return false;
    mergeView(this.view, text, false);
    this.base = text;
    return true;
  }
}

test("Ctrl Z after another person's paragraph came in takes back what was typed here, and only that", () => {
  const w = new Blocks("alpha\n\nbeta\n\ngamma\n");
  w.at("beta");
  w.type(" one");
  w.at("alpha");
  w.type(" two");
  w.enter();
  w.type("new here");
  assert.ok(w.comes("alpha\n\nfrom Ada\n\nbeta\n\ngamma\n"));
  const typed = w.text;
  assert.match(typed, /from Ada/);
  while (w.depth[0]) {
    w.undo();
    assert.match(w.text, /^from Ada$/m, w.text);
  }
  assert.equal(w.text, "alpha\n\nfrom Ada\n\nbeta\n\ngamma\n");
  while (w.depth[1]) {
    w.redo();
    assert.match(w.text, /^from Ada$/m, w.text);
  }
  assert.equal(w.text, typed);
});

test("the undo of an Enter another person wrote behind: the words typed go, the two lines stay apart", () => {
  const w = new Blocks("alpha beta\n\ngamma\n");
  w.at("alpha ");
  w.enter();
  w.type("new ");
  w.base = w.text; // saved
  assert.ok(w.comes(w.text.replace("alpha ", "alpha Ada")));
  w.undo();
  assert.equal(w.text, "alpha Ada\n\nbeta\n\ngamma\n");
  w.redo();
  assert.equal(w.text, "alpha Ada\n\nnew beta\n\ngamma\n");
});

const FILES = [
  "alpha one\n\nbeta two\n\ngamma three\n",
  "- one item\n- two item\n- three item\n\nalpha words\n",
  "# Head\n\nalpha words here\n\n> quoted text\n\nbeta\n",
  "first line\nsecond line\n\n```julia\na = 1\nb = 2\n```\n\nend words\n",
  "1. one item\n2. two item\n\n- [ ] task one\n- [x] task two\n\nlast\n",
];

/** Typing here and saves from elsewhere by turns, some undone and redone between; then all undone, and all redone. */
function play(seed: number, open: (file: string) => Blocks | Lines) {
  let s = seed * 7919,
    merges = 0;
  const rnd = (n: number) => (s = (s * 48271) % 2147483647) % n,
    w = open(FILES[rnd(FILES.length)]),
    theirs = new Set<string>(),
    did: string[] = [];
  const there = (what: string) => {
    did.push(`${what}: ${JSON.stringify(w.text)}`);
    for (const word of theirs) assert.ok(w.text.includes(word), `seed ${seed}: ${word} is gone\n${did.join("\n")}`);
  };
  for (let i = 0; i < 14; i++) {
    const turn = rnd(10);
    if (turn < 4) {
      const all = w.places();
      w.at(all[rnd(all.length)]);
      if (rnd(2)) w.enter();
      if (rnd(4)) w.type(` mine${i} `);
      if (rnd(2)) w.pause();
      did.push(`typed: ${JSON.stringify(w.text)}`);
    } else if (turn < 8) {
      const lines = w.base.split("\n"),
        full = [...lines.keys()].filter((n) => lines[n] && !lines[n].startsWith("```")),
        at = full[rnd(full.length)],
        word = `Q${String.fromCharCode(65 + i)}Q`;
      const inCode = lines.slice(0, at).filter((l) => l.startsWith("```")).length % 2,
        item = /^(\s*(?:[-*]|\d+\.) )/.exec(lines[at]);
      if (inCode || rnd(2)) lines[at] += ` ${word}`;
      else if (item) lines.splice(at + 1, 0, item[1] + word);
      else lines.splice(at, 0, word, "");
      if (!w.comes(lines.join("\n"))) continue;
      merges++;
      theirs.add(word);
      there(word);
    } else {
      const back = turn === 8;
      for (let n = rnd(3); n >= 0; n--) (back ? w.undo : w.redo)();
      there(back ? "undo" : "redo");
    }
  }
  while (w.redo()) there("redo");
  const full = w.text;
  while (w.undo()) there("undo all");
  while (w.redo()) there("redo all");
  assert.equal(w.text, full, `seed ${seed}: all undone and redone is the text again\n${did.join("\n")}`);
  return merges;
}

for (const [name, open] of [
  ["Blocks", (f: string) => new Blocks(f)],
  ["Edit source", (f: string) => new Lines(f)],
] as const)
  test(`the other person's words stay through every undo and redo, whatever was merged in between: ${name}`, () => {
    let merges = 0;
    for (let seed = 1; seed <= 600; seed++) merges += play(seed, open);
    assert.ok(merges > 1500, `${merges} merges`);
  });
