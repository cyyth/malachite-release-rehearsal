// The index: built from the files at start and kept live; never the record.
// Notes give title, tags, links, properties and cells. Other apps' files give their name and type only,
// until those apps publish an index manifest: Malachite never parses a format it does not own.
import fs from "node:fs";
import path from "node:path";
import { fenceAt } from "../shared/cells.ts";
import { headings } from "../shared/reader/content.ts";
import { split } from "../shared/frontmatter.ts";
import { destText, diagramLinks, mdDests, parse, unread } from "./note.ts";
import { mdTarget } from "../shared/reader/paths.ts";
import type { Hub } from "./hub.ts";
import type { Item } from "../shared/types.ts";
import { wikiLink } from "../shared/wikilink.ts";

export type { Item };

/** A .diagram.svg's labels, from its metadata (Malachite's own format, shared/diagram.ts); none from any other SVG. */
export function diagramLabels(svg: string): string[] {
  const m = /<metadata id="malachite-diagram">([\s\S]*?)<\/metadata>/.exec(svg);
  let j: unknown;
  try {
    j = m ? JSON.parse(m[1]) : null;
  } catch {
    return [];
  }
  // a hub can come from anyone: a list that isn't one, a null or a number among the shapes, a text that isn't one
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 25_000) : []),
    o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
  const out = new Set<string>();
  for (const x of [...list(o.shapes), ...list(o.arrows)]) {
    const t = x && typeof x === "object" ? (x as { text?: unknown }).text : undefined;
    if (typeof t === "string" || typeof t === "number") {
      const s = String(t).trim();
      if (s) out.add(s);
    }
  }
  return [...out];
}
export type Resolved = { link: string; path: string | null };

// Skip dependency subtrees before reading them, including on incremental walks.
// Files, history and explicit file operations have their own visibility rules.
const dependency = (dir: string) => dir.split("/").some((part) => part === "deps" || part === "node_modules");

export class Index {
  private all = new Map<string, Item>();
  /** The paths by a lower-cased name and file name: what `[[x]]` finds without walking every item. */
  private named = new Map<string, Set<string>>();
  /** Resolved occurrence counts, indexed in both directions as notes enter or leave the index. */
  private outgoingCounts = new Map<string, Map<string, number>>();
  private incomingCounts = new Map<string, Map<string, number>>();
  private building = false;
  private applying = false;
  private backlinksDirty = false;
  private md = mdResolver((p) => this.all.has(p));
  private came = false; // a file came or went since the last `apply`: the page's tree is out of date
  private hub: Hub;
  constructor(hub: Hub) {
    this.hub = hub;
  }

  get items(): ReadonlyMap<string, Item> {
    return this.all;
  }

  /** `found`: how many files the walk found, before they are read (the page says "Indexing 4 812 files"). */
  build(found?: (n: number) => void) {
    this.all.clear();
    this.named.clear();
    this.outgoingCounts.clear();
    this.incomingCounts.clear();
    this.backlinksDirty = false;
    this.building = true;
    const files = this.hub.files("", dependency);
    found?.(files.length);
    for (const f of files) this.update(f.path, path.join(this.hub.root, f.path)); // the walk stays in the hub
    this.building = false;
    this.rebuildBacklinks();
    this.came = false;
  }

