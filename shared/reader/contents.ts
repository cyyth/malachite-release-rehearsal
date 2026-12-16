// The reader's contents, from the hub's toctree blocks: a fenced block whose info string is `toctree`, one `[[link]]`
// a line in reading order, by convention at the end of each folder's index.md. The reader walks them from `start`,
// depth first: a line naming a folder's index note nests that folder (a chapter from the root's toctree, a section
// deeper), ordered by its own toctree. From that walk come the contents, their numbers, previous and next; the notes
// in no toctree are the Other pages. One module for the editor's Contents card, the reader and the site export, with
// the checks they all show. A line is an ordinary Malachite link, found by its path or file name as every link is
// (the PM, 2026-12-09); each row is the note's title, never its file name. A line naming no note keeps its place in the
// walk (`at`), so Files in contents order draws it where it stands; a line naming a folder (`[[reference]]` where
// reference/ is a folder) is flagged as such, its fix `[[reference/index]]`: a link always names a note.
import { fenceAt } from "../cells.ts";
import { wikiLink } from "../wikilink.ts";

/** A toctree line: its line in the body, the link it names (`[[x]]`, `[[x|label]]`, `[[x#part]]`), or none. `group`: on
 *  the first line of a block, the heading above it (a `##` or deeper) when it names a new group of the contents
 *  (paperboat-ui#417, malachite#435). */
export type TocLine = { line: number; text: string; target?: string; group?: string };

/** A heading's words as the contents' group caption says them: its inline marks and links left out. */
const captionOf = (raw: string) =>
  raw
    .replace(wikiLink("g"), (_m, _b, t: string, _p, label?: string) => label ?? t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\{(?:kbd|menu)\}(?=`)/g, "")
    .replace(/(?<!\w)_+(?=\S)(.+?)(?<=\S)_+(?!\w)/g, "$1") // _emphasis_ around words; an underscore inside a name stays
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The lines of every toctree block in a note's body (its front matter left out), blank lines skipped. The heading above
 *  a block (below the note's own title) is the caption of the group it starts, when it differs from the last block's. */
export function toctreeLines(body: string): TocLine[] {
  const lines = body.split("\n"),
    out: TocLine[] = [];
  let heading = "",
    last = "";
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceAt(lines, i);
    if (!fence) {
      const h = /^#{2,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(lines[i]);
      if (h) heading = captionOf(h[1]);
      continue;
    }
    if (/^(`{3,}|~{3,})\s*toctree\s*$/i.test(lines[i])) {
      let first = true;
      for (let j = i + 1; j < fence.close; j++) {
        const text = lines[j].trim();
        if (!text) continue;
        const m = wikiLink("", { bang: "", start: true, end: true }).exec(text);
        const group = first && heading && heading !== last ? { group: heading } : {};
        first = false;
        out.push(m ? { line: j, text, target: m[2].trim(), ...group } : { line: j, text, ...group });
      }
      if (heading) last = heading;
    }
    i = fence.close;
  }
  return out;
}

/** What is wrong, and in which note at which line of its body (`line` absent: the whole note). A line naming nothing
 *  keeps its place: `at`, how many notes of the reading order come before it. `renamed`: the note the hub's history
 *  says that name became (the server's hint, `GET /api/reader/contents`). `index`: the folder's index note, if any. */
export type Problem =
  | { kind: "not-a-link"; note: string; line: number; text: string }
  | { kind: "no-such-note"; note: string; line: number; target: string; at: number; renamed?: string }
  | { kind: "names-a-folder"; note: string; line: number; target: string; at: number; folder: string; index?: string }
  | { kind: "listed-twice"; note: string; line: number; path: string; first: string }
  | { kind: "lists-a-parent"; note: string; line: number; path: string }
  | { kind: "not-listed"; note: string; path: string }
  | { kind: "lists-hidden"; note: string; line: number; path: string }
  | { kind: "no-start"; note: string };

/** A row of the contents: a note, its number in its level (from 1), and the rows it nests. */
export type Entry = { path: string; title: string; number: number[]; children: Entry[]; group?: string };

export type Contents = {
  /** The root note; null when the hub has no note at `start`. */
  start: { path: string; title: string } | null;
  /** The chapters, from the root's toctree, each with its sections. */
  tree: Entry[];
  /** Reading order: the start, then the rows depth first. Previous and next walk it. */
  order: string[];
  /** The notes in no toctree, by path. */
  other: { path: string; title: string }[];
  problems: Problem[];
};

const isIndex = (p: string) => /(^|\/)index\.md$/i.test(p);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "");

