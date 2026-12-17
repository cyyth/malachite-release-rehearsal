// The table's grid: a GFM pipe table read and written back as identical GFM, every edit kept an
// aligned pipe table, and a spreadsheet's tab-separated paste.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  align,
  cells,
  deleteCol,
  deleteRow,
  findTables,
  formatTable,
  insertCol,
  insertRow,
  newTable,
  parseTable,
  paste,
  setCell,
  setWidth,
  sortBy,
  toggleHeader,
  toTsv,
  tsv,
} from "../client/pipeTable.ts";

const T = `| Step | Valve | Level (cm) |
| ---- | :---: | ---------: |
| Fill | open  |         42 |
| Hold | shut  |          9 |`;
const lines = (s: string) => s.split("\n");
const round = (s: string) => formatTable(parseTable(lines(s)));
const aligned = (s: string) =>
  new Set(
    lines(s)
      .filter((l) => l.startsWith("|"))
      .map((l) => [...l].length),
  ).size === 1;

test("an aligned table reads and writes back byte for byte", () => {
  assert.equal(round(T), T);
  const wide = `${T}\n<!-- table widths: auto 18 auto -->`;
  assert.equal(round(wide), wide);
  const pipes = "| a    | b   |\n| ---- | --- |\n| x\\|y | `z` |";
  assert.equal(round(pipes), pipes);
  assert.deepEqual(parseTable(lines(pipes)).rows, [["x|y", "`z`"]]);
});

test("an unaligned table is written aligned, and that is then stable", () => {
  const t = formatTable(parseTable(lines("a|b\n-|:-\n1|22\n333")));
  assert.equal(t, "| a   | b   |\n| --- | :-- |\n| 1   | 22  |\n| 333 |     |");
  assert.equal(round(t), t);
});

test("every edit keeps an aligned pipe table", () => {
  let t = parseTable(lines(T));
  t = setCell(t, 0, 0, "Fill to the line");
  t = insertRow(t, 1);
  t = setCell(t, 1, 2, "100");
  t = insertCol(t, 3);
  t = align(t, 0, "r");
  t = sortBy(t, 2, -1);
  t = setWidth(t, 1, 12);
  const s = formatTable(t);
  assert.ok(aligned(s), s);
  assert.match(lines(s)[1], /^\| -+: \| :-+: \| -+: \| -+ \|$/);
  assert.deepEqual(
    parseTable(lines(s)).rows.map((r) => r[2]),
    ["100", "42", "9"],
  );
  assert.equal(lines(s).at(-1), "<!-- table widths: auto 12 auto auto -->");
  assert.equal(round(s), s);
  t = deleteCol(deleteRow(t, 0), 3);
  assert.deepEqual(t.head, ["Step", "Valve", "Level (cm)"]);
  assert.equal(t.rows.length, 2);
});

test("header off writes a blank header row, read back as no header; on takes the first row", () => {
  const off = toggleHeader(parseTable(lines(T)));
  const s = formatTable(off);
  assert.match(lines(s)[0], /^\|\s+\|\s+\|\s+\|$/);
  const back = parseTable(lines(s));
  assert.equal(back.header, false);
  assert.equal(back.rows[0][0], "Step");
  assert.equal(formatTable(toggleHeader(back)), T);
});

test("tab-separated paste fills from the cell and grows the table; one value is a plain paste", () => {
  assert.equal(tsv("just one"), null);
  const grid = tsv("a\tb\tc\r\nd\te\tf\r\n")!;
  assert.deepEqual(grid, [
    ["a", "b", "c"],
    ["d", "e", "f"],
  ]);
  const r = paste(parseTable(lines(T)), 1, 1, grid);
  assert.equal(r.rows, 1);
  assert.equal(r.cols, 1);
  assert.deepEqual(r.table.rows, [
    ["Fill", "open", "42", ""],
    ["Hold", "a", "b", "c"],
    ["", "d", "e", "f"],
  ]);
  assert.ok(aligned(formatTable(r.table)));
  assert.equal(toTsv(parseTable(lines(T))), "Step\tValve\tLevel (cm)\nFill\topen\t42\nHold\tshut\t9");
});

