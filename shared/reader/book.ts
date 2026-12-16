// The hub as Malachite reader reads it, as the kit's reader takes it (@paperboatlab/ui/reader): a page's id (its hub
// path without `.md`, as the site export names its pages), the contents in the kit's shape (contents.json's), a page's
// headings with ids for On this page and `#heading` links, and a page's words for search (search.json's). Pure: the
// server's routes use it for Read mode, and the site export for its files.
import type { ReaderEntry, ReaderHeading } from "@paperboatlab/ui/reader";
import type { Contents, Entry } from "./contents.ts";
import { wikiLink } from "../wikilink.ts";
import { ROLE } from "./roles.ts";
import { anchorIds, githubSlug, slug } from "./slug.ts";

export const CONTENTS_SCHEMA = "malachite-reader-contents/1";
export const SEARCH_SCHEMA = "malachite-reader-search/1";

/** A page's id: its note's hub path without `.md`. */
export const pageId = (path: string) => path.replace(/\.md$/i, "");
/** The note of a page id. */
export const pagePath = (id: string) => `${id}.md`;

/** The kit's ReaderContents (its index names the component so; this is the model's shape). */
export type ReaderContents = { root: ReaderEntry; other?: ReaderEntry[] };

export const VERSIONS_SCHEMA = "malachite-reader-versions/1";

/** What a docs build says of itself (the export's `--version`, `--unreleased`, `--site`, `--search`): the version it
 *  is, whether it is unreleased (a next build, ahead of the release: the Unreleased banner), the site's list of guides
 *  and versions (`SiteVersions`, for the picker) and the site's merged search, each a URL relative to the export's
 *  folder or whole. */
export type BookBuild = { version?: string; unreleased?: boolean; site?: string; search?: string };

/** contents.json: the contents as the kit draws them, with the hub's own title and icon (a URL) when it has them, and
 *  what the docs build says of itself. */
export type BookContents = {
  schema: typeof CONTENTS_SCHEMA;
  title?: string;
  icon?: string;
  contents: ReaderContents;
} & BookBuild;

/** The site's list of guides and their versions (stage 13 writes it; the export's `--site` names it): each guide with
 *  its versions, next (unreleased) and the releases newest first, then older sites, each at its URL (relative to this
 *  file, or whole). The reader finds its own guide and version by its folder's URL. */
export type SiteVersions = {
  schema: typeof VERSIONS_SCHEMA;
  guides: {
    id: string;
    name: string;
    app?: string;
    icon?: string;
    versions: { id: string; url: string; label?: string; note?: string; unreleased?: boolean }[];
  }[];
};

/** The contents in the kit's shape: the start note as the root, its chapters and sections numbered ("2.3"), and the
 *  Other pages unless the hub hides them. With no start note, the root is the hub itself (id "") and every note is
 *  an Other page. */
export function bookContents(
  c: Contents,
  o: { hub: string; title?: string; icon?: string; other: "listed" | "hidden"; build?: BookBuild },
): BookContents {
  const entry = (e: Entry): ReaderEntry => ({
    id: pageId(e.path),
    title: e.title,
    path: e.path,
    number: e.number.join("."),
    ...(e.group ? { group: e.group } : {}),
    ...(e.children.length ? { kids: e.children.map(entry) } : {}),
  });
  const root: ReaderEntry = c.start
    ? { id: pageId(c.start.path), title: c.start.title, path: c.start.path, kids: c.tree.map(entry) }
    : { id: "", title: o.hub, kids: [] };
  return {
    schema: CONTENTS_SCHEMA,
    ...(o.title ? { title: o.title } : {}),
    ...(o.icon ? { icon: o.icon } : {}),
    ...(o.build?.version ? { version: o.build.version } : {}),
    ...(o.build?.unreleased ? { unreleased: true } : {}),
    ...(o.build?.site ? { site: o.build.site } : {}),
    ...(o.build?.search ? { search: o.build.search } : {}),
    contents: {
      root,
      ...(o.other === "listed"
        ? { other: c.other.map((n) => ({ id: pageId(n.path), title: n.title, path: n.path })) }
        : {}),
    },
  };
}

/** The pages the reader shows: those in the contents, and the Other pages unless hidden. */
export function shownPages(c: Contents, other: "listed" | "hidden"): string[] {
  return [...c.order, ...(other === "listed" ? c.other.map((n) => n.path) : [])];
}

