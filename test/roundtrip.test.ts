// The one-mode editor's golden rule: a note opened and saved unchanged is the same file, byte for
// byte. Over every .md in paperboat-examples (PAPERBOAT_EXAMPLES_DIR, as CI checks it out) and over test/roundtrip/,
// the hard cases kept here so the rule is checked without a checkout too. An edit rewrites only the block it touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { EditorState } from "prosemirror-state";
import * as T from "../shared/pipeTable.ts";
import { history, undo } from "prosemirror-history";
import { Fragment, type Node } from "prosemirror-model";
import {
  blocksText,
  litWords,
  mathSrc,
  tableNode,
  tableOf,
  parse,
  schema,
  serialize,
  sliceText,
  sourceOf,
  textSlice,
} from "../shared/noteDocument.ts";

const mdFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === ".git" || e.name === "node_modules") return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? mdFiles(p) : e.name.endsWith(".md") ? [p] : [];
  });
const roundTrip = (files: string[]) => {
  assert.ok(files.length, "no .md files found");
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8"),
      doc = parse(text);
    doc.check(); // a valid document of the schema
    assert.equal(serialize(doc), text, `${f}: saved unchanged, it must be the same bytes`);
  }
};

test("golden: test/roundtrip/*.md open and save unchanged, byte for byte", () => {
  roundTrip(mdFiles(new URL("roundtrip", import.meta.url).pathname));
});

const examples = process.env.PAPERBOAT_EXAMPLES_DIR;
test("golden: every .md in paperboat-examples opens and saves unchanged, byte for byte", {
  skip: !examples && "no paperboat-examples checkout (set PAPERBOAT_EXAMPLES_DIR)",
}, () => {
  roundTrip(mdFiles(examples!));
});

test("what the schema can't hold is a raw block, kept as written", () => {
  const text =
    "# T\n\n| a | b |\n| - | -: |\n| 1 | 2 |\n<!-- table widths: 4 auto -->\n\n<div>x</div>\n\n[ref]: https://example.com\n";
  const doc = parse(text),
    kinds: string[] = [];
  doc.forEach((n) => kinds.push(n.type.name));
  assert.deepEqual(
    kinds,
    ["heading", "table", "raw", "raw"],
    "a table is a table (#147), its widths comment its own; HTML and a reference definition are raw",
  );
  assert.deepEqual(doc.child(1).attrs.widths, [4, 0], "the widths comment, the table's");
  assert.equal(serialize(doc), text);
});

test("a ragged table (rows of other lengths, as pasted HTML or another app's file makes one) is written whole, never a crash", () => {
  const S = schema.nodes,
    cell = (t: string, h = false) => (h ? S.table_header : S.table_cell).create(null, t ? schema.text(t) : null);
  const ragged = S.table.create(null, [
    S.table_row.create(null, [cell("a", true), cell("b", true)]),
    S.table_row.create(null, [cell("1")]),
    S.table_row.create(null, [cell("1"), cell("2"), cell("3")]),
  ]);
  const doc = S.doc.create(null, [ragged]);
  assert.deepEqual(
    tableOf(ragged).rows,
    [
      ["1", "", ""],
      ["1", "2", "3"],
    ],
    "every row as long as the longest",
  );
  const out = serialize(doc);
  assert.equal(
    out,
    "| a   | b   |     |\n| --- | --- | --- |\n| 1   |     |     |\n| 1   | 2   | 3   |\n",
    "no cell dropped",
  );
  assert.equal(serialize(parse(out)), out);
  // pipeTable.ts's own: a model with short rows (the source's toolbar) writes them padded
  assert.equal(
    T.formatTable({ head: ["a", "b"], rows: [["1"], []], align: ["", ""], width: [0, 0], header: true }),
    "| a   | b   |\n| --- | --- |\n| 1   |     |\n|     |     |",
  );
});