test("tables are found outside code fences, with their widths comment", () => {
  const doc = lines(
    `# Note\n\n${T}\n<!-- table widths: 4 auto auto -->\n\nafter\n\n\`\`\`\n| x | y |\n| - | - |\n\`\`\`\n\n${formatTable(newTable(2, 2))}`,
  );
  assert.deepEqual(findTables(doc), [
    { from: 2, to: 6 },
    { from: 15, to: 17 },
  ]);
  assert.deepEqual(cells("| a | b |"), ["a", "b"]);
  assert.equal(
    formatTable(newTable(3, 2)),
    "| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |\n|          |          |",
  );
});

test("the source's table text: the cell a position is in, and where its text is", async () => {
  const { cellAt, cellSpan } = await import("../client/pipeTable.ts");
  const row = "| Fill | open  |         42 |";
  assert.deepEqual(
    [0, 3, 8, 11, 27].map((ch) => cellAt(row, ch)),
    [0, 0, 1, 1, 2],
  );
  assert.deepEqual(cellSpan(row, 0), [2, 6]);
  assert.deepEqual(cellSpan(row, 2), [25, 27]);
  assert.deepEqual(
    cellSpan("| a \\| b |   |", 1),
    [11, 11],
    "an escaped pipe is in the cell; an empty cell: where to type",
  );
  assert.deepEqual(cellSpan("a|b", 1), [2, 3]);
});

test("an indented table: in a list item it is a table and keeps its indent; 4 spaces outside a list are code", async () => {
  const { marked } = await import("marked");
  const list = "- item\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n- next";
  const [t] = findTables(lines(list));
  assert.deepEqual(t, { from: 2, to: 4 });
  const edited = formatTable(setCell(parseTable(lines(list).slice(2, 5)), 0, 0, "one"));
  assert.equal(edited, "  | a   | b   |\n  | --- | --- |\n  | one | 2   |");
  const out = [...lines(list).slice(0, 2), edited, "- next"].join("\n");
  const html = marked.parse(out, { async: false }) as string;
  assert.match(
    html,
    /<li><p>item<\/p>\s*<table>[\s\S]*one[\s\S]*<\/table>\s*<\/li>\s*<li><p>next<\/p>/,
    "the table stays in its list item",
  );
  assert.equal(round(edited), edited, "and reads back the same");
  assert.deepEqual(
    findTables(lines("para\n\n    | a | b |\n    |---|---|\n    | 1 | 2 |")),
    [],
    "an indented code block",
  );
  assert.deepEqual(
    findTables(lines("1. item\n\n    | a | b |\n    |---|---|")),
    [{ from: 2, to: 3 }],
    "an ordered item's content at 3, the table at 4",
  );
  assert.deepEqual(findTables(lines("- item\n\n        | a | b |\n        |---|---|")), [], "code inside a list item");
});

test("a pipe in a cell, after backslashes or in inline code, reads as GFM reads it and round-trips", async () => {
  const { marked } = await import("marked");
  const gfm = (src: string) =>
    (marked.lexer(src).find((x) => x.type === "table") as { rows: { text: string }[][] } | undefined)?.rows.map((r) =>
      r.map((c) => c.text),
    );
  for (const text of ["a|b", "a\\|b", "a\\\\|b", "`x|y`", "C:\\\\", "end\\"]) {
    const t = setCell(parseTable(lines("| h | i |\n| - | - |\n| x | y |")), 0, 0, text),
      src = formatTable(t);
    assert.equal(gfm(src)![0].length, 2, `${JSON.stringify(text)}: the row keeps its two cells in GFM:\n${src}`);
    const back = parseTable(lines(src)).rows[0][0];
    assert.equal(back, gfm(src)![0][0], `${JSON.stringify(text)}: the cell as GFM reads it`);
    assert.equal(formatTable(setCell(t, 0, 0, back)), src, `${JSON.stringify(text)}: stable`);
  }
  assert.deepEqual(cells("| a\\\\| b |"), ["a\\\\", "b"], "an even run: the pipe splits, as in GFM");
  assert.deepEqual(cells("| a\\\\\\| b |"), ["a\\\\| b"], "an odd run: an escaped pipe, one backslash less");
});

