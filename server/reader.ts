// A note as Malachite reader's page, made by the server: what the renderer (shared/reader/render.ts) needs from the
// hub, read from its files: a file's size and text, a station package, the note's cells and their saved outputs, its
// links resolved as the index resolves them. The renderer itself is the build's bundle of it (dist/render.js): the
// server keeps no runtime dependency, and the kit, marked and KaTeX are in that bundle.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SEARCH_SCHEMA, searchPage, type SearchPage } from "../shared/reader/book.ts";
import { contents, type Contents } from "../shared/reader/contents.ts";
import type { ReaderHub } from "../shared/reader/render.ts";
import type { Hub } from "./hub.ts";
import { ownGuide, platformIn, readerFile } from "./readerConf.ts";
import type { Index } from "./noteIndex.ts";
import { parse } from "./note.ts";
import type { Sessions } from "./sessions.ts";
import { stationInfo } from "./station.ts";

type Render = typeof import("../shared/reader/render.ts");
export const RENDER_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "render.js");
let loaded: Promise<Render> | null = null;

/** The renderer, loaded once from the build, KaTeX ready. */
export function renderModule(file = RENDER_JS): Promise<Render> {
  loaded ??= (async () => {
    if (!fs.existsSync(file)) throw new Error(`${file} is missing: npm run build makes it`);
    const m: Render = await import(pathToFileURL(file).href);
    await m.ready();
    return m;
  })().catch((e) => {
    loaded = null;
    throw e;
  });
  return loaded;
}

/** Types an embed reads as text (the rest are pictures, video, sound, or named only). */
const TEXT = /\.(md|csv|tsv|txt|mo|psf|pss|json|toml|jl|py)$/i;

const readerText = (hub: Hub) => {
  try {
    return fs.readFileSync(readerFile(hub.root), "utf8");
  } catch {
    return "";
  }
};

/** What the renderer is given of the hub for the note `rel`: its files, read only when an embed asks for them. */
export function readerHub(
  o: { hub: Hub; index: Pick<Index, "resolve">; sessions: Pick<Sessions, "cells" | "outputs"> },
  rel: string,
): { hub: ReaderHub; title: string; body: string } {
  const { hub, index, sessions } = o;
  const n = parse(hub.read(rel), path.basename(rel, ".md"));
  const id = typeof n.props.id === "string" ? n.props.id : rel;
  return {
    title: n.title,
    body: n.body,
    hub: {
      own: ownGuide(hub),
      platform: platformIn(readerText(hub)),
      resolve: (link, from) => index.resolve(link, from ?? rel),
      title: (p) => {
        try {
          return parse(hub.read(p), path.basename(p, ".md")).title;
        } catch {
          return undefined;
        }
      },
      file: (p) => {
        try {
          const abs = hub.resolve(p),
            st = fs.statSync(abs);
          if (!st.isFile()) return undefined;
          return st.size <= 1 << 20 && TEXT.test(p) ? { size: st.size, text: hub.read(p) } : { size: st.size };
        } catch {
          return undefined;
        }
      },
      station: (p) => {
        try {
          return stationInfo(hub.resolve(p));
        } catch {
          return undefined;
        }
      },
      cells: sessions.cells(rel, n),
      outputs: sessions.outputs(id),
    },
  };
}

/** The note `rel` as the reader shows it: its title and its body's HTML. `links`: what the renderer is told of where
 *  a link goes and where a file's bytes are (Read mode's `?page=`, the export's pages), where other guides are (the
 *  export's `--guides`), and who hears of a link to
 *  nothing (the export's check) and of each message section's help id (the export's help.json). */
export async function readerPage(
  o: { hub: Hub; index: Pick<Index, "resolve">; sessions: Pick<Sessions, "cells" | "outputs"> },
  rel: string,
  links: Pick<ReaderHub, "href" | "src" | "miss" | "help" | "guides" | "hidden"> = {},
): Promise<{ title: string; html: string }> {
  const r = await renderModule(),
    { hub, title, body } = readerHub(o, rel);
  return { title, html: r.renderNote({ ...hub, ...links }, rel, body) };
}

/** The hub's contents from its toctree blocks, from `start` (the root note, `index.md` unless the hub says); without
 *  the notes `hidden` names, for the reader and the export (the editor's Contents card reads them all). */
export function readerContents(
  o: { hub: Hub; index: Pick<Index, "resolve" | "items"> },
  start?: string,
  hidden?: (path: string) => boolean,
): Contents {
  const notes = [...o.index.items.values()]
    .filter((i) => i.path.toLowerCase().endsWith(".md"))
    .map((i) => ({ path: i.path, title: i.title }));
  return contents({
    notes,
    body: (p) => {
      try {
        return parse(o.hub.read(p)).body;
      } catch {
        return null;
      }
    },
    resolve: (l, from) => o.index.resolve(l, from),
    start,
    hidden,
  });
}

/** The contents with a hint on each line that names no note but a note the history renamed (`renames`, old path to
 *  where it is now; `has`, whether a note is in the hub now): the line's name as a path from the note's folder or the
 *  root, else a renamed note of that file name, the nearest to the listing note first. */
export function withRenames(c: Contents, renames: ReadonlyMap<string, string>, has: (p: string) => boolean): Contents {
  if (!renames.size) return c;
  const stem = (p: string) =>
    p
      .slice(p.lastIndexOf("/") + 1)
      .replace(/\.md$/i, "")
      .toLowerCase();
  const dir = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "");
  const shared = (a: string, b: string) => {
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    return n;
  };
  const problems = c.problems.map((p) => {
    if (p.kind !== "no-such-note") return p;
    const t = p.target.replace(/\\/g, "/").replace(/\.md$/i, "");
    const near = [`${dir(p.note)}${t}.md`, `${t}.md`].map((x) => renames.get(x)).find((x) => x && has(x));
    const named = [...renames]
      .filter(([from, to]) => stem(from) === stem(t) && has(to) && to.toLowerCase().endsWith(".md"))
      .sort((a, b) => shared(b[0], p.note) - shared(a[0], p.note))[0]?.[1];
    const renamed = near ?? named;
    return renamed ? { ...p, renamed } : p;
  });
  return { ...c, problems };
}

/** search.json's pages: each of `pages` (hub paths) with its title, headings and words. */
export function readerSearch(
  o: { hub: Hub; index: Pick<Index, "items"> },
  pages: string[],
): {
  schema: typeof SEARCH_SCHEMA;
  pages: SearchPage[];
} {
  return {
    schema: SEARCH_SCHEMA,
    pages: pages.flatMap((rel) => {
      try {
        const n = parse(o.hub.read(rel));
        return [searchPage(rel, o.index.items.get(rel)?.title ?? n.title, n.body)];
      } catch {
        return [];
      }
    }),
  };
}
