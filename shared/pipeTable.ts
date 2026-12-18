// A GFM pipe table as a grid: read from the note's lines, edited as cells, and written back as a
// plain pipe table, padded so its columns line up, readable anywhere. Alignment is the delimiter row's colons; a
// header row that is all blank is "no header" (GFM needs one: Malachite hides it). A width set by dragging a
// column's edge isn't GFM: it is kept in one comment after the table, `<!-- table widths: auto 18 auto -->`.
// Pure functions: the grid (editor/tableBlock.tsx) and the source's table (sourceTable.tsx) call them and puts the text in the editor, so undo is the editor's.

export type Align = "" | "l" | "c" | "r";
/** `indent`: what each line starts with (a table in a list item), kept on write. */
export type Table = {
  head: string[];
  rows: string[][];
  align: Align[];
  width: number[];
  header: boolean;
  indent?: string;
};

const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const WIDTHS = /^<!-- table widths: ([\w ]+) -->$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** In cells joined by line breaks: a code span, kept whole, else a break and the space around it. */
const JOIN = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|\s*\n\s*/g;

/** A row's cells, as GFM splits it: on the pipes that aren't escaped (an odd run of backslashes before a pipe escapes
 *  it, and the cell keeps the run less one: `\|` is `|`, `\\\|` is `\\|`), the outer ones dropped. A row of more
 *  than `max` cells (words typed after its last pipe) keeps them all, in its last one, one space between: GFM would
 *  drop them, and the table written back would lose them. A pipe inside a code span there stays a pipe. */
export function cells(line: string, max = Infinity): string[] {
  const out: string[] = [];
  let cur = "",
    last = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") {
      let n = 1;
      while (line[i + n] === "\\") n++;
      if (line[i + n] === "|" && n % 2) {
        cur += `${"\\".repeat(n - 1)}|`;
        i += n;
      } else {
        cur += "\\".repeat(n);
        i += n - 1;
      }
    } else if (line[i] === "|") {
      out.push(cur);
      cur = "";
      last = i;
    } else cur += line[i];
  }
  out.push(cur);
  if (line.trimStart().startsWith("|")) out.shift();
  if (last >= 0 && !line.slice(last + 1).trim() && out.length > 1) out.pop();
  if (out.length > max) {
    const over = out.splice(max - 1).join("\n");
    out.push(over.replace(JOIN, (m, code) => (code ? m.replaceAll("\n", "|") : " ")));
  }
  return out.map((s) => s.trim());
}

const indentOf = (l: string) => l.length - l.trimStart().length;
const LIST = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/;
/** Indented `indent` spaces, is the line `i` inside a list item that takes that indent (else 4 or more is code)? */
function inList(lines: readonly string[], i: number, indent: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    if (!lines[k].trim() || indentOf(lines[k]) >= indent) continue; // blank, or the item's own continuation
    const m = LIST.exec(lines[k]);
    return !!m && m[0].length <= indent && indent - m[0].length < 4;
  }
  return false;
}

/** The tables among a note's lines (0-based, `to` inclusive, the widths comment included): GFM's only, so none inside
 *  a code fence or an indented code block (4 spaces or more, unless a list item takes them). */
export function findTables(lines: readonly string[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]);
    if (f) {
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(f[1])) i++;
      continue;
    }
    if (!lines[i].includes("|") || i + 1 >= lines.length || !DELIM.test(lines[i + 1]) || !lines[i + 1].includes("-"))
      continue;
    const indent = indentOf(lines[i]);
    if (/\t/.test(lines[i].slice(0, indent)) || (indent >= 4 && !inList(lines, i, indent))) continue; // shortcut: a tab-indented table is left as text
    const n = cells(lines[i]).length;
    if (n < 1 || cells(lines[i + 1]).length !== n || indentOf(lines[i + 1]) < indent) continue;
    let j = i + 2;
    while (
      j < lines.length &&
      lines[j].trim() &&
      lines[j].includes("|") &&
      !FENCE.test(lines[j]) &&
      indentOf(lines[j]) >= indent
    )
      j++;
    if (j < lines.length && WIDTHS.test(lines[j].trim())) j++;
    out.push({ from: i, to: j - 1 });
    i = j - 1;
  }
  return out;
}

/** A table's lines (as findTables found them) as its grid; short rows are padded, as GFM reads them; a long
 *  one's extra cells go into its last (cells()). */
