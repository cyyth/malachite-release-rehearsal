// Another's changes put into the note being typed in (client/editor/mergeDoc.ts, malachite#523): the text is the
// merged one byte for byte, the caret stays in the words it was in, and Ctrl Z takes back only what was typed here.
import assert from "node:assert/strict";
import test from "node:test";
import { history, undo } from "prosemirror-history";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { mergeStep } from "../client/editor/mergeDoc.ts";
import { parse, serialize } from "../client/editor/noteDocument.ts";
import { merge3 } from "../client/merge.ts";
import { mergeView } from "../client/mergeView.ts";
import { EditorState as Source } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Where `words` end in the document. */
function after(state: EditorState, words: string) {
  let at = -1;
  state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words) + words.length;
  });
  assert.ok(at >= 0, `"${words}" is in the document`);
  return at;
}

/** A window on `base` types `add` after `words`; `theirs` is what the file holds by then. */
function run(base: string, words: string, add: string, theirs: string) {
  let state = EditorState.create({ doc: parse(base), plugins: [history()] });
  const dispatch = (tr: Transaction) => (state = state.apply(tr));
  const at = after(state, words);
  dispatch(state.tr.setSelection(TextSelection.create(state.doc, at)));
  dispatch(state.tr.insertText(add));
  const mine = serialize(state.doc),
    merged = merge3(base, mine, theirs);
  assert.equal(merged.clashes, 0, "different places");
  const tr = mergeStep(state, mine, merged.text, false);
  if (tr) dispatch(tr);
  assert.equal(serialize(state.doc), merged.text, "the text is the merged one");
  const caret = state.doc.textBetween(
    Math.max(0, state.selection.from - words.length - add.length),
    state.selection.from,
  );
  assert.equal(caret, words + add, "the caret stays after what was typed");
  undo(state, dispatch);
  return { undone: serialize(state.doc), merged: merged.text, state };
}

const cases: [string, string, string, (base: string) => string][] = [
  ["a paragraph below", "# T\n\nalpha\n\nbeta\n", "alpha", (b) => b.replace("beta", "beta B")],
  ["a paragraph above", "# T\n\nalpha\n\nbeta\n", "beta", (b) => b.replace("alpha", "a much longer alpha")],
  ["a paragraph added at the end", "alpha\n", "alpha", (b) => `${b}\nnew one\n`],
  ["a paragraph added at the start", "alpha\n\nbeta\n", "beta", (b) => `new one\n\n${b}`],
  ["a paragraph removed", "alpha\n\ngone\n\nbeta\n", "beta", (b) => b.replace("gone\n\n", "")],
  [
    "another item of the list typed in",
    "- one\n- two\n- three\n",
    "two",
    (b) => b.replace("one", "one B").replace("three", "3"),
  ],
  ["an item added to the list", "- one\n- two\n", "one", (b) => `${b}- three\n`],
  ["a task ticked", "- [ ] one\n- [ ] two\n", "two", (b) => b.replace("[ ] one", "[x] one")],
  ["another line of the same paragraph", "first\nsecond\nthird\n", "third", (b) => b.replace("first", "1st")],
  [
    "another line of the code block",
    "```julia\na = 1\nb = 2\nc = 3\n```\n",
    "c = 3",
    (b) => b.replace("a = 1", "a = 10"),
  ],
  ["the front matter", "---\nstatus: draft\n---\n\nalpha\n", "alpha", (b) => b.replace("draft", "done")],
  ["a table's cell", "| a | b |\n| - | - |\n| 1 | 2 |\n\nalpha\n", "alpha", (b) => b.replace("| 1 |", "| 10 |")],
  ["a heading's level", "## Head\n\nalpha\n", "alpha", (b) => b.replace("## ", "### ")],
  ["a block's kind", "text here\n\nalpha\n", "alpha", (b) => b.replace("text here", "> quoted")],
  ["links and math, written their way", "see [[a]] and *x*\n\nalpha\n", "alpha", (b) => b.replace("*x*", "_x_ $y$")],
  ["CRLF", "alpha\r\n\r\nbeta\r\n", "alpha", (b) => b.replace("beta", "beta B")],
  [
    "lines on both sides of the caret in one paragraph",
    "first\nsecond\nthird\n",
    "second",
    (b) => b.replace("first", "1st").replace("third", "3rd"),
  ],
];

for (const [name, base, words, their] of cases)
  test(`merge into the editor: ${name}`, () => {
    const theirs = their(base),
      r = run(base, words, " typed", theirs);
    assert.equal(r.undone, theirs, "Ctrl Z takes back what was typed here, their change stays");
  });

test("merge into the editor: a new empty line being typed on stays, the caret on it", () => {
  const base = "alpha\n\nbeta\n";
  let state = EditorState.create({ doc: parse(base), plugins: [history()] });
  const dispatch = (tr: Transaction) => (state = state.apply(tr));
  // Enter after alpha: an empty paragraph no file holds
  const end = state.doc.firstChild!.nodeSize;
  dispatch(state.tr.insert(end, state.schema.nodes.paragraph.create()));
  dispatch(state.tr.setSelection(TextSelection.create(state.doc, end + 1)));
  const mine = serialize(state.doc),
    theirs = "alpha A\n\nbeta B\n",
    tr = mergeStep(state, mine, merge3(base, mine, theirs).text, false);
  dispatch(tr!);
  assert.equal(serialize(state.doc), theirs);
  assert.equal(state.selection.$from.parent.content.size, 0, "still on the empty line");
  assert.equal(state.selection.$from.index(0), 1, "between the two");
});

test("merge into the editor: a trailing space just typed stays when another paragraph changes", () => {
  const base = "alpha\n\nbeta\n",
    r = run(base, "alpha", " ", base.replace("beta", "beta B"));
  assert.equal(r.merged, "alpha \n\nbeta B\n");
});

test("Load from disk: the other side's lines come in as a step Ctrl Z takes back", () => {
  const base = "alpha\n\nbeta\n";
  let state = EditorState.create({ doc: parse("alpha mine\n\nbeta\n"), plugins: [history()] });
  const dispatch = (tr: Transaction) => (state = state.apply(tr));
  const merged = merge3(base, "alpha theirs\n\nbeta\n", "alpha mine\n\nbeta\n").text;
  dispatch(mergeStep(state, "alpha mine\n\nbeta\n", merged, true)!);
  assert.equal(serialize(state.doc), "alpha theirs\n\nbeta\n");
  undo(state, dispatch);
  assert.equal(serialize(state.doc), "alpha mine\n\nbeta\n");
});

test("merge into Edit source: the text is the merged one, whatever changed", () => {
  let seed = 11;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const lines = () => Array.from({ length: rnd(8) }, () => ["a", "bb", ""][rnd(3)]).join("\n");
  for (let i = 0; i < 2000; i++) {
    const was = lines(),
      now = lines();
    let state = Source.create({ doc: was });
    const view = {
      get state() {
        return state;
      },
      dispatch(spec: Parameters<typeof state.update>[0]) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    mergeView(view, now, false);
    assert.equal(state.doc.toString(), now, `${JSON.stringify(was)} → ${JSON.stringify(now)}`);
  }
});