/** `a/./b/../c` → `a/c`; null when it climbs out of the hub. */
function normal(p: string): string | null {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

/** The folder a line names, from the hub's root as a link's path is first read, else from the note's folder: one
 *  that holds a note. */
export function folderNamed(notes: readonly { path: string }[], target: string, from: string): string | null {
  const t = target.replace(/\\/g, "/").replace(/\/+$/, "");
  for (const c of [normal(t), normal(dirOf(from) + t)])
    if (c && notes.some((n) => n.path.startsWith(`${c}/`))) return c;
  return null;
}

/** The contents of a hub. `notes`: every note, with its title; `body`: a note's body, read only for the start and the
 *  index notes the walk reaches; `resolve`: a link from a note to its hub path, as the index resolves it. `hidden`: the
 *  notes the reader leaves out (reader.toml's `hidden`): never a row, never listed under Other pages, their toctree
 *  never read; a line naming one is passed over, not a problem. The start note is never hidden. */
export function contents(o: {
  notes: readonly { path: string; title: string }[];
  body: (path: string) => string | null;
  resolve: (link: string, from: string) => string | null;
  start?: string;
  hidden?: (path: string) => boolean;
}): Contents {
  const start = o.start ?? "index.md";
  const hid = (p: string) => p !== start && !!o.hidden?.(p);
  const titles = new Map(o.notes.map((n) => [n.path, n.title]));
  const problems: Problem[] = [],
    placed = new Map<string, string>(), // a note in the contents → the note whose toctree lists it
    order: string[] = [];
  if (!titles.has(start))
    return {
      start: null,
      tree: [],
      order: [],
      other: o.notes
        .filter((n) => !hid(n.path))
        .map((n) => ({ path: n.path, title: n.title }))
        .sort((a, b) => a.path.localeCompare(b.path)),
      problems: [{ kind: "no-start", note: start }],
    };
  order.push(start);
  placed.set(start, "");
  // depth first: a note's rows, each nesting its own when it is a folder's index note
  const walk = (note: string, up: string[], number: number[]): Entry[] => {
    const rows: Entry[] = [];
    let group: string | undefined; // the caption a block's heading gives, on the first row that block puts in
    for (const l of toctreeLines(o.body(note) ?? "")) {
      if (l.group) group = l.group;
      if (l.target === undefined) {
        problems.push({ kind: "not-a-link", note, line: l.line, text: l.text });
        continue;
      }
      const p = o.resolve(l.target, note);
      if (!p || !titles.has(p)) {
        const folder = folderNamed(o.notes, l.target, note),
          at = order.length;
        if (folder === null) problems.push({ kind: "no-such-note", note, line: l.line, target: l.target, at });
        else {
          const index = [...titles.keys()].find((n) => n.toLowerCase() === `${folder}/index.md`.toLowerCase());
          problems.push({
            kind: "names-a-folder",
            note,
            line: l.line,
            target: l.target,
            at,
            folder,
            ...(index ? { index } : {}),
          });
        }
        continue;
      }
      if (hid(p)) {
        problems.push({ kind: "lists-hidden", note, line: l.line, path: p }); // left out, and said (a warning)
        continue;
      }
      if (p === note || up.includes(p)) {
        problems.push({ kind: "lists-a-parent", note, line: l.line, path: p });
        continue;
      }
      const first = placed.get(p);
      if (first !== undefined) {
        problems.push({ kind: "listed-twice", note, line: l.line, path: p, first: first || p });
        continue;
      }
      placed.set(p, note);
      order.push(p);
      const at = [...number, rows.length + 1];
      rows.push({
        path: p,
        title: titles.get(p)!,
        number: at,
        children: isIndex(p) ? walk(p, [...up, note], at) : [],
        ...(group ? { group } : {}),
      });
      group = undefined;
    }
    return rows;
  };
  const tree = walk(start, [], []);
  // a note of a folder whose index note is in the contents, in no toctree: flagged in that index note
  const indexes = new Map([...placed.keys()].filter(isIndex).map((p) => [dirOf(p), p]));
  if (isIndex(start)) indexes.set(dirOf(start), start);
  const other: { path: string; title: string }[] = [];
  for (const n of [...o.notes].sort((a, b) => a.path.localeCompare(b.path))) {
    if (placed.has(n.path) || hid(n.path)) continue;
    other.push({ path: n.path, title: n.title });
    const ix = indexes.get(dirOf(n.path));
    if (ix && ix !== n.path) problems.push({ kind: "not-listed", note: ix, path: n.path });
  }
  return { start: { path: start, title: titles.get(start)! }, tree, order, other, problems };
}

/** The notes before and after `path` in reading order; none for a note outside the contents. */
export function neighbours(c: Contents, path: string): { prev?: string; next?: string } {
  const i = c.order.indexOf(path);
  if (i < 0) return {};
  return { ...(i > 0 ? { prev: c.order[i - 1] } : {}), ...(i < c.order.length - 1 ? { next: c.order[i + 1] } : {}) };
}

/** A problem in words, as the Contents card and the reader say it. */
export function problemText(p: Problem): string {
  switch (p.kind) {
    case "not-a-link":
      return `“${p.text}” is not a link: a toctree line is one [[link]]`;
    case "no-such-note":
      return p.renamed ? `[[${p.target}]]: no such note (renamed to ${p.renamed})` : `[[${p.target}]]: no such note`;
    case "names-a-folder":
      return p.index
        ? `[[${p.target}]] names the folder ${p.folder}/, not a note: [[${p.folder}/index]] names its index note`
        : `[[${p.target}]] names the folder ${p.folder}/, not a note`;
    case "listed-twice":
      return `${p.path} is already in the contents (listed in ${p.first}): the first place counts`;
    case "lists-a-parent":
      return `${p.path} contains this note: listing it would loop, so it is left out`;
    case "not-listed":
      return `${p.path} is in no toctree; the reader lists it under Other pages`;
    case "lists-hidden":
      return `${p.path} is hidden by reader.toml (hidden): the reader leaves it out of the contents`;
    case "no-start":
      return `${p.note} is not a note: the contents have no root`;
  }
}