export function parseTable(lines: readonly string[]): Table {
  const head = cells(lines[0]),
    n = head.length;
  const align = cells(lines[1]).map(
    (d): Align => (d.startsWith(":") ? (d.endsWith(":") ? "c" : "l") : d.endsWith(":") ? "r" : ""),
  );
  let body = lines.slice(2),
    width = head.map(() => 0);
  const w = body.length ? WIDTHS.exec(body.at(-1)!.trim()) : null;
  if (w) {
    body = body.slice(0, -1);
    width = head.map((_, c) => +(w[1].split(" ")[c] ?? 0) || 0);
  }
  const rows = body.map((l) => {
    const r = cells(l, n);
    while (r.length < n) r.push("");
    return r;
  });
  return { head, rows, align, width, header: head.some(Boolean), indent: lines[0].slice(0, indentOf(lines[0])) };
}

// shortcut: widths count code points, so a wide (CJK) character or an emoji shifts the source's alignment; use an East Asian Width table if notes need it
const len = (s: string) => [...s].length;
/** A cell's text as a row holds it: each pipe escaped, a run of backslashes before it made odd (cells() undoes it). */
const pipe = (s: string) => s.replace(/(\\*)\|/g, (_, b: string) => `${b}${b.length % 2 ? "" : "\\"}|`);

/** The grid as an aligned GFM pipe table (and its widths comment, when a column has one). */
export function formatTable(t: Table): string {
  // a short row (a model from elsewhere) padded to the header's columns: never a cell read past its row's end
  const all = [t.head, ...t.rows].map((r) => t.head.map((_, c) => pipe(r[c] ?? "")));
  const w = t.head.map((_, c) => Math.max(3, ...all.map((r) => len(r[c]))));
  const pad = (s: string, c: number) => {
    const n = w[c] - len(s),
      a = t.align[c];
    return a === "r"
      ? " ".repeat(n) + s
      : a === "c"
        ? " ".repeat(n >> 1) + s + " ".repeat(n - (n >> 1))
        : s + " ".repeat(n);
  };
  const dash = (c: number) => {
    const a = t.align[c];
    return (a === "l" || a === "c" ? ":" : "-") + "-".repeat(w[c] - 2) + (a === "r" || a === "c" ? ":" : "-");
  };
  const line = (r: string[]) => `${t.indent ?? ""}| ${r.join(" | ")} |`;
  const out = [line(all[0].map(pad)), line(w.map((_, c) => dash(c))), ...all.slice(1).map((r) => line(r.map(pad)))];
  if (t.width.some(Boolean))
    out.push(`${t.indent ?? ""}<!-- table widths: ${t.width.map((v) => v || "auto").join(" ")} -->`);
  return out.join("\n");
}

/** A new table, `rows` × `cols` with its header row: Column 1, Column 2, … */
export const newTable = (rows: number, cols: number): Table => ({
  head: Array.from({ length: cols }, (_, c) => `Column ${c + 1}`),
  rows: Array.from({ length: Math.max(rows - 1, 1) }, () => Array(cols).fill("")),
  align: Array(cols).fill(""),
  width: Array(cols).fill(0),
  header: true,
});

// ── the edits: each returns a new grid (the row r is -1 for the header) ──
const copy = (t: Table): Table => ({
  head: [...t.head],
  rows: t.rows.map((r) => [...r]),
  align: [...t.align],
  width: [...t.width],
  header: t.header,
  indent: t.indent,
});
export const getCell = (t: Table, r: number, c: number) => (r < 0 ? t.head[c] : t.rows[r]?.[c]) ?? "";
export function setCell(t: Table, r: number, c: number, v: string): Table {
  const n = copy(t),
    s = v.replace(/[\r\n]+/g, " ");
  if (r < 0) {
    n.head[c] = s;
    n.header = n.header || !!s;
  } else n.rows[r][c] = s;
  return n;
}
export function insertRow(t: Table, at: number): Table {
  const n = copy(t);
  n.rows.splice(
    at,
    0,
    t.head.map(() => ""),
  );
  return n;
}
export function deleteRow(t: Table, r: number): Table {
  const n = copy(t);
  if (n.rows.length > 1 && r >= 0) n.rows.splice(r, 1);
  return n;
}
export function insertCol(t: Table, at: number): Table {
  const n = copy(t);
  n.head.splice(at, 0, t.header ? `Column ${t.head.length + 1}` : "");
  n.rows.forEach((r) => r.splice(at, 0, ""));
  n.align.splice(at, 0, "");
  n.width.splice(at, 0, 0);
  return n;
}
export function deleteCol(t: Table, c: number): Table {
  const n = copy(t);
  if (n.head.length > 1) for (const a of [n.head, ...n.rows, n.align, n.width] as unknown[][]) a.splice(c, 1);
  return n;
}
export function align(t: Table, c: number, a: Align): Table {
  const n = copy(t);
  n.align[c] = a;
  return n;
}
export function setWidth(t: Table, c: number, w: number): Table {
  const n = copy(t);
  n.width[c] = w;
  return n;
}
/** The rows sorted by a column, as a person reads them: 2 before 10, case ignored. */
export function sortBy(t: Table, c: number, dir: 1 | -1): Table {
  const n = copy(t);
  n.rows.sort((a, b) => dir * a[c].localeCompare(b[c], undefined, { numeric: true, sensitivity: "base" }));
  return n;
}
/** The header on: the first row becomes it; off: it goes back into the rows, and a blank header is written. */
export function toggleHeader(t: Table): Table {
  const n = copy(t);
  if (t.header) {
    n.rows.unshift(n.head);
    n.head = t.head.map(() => "");
    n.header = false;
  } else if (n.rows.length > 1) {
    n.head = n.rows.shift()!;
    n.header = true;
  }
  return n;
}

