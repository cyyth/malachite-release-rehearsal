// The site export's guides (`paperboat hub site … --guides <file> [--unreleased]`): where each guide of the docs site
// is for this build, so a `pb:` link goes there (shared/reader/guides.ts), and where its export is on this computer,
// so `--check` can look at the page and the heading a link names. The website writes the file, a JSON object of each
// guide to its base URL, or to `{ "url": …, "export": … }` with its exported folder (relative to the file):
//   { "paperboat": "https://paperboatlab.org/docs/paperboat/0.4/",
//     "simplicial": { "url": "https://paperboatlab.org/docs/simplicial/0.9/", "export": "out/simplicial" } }
import fs from "node:fs";
import path from "node:path";
import { anchorIds, CONTENTS_SCHEMA, SEARCH_SCHEMA } from "../shared/reader/book.ts";
import type { Guides } from "../shared/reader/guides.ts";
import { say } from "../shared/messages.ts";
import { HubError } from "./hub.ts";

/** Is `url` a guide's base address: https, a localhost preview (`http://localhost`, `http://127.0.0.1`, `http://[::1]`,
 *  with a port), or a path relative to the export's folder (`../paperboat/`, never an absolute path or another scheme)? */
export function baseUrl(url: string): boolean {
  if (/^https:\/\/[^/\s]+/i.test(url)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url)) return true;
  return !!url.trim() && !/^[a-z][a-z\d+.-]*:/i.test(url.trim()) && !url.startsWith("/") && !/\s/.test(url.trim());
}

/** A relative base (`../paperboat/`) from the page `from` (a path in the export, `stations/wiring.html`): one `../` for
 *  each folder the page is in, since the base is as read from the export's folder. Any other base as it is. */
export function fromPage(url: string, from: string): string {
  return /^[a-z][a-z\d+.-]*:/i.test(url) ? url : `${"../".repeat(from.split("/").length - 1)}${url}`;
}

/** The guides of a build: their base URLs, and the exports `--check` reads (absolute folders), by guide. */
export type SiteGuides = Guides & { exports?: Record<string, string> };

/** The guides file at `file` read, with `unreleased` (a next build: a guide it gives no URL is its `next/`). */
export function readGuides(file: string | undefined, unreleased = false): SiteGuides {
  if (!file) return { unreleased, exports: {} };
  const bad = (why: string) => new HubError(say("malachite.msg.site-guides-bad", { file, why }));
  let j: unknown;
  try {
    j = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw bad((e as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : (e as Error).message);
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw bad("it isn't a JSON object of guides");
  const urls: Record<string, string> = {},
    exports: Record<string, string> = {};
  for (const [guide, v] of Object.entries(j)) {
    if (!/^[a-z][a-z\d-]*$/.test(guide)) throw bad(`${guide}: a guide's name is lower case letters, digits and -`);
    const o: { url?: unknown; export?: unknown } =
      typeof v === "string" ? { url: v } : v && typeof v === "object" && !Array.isArray(v) ? v : {};
    if (o.url === undefined && o.export === undefined)
      throw bad(`${guide}: give its base URL, or { "url": …, "export": … }`);
    if (o.url !== undefined) {
      if (typeof o.url !== "string" || !baseUrl(o.url))
        throw bad(
          `${guide}: its base URL must be an https address, http://localhost or http://127.0.0.1, or a relative path`,
        );
      urls[guide] = o.url;
    }
    if (o.export !== undefined) {
      if (typeof o.export !== "string" || !o.export.trim()) throw bad(`${guide}: its export must be a folder`);
      exports[guide] = path.resolve(path.dirname(file), o.export);
    }
  }
  return { urls, unreleased, exports };
}

/** What a guide's export says it has: its pages (by id, "" its start) and each page's heading ids. */
export type GuideExport = { pages: Set<string>; headings: Map<string, Set<string>> };

/** A guide's export at `folder` read (its reader/contents.json and reader/search.json, and the headings its
 *  reader/help.json names), or why it can't be. */
export function readExport(folder: string): GuideExport | { bad: string } {
  const json = (name: string, schema: string) => {
    const f = path.join(folder, "reader", name);
    let j: { schema?: unknown };
    try {
      j = JSON.parse(fs.readFileSync(f, "utf8"));
    } catch (e) {
      throw new Error(
        `reader/${name}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "not there" : (e as Error).message}`,
      );
    }
    if (j?.schema !== schema) throw new Error(`reader/${name}: not ${schema}`);
    return j;
  };
  try {
    type Entry = { id?: unknown; kids?: Entry[] };
    const contents = json("contents.json", CONTENTS_SCHEMA) as { contents?: { root?: Entry; other?: Entry[] } };
    const search = json("search.json", SEARCH_SCHEMA) as { pages?: { page?: unknown; headings?: unknown }[] };
    const pages = new Set<string>([""]),
      headings = new Map<string, Set<string>>();
    const walk = (e: Entry | undefined) => {
      if (!e) return;
      if (typeof e.id === "string") pages.add(e.id);
      for (const k of Array.isArray(e.kids) ? e.kids : []) walk(k);
    };
    walk(contents.contents?.root);
    for (const e of Array.isArray(contents.contents?.other) ? contents.contents.other : []) walk(e);
    for (const p of Array.isArray(search.pages) ? search.pages : []) {
      if (typeof p?.page !== "string") continue;
      pages.add(p.page);
      // each heading's id as the export gives it (book.ts withHeadingIds: anchorIds), and GitHub's
      const { ids: own, aliases } = anchorIds(
        (Array.isArray(p.headings) ? p.headings : [])
          .filter((h): h is string => typeof h === "string")
          .map((text) => ({ text })),
      );
      const ids = new Set<string>([...own, ...aliases.filter(Boolean)]);
      headings.set(p.page, ids);
    }
    // a reference block's message sections: their heading's id is the help id, as help.json says (optional)
    try {
      const help = JSON.parse(fs.readFileSync(path.join(folder, "reader", "help.json"), "utf8"))?.help;
      for (const at of help && typeof help === "object" ? Object.values(help) : []) {
        const [page, heading] = typeof at === "string" ? at.split(/#(.*)/s) : [];
        if (page !== undefined && heading) headings.get(page)?.add(heading);
      }
    } catch {
      /* no help.json: the headings search.json gives */
    }
    return { pages, headings };
  } catch (e) {
    return { bad: (e as Error).message };
  }
}