test("a table's model (the grid's): sorted, a width set, the header off and on, written back as pipe text", () => {
  const text = "| step | level |\n| ---- | ----: |\n| 2    |  0.57 |\n| 10   |  0.42 |\n| 1    |   0.9 |\n\nEnd.\n";
  const doc = parse(text),
    t = tableOf(doc.firstChild!);
  assert.deepEqual(
    [t.head, t.rows, t.align, t.width, t.header],
    [
      ["step", "level"],
      [
        ["2", "0.57"],
        ["10", "0.42"],
        ["1", "0.9"],
      ],
      ["", "r"],
      [0, 0],
      true,
    ],
  );
  const write = (m: ReturnType<typeof tableOf>) =>
    serialize(
      EditorState.create({ schema, doc }).tr.replaceWith(
        0,
        doc.firstChild!.nodeSize,
        tableNode(m, doc.firstChild!.attrs),
      ).doc,
    );
  assert.equal(
    write(T.sortBy(t, 0, 1)),
    "| step | level |\n| ---- | ----: |\n| 1    |   0.9 |\n| 2    |  0.57 |\n| 10   |  0.42 |\n\nEnd.\n",
    "sorted as a person reads: 2 before 10",
  );
  const wide = write(T.setWidth(t, 1, 12));
  assert.equal(
    wide,
    text.replace("|   0.9 |\n", "|   0.9 |\n<!-- table widths: auto 12 -->\n"),
    "a width: the comment after the table",
  );
  assert.deepEqual(parse(wide).firstChild!.attrs.widths, [0, 12], "read back");
  const off = write(T.toggleHeader(t));
  assert.match(
    off,
    /^\| +\| +\|\n\| -+ \| -+: \|\n\| step +\| +level \|\n/,
    "the header off: a blank one written, its words a row",
  );
  assert.equal(tableOf(parse(off).firstChild!).header, false);
  assert.equal(serialize(parse(off)), off, "and read back as it is");
  const p = T.paste(t, 0, 1, [
    ["a", "b"],
    ["c", "d"],
  ]);
  assert.deepEqual(
    [p.rows, p.cols, p.table.head.length, p.table.rows[1]],
    [0, 1, 3, ["10", "c", "d"]],
    "a spreadsheet's rows filled in from the cell, a column added to hold them",
  );
});

test("$$ … $$ is one math block, blank lines inside and all", () => {
  const doc = parse("Before\n\n$$\na = b\n\nc = d\n$$\n\nAfter\n");
  assert.deepEqual(
    doc.content.content.map((n) => n.type.name),
    ["paragraph", "math_block", "paragraph"],
  );
  assert.equal(doc.child(1).textContent, "a = b\n\nc = d");
});

test("an edit rewrites the block it touched; every other byte stays", () => {
  const text =
    "---\ntags: [a]\n---\n# Title\n\nFirst   paragraph,  spaced *oddly*.\n\n\n* a star list\n* kept\n\nThird with [[a link]] and $x^2$.\n";
  const doc = parse(text);
  const state = EditorState.create({ schema, doc });
  // type into the last paragraph: its end, before the gap
  let end = 0;
  doc.forEach((n, off, i) => {
    if (i === doc.childCount - 1) end = off + n.nodeSize - 1;
  });
  const next = state.apply(state.tr.insertText(" More.", end)).doc;
  assert.equal(sourceOf(next.child(0)), "# Title", "untouched blocks keep their source");
  assert.equal(sourceOf(next.lastChild!), null, "the edited block has none");
  assert.equal(
    serialize(next),
    "---\ntags: [a]\n---\n# Title\n\nFirst   paragraph,  spaced *oddly*.\n\n\n* a star list\n* kept\n\nThird with [[a link]] and $x^2$. More.\n",
  );
});

/** The note's text after typing `more` at the end of its block number `k` (0-based). */
function typeInto(text: string, k: number, more = " More.") {
  const doc = parse(text),
    state = EditorState.create({ schema, doc });
  let end = 0;
  doc.forEach((n, off, i) => {
    if (i === k) end = off + n.nodeSize - 1;
  });
  // the end of the block's last textblock: step inside its closing tokens
  const $end = state.doc.resolve(end);
  let pos = end;
  for (let d = $end.depth; d >= 0; d--) {
    const at = state.doc.resolve(pos);
    if (at.parent.inlineContent) break;
    pos--;
  }
  return serialize(state.apply(state.tr.insertText(more, pos)).doc);
}

