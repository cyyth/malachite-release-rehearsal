// A note: Markdown with a front matter in a YAML subset (what GitHub and Obsidian
// show): `---`, `key: value`, `[a, b]` lists, "quoted" strings. Cells are fenced blocks in a runtime's
// language; a cell is known by the hash of its language and code, so changing the code
// leaves no stale output behind.
import { createHash } from "node:crypto";
import { cellHashInput, fenceAt } from "../shared/cells.ts";
import { join, split, type Props } from "../shared/frontmatter.ts";
import { LANGS, type Lang } from "../shared/langs.ts";
import { wikiLink } from "../shared/wikilink.ts";
import { toctreeLines } from "../shared/reader/contents.ts";
import { REFERENCE_KINDS, referenceOf } from "../shared/reader/reference.ts";
import type { Cell } from "../shared/types.ts";

export { join, split, type Cell, type Lang, type Props };

/** `embeds`: the `.jl` and `.py` files the note embeds, as written, with their line (its run cards). */
export type Note = {
  props: Props;
  body: string;
  title: string;
  tags: string[];
  links: string[];
  /** Every parsed wikilink occurrence, before `links` is deduplicated. */
  linkOccurrences: string[];
  /** Markdown link and image paths (`[t](p)`, `![](p)`, `[label]: p`), decoded, as written from the note's folder. */
  mdLinks: string[];
  /** Every parsed Markdown link and image occurrence, before `mdLinks` is deduplicated. */
  mdLinkOccurrences: string[];
  cells: Cell[];
  embeds: { target: string; line: number }[];
};

/** A cell's hash (`webCellHash` in the page). */
export const cellHash = (lang: Lang, code: string, file?: string) =>
  createHash("sha256")
    .update(cellHashInput(lang, code, file))
    .digest("hex")
    .slice(0, 16);
const FILE_LANG: Record<string, Lang> = { jl: "julia", py: "python" };
/** The language of a file a run card runs, else undefined. */
export const fileLang = (p: string): Lang | undefined => FILE_LANG[/\.(\w+)$/.exec(p)?.[1].toLowerCase() ?? ""];
export const bodyHash = (body: string) => createHash("sha256").update(body).digest("hex");