test("a spreadsheet's quoted cells (a tab, a line break or a quote in a cell) paste as one cell each", () => {
  assert.deepEqual(tsv('"a\nb"\tc\r\nd\t"say ""hi"""\n'), [
    ["a\nb", "c"],
    ["d", 'say "hi"'],
  ]);
  assert.deepEqual(tsv('"x\ty"\tz'), [["x\ty", "z"]], "a tab inside quotes");
  assert.deepEqual(
    tsv("a\t\tb\n\tc"),
    [
      ["a", "", "b"],
      ["", "c"],
    ],
    "empty cells kept",
  );
  const p = paste(parseTable(lines(T)), 0, 0, tsv('"Fill\nslowly"\topen')!);
  assert.equal(p.table.rows[0][0], "Fill slowly", "a line break in a cell is a space in the row");
  assert.ok(aligned(formatTable(p.table)));
});

test("a lone quote in a paste is text, not the start of a cell that swallows the rest", () => {
  assert.deepEqual(tsv('5" pipe\tok\nnext\trow'), [
    ['5" pipe', "ok"],
    ["next", "row"],
  ]);
  assert.deepEqual(tsv('"unclosed\tb\nc\td'), [
    ['"unclosed', "b"],
    ["c", "d"],
  ]);
  assert.deepEqual(tsv('"Hi" she said\tx'), [['"Hi" she said', "x"]], "a quote that doesn't end the cell");
  assert.deepEqual(tsv('"a\tb"\tc'), [["a\tb", "c"]], "a real quoted cell still is one");
});

test("a row longer than the head keeps every word in its last cell (#567), and so does the grid's", async () => {
  const { parse, schema, serialize, tableNode, tableOf } = await import("../client/editor/noteDocument.ts");
  const long = (row: string) => `| a | b |\n| - | - |\n${row}`;
  const last = (row: string) => parseTable(lines(long(row))).rows[0][1];
  assert.equal(last("| 1 | 2 | precious words"), "2 precious words");
  assert.equal(last("| 1 | 2 | three |  | four |"), "2 three four");
  assert.equal(last("| 1 |   | words"), "words");
  assert.equal(last("| 1 | 2 |   |"), "2");
  assert.equal(last("| 1 | x\\|y | p\\|q"), "x|y p|q", "escaped pipes stay");
  assert.equal(last("| 1 | 2 | `ls | wc` and ``a|`b``"), "2 `ls | wc` and ``a|`b``", "pipes in code stay");
  assert.equal(formatTable(parseTable(lines(long("1 | 2 | 3")))), "| a   | b   |\n| --- | --- |\n| 1   | 2 3 |");

  // the grid: untouched, the text as it was; written again (a cell edited, a row added), no word gone
  for (const [pre, first] of [
    ["", ""],
    ["> ", "> "],
    ["  ", "- "],
  ]) {
    const src = `${first}| a | b |\n${pre}| - | - |\n${pre}| 1 | 2 | precious words\n`,
      doc = parse(src);
    assert.equal(serialize(doc), src);
    let table = doc.firstChild!;
    while (table.type !== schema.nodes.table) table = table.firstChild!;
    const t = tableOf(table);
    assert.deepEqual(t.rows, [["1", "2 precious words"]], JSON.stringify(src));
    const written = serialize(schema.nodes.doc.create(doc.attrs, tableNode(insertRow(t, 1), table.attrs)));
    assert.match(written, /\| 1 +\| 2 precious words \|/);
  }
});