  /** What the watcher saw change (hub-relative files and folders), and only that: a named file is read again,
   *  a folder that is there is walked (its files new or changed since are read: a folder moved or checked out),
   *  a path that is gone takes everything under it out. Never the whole hub: on a synced folder every stat is
   *  the network. `tree`: a file came or went since the last call (here, or by the API before its event). */
  apply(changed: string[]): { items: Item[]; gone: string[]; tree: boolean } {
    const items = new Map<string, Item>(),
      gone = new Set<string>();
    this.applying = true;
    const read = (rel: string) => {
      const had = this.all.has(rel),
        it = this.update(rel);
      if (it) {
        items.set(rel, it);
        gone.delete(rel);
      } else if (had) gone.add(rel);
    };
    for (const rel of changed) {
      if (dependency(path.posix.dirname(rel))) continue;
      let st: fs.Stats | null = null;
      try {
        st = fs.statSync(this.hub.resolve(rel));
      } catch {
        /* gone, or outside the hub */
      }
      if (st?.isDirectory()) {
        const files = this.hub.files(rel, dependency),
          here = new Set(files.map((f) => f.path));
        for (const p of this.under(rel)) if (!here.has(p)) read(p);
        for (const f of files) {
          const it = this.all.get(f.path);
          if (!it || it.mtime !== f.mtime || it.size !== f.size) read(f.path);
        }
      } else {
        if (!st) for (const p of this.under(rel)) read(p); // a folder gone or moved away
        read(rel);
      }
    }
    this.applying = false;
    if (this.backlinksDirty) this.rebuildBacklinks();
    const tree = this.came;
    this.came = false;
    return { items: [...items.values()], gone: [...gone], tree };
  }

  private under(dir: string): string[] {
    const pre = `${dir}/`;
    return [...this.all.keys()].filter((p) => p.startsWith(pre));
  }

  /** Re-read one file; gone, it leaves the index. Returns its item, or null when it isn't (or is no longer) a file:
   *  also one that can't be read (no permission), and one now reached through a link that leads out of the hub (a
   *  folder become such a link, malachite#544). Never throws: the watcher's timer calls this. */
  update(rel: string, abs?: string): Item | null {
    const type = path.extname(rel).slice(1).toLowerCase(),
      diagram = rel.toLowerCase().endsWith(".diagram.svg");
    let st: fs.Stats,
      text = "";
    try {
      abs ??= this.hub.resolve(rel);
      st = fs.statSync(abs);
      if (!st.isFile() || this.hub.ignored(rel) || dependency(path.posix.dirname(rel))) {
        this.delete(rel);
        return null;
      }
      if (type === "md" || diagram) text = fs.readFileSync(abs, "utf8");
    } catch {
      this.delete(rel);
      return null;
    }
    const name = path.basename(rel).replace(/\.md$/i, "");
    const base = {
      path: rel,
      name,
      type,
      mtime: st.mtimeMs,
      size: st.size,
      ...(this.hub.minor(rel) ? { minor: true as const } : {}),
    };
    const previous = this.all.get(rel);
    let it: Item;
    if (type !== "md") {
      it = { ...base, title: path.basename(rel), props: {}, tags: [], links: [], cells: 0 };
      if (diagram) {
        const labels = diagramLabels(text);
        if (labels.length) it.labels = labels;
      }
    } else {
      const n = parse(text, name);
      it = {
        ...base,
        title: n.title,
        props: n.props,
        tags: n.tags,
        links: n.links,
        linkOccurrences: n.linkOccurrences,
        cells: n.cells.length,
      };
      const sections = headings(n.body).map((h) => h.text);
      if (sections.length) it.sections = sections;
      if (n.mdLinks.length) it.mdLinks = n.mdLinks;
      if (n.mdLinkOccurrences.length) it.mdLinkOccurrences = n.mdLinkOccurrences;
      const ds = diagramLinks(text).map((l) => path.posix.join(path.posix.dirname(rel), l));
      if (ds.length) it.diagrams = [...new Set(ds)];
    }
    if (!previous) {
      this.came = true;
      for (const k of keys(it)) {
        let s = this.named.get(k);
        if (!s) this.named.set(k, (s = new Set()));
        s.add(rel);
      }
    }
    this.all.set(rel, it);
    if (!previous) {
      this.backlinksDirty = true;
      if (!this.building && !this.applying) this.rebuildBacklinks();
    } else this.setSourceCounts(rel, this.countsFrom(it));
    return it;
  }