/** Everything the index needs from a note. `name` is its file name without .md, the last resort for a title. */
export function parse(text: string, name = ""): Note {
  const { props, body } = split(text);
  const cells: Cell[] = [],
    links: string[] = [],
    md: string[] = [],
    tags = new Set<string>(),
    embeds: Note["embeds"] = [];
  const ptags = props.tags;
  for (const t of Array.isArray(ptags) ? ptags : ptags ? [ptags] : []) tags.add(t.replace(/^#/, ""));
  let title = typeof props.title === "string" ? props.title : "";
  const lines = body.split("\n"),
    shown = unread(lines);
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceAt(lines, i);
    if (fence) {
      shown.fence();
      const lang = LANGS[fence.info.toLowerCase()];
      // a toctree block's lines are links (the reader's contents): backlinks, the graph and Create all missing see them
      if (fence.info.toLowerCase() === "toctree")
        for (const l of toctreeLines(lines.slice(i, fence.close + 1).join("\n"))) if (l.target) links.push(l.target);
      // a reference block's file is a link too (`export/keys.json` by default), from the hub's root
      const ref = referenceOf(lines[i].replace(/^(`{3,}|~{3,})/, ""));
      if (ref && (REFERENCE_KINDS as readonly string[]).includes(ref.kind)) links.push(ref.file);
      if (lang) {
        const code = lines.slice(i + 1, fence.close).join("\n");
        cells.push({ lang, code, hash: cellHash(lang, code), line: i });
      }
      i = fence.close;
      continue;
    }
    // inline code, an indented code block and an HTML comment are no links, tags or title (QA M3)
    const hidden = shown.line(i);
    if (hidden === true) continue;
    const line = blank(lines[i], hidden).replace(/`[^`]*`/g, "");
    if (!title) {
      const h = /^#\s+(.+)$/.exec(line);
      if (h) title = h[1].trim();
    }
    for (const l of line.matchAll(wikiLink("g"))) {
      links.push(l[2].trim());
      if (l[1] && fileLang(l[2].trim())) embeds.push({ target: l[2].trim(), line: i });
    }
    if (line.includes("]")) for (const d of mdDests(line)) md.push(d.path);
    for (const t of line.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)) tags.add(t[1]);
  }
  return {
    props,
    body,
    title: title || name,
    tags: [...tags],
    links: [...new Set(links)],
    linkOccurrences: links,
    mdLinks: [...new Set(md)],
    mdLinkOccurrences: md,
    cells,
    embeds,
  };
}

/** The note's cells and run cards in the note's order: each embed `read` finds (its hub path and text) is a
 *  cell of the file's language whose code is the file's; one it doesn't find (not written yet) is none, and a
 *  file embedded twice is one card. */
export function withFiles(
  n: Note,
  read: (target: string) => { path: string; text: string; mtime?: number; big?: number } | null,
): Cell[] {
  const seen = new Set<string>(); // a file embedded twice runs once
  const cards = n.embeds.flatMap(({ target, line }): Cell[] => {
    const f = read(target),
      lang = f && fileLang(f.path);
    return f && lang && !seen.has(f.path) && seen.add(f.path)
      ? [
          {
            lang,
            code: f.text,
            hash: cellHash(lang, f.text, f.path),
            line,
            file: f.path,
            ...(f.mtime !== undefined && { mtime: f.mtime }),
            ...(f.big !== undefined && { big: f.big }),
          },
        ]
      : [];
  });
  return [...n.cells, ...cards].sort((a, b) => a.line - b.line);
}

/** A note's diagrams: the `diagrams/….diagram.svg` its image lines show, as written from the note's
 *  folder and decoded (`%20`, `<…>`); a destination that doesn't decode is left out, never thrown. */
export function diagramLinks(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(
    /!\[[^\]\n]*\]\(\s*(?:<(diagrams\/[^>/\n]+\.diagram\.svg)>|(diagrams\/[^)\s/]+\.diagram\.svg))/g,
  )) {
    // the name decoded whole (%23 #, %3F ? too), never into another folder
    try {
      const l = m[1] ?? m[2],
        name = decodeURIComponent(l.slice("diagrams/".length));
      if (!/[/\\]/.test(name)) out.add(`diagrams/${name}`);
    } catch {
      /* a stray % */
    }
  }
  return [...out];
}

/** The spans of a line a reader never shows as a link, tag or heading, line after line of a note's body `lines` (fences
 *  are the caller's: call `fence()` for each fenced block it skips). `line(i)` says `true` for a line of an indented
 *  code block (four spaces or a tab, not in a paragraph or a list; in a quote, after its `>`), else the `[from, to)`
 *  spans of HTML comments in it, as CommonMark reads them (QA R5): a line that opens with `<!--` starts an HTML block,
 *  which runs, whole lines, to the line with `-->`; in running text, `<!--` is a comment only when its `-->` comes in
 *  the same paragraph, and is text otherwise. One in inline code is none. Inline code is the caller's. */
export function unread(lines: readonly string[]): {
  line: (i: number) => true | [number, number][];
  fence: () => void;
} {
  let para = false, // a paragraph is open: an indented line goes on with it
    list = false, // in a list: an indented line is the item's
    quote = 0, // how many quotes the line before was in
    block = false, // in an HTML block opened by `<!--` on a line before
    inline = false; // in a comment in running text that opened on a line before (its `-->` is further on)
  /** Whether `-->` comes on a line after `i` before its paragraph ends (a blank line). */
  const closes = (i: number) => {
    for (let j = i + 1; j < lines.length && lines[j].trim() && !/^[\s>]*$/.test(lines[j]); j++)
      if (lines[j].includes("-->")) return true;
    return false;
  };
  return {
    fence: () => {
      para = false;
    },
    line: (i) => {
      const s = lines[i];
      const spans: [number, number][] = [];
      let at = 0;
      if (block) {
        // an HTML block's lines are all raw, the one with its `-->` too
        if (s.includes("-->")) block = false;
        return [[0, s.length]];
      }
      if (inline) {
        const e = s.indexOf("-->");
        if (e < 0) return [[0, s.length]];
        spans.push([0, e + 3]);
        at = e + 3;
        inline = false;
      } else {
        // the line inside its quotes: `> ` once for each
        const q = /^(?: {0,3}>[ ]?)*/.exec(s)![0],
          depth = (q.match(/>/g) ?? []).length,
          body = s.slice(q.length);
        if (depth > quote) para = list = false; // a quote starts afresh (fewer `>` with a paragraph open goes on with it)
        quote = depth;
        if (!body.trim()) {
          para = false;
          return spans;
        }
        const indent = /^[ \t]*/.exec(body)![0].replace(/\t/g, "    ").length;
        if (indent >= 4 && !para && !list) return true;
        const item = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(body);
        if (item) list = true;
        else if (!indent && !para) list = false;
        // `<!--` opening the line (after its quotes and list marker): an HTML block, to the line with `-->`
        const rest = body.slice(item ? item[0].length : 0);
        if ((indent < 4 || list) && /^[ \t]*<!--/.test(rest)) {
          para = false;
          if (!s.slice(s.indexOf("<!--") + 2).includes("-->")) block = true;
          return [[0, s.length]];
        }
        // a heading or a thematic break is a line of its own: an indented line after it is code
        para = !/^ {0,3}(?:#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/.test(body);
      }
      // the comments in running text, outside inline code: each to its `-->`, if the paragraph has one
      const code: [number, number][] = [];
      for (const m of s.matchAll(/`[^`]*`/g)) if (m.index >= at) code.push([m.index, m.index + m[0].length]);
      for (let o = s.indexOf("<!--", at); o >= 0; o = s.indexOf("<!--", at)) {
        const c = code.find(([x, y]) => o >= x && o < y);
        if (c) {
          at = c[1];
          continue;
        }
        const e = s.indexOf("-->", o + 2); // `<!-->` and `<!--->` are comments too
        if (e >= 0) {
          spans.push([o, e + 3]);
          at = e + 3;
          continue;
        }
        if (closes(i)) {
          spans.push([o, s.length]);
          inline = true;
        }
        break; // no `-->` on in this paragraph: `<!--` is text, and so is any after it
      }
      return spans;
    },
  };
}

/** `s` with each span blanked out (spaces): the rest keeps its offsets. */
export const blank = (s: string, spans: [number, number][]) => {
  let out = s;
  for (const [a, b] of spans) out = out.slice(0, a) + " ".repeat(b - a) + out.slice(b);
  return out;
};

/** A Markdown link's or image's destination in a line (`[text](dest "title")`, `![](<dest>)`, `[label]: dest`):
 *  `at`/`end` the destination as written (inside `<…>` for `angle`), `path` the file it names, decoded as the
 *  renderer decodes it (backslash escapes, then `%20`), and `rest` its `#part` or `?query` as written. A URL, an
 *  absolute path, a bare `#heading` and an empty destination are no file and are left out. */
export type MdDest = {
  at: number;
  end: number;
  path: string;
  rest: string;
  angle: boolean;
  /** Where the file part ends (before `rest`), in the line. */
  file: number;
  /** A broken form an earlier rename wrote (`[t](<a b.md>#part)`, QA M1): its `#part` is after the `>`, which ends
   *  the destination, so it was no link. `broken` is the end of that `#part`; `rest` holds it. */
  broken?: number;
};

const PUNCT = /\\([!-/:-@[-`{-~])/g;
/** A destination's backslash escapes taken out, as CommonMark (and marked) reads them. */
export const unescapeDest = (s: string) => s.replace(PUNCT, "$1");
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s; // a stray %: as written, as the renderer reads it
  }
};

/** Where a destination starting at `i` ends: `[at, end, after, angle]`, `after` past it; null when there is none. */
function destAt(s: string, i: number): [number, number, number, boolean] | null {
  if (s[i] === "<") {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") j++;
      else if (s[j] === "<") return null;
      else if (s[j] === ">") return [i + 1, j, j + 1, true];
    }
    return null;
  }
  let depth = 0,
    j = i;
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === "\\" && j + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[j + 1])) j++;
    else if (c <= " ") break;
    else if (c === "(") depth++;
    else if (c === ")") {
      if (!depth) break;
      depth--;
    }
  }
  return depth ? null : [i, j, j, false];
}

/** Past a title (`"t"`, `'t'`, `(t)`) starting at `i`, or null. */
function titleEnd(s: string, i: number): number | null {
  const close = s[i] === '"' ? '"' : s[i] === "'" ? "'" : s[i] === "(" ? ")" : "";
  if (!close) return null;
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === close) return j + 1;
    else if (close === ")" && s[j] === "(") return null;
  }
  return null;
}

const spaces = (s: string, i: number) => {
  while (s[i] === " " || s[i] === "\t") i++;
  return i;
};

/** One destination as a file: null when it names none (a URL, an absolute path, only a `#heading`). */
function asFile(s: string, at: number, end: number, angle: boolean): MdDest | null {
  const raw = s.slice(at, end),
    cut = raw.search(/[#?]/), // as the renderer reads it: the file ends at the first # or ?
    file = cut < 0 ? raw : raw.slice(0, raw[cut - 1] === "\\" ? cut - 1 : cut),
    text = unescapeDest(raw);
  if (!file || /^[a-z][\w+.-]*:/i.test(text) || /^[/\\]/.test(text)) return null;
  const p = decode(unescapeDest(file));
  return p ? { at, end, path: p, rest: raw.slice(file.length), angle, file: at + file.length } : null;
}

/** Every Markdown link and image destination in one line that names a file in the hub (see `MdDest`); inline code
 *  is the caller's to leave out. A reference definition (`[label]: dest`) is a whole line; a footnote is none. */
export function mdDests(s: string): MdDest[] {
  const def = /^ {0,3}\[(?!\^)(?:[^\]\\]|\\.)+\]:[ \t]*/.exec(s);
  if (def) {
    const d = destAt(s, def[0].length);
    if (!d || d[1] === d[0]) return [];
    let k = spaces(s, d[2]);
    if (k < s.length && k > d[2]) k = spaces(s, titleEnd(s, k) ?? -1);
    if (k !== s.length) return [];
    const f = asFile(s, d[0], d[1], d[3]);
    return f ? [f] : [];
  }
  const out: MdDest[] = [];
  for (let i = s.indexOf("]("); i >= 0; i = s.indexOf("](", i + 1)) {
    let bs = 0;
    while (s[i - 1 - bs] === "\\") bs++;
    if (bs % 2) continue; // an escaped \]
    // its [ before it, brackets balanced (an image in a link's text: [![a](p.png)](q.md))
    let depth = 0,
      open = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (s[j - 1] === "\\") continue;
      if (s[j] === "]") depth++;
      else if (s[j] === "[") {
        if (!depth) {
          open = j;
          break;
        }
        depth--;
      }
    }
    if (open < 0) continue;
    const d = destAt(s, spaces(s, i + 2));
    if (!d) continue;
    // `<a b.md>#part`: a `#part` or `?query` written after the `>` (QA M1), up to the `)` or a title
    let tail = d[2];
    if (d[3] && (s[tail] === "#" || s[tail] === "?"))
      while (tail < s.length && !/[\s)]/.test(s[tail])) tail += s[tail] === "\\" ? 2 : 1;
    if (tail > s.length) continue;
    let k = spaces(s, tail);
    if (s[k] !== ")") {
      if (k === tail) continue; // a title needs a space before it
      const t = titleEnd(s, k);
      if (t === null) continue;
      k = spaces(s, t);
      if (s[k] !== ")") continue;
    }
    if (d[1] > d[0]) {
      const f = asFile(s, d[0], d[1], d[3]);
      if (f && tail > d[2]) {
        f.rest += s.slice(d[2], tail);
        f.broken = tail;
      }
      if (f) out.push(f);
    }
    i = k;
  }
  return out;
}

/** `p` written as a destination that reads back as `p`, in the form `was` was written in where that can hold it: `<…>`
 *  stays `<…>`, `%20` stays percent-encoded, a plain path stays plain (or takes `<…>` for a space). */
export function destText(p: string, was: { raw: string; angle: boolean }): string {
  const marks = (x: string) => x.replace(/#/g, "%23").replace(/\?/g, "%3F");
  const angle = `<${marks(p.replace(/[\\<>]/g, "\\$&"))}>`,
    bare = marks(p.replace(/[\\()<>]/g, "\\$&")),
    pct = p
      .split("/")
      .map((s) => encodeURIComponent(s).replace(/[()]/g, "\\$&"))
      .join("/");
  const encoded = /%[0-9a-f]{2}/i.test(was.raw) && decode(was.raw) !== was.raw;
  const order = was.angle ? [angle, pct] : encoded ? [pct] : [bare, angle, pct];
  return order.find((c) => readsAs(c) === p) ?? pct;
}
/** What a destination written as `c` names (the inverse of `destText`). */
const readsAs = (c: string) => {
  const d = destAt(c, 0);
  if (!d || d[2] !== c.length) return null;
  return asFile(c, d[0], d[1], d[3])?.path ?? null;
};