test("an edited block keeps Malachite's syntax exactly: links, embeds, math, footnotes, task boxes, reference links, escapes", () => {
  const cases: [string, string][] = [
    [
      "See [[Pump notes#Curve|the curve]] and [[a link]].\n",
      "See [[Pump notes#Curve|the curve]] and [[a link]]. More.\n",
    ],
    ["An embed ![[mix.psf]] inline.\n", "An embed ![[mix.psf]] inline. More.\n"],
    ["Math $x^2$ and $\\frac{a}{b}$, money \\$5.\n", "Math $x^2$ and $\\frac{a}{b}$, money \\$5. More.\n"],
    ["A footnote[^1] here.\n\n[^1]: the note.\n", "A footnote[^1] here. More.\n\n[^1]: the note.\n"],
    ["- [ ] to do\n- [x] done\n", "- [ ] to do\n- [x] done More.\n"],
    [
      "See [the second][ref2] and [ref].\n\n[ref]: https://a.b\n[ref2]: https://c.d\n",
      "See [the second][ref2] and [ref]. More.\n\n[ref]: https://a.b\n[ref2]: https://c.d\n",
    ],
    ["Snake_case, a \\* star, *em* and **strong**.\n", "Snake_case, a \\* star, *em* and **strong**. More.\n"],
    ["* star list\n* two\n", "* star list\n* two More.\n"],
    ["3) three\n4) four\n", "3) three\n4) four More.\n"],
  ];
  for (const [text, want] of cases) assert.equal(typeInto(text, 0), want, JSON.stringify(text));
});

test("an edited block changes only what was typed: code spans with $, brackets in a link's text, line breaks, list numbers", () => {
  const cases: [string, string][] = [
    ["A `price $5 and ` then $x$ and `$y$` code.\n", "A `price $5 and ` then $x$ and `$y$` code. More.\n"],
    ["Costs $5 and `x$` here, `price $5 and `$`.\n", "Costs $5 and `x$` here, `price $5 and `$`. More.\n"],
    ['See [a [b]](c) and [x](y "t").\n', 'See [a [b]](c) and [x](y "t"). More.\n'],
    ["line one\nline two\n", "line one\nline two More.\n"],
    ["hard  \nbreak and\\\nback\n", "hard  \nbreak and\\\nback More.\n"],
    ["- item\n  continued\n", "- item\n  continued More.\n"],
    ["> quote\n> second\n", "> quote\n> second More.\n"],
    ["1. a\n1. b\n1. c\n", "1. a\n1. b\n1. c More.\n"],
    ["8. a\n9. b\n10. c\n", "8. a\n9. b\n10. c More.\n"],
  ];
  for (const [text, want] of cases) assert.equal(typeInto(text, 0), want, JSON.stringify(text));
});

const S = schema.nodes;
/** The note's text after `edit` changed its document (a transaction on it). */
function edited(text: string, edit: (doc: Node, tr: import("prosemirror-state").Transaction) => void) {
  const state = EditorState.create({ schema, doc: parse(text) }),
    tr = state.tr;
  edit(state.doc, tr);
  return serialize(state.apply(tr).doc);
}
/** The end of block k's last textblock. */
function endOf(doc: Node, k: number) {
  let end = 0;
  doc.forEach((n, off, i) => {
    if (i === k) end = off + n.nodeSize - 1;
  });
  let pos = end;
  while (!doc.resolve(pos).parent.inlineContent) pos--;
  return pos;
}

test("typed text can't become syntax: every line start of an edited block is escaped against CommonMark's block starts", () => {
  // after a line break: what can interrupt a paragraph (a setext underline, a list, a heading, a fence, a quote, HTML)
  const after = (typed: string) =>
    edited("first line\n", (doc, tr) => tr.insert(endOf(doc, 0), [S.hard_break.create(), schema.text(typed)]));
  assert.equal(after("==="), "first line\\\n\\===\n");
  assert.equal(after("---"), "first line\\\n\\---\n");
  assert.equal(after("- item"), "first line\\\n\\- item\n");
  assert.equal(after("# h"), "first line\\\n\\# h\n");
  assert.equal(after("```js"), "first line\\\n\\```js\n");
  assert.equal(after("~~~"), "first line\\\n\\~~~\n");
  assert.equal(after("> q"), "first line\\\n\\> q\n");
  assert.equal(after("<div>x"), "first line\\\n\\<div>x\n");
  assert.equal(after("1) one"), "first line\\\n1\\) one\n");
  assert.equal(
    after("2) two"),
    "first line\\\n2) two\n",
    "an ordered item not at 1 can't interrupt a paragraph: left as typed",
  );
  assert.equal(after("$$"), "first line\\\n\\$$\n");
  // at a block's start: every block start
  const start = (typed: string) =>
    edited("# T\n", (doc, tr) => tr.insert(doc.content.size, S.paragraph.create(null, schema.text(typed))));
  assert.equal(start("```js"), "# T\n\n\\```js\n");
  assert.equal(start("[x]: https://a.b"), "# T\n\n\\[x]: https://a.b\n");
  assert.equal(start("<div>"), "# T\n\n\\<div>\n");
  assert.equal(start("2) two"), "# T\n\n2\\) two\n");
  assert.equal(
    start("    indented"),
    "# T\n\nindented\n",
    "Markdown can't hold a paragraph's leading spaces: never an indented code block",
  );
  // every output reads back as the same text
  for (const t of ["===", "---", "- item", "# h", "```js", "~~~", "> q", "<div>x", "1) one", "$$"]) {
    const d = parse(after(t));
    assert.equal(d.childCount, 1, t);
    assert.equal(d.firstChild!.type.name, "paragraph", t);
  }
});