  /** One file out of the index; returns whether it was in. */
  delete(rel: string): boolean {
    const it = this.all.get(rel);
    if (!it) return false;
    this.all.delete(rel);
    this.came = true;
    for (const k of keys(it)) {
      const s = this.named.get(k);
      s?.delete(rel);
      if (s && !s.size) this.named.delete(k);
    }
    this.backlinksDirty = true;
    if (!this.building && !this.applying) this.rebuildBacklinks();
    return true;
  }

  /** `[[x]]` to a file: a hub path, a note's name (case-insensitive), or any file's name with its extension. */
  resolve(link: string, from = ""): string | null {
    return resolveIn((p) => this.items.has(p), this.named, link, from);
  }

  /** A Markdown link's or image's path (decoded) from the note `from` to a file: that path from the note's folder,
   *  or that path's note; never by name, as the renderer finds it. */
  resolveMd(p: string, from: string): string | null {
    return this.md(p, from);
  }

  /** A note's links, each file once (`[[x]]` and `[t](x.md)` are one, QA N1); those that find nothing by their text. */
  links(rel: string): Resolved[] {
    const it = this.items.get(rel),
      seen = new Set<string>();
    return [
      ...(it?.links ?? []).map((link) => ({ link, path: this.resolve(link, rel) })),
      ...(it?.mdLinks ?? []).map((link) => ({ link, path: this.resolveMd(link, rel) })),
    ].filter((r) => {
      const k = r.path ?? `\n${r.link}`;
      return !seen.has(k) && !!seen.add(k);
    });
  }

  backlinks(rel: string): string[] {
    return this.backlinkCounts(rel).map((b) => b.path);
  }

  /** Each source note's number of resolved occurrences, ordered for the Backlinks card. */
  backlinkCounts(rel: string): { path: string; count: number }[] {
    const counts: { path: string; count: number; title: string }[] = [];
    for (const [source, count] of this.incomingCounts.get(rel) ?? []) {
      const it = this.all.get(source);
      if (it) counts.push({ path: source, count, title: it.title });
    }
    return counts
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title) || a.path.localeCompare(b.path))
      .map(({ path, count }) => ({ path, count }));
  }

  /** Resolved links from one already-parsed item; no file reads or parser pass on a lookup. */
  private countsFrom(it: Item): Map<string, number> {
    const counts = new Map<string, number>();
    if (it.type !== "md") return counts;
    const add = (rel: string | null) => {
      if (rel && rel !== it.path) counts.set(rel, (counts.get(rel) ?? 0) + 1);
    };
    for (const l of it.linkOccurrences ?? it.links) add(this.resolve(l, it.path));
    for (const l of it.mdLinkOccurrences ?? it.mdLinks ?? []) add(this.resolveMd(l, it.path));
    return counts;
  }

  /** Replace one source's cached counts, updating the reverse index at the same time. */
  private setSourceCounts(source: string, counts: Map<string, number>) {
    for (const target of this.outgoingCounts.get(source)?.keys() ?? []) {
      const incoming = this.incomingCounts.get(target);
      incoming?.delete(source);
      if (incoming && !incoming.size) this.incomingCounts.delete(target);
    }
    if (!counts.size) {
      this.outgoingCounts.delete(source);
      return;
    }
    this.outgoingCounts.set(source, counts);
    for (const [target, count] of counts) {
      let incoming = this.incomingCounts.get(target);
      if (!incoming) this.incomingCounts.set(target, (incoming = new Map()));
      incoming.set(source, count);
    }
  }

  /** A path added or removed can change name resolution elsewhere; rebuild from the index's parsed occurrences. */
  private rebuildBacklinks() {
    this.outgoingCounts.clear();
    this.incomingCounts.clear();
    for (const it of this.all.values()) this.setSourceCounts(it.path, this.countsFrom(it));
    this.backlinksDirty = false;
  }

  /** A line of the note that names the target: the context a backlink shows. */
  context(from: string, to: string): string {
    const it = this.items.get(from);
    if (!it || it.type !== "md") return "";
    const text = fs.readFileSync(this.hub.resolve(from), "utf8");
    for (const line of text.split("\n")) {
      for (const m of line.matchAll(wikiLink("g"))) {
        if (this.resolve(m[2].trim(), from) === to) return line.trim().slice(0, 240);
      }
      if (it.mdLinks && line.includes("]("))
        for (const d of mdDests(line)) if (this.resolveMd(d.path, from) === to) return line.trim().slice(0, 240);
    }
    return "";
  }

  list(): Item[] {
    return [...this.items.values()].sort((a, b) => a.path.localeCompare(b.path));
  }
}