/** Text pasted into a cell that has a tab or a line break: a spreadsheet's tab-separated rows; else null (a plain paste). */
export function tsv(text: string): string[][] | null {
  const s = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!/[\t\n]/.test(s)) return null;
  // Excel and Sheets quote a cell that holds a tab, a line break or a quote: "a<newline>b", "say ""hi"""
  const rows: string[][] = [[]];
  for (let i = 0; i <= s.length; i++) {
    let cell = "";
    if (s[i] === '"') {
      // a quoted cell only when its closing quote ends the cell; else (a lone quote, `"Hi" she said`) the quote is text
      let j = i + 1,
        q = "";
      for (; j < s.length; j++) {
        if (s[j] !== '"') q += s[j];
        else if (s[j + 1] === '"') {
          q += '"';
          j++;
        } else break;
      }
      if (j < s.length && (j + 1 === s.length || s[j + 1] === "\t" || s[j + 1] === "\n")) {
        cell = q;
        i = j + 1;
      }
    }
    for (; i < s.length && s[i] !== "\t" && s[i] !== "\n"; i++) cell += s[i];
    rows.at(-1)!.push(cell.trim());
    if (s[i] === "\n") rows.push([]);
  }
  return rows;
}
/** The grid pasted from the cell (r, c) on, the table grown to hold it; says how many rows and columns it added. */
export function paste(t: Table, r: number, c: number, grid: string[][]): { table: Table; rows: number; cols: number } {
  let n = copy(t),
    cols = 0,
    rows = 0;
  const need = c + Math.max(...grid.map((g) => g.length));
  while (n.head.length < need) {
    n = insertCol(n, n.head.length);
    cols++;
  }
  grid.forEach((g, k) => {
    const rr = r + k;
    while (rr >= n.rows.length) {
      n.rows.push(n.head.map(() => ""));
      rows++;
    }
    g.forEach((s, j) => {
      n = setCell(n, rr, c + j, s);
    });
  });
  return { table: n, rows, cols };
}
/** The grid as tab-separated rows, for a spreadsheet. */
export const toTsv = (t: Table) => (t.header ? [t.head, ...t.rows] : t.rows).map((r) => r.join("\t")).join("\n");

// ── the source's table, as text: which cell a position is in, and where a cell's text is in its line ──
/** The unescaped pipes of a row, as cell boundaries (a row without a leading pipe starts at -1). */
function bounds(line: string): number[] {
  const p: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "|") p.push(i);
  }
  return line.trimStart().startsWith("|") ? p : [-1, ...p];
}
/** The column the position `ch` of a row is in. */
export function cellAt(line: string, ch: number): number {
  const b = bounds(line);
  let c = 0;
  while (c + 1 < b.length && b[c + 1] < ch) c++;
  return Math.min(c, Math.max(0, b.length - 2));
}
/** Where the text of the column `c` is in a row: [from, to], its padding left out (an empty cell: where to type). */
export function cellSpan(line: string, c: number): [number, number] {
  const b = bounds(line),
    a = (b[c] ?? line.length) + 1,
    z = b[c + 1] ?? line.length,
    s = line.slice(a, z);
  const lead = s.length - s.trimStart().length,
    text = s.trim();
  return text ? [a + lead, a + lead + text.length] : [Math.min(a + 1, z), Math.min(a + 1, z)];
}