test("a block keeps its own line ending in a mixed file", () => {
  const text = "a\r\n\r\nb\nc\n\nd\r\n";
  assert.equal(
    edited(text, (doc, tr) => tr.insertText("!", endOf(doc, 1))),
    "a\r\n\r\nb\nc!\n\nd\r\n",
  );
  assert.equal(
    edited(text, (doc, tr) => tr.insertText("!", endOf(doc, 2))),
    "a\r\n\r\nb\nc\n\nd!\r\n",
  );
});

test("a new ordered item continues the list's numbering", () => {
  const add = (text: string, after: number) =>
    edited(text, (doc, tr) => {
      let pos = 1;
      doc.firstChild!.forEach((it, off, i) => {
        if (i === after) pos = 1 + off + it.nodeSize;
      });
      tr.insert(pos, S.list_item.create(null, S.paragraph.create(null, schema.text("new"))));
    });
  assert.equal(add("7. a\n8. b\n9. c\n", 1), "7. a\n8. b\n9. new\n10. c\n");
  assert.equal(add("7. a\n8. b\n9. c\n", 2), "7. a\n8. b\n9. c\n10. new\n");
  assert.equal(add("1. a\n1. b\n", 1), "1. a\n1. b\n1. new\n", "a list that repeats its number repeats it");
  assert.equal(add("3. a\n7. b\n", 1), "3. a\n7. b\n8. new\n", "irregular numbers stay; a new one counts on");
});

test("a loose list stays loose and a tight one tight, without gaining blank lines", () => {
  assert.equal(typeInto("- a\n\n- b\n", 0), "- a\n\n- b More.\n");
  assert.equal(
    typeInto("- a:\n  $$x^2$$\n  where x\n- b\n", 0),
    "- a:\n  $$x^2$$\n  where x\n- b More.\n",
    "a math line inside a tight item stays tight",
  );
  assert.equal(typeInto("- a\n  ```\n  code\n  ```\n- b\n", 0), "- a\n  ```\n  code\n  ```\n- b More.\n");
  assert.equal(typeInto("1. a\n\n   more a\n\n2. b\n", 0), "1. a\n\n   more a\n\n2. b More.\n");
});

test("a heading holds links, math and brackets: it is a heading, not an empty paragraph", () => {
  const h = parse("# [RFC] Tank [[Pump notes]] $x$\n").firstChild!;
  assert.equal(h.type.name, "heading");
  assert.equal(typeInto("# [RFC] Tank [[Pump notes]] $x$\n", 0), "# [RFC] Tank [[Pump notes]] $x$ More.\n");
});

test("a table is a table: an edited cell rewrites it as Malachite's aligned pipe table, pipes and links kept", () => {
  const text = "| step | level |\n| :--- | ----: |\n| 1 | 0.42 |\n| [[Pump notes\\|pump]] | a \\| b |\n";
  const doc = parse(text);
  assert.equal(doc.firstChild!.type.name, "table");
  assert.equal(serialize(doc), text, "untouched: as written, unaligned");
  // type into the cell "0.42"
  let at = 0;
  doc.descendants((n, pos) => {
    if (n.isText && n.text === "0.42") at = pos + 4;
  });
  const out = serialize(
    EditorState.create({ schema, doc }).apply(EditorState.create({ schema, doc }).tr.insertText("5", at)).doc,
  );
  assert.equal(
    out,
    "| step                 |  level |\n| :------------------- | -----: |\n| 1                    |  0.425 |\n| [[Pump notes\\|pump]] | a \\| b |\n",
  );
});