const keys = (it: Item) => [it.name.toLowerCase(), path.posix.basename(it.path).toLowerCase()];
const shared = (a: string, b: string) => {
  const x = a.split("/"),
    y = b.split("/");
  let n = 0;
  while (n < x.length && x[n] === y[n]) n++;
  return n;
};

/** `[[x]]` to a file among some: a hub path, a note's name (case-insensitive), or any file's name with its extension.
 *  `has`: is this path one of them; `named`: a lower-cased name or file name to the paths that have it (every match
 *  has the link's last part as its name or file name: only those are looked at). The nearest to the linking note
 *  `from` wins (as Obsidian does). */
function resolveIn(
  has: (p: string) => boolean,
  named: ReadonlyMap<string, ReadonlySet<string>>,
  link: string,
  from = "",
): string | null {
  const l = link.replace(/\\/g, "/").replace(/^\.?\//, "");
  if (has(l)) return l;
  if (has(`${l}.md`)) return `${l}.md`;
  const rel = path.posix.normalize(path.posix.join(path.posix.dirname(from), l));
  if (has(rel)) return rel;
  if (has(`${rel}.md`)) return `${rel}.md`;
  const low = l.toLowerCase();
  let best: string | null = null;
  for (const p of named.get(low.slice(low.lastIndexOf("/") + 1)) ?? []) {
    const base = path.posix.basename(p).toLowerCase();
    if (
      base.replace(/\.md$/i, "") === low ||
      base === low ||
      p.toLowerCase().endsWith(`/${low}`) ||
      p.toLowerCase().endsWith(`/${low}.md`)
    ) {
      // the nearest one to the linking note wins (as Obsidian does)
      if (!best || shared(p, from) > shared(best, from)) best = p;
    }
  }
  return best;
}

/** How links resolve among `paths`, as `Index.resolve` resolves them, for a state of the hub that isn't the one on
 *  disk: a move about to happen, or one that just did. */
export function linkResolver(paths: Iterable<string>): (link: string, from?: string) => string | null {
  const all = new Set(paths),
    named = new Map<string, Set<string>>();
  for (const p of all)
    for (const k of [
      path.posix.basename(p).replace(/\.md$/i, "").toLowerCase(),
      path.posix.basename(p).toLowerCase(),
    ]) {
      let s = named.get(k);
      if (!s) named.set(k, (s = new Set()));
      s.add(p);
    }
  return (link, from = "") => resolveIn((p) => all.has(p), named, link, from);
}

/** How a Markdown path (decoded) from a note finds a file among the paths `has` holds: that path from the note's
 *  folder, or that path's note (`[t](other)` for `other.md`), as the renderer finds it; never by name. */
export function mdResolver(has: (p: string) => boolean): (p: string, from: string) => string | null {
  return (p, from) => {
    const t = mdTarget(from, p);
    return t && has(t) ? t : t && has(`${t}.md`) ? `${t}.md` : null;
  };
}

/** `text` with every `[[x]]` and `![[x]]` whose target is a key of `map` written with the mapped target: the display
 *  words (`|alias`) and the `#part` stay. With `md`, every Markdown link and image (`[t](p)`, `![](p)`, `[label]: p`)
 *  whose path (decoded) is a key of `md` is written with the mapped path, in the form it was written in (`<…>`, `%20`,
 *  escapes); its title and its `#part` stay. Links in the front matter, in code fences and in inline code are left as
 *  they are; a toctree block's lines are `[[ ]]` links. Returns the new text and how many links it rewrote. */
export function rewriteLinks(
  text: string,
  map: ReadonlyMap<string, string>,
  md: ReadonlyMap<string, string> = new Map(),
): { text: string; count: number } {
  if (!map.size && !md.size) return { text, count: 0 };
  const body = split(text).body,
    start = text.endsWith(body) ? text.length - body.length : 0,
    lines = (start ? body : text).split("\n");
  let count = 0;
  const shown = unread(lines);
  /** One line: its links outside inline code (`…`) and HTML comments, each target a key of `map` replaced; none in a
   *  line of an indented code block. */
  const line = (i: number, toc = false) => {
    const src = lines[i],
      hidden = toc ? [] : shown.line(i);
    if (hidden === true) return src;
    const code: [number, number][] = [...hidden],
      edits: [number, number, string][] = [];
    for (const m of src.matchAll(/`[^`]*`/g)) code.push([m.index, m.index + m[0].length]);
    const inCode = (a: number, b: number) => code.some(([x, y]) => a < y && b > x);
    if (map.size)
      for (const m of src.matchAll(wikiLink("g"))) {
        if (inCode(m.index, m.index + m[0].length)) continue;
        const raw = m[2],
          core = raw.trim(),
          next = map.get(core);
        if (next === undefined) continue;
        const lead = raw.length - raw.trimStart().length,
          trail = raw.length - raw.trimEnd().length,
          s = m.index + (m[0].startsWith("!") ? 3 : 2) + lead; // past the `!` and the two brackets
        edits.push([s, s + raw.length - lead - trail, next]);
      }
    if (md.size && !toc && src.includes("]"))
      for (const d of mdDests(src)) {
        const next = md.get(d.path);
        if (next === undefined || inCode(d.at, d.end)) continue;
        // `<…>` is replaced whole (the form can change), and a broken `<…>#part` with its part (QA M1)
        edits.push([
          d.angle ? d.at - 1 : d.at,
          d.broken ?? (d.angle ? d.end + 1 : d.end),
          withRest(next, src.slice(d.at, d.file), d.angle, d.rest),
        ]);
      }
    if (!edits.length) return src;
    edits.sort((a, b) => a[0] - b[0]);
    let out = "",
      at = 0;
    for (const [s, e, next] of edits) {
      if (s < at) continue;
      out += src.slice(at, s) + next;
      at = e;
      count++;
    }
    return out + src.slice(at);
  };
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceAt(lines, i);
    if (!fence) {
      out.push(line(i));
      continue;
    }
    shown.fence();
    out.push(lines[i]);
    const toc = fence.info.toLowerCase() === "toctree"; // the reader's contents: its lines are links
    for (let j = i + 1; j < fence.close; j++) out.push(toc ? line(j, true) : lines[j]);
    if (fence.close < lines.length) out.push(lines[fence.close]);
    i = fence.close;
  }
  return { text: text.slice(0, start) + out.join("\n"), count };
}

/** The path `p` written as a destination in the form `raw` was written in (`angle`: it was `<…>`), with its `#part` or
 *  `?query` as written (`rest`). Inside `<…>` the part goes inside the brackets: `<a b.md#part>`, never `<a b.md>#part`,
 *  where the `>` ends the destination and the link breaks (QA M1). A part that a plain destination can't hold (a
 *  space, a bracket) takes the `<…>` form. */
function withRest(p: string, raw: string, angle: boolean, rest: string): string {
  const text = destText(p, { raw, angle }),
    inside = (t: string) => `${t.slice(0, -1)}${rest.replace(/\\.|[<>]/g, (c) => (c.length > 1 ? c : `\\${c}`))}>`;
  if (text.startsWith("<")) return inside(text);
  if (/^[^\s<>()]*$/.test(rest.replace(/\\./g, ""))) return text + rest;
  const a = destText(p, { raw: "", angle: true });
  return a.startsWith("<") ? inside(a) : text + rest;
}