const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

export { anchorIds, githubSlug, slug };

/** A heading of the page: its id, words and level (2 to 6). */
export type Anchor = { id: string; text: string; level: number };

/** The page's HTML with an id on each heading from `<h2>` to `<h6>` (a second "Notes" is notes-2), the h2 and h3 for
 *  On this page and links to `page#heading`, and every anchor the page has (`anchors`, any level: a help id or a link
 *  may name one). A heading that has its id keeps it (a message's section: its help id). Where GitHub's id for a
 *  heading differs from ours ("(pb#85)" is pb-85 here, pb85 there), GitHub's is an empty anchor in the heading too,
 *  and its id is in `aliases`, so a link written for GitHub lands. */
export function withHeadingIds(html: string): {
  html: string;
  headings: ReaderHeading[];
  anchors: Anchor[];
  aliases: string[];
} {
  const found = [...html.matchAll(/<h([2-6])(?: id="([^"]*)")?>([\s\S]*?)<\/h\1>/g)].map((m) => ({
    level: m[1],
    own: m[2] === undefined ? undefined : textOf(m[2]),
    raw: m[2],
    inner: m[3],
    text: textOf(m[3]),
  }));
  const { ids, aliases: alias } = anchorIds(found);
  const headings: ReaderHeading[] = [],
    anchors: Anchor[] = [];
  found.forEach((h, i) => {
    anchors.push({ id: ids[i], text: h.text, level: Number(h.level) });
    if (h.level === "2" || h.level === "3") headings.push({ id: ids[i], text: h.text, level: Number(h.level) });
  });
  let i = 0;
  const out = html.replace(
    /<h([2-6])(?: id="([^"]*)")?>([\s\S]*?)<\/h\1>/g,
    (_m, level: string, own, inner: string) => {
      const k = i++;
      return `<h${level} id="${own ?? ids[k]}">${alias[k] ? `<span id="${alias[k]}"></span>` : ""}${inner}</h${level}>`;
    },
  );
  return { html: out, headings, anchors, aliases: alias.filter(Boolean) };
}

/** A page for search: its id, title, headings and plain words. A docs build adds its `version` and the page's `url`
 *  (its file, relative to the export's folder); a site's merged search (the same schema) adds each page's `guide` and
 *  makes `url` the page's on the site (relative to the merged file, or whole). */
export type SearchPage = {
  page: string;
  title: string;
  headings: string[];
  /** The id of each heading on its page (`headings[i]` is `#ids[i]`), as the page's HTML has it; older files have none. */
  ids?: string[];
  text: string;
  guide?: string;
  version?: string;
  url?: string;
};

/** A heading's words as the page shows them: a link or a wiki link as its text, no code or emphasis marks. */
const headingWords = (raw: string) =>
  raw
    .replace(wikiLink("g"), (_m, _b, t: string, _p, label?: string) => label ?? t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(ROLE, "")
    .replace(/[`*]/g, "")
    .trim();

/** search.json's entry for a note: its words without the Markdown's marks (fences, links' brackets, emphasis). */
export function searchPage(path: string, title: string, body: string): SearchPage {
  const headings: string[] = [];
  // a fenced block: opened by 3 or more backticks or tildes, closed by a fence of the same mark at least as long and
  // nothing after it. Its lines are code words, but no heading; a toctree block's are the contents' words, not the page's
  let fence: { mark: string; size: number; toctree: boolean } | null = null;
  const text = body
    .split("\n")
    .filter((l) => {
      if (fence) {
        const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l)?.[1];
        if (close && close[0] === fence.mark && close.length >= fence.size) {
          fence = null;
          return false;
        }
        return !fence.toctree;
      }
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        fence = { mark: open[1][0], size: open[1].length, toctree: /^\s*toctree\s*$/i.test(open[2]) };
        return false;
      }
      const h = /^#{2,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(l);
      if (h) headings.push(headingWords(h[1]));
      return !/^#\s/.test(l);
    })
    .join(" ")
    .replace(ROLE, "") // a role's markup is no word of the page: its keys are
    .replace(wikiLink("g"), (_m, _b, t: string, _p, label?: string) => label ?? t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_`>|$~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { page: pageId(path), title, headings, ids: anchorIds(headings.map((text) => ({ text }))).ids, text };
}
