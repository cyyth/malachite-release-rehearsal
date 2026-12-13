// A note: Markdown with a front matter in a YAML subset (what GitHub and Obsidian
// show): `---`, `key: value`, `[a, b]` lists, "quoted" strings. Cells are fenced blocks in a runtime's
// language; a cell is known by the hash of its language and code, so changing the code
// leaves no stale output behind.
import { createHash } from "node:crypto";
import { cellHashInput, fenceAt } from "../shared/cells.ts";
import { join, split, type Props } from "../shared/frontmatter.ts";
import { LANGS, type Lang } from "../shared/langs.ts";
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
  /** Markdown link and image paths (`[t](p)`, `![](p)`, `[label]: p`), decoded, as written from the note's folder. */
  mdLinks: string[];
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
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceAt(lines, i);
    if (fence) {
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
    const line = lines[i].replace(/`[^`]*`/g, "");
    if (!title) {
      const h = /^#\s+(.+)$/.exec(line);
      if (h) title = h[1].trim();
    }
    for (const l of line.matchAll(/(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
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
    mdLinks: [...new Set(md)],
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

/** A Markdown link's or image's destination in a line (`[text](dest "title")`, `![](<dest>)`, `[label]: dest`):
 *  `at`/`end` the destination as written (inside `<…>` for `angle`), `path` the file it names, decoded as the
 *  renderer decodes it (backslash escapes, then `%20`), and `rest` its `#part` or `?query` as written. A URL, an
 *  absolute path, a bare `#heading` and an empty destination are no file and are left out. */
export type MdDest = { at: number; end: number; path: string; rest: string; angle: boolean };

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
  return p ? { at, end, path: p, rest: raw.slice(file.length), angle } : null;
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
    let k = spaces(s, d[2]);
    if (s[k] !== ")") {
      if (k === d[2]) continue; // a title needs a space before it
      const t = titleEnd(s, k);
      if (t === null) continue;
      k = spaces(s, t);
      if (s[k] !== ")") continue;
    }
    if (d[1] > d[0]) {
      const f = asFile(s, d[0], d[1], d[3]);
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