test("a line that is only an embed is an embed block, written back as it was or, changed, from its parts", () => {
  const text =
    "![Diagram](diagrams/tank-1.diagram.svg)\n\n![[Pump notes#Curve|the curve]]\n\nSee ![[mix.psf]] inline.\n";
  const doc = parse(text);
  assert.deepEqual(
    doc.content.content.map((n) => n.type.name),
    ["embed", "embed", "paragraph"],
    "an embed inside a sentence stays in its line",
  );
  assert.deepEqual(
    { ...doc.child(1).attrs },
    {
      wiki: true,
      target: "Pump notes",
      part: "Curve",
      alt: "the curve",
      title: null,
      draft: false,
      accept: null,
      gap: "\n\n",
      eol: "\n",
    },
  );
  assert.equal(serialize(doc), text);
  const tr = EditorState.create({ schema, doc }).tr.setNodeMarkup(0, undefined, {
    ...doc.child(0).attrs,
    alt: "The steps",
  });
  assert.equal(serialize(tr.doc), text.replace("![Diagram]", "![The steps]"));
  // a draft (a diagram not drawn yet) writes nothing
  const draft = EditorState.create({ schema, doc }).tr.insert(
    doc.content.size,
    schema.nodes.embed.create({ wiki: false, target: "diagrams/tank-2.diagram.svg", alt: "Diagram", draft: true }),
  );
  assert.equal(serialize(draft.doc), text);
});

test("a linked picture stays a paragraph, its link kept; a typed caption or title reads back as typed", () => {
  const linked = "[![x](a.png)](https://b.org)\n";
  const doc = parse(linked);
  assert.equal(doc.firstChild!.type.name, "paragraph", "a link around the picture: not an embed");
  const tr = EditorState.create({ schema, doc }).tr.insertText("!", doc.firstChild!.nodeSize - 1);
  assert.equal(serialize(tr.doc), "[![x](a.png)](https://b.org)!\n", "edited: the link kept");
  // a caption with brackets, a title with quotes: escaped, and read back the same
  const pic = parse("![p](a.png)\n");
  const set = EditorState.create({ schema, doc: pic }).tr.setNodeMarkup(0, undefined, {
    ...pic.firstChild!.attrs,
    alt: "the [new] tank \\ 1",
    title: 'say "hi"',
  });
  const out = serialize(set.doc);
  assert.equal(out, '![the \\[new\\] tank \\\\ 1](a.png "say \\"hi\\"")\n');
  const back = parse(out).firstChild!;
  assert.equal(back.type.name, "embed");
  assert.equal(back.attrs.alt, "the [new] tank \\ 1");
  assert.equal(back.attrs.title, 'say "hi"');
});

test("a wiki embed's alt with a ] is written so it still reads as that embed", () => {
  const doc = parse("![[tank.png|old]]\n");
  const tr = EditorState.create({ schema, doc }).tr.setNodeMarkup(0, undefined, {
    ...doc.firstChild!.attrs,
    alt: "the [new] tank",
  });
  const out = serialize(tr.doc),
    back = parse(out).firstChild!;
  assert.equal(out, "![[tank.png|the [new tank]]\n");
  assert.deepEqual([back.type.name, back.attrs.target, back.attrs.alt], ["embed", "tank.png", "the [new tank"]);
});

test("an undone edit gives every kind of block back byte for byte, through the history as the editor keeps it", () => {
  // each block written its own way, not as the serializer would: an undo must bring those bytes back, not new ones
  const text =
    'Setext title\n============\n\n*one*   __two__\n\n+ a\n+ b\n\n3) c\n4) d\n\n>   quoted\n\n~~~ python\nx = 1\n~~~\n\n$$\nx^2\n$$\n\n| a |b|\n|:-|-:|\n| 1 | 2|\n\n![The loop](d/loop.diagram.svg "t")\n\n<div>kept</div>\n';
  const doc = parse(text);
  assert.equal(serialize(doc), text);
  doc.forEach((block, offset, i) => {
    let st = EditorState.create({ schema, doc, plugins: [history()] });
    // a change inside the block (text where it takes text, else its attributes), then undone
    let at = block.isTextblock ? offset + 1 + block.content.size : -1;
    if (at < 0)
      block.descendants((n, pos) => {
        if (at < 0 && n.isTextblock) at = offset + 1 + pos + 1 + n.content.size;
      });
    const tr =
      at >= 0
        ? st.tr.insertText("Z", at)
        : st.tr.setNodeMarkup(offset, undefined, {
            ...block.attrs,
            ...(block.type === schema.nodes.embed ? { alt: "Z" } : { src: `${block.attrs.src}Z` }),
          });
    st = st.apply(tr);
    assert.notEqual(serialize(st.doc), text, `block ${i} (${block.type.name}) changed`);
    undo(st, (t) => {
      st = st.apply(t);
    });
    assert.equal(serialize(st.doc), text, `block ${i} (${block.type.name}) undone: its bytes`);
  });
});

test("a table cell's text is written as typed: no line-start escapes, a cell starts no block", () => {
  const doc = parse("| a | b |\n| - | - |\n| x | y |\n");
  let at = 0;
  doc.descendants((n, pos) => {
    if (n.isText && n.text === "x") at = pos;
  });
  const out = serialize(EditorState.create({ schema, doc }).tr.insertText("# 1. - > x", at, at + 1).doc);
  assert.equal(out, "| a          | b   |\n| ---------- | --- |\n| # 1. - > x | y   |\n");
  assert.equal(serialize(parse(out)), out);
});

test("typed LaTeX is written as inline math that reads back as the same math", () => {
  for (const tex of ["x^2", " a + b ", "\\frac{a}{b}", "a $ b", "$$", "p\nq", "`x`", "x\\", "\\$5", "  "]) {
    const src = mathSrc(tex);
    if (!src) {
      assert.equal(tex.replace(/[\s`$\\]/g, ""), "", `only ${JSON.stringify(tex)} is nothing`);
      continue;
    }
    const p = parse(`Energy ${src} here.\n`).firstChild!;
    const lits = [...Array(p.childCount).keys()].map((i) => p.child(i)).filter((n) => n.type.name === "lit");
    assert.deepEqual(
      lits.map((n) => [n.attrs.kind, n.attrs.src]),
      [["math", src]],
      JSON.stringify(tex),
    );
  }
});

test("the clipboard: copied blocks as written, a part of a line as Markdown, pasted Markdown read back into blocks", () => {
  const text =
    "Setext\n======\n\nThe level follows $\\dot h$, see [[Pump notes|the pump]] *now*.\n\n| a |b|\n|-|-|\n| 1 | 2|\n\n$$\nx^2\n$$\n";
  const doc = parse(text),
    blocks = doc.content.content;
  assert.equal(blocksText(blocks) + "\n", text, "whole blocks: byte for byte, their blank lines kept");
  assert.equal(blocksText(blocks.slice(2, 4)), "| a |b|\n|-|-|\n| 1 | 2|\n\n$$\nx^2\n$$");
  // a part of the line: from "follows" to the end of "now"
  const p = doc.child(1),
    start = doc.child(0).nodeSize + 1 + p.textContent.indexOf("follows");
  let end = 0;
  doc.descendants((n, pos) => {
    if (n.isText && n.text === "now") end = pos + 3;
  });
  assert.equal(sliceText(doc.slice(start, end).content), "follows $\\dot h$, see [[Pump notes|the pump]] *now*");
  // pasted: a line merges into the caret's line, blocks stay blocks
  const inline = textSlice("see [[Valve log]] and $x$");
  assert.deepEqual([inline.openStart, inline.openEnd, inline.content.childCount], [1, 1, 1]);
  assert.deepEqual(
    inline.content.firstChild!.content.content.filter((n) => n.type.name === "lit").map((n) => n.attrs.src),
    ["[[Valve log]]", "$x$"],
  );
  assert.equal(
    textSlice(" and [[b]] ").content.firstChild!.textContent.replace("\ufffc", ""),
    " and  ",
    "the spaces at a merged end kept",
  );
  // a pasted link to something unsafe: its words only (the file never says javascript:)
  for (const md of [
    "[x](javascript:alert(1))",
    "[x]( JaVaScRiPt:alert(1))",
    "[x](<javascript:alert(1)>)",
    "<javascript:alert(1)>",
    "[x](data:text/html,hi)",
  ])
    assert.equal(
      sliceText(textSlice(`see ${md} now`).content),
      md.startsWith("<") ? "see alert(1) now" : "see x now",
      md,
    );
  assert.equal(
    sliceText(textSlice("see [x](https://a.org) and [y](notes/b.md)").content),
    "see [x](https://a.org) and [y](notes/b.md)",
    "safe links kept",
  );
  const mixed = textSlice("# Head\n\n- one\n- two\n\nlast words");
  assert.deepEqual([mixed.openStart, mixed.openEnd], [0, 1]);
  assert.deepEqual(
    mixed.content.content.map((n) => n.type.name),
    ["heading", "bullet_list", "paragraph"],
  );
  // anyone's text: written afresh (no HTML, no unsafe link in the file); a raw HTML block is its text, escaped
  const evil =
    "<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\nsee ![p](javascript:alert(3)) [e](&#106;avascript:alert(4)) [f](java&#x73;cript:alert(5)) and <b>x</b>";
  const clean = sliceText(textSlice(evil).content);
  assert.ok(!/(?<!\\)<[a-z/]|javascript|&#106;|&#x73;|alert\(3|alert\(4|alert\(5/i.test(clean), clean); // no unescaped tag
  assert.equal(clean, "\\<script>alert(1)\\</script>\n\n\\<img src=x onerror=alert(2)>\n\nsee p e f and \\<b>x\\</b>");
  assert.match(clean, /\\<script>alert\(1\)\\<\/script>/, "the script's text, escaped");
  for (const n of parse(clean).content.content)
    assert.notEqual(n.type.name, "raw", `read back: no HTML block (${clean})`);
  // this page's own copy (own): pasted into a note, written back as it was pasted
  const into = parse("A.\n\nB.\n"),
    tr = EditorState.create({ schema, doc: into }).tr.replace(
      into.child(0).nodeSize,
      into.child(0).nodeSize,
      textSlice("| a |b|\n|-|-|\n| 1 | 2|", true),
    );
  assert.equal(serialize(tr.doc), "A.\n\n| a |b|\n|-|-|\n| 1 | 2|\n\nB.\n");
});

test("typed text: a tag is text, a line break at a paragraph's edge writes nothing, a repeated list number counts on", () => {
  const S = schema.nodes;
  // a tag typed mid-line (and in a cell) is written \< and reads back as the same text, not HTML
  const p = parse("Plain.\n"),
    typed = EditorState.create({ schema, doc: p }).tr.insertText(
      " See <b>bold</b> and <!-- x -->",
      p.firstChild!.nodeSize - 1,
    );
  const out = serialize(typed.doc);
  assert.equal(out, "Plain. See \\<b>bold\\</b> and \\<!-- x -->\n");
  assert.equal(parse(out).firstChild!.type.name, "paragraph");
  const shown: string[] = [];
  parse(out).firstChild!.forEach((n) =>
    shown.push(n.isText ? n.text! : litWords(n.attrs.src as string, n.attrs.kind as string)),
  );
  assert.equal(shown.join(""), "Plain. See <b>bold</b> and <!-- x -->", "it shows what was typed");
  // Enter right at a soft line break: the new paragraph starts with the break, which writes nothing
  const soft = parse("one\\\ntwo\n"),
    br = soft.firstChild!.child(1);
  assert.equal(br.attrs.kind, "break");
  const at = 1 + soft.firstChild!.child(0).nodeSize; // before the break
  const split = EditorState.create({ schema, doc: soft }).tr.split(at);
  assert.equal(serialize(split.doc), "one\n\ntwo\n");
  // an ordered item copied with its number into a counting list counts on; a repeating list keeps repeating
  const ol = parse("1. a\n2. b\n3. c\n"),
    list = ol.firstChild!,
    items = [list.child(0), list.child(1), list.child(1), list.child(2)];
  assert.equal(serialize(S.doc.create(null, list.copy(Fragment.from(items)))), "1. a\n2. b\n3. b\n4. c\n");
  const rep = parse("1. a\n1. b\n").firstChild!;
  assert.equal(
    serialize(S.doc.create(null, rep.copy(Fragment.from([rep.child(0), rep.child(1), rep.child(1)])))),
    "1. a\n1. b\n1. b\n",
  );
});

test("only a < that starts a tag is escaped; a link's target with whitespace in it stays one link in one paragraph", () => {
  const typed = (words: string) => {
    const p = parse("Plain.\n");
    return serialize(EditorState.create({ schema, doc: p }).tr.insertText(` ${words}`, p.firstChild!.nodeSize - 1).doc);
  };
  assert.equal(typed("a<b and x < y and 1<2"), "Plain. a<b and x < y and 1<2\n", "not a tag: as typed");
  assert.equal(
    typed('<b>bold</b>, <br/>, <a href="x">, <!-- c -->, <?php'),
    'Plain. \\<b>bold\\</b>, \\<br/>, \\<a href="x">, \\<!-- c -->, \\<?php\n',
  );
  for (const t of ["a<b and x < y", "<b>bold</b> <!-- c -->"])
    assert.equal(parse(typed(t)).firstChild!.type.name, "paragraph", t);
  // a link made with whitespace in its target (pasted HTML): written so it reads back as that one link
  const link = schema.marks.link.create({ href: "https://a.org/x y\n\nz", title: null });
  const doc = schema.nodes.doc.create(
    null,
    schema.nodes.paragraph.create(null, [schema.text("see "), schema.text("it", [link]), schema.text(" now")]),
  );
  const out = serialize(doc),
    back = parse(out);
  assert.equal(back.childCount, 1, out);
  const marks: string[] = [];
  back.descendants((n) => {
    if (n.isText) for (const m of n.marks) if (m.type === schema.marks.link) marks.push(m.attrs.href as string);
  });
  assert.deepEqual(marks, ["https://a.org/x%20y%0A%0Az"], out);
});

test("property: every block written by the serializer reads back as the same document", () => {
  const strip = (j: unknown): unknown =>
    Array.isArray(j)
      ? j.map(strip)
      : j && typeof j === "object"
        ? Object.fromEntries(
            Object.entries(j as Record<string, unknown>)
              .filter(([k]) => k !== "gap" && k !== "eol")
              .map(([k, v]) => [
                k,
                k === "attrs"
                  ? Object.fromEntries(
                      Object.entries(v as Record<string, unknown>).filter(([a]) => a !== "gap" && a !== "number"),
                    )
                  : strip(v),
              ]),
          )
        : j;
  const files = [...mdFiles(new URL("roundtrip", import.meta.url).pathname), ...(examples ? mdFiles(examples) : [])];
  for (const f of files) {
    const doc = parse(fs.readFileSync(f, "utf8"));
    // a copy of every block: none is untouched, so each goes through the serializer
    const all = doc.type.create(
      doc.attrs,
      doc.content.content.map((n) => n.type.create(n.attrs, n.content, n.marks)),
    );
    const again = parse(serialize(all));
    assert.deepEqual(strip(again.toJSON()), strip(doc.toJSON()), f);
  }
});

test("a lone \\r ends a line, as markdown-it counts it: no throw, the same bytes", () => {
  for (const text of ["a\rb", "# T\r\rpara\r", "x\r\n\ry\n\rz"])
    assert.equal(serialize(parse(text)), text, JSON.stringify(text));
});

test("an edited block in a CRLF file is written with CRLF", () => {
  assert.equal(typeInto("# T\r\n\r\n- a\r\n- b\r\n\r\nlast\r\n", 1), "# T\r\n\r\n- a\r\n- b More.\r\n\r\nlast\r\n");
  assert.equal(typeInto("# T\r\n\r\nlast\r\n", 1), "# T\r\n\r\nlast More.\r\n");
});

test("a file with no front matter, no final newline, CRLF lines, or nothing at all round-trips", () => {
  for (const text of ["", "\n\n", "no newline at the end", "a\r\nb\r\n\r\n- c\r\n", "﻿---\r\nk: v\r\n---\r\nbody\r\n"])
    assert.equal(serialize(parse(text)), text, JSON.stringify(text));
});

test("a toctree block: kept as written untouched; a line added or two swapped writes only it, its lines as typed", () => {
  const text =
    "# Stations\n\nA station is one rig.\n\n~~~ toctree\n[[what-a-station-is]]\n[[placing-blocks|Placing blocks]]\n\n[[wiring]]\n~~~\n\nAfter it.\n";
  assert.equal(serialize(parse(text)), text, "untouched: byte for byte, its fence and blank line kept");
  const toc = (doc: Node) => {
    let at = -1;
    doc.forEach((n, off) => {
      if (n.type === S.code_block && n.attrs.params.trim() === "toctree") at = off;
    });
    return { at, node: doc.nodeAt(at)! };
  };
  // Add here: the note's line appended to the block's text (its info string as written, the fence made ```)
  assert.equal(
    edited(text, (doc, tr) => {
      const { at, node } = toc(doc);
      tr.insertText("\n[[running]]", at + 1 + node.content.size);
    }),
    "# Stations\n\nA station is one rig.\n\n``` toctree\n[[what-a-station-is]]\n[[placing-blocks|Placing blocks]]\n\n[[wiring]]\n[[running]]\n```\n\nAfter it.\n",
  );
  // Alt ↓ on the first line: the first two lines swapped
  assert.equal(
    edited(text, (doc, tr) => {
      const { at, node } = toc(doc),
        lines = node.textContent.split("\n"),
        two = lines[0].length + 1 + lines[1].length;
      tr.replaceWith(at + 1, at + 1 + two, schema.text(`${lines[1]}\n${lines[0]}`));
    }),
    "# Stations\n\nA station is one rig.\n\n``` toctree\n[[placing-blocks|Placing blocks]]\n[[what-a-station-is]]\n\n[[wiring]]\n```\n\nAfter it.\n",
  );
});
