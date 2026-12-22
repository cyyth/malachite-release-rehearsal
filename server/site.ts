// The site export: the hub as a folder of pages any static server shows (Ctrl K › Export hub as a site…,
// `paperboat hub site`). One page per note the reader shows, at its hub path with `.md` made `.html`, whole HTML that
// reads without script (the contents as a list, previous and next as links); the files the pages show, at their hub
// paths; the reader's script and styles (dist/site/, the build's: reader.js, reader.css, reader/fonts/), which add
// search, folding, the narrow fit and moving between pages without a reload; reader/contents.json, reader/search.json
// and reader/help.json; help/<id>.html for each help id, a page that goes on to the page and heading that documents it
// (the address released apps open for F1 and Learn more); reader/icon.<type>, the hub's icon. Links are relative, so
// any path serves it. Nothing else of the hub goes out: no `.paperboat/`, no note the reader doesn't show, no file no
// page shows. `.malachite-site` says the folder is an export and lists what it wrote, so the next export may replace
// it; a folder in the hub, or one holding files no export made, is refused. A docs build says what it is (`BookBuild`:
// `--version`, `--unreleased`, `--site`, `--search`) in contents.json, and a next build's pages show the Unreleased
// banner without script too.
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { fileURLToPath } from "node:url";
import { PAGE_ROUTE, servePage } from "@paperboatlab/ui/app-server";
import { say } from "../shared/messages.ts";
import type { ReaderConf } from "../shared/types.ts";
import { type BookBuild, bookContents, pageId, pagePath, slug, withHeadingIds } from "../shared/reader/book.ts";
import { guideBase, PLATFORM } from "../shared/reader/guides.ts";
import { hiddenBy } from "../shared/reader/hidden.ts";
import { neighbours, type Contents, type Entry } from "../shared/reader/contents.ts";
import { referenceHtml } from "../shared/reader/reference.ts";
import { Control } from "./control.ts";
import { Hub, HubError, paperboatHome } from "./hub.ts";
import { Index } from "./noteIndex.ts";
import { readerContents, readerPage, readerSearch } from "./reader.ts";
import { READER_MARGINS, readerConf } from "./readerConf.ts";
import { Sessions } from "./sessions.ts";
import { fromPage, type SiteGuides } from "./guides.ts";
import {
  checkSite,
  HELP_NAME,
  helpClaims,
  kitMessages,
  helpIdsFile,
  type HeadingLink,
  type Miss,
  type Section,
  type SiteProblem,
} from "./siteCheck.ts";

/** The build's script and styles for an export (stage 7's site entry): copied as they are. */
export const SITE_DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "site");
export const MARK = ".malachite-site";
export const HELP_SCHEMA = "malachite-reader-help/1";
const MARK_SCHEMA = "malachite-site/1";

type Source = {
  hub: Hub;
  index: Pick<Index, "resolve" | "items" | "list">;
  sessions: Pick<Sessions, "cells" | "outputs">;
};
/** `problems`: what `--check` fails on and warns of (siteCheck.ts), found as the pages are made. */
export type Exported = { folder: string; pages: number; files: string[]; problems: SiteProblem[] };

/** A hub path as a relative URL from the page at `from` (both hub paths): each name encoded, `../` to climb. */
export function relUrl(from: string, to: string): string {
  return path.posix.relative(path.posix.dirname(from), to).split("/").map(encodeURIComponent).join("/");
}
const htmlOf = (p: string) => `${pageId(p)}.html`;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The guides as the page `from` reads them: a relative base address is from the export's folder, so from a page in a
 *  folder it climbs out of it. */
const pageGuides = (g: SiteGuides | undefined, from: string): SiteGuides | undefined =>
  g?.urls ? { ...g, urls: Object.fromEntries(Object.entries(g.urls).map(([k, u]) => [k, fromPage(u, from)])) } : g;

/** A hub path's file and the heading after its `#` (none without one), the heading's escapes undone. */
const splitHeading = (p: string): [string, string] => {
  const i = p.indexOf("#");
  if (i < 0) return [p, ""];
  const h = p.slice(i + 1);
  try {
    return [p.slice(0, i), decodeURIComponent(h)];
  } catch {
    return [p.slice(0, i), h];
  }
};

/** A page that goes on to `href` at once (a meta refresh), with a link for a reader that doesn't follow it. */
const redirectHtml = (title: string, href: string) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="robots" content="noindex">\n<meta http-equiv="refresh" content="0; url=${esc(href)}">\n<title>${esc(title)}</title>\n</head>\n<body><p><a href="${esc(href)}">${esc(title)}</a></p></body>\n</html>\n`;

/** Why `folder` can't take an export of `hub`, or null: in the hub, or holding files no export made. */
export function refusal(hub: Hub, folder: string): ReturnType<typeof say> | null {
  const rel = path.relative(hub.root, folder);
  if (!rel || (!rel.startsWith("..") && !path.isAbsolute(rel)))
    return say("malachite.msg.site-in-hub", { folder, hub: hub.name });
  let names: string[] = [];
  try {
    if (!fs.statSync(folder).isDirectory()) return say("malachite.msg.site-not-empty", { folder });
    names = fs.readdirSync(folder);
  } catch {
    return null; // not there yet: made
  }
  return names.length && !names.includes(MARK) ? say("malachite.msg.site-not-empty", { folder }) : null;
}

/** What the last export in `folder` wrote (its mark's list); the folder's files when the mark has none. */
function lastExport(folder: string): string[] {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(folder, MARK), "utf8"));
    if (Array.isArray(m.files)) return m.files.filter((f: unknown) => typeof f === "string");
  } catch {
    /* a mark with no list: the folder is all the export's */
  }
  return fs
    .readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((f) => !fs.statSync(path.join(folder, f)).isDirectory())
    .map((f) => f.split(path.sep).join("/"));
}

/** Removes the last export's files from `folder`, and the folders they leave empty. */
function clear(folder: string) {
  if (!fs.existsSync(path.join(folder, MARK))) return;
  const dirs = new Set<string>();
  for (const f of lastExport(folder)) {
    const abs = path.resolve(folder, f);
    if (!abs.startsWith(folder + path.sep)) continue; // a list that names a file outside: never
    fs.rmSync(abs, { force: true, recursive: false });
    for (let d = path.dirname(abs); d.startsWith(folder + path.sep); d = path.dirname(d)) dirs.add(d);
  }
  for (const d of [...dirs].sort((a, b) => b.length - a.length))
    try {
      fs.rmdirSync(d);
    } catch {
      /* not empty: something of yours */
    }
  fs.rmSync(path.join(folder, MARK), { force: true });
}

/** The contents as a nested list of links, for the page read without script. */
function contentsHtml(c: Contents, here: string, other: { path: string; title: string }[]): string {
  const link = (p: string, title: string, number = "") =>
    `<a href="${esc(relUrl(here, htmlOf(p)))}"${p === here ? ' aria-current="page"' : ""}>${number ? `<span class="n">${esc(number)}</span> ` : ""}${esc(title)}</a>`;
  const rows = (es: Entry[]): string =>
    es.length
      ? `<ol>${es
          .map(
            (e) =>
              // an entry that starts a group has its caption above it (the heading over its toctree block)
              `${e.group ? `<li class="site-group">${esc(e.group)}</li>` : ""}<li>${link(e.path, e.title, e.number.join("."))}${rows(e.children)}</li>`,
          )
          .join("")}</ol>`
      : "";
  const start = c.start ? `<ol><li>${link(c.start.path, c.start.title)}</li></ol>` : "";
  const others = other.length
    ? `<h2>Other pages</h2><ul>${other.map((n) => `<li>${link(n.path, n.title)}</li>`).join("")}</ul>`
    : "";
  return `<nav class="site-contents" aria-label="Contents">${start}${rows(c.tree)}${others}</nav>`;
}

/** A page of the export: whole HTML, read without script; reader.js, when it runs, takes it from there. */
function pageHtml(o: {
  rel: string;
  title: string;
  name: string;
  icon?: string;
  body: string;
  contents: string;
  prev?: { path: string; title: string };
  next?: { path: string; title: string };
  number: number;
  of: number;
  version?: string;
  unreleased?: boolean;
  margin: ReaderConf["margin"];
}): string {
  const root = "../".repeat(o.rel.split("/").length - 1),
    id = pageId(o.rel);
  const pn = (n: { path: string; title: string } | undefined, rel: "prev" | "next", word: string) =>
    n ? `<a rel="${rel}" href="${esc(relUrl(o.rel, htmlOf(n.path)))}"><small>${word}</small> ${esc(n.title)}</a>` : "";
  return `<!doctype html>
<html lang="en" data-app="malachite">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="malachite-reader" content="${root}">
<title>${esc(o.title)} · ${esc(o.name)}</title>
${o.icon ? `<link rel="icon" href="${esc(root + o.icon)}">\n` : ""}<link rel="stylesheet" href="${root}reader.css">
<style>${STATIC_CSS}${docCss(o.margin)}</style>
<script type="module" src="${root}reader.js"></script>
</head>
<body>
<div class="site">
<header class="site-bar"><a href="${root}index.html">${o.icon ? `<img src="${esc(root + o.icon)}" alt="" width="24" height="24">` : ""}${esc(o.name)}</a></header>
${o.unreleased ? `${bannerHtml(o.name, root)}\n` : ""}${o.contents}
<main class="site-page">
<article class="doc reader-doc" data-page="${esc(id)}">
${o.body}
</article>
${o.prev || o.next ? `<nav class="site-pn" aria-label="Previous and next">${pn(o.prev, "prev", "Previous")}${pn(o.next, "next", "Next")}</nav>\n` : ""}<footer class="site-foot"><span>${esc(o.rel)}</span>${footPlace(o)}</footer>
</main>
</div>
</body>
</html>
`;
}

/** The page's column by the hub's Margin (malachite#397, Settings › Hub › Reader): the width and the 24 px gutter as
 *  the variables the reader's stylesheet reads, set on the page's own `.doc.reader-doc` (so they hold under reader.js's
 *  frame as well as on the page read without script), and 8 px beside the text on a narrow screen. */
function docCss(margin: ReaderConf["margin"]): string {
  const m = READER_MARGINS[margin];
  return (
    `.doc.reader-doc{--reader-doc-max:${m.max};--reader-doc-pad-x:${m.padX};` +
    "max-width:var(--reader-doc-max,760px);padding:22px var(--reader-doc-pad-x,24px) 60px}" +
    "@media (max-width:520px){.doc.reader-doc{padding-left:8px;padding-right:8px}}"
  );
}

/** The foot's place: the version and "page 9 of 17", as the reader's foot says it ("0.4.0 · page 9 of 17"). */
function footPlace(o: { number: number; of: number; version?: string }): string {
  const words = [o.version, o.number ? `page ${o.number} of ${o.of}` : ""].filter(Boolean).join(" · ");
  return words ? `<span>${esc(words)}</span>` : "";
}

/** A next build's Unreleased banner, read without script: the kit's words on the kit's token (the line an opened
 *  example shows, `.example-banner`, as UnreleasedBanner draws it), its key to the released docs: the guide's own
 *  address, the folder above the export's (a next build is the guide's `next/`; reader.js, with the site's versions,
 *  goes to the newest release by name). */
function bannerHtml(name: string, root: string): string {
  return `<div class="example-banner pb-reader-unreleased site-unreleased" role="note" aria-label="Unreleased"><p><b>Unreleased.</b> These docs follow ${esc(name)}'s main branch, ahead of its next release.</p><a class="key sm" href="${root}../">The released docs</a></div>`;
}

/** The frame of a page read without script (reader.js draws the reader over it): the contents beside the page. */
const STATIC_CSS =
  ".site{display:grid;grid-template-columns:minmax(12rem,18rem) minmax(0,1fr);grid-template-rows:auto 1fr;gap:0 2rem;max-width:72rem;margin:0 auto;padding:1rem}" +
  ".site-bar{grid-column:1/-1;padding:.5rem 0 1rem}.site-bar a{display:inline-flex;gap:.5rem;align-items:center;font-weight:600;color:inherit;text-decoration:none}" +
  ".site-contents ol,.site-contents ul{list-style:none;margin:0;padding-left:1rem}.site-contents>ol{padding-left:0}" +
  ".site-contents a{display:block;padding:.15rem 0;color:inherit}.site-contents a[aria-current]{font-weight:600}" +
  ".site-contents .site-group{font-size:.8rem;text-transform:uppercase;letter-spacing:.05em;margin:1rem 0 .25rem}" +
  ".site-contents h2{font-size:.8rem;text-transform:uppercase;letter-spacing:.05em;margin:1rem 0 .25rem}" +
  ".site-pn{display:flex;justify-content:space-between;gap:1rem;margin:2rem 0 1rem}.site-pn a[rel=next]{margin-left:auto;text-align:right}" +
  ".site-foot{display:flex;justify-content:space-between;font-size:.8rem;opacity:.7}" +
  ".site-unreleased{grid-column:1/-1;margin:0 0 1rem}.site-unreleased .key{text-decoration:none}" +
  "@media (max-width:640px){.site{grid-template-columns:1fr}}";

const README = `This folder is a Malachite hub exported as a site: one page per note, and the files they show.

Serve it with any static server, from any path, for example:

  python3 -m http.server --directory . 8000

then open http://localhost:8000/. Each page reads without script; reader.js adds search, folding and moving between
pages without a reload. Opening the pages from file:// shows them, but search needs a server.

Exported again, the folder is replaced (.malachite-site lists what the export wrote).
`;

/** How an export is built: where the other guides are, for a `pb:` link and its check (`--guides`, `--unreleased`),
 *  and what a docs build says of itself (`BookBuild`: its version, unreleased, the site's versions and search). */
export type SiteOptions = { guides?: SiteGuides } & BookBuild;

/** Exports the hub to `folder` (absolute): the pages, their files, the reader's script and its data. `unreleased` with
 *  no version is the site's `next`. */
export async function exportSite(o: Source, folder: string, dist = SITE_DIST, so: SiteOptions = {}): Promise<Exported> {
  const { hub, index } = o;
  const build: BookBuild = {
    version: so.version ?? (so.unreleased ? "next" : undefined),
    unreleased: so.unreleased,
    site: so.site,
    search: so.search,
  };
  folder = path.resolve(folder);
  const no = refusal(hub, folder);
  if (no) throw new HubError(no, 409);
  fs.mkdirSync(folder, { recursive: true });
  clear(folder);

  const conf = readerConf(
    hub,
    index.list().map((i) => i.path),
  );
  const hides = hiddenBy(conf.hidden),
    isHidden = (p: string) => p !== conf.start && hides(p);
  const c = readerContents({ hub, index }, conf.start || undefined, isHidden);
  const other = conf.other_pages === "listed" ? c.other : [];
  const pages = [...c.order, ...other.map((n) => n.path)];
  const titles = new Map<string, string>(other.map((n) => [n.path, n.title]));
  const walk = (es: Entry[]) => es.forEach((e) => (titles.set(e.path, e.title), walk(e.children)));
  if (c.start) titles.set(c.start.path, c.start.title);
  walk(c.tree);

  const written = new Set<string>();
  const collisions: string[] = []; // paths two files of the export would take (the check says so)
  // `own` is the export's own file (contents, search, help, the reader's files): it wins a path, a hub's note or file
  // there is left out; between hub files the first keeps it. Either way the check reports the collision.
  const write = (rel: string, data: string | Buffer, own = false) => {
    if (written.has(rel)) {
      collisions.push(rel);
      if (!own) return;
    }
    const abs = path.join(folder, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    written.add(rel);
  };
  const shown = new Set<string>(); // the hub files the pages show
  const sections: Section[] = []; // the help ids of reference blocks' message sections
  const misses: Miss[] = [],
    headings = new Map<string, Set<string>>();
  const toHeadings: HeadingLink[] = [];
  const hiddenLinks: { from: string; target: string }[] = []; // links of the pages to a note the hub hides
  const headingText = new Map<string, string>(); // `page#heading id` to the heading's words, for a help page's title
  const ok = (p: string) => !p.split("/").some((s) => s.startsWith(".")); // never a dot folder's file

  // the hub's icon, as the bar shows it
  let icon: string | undefined;
  if (conf.icon) {
    icon = `reader/icon${path.extname(conf.icon).toLowerCase()}`;
    write(icon, fs.readFileSync(hub.resolve(conf.icon)), true);
  }
  const name = conf.own ? conf.title : hub.name;

  for (const rel of pages) {
    const out = htmlOf(rel);
    const page = await readerPage(o, rel, {
      // a page, or a page's heading (`page.md#heading`: the check looks for it)
      href: (p) => {
        const [file, heading] = splitHeading(p);
        if (!pages.includes(file)) {
          if (isHidden(file) && /\.md$/i.test(file)) hiddenLinks.push({ from: rel, target: p });
          return undefined;
        }
        if (heading) toHeadings.push({ from: rel, page: file, heading, target: p });
        // a heading of this page: the fragment alone, so no page is loaded again
        const at = heading ? `#${encodeURIComponent(heading)}` : "";
        return file === rel && heading ? at : relUrl(out, htmlOf(file)) + at;
      },
      src: (p) => {
        if (ok(p)) shown.add(p);
        return relUrl(out, p);
      },
      miss: (m) => misses.push(m),
      help: (id) => sections.push({ id, note: rel }),
      guides: pageGuides(so.guides, out),
      hidden: isHidden,
    });
    const body = withHeadingIds(page.html);
    headings.set(rel, new Set([...body.anchors.map((h) => h.id), ...body.aliases]));
    for (const h of body.anchors) headingText.set(`${pageId(rel)}#${h.id}`, h.text);
    const { prev, next } = neighbours(c, rel),
      at = c.order.indexOf(rel);
    const near = (p?: string) => (p ? { path: p, title: titles.get(p) ?? p } : undefined);
    write(
      out,
      pageHtml({
        rel: out,
        title: page.title,
        name,
        icon,
        body: body.html,
        contents: contentsHtml(c, rel, other),
        prev: near(prev),
        next: near(next),
        number: at + 1,
        of: c.order.length,
        version: build.version,
        unreleased: build.unreleased,
        margin: conf.margin,
      }),
    );
  }
  // the start note is the folder's index.html; with another start (or none), index.html goes to it
  if (!written.has("index.html")) {
    const first = pages[0];
    write(
      "index.html",
      first
        ? redirectHtml(titles.get(first) ?? first, relUrl("index.html", htmlOf(first)))
        : `<!doctype html>\n<meta charset="utf-8">\n<title>${esc(name)}</title>\n<p>${esc(name)} has no pages yet.</p>\n`,
    );
  }

  for (const p of shown)
    try {
      const abs = hub.resolve(p);
      if (fs.statSync(abs).isFile()) write(p, fs.readFileSync(abs));
    } catch {
      /* not in the hub: the page names it, nothing to copy */
    }

  // the reader's data: the hub's Margin (reader.toml) goes with it, so <malachite-reader> in a shadow root, where the
  // page's own style can't reach, draws the same column (SiteReader passes it to the Reader)
  const book = {
    ...bookContents(c, {
      hub: hub.name,
      title: conf.own ? conf.title : undefined,
      icon,
      other: conf.other_pages,
      build,
    }),
    margin: conf.margin,
    // On this page opens shown or hidden (reader.toml's on_this_page, malachite#440); the reader's own choice wins
    outline: conf.on_this_page,
  };
  write("reader/contents.json", `${JSON.stringify(book, null, 2)}\n`, true);
  const search = readerSearch(o, pages);
  // each page says where it is (and a docs build its version), so a site can merge every guide's search into one
  for (const p of search.pages)
    Object.assign(p, build.version ? { version: build.version } : {}, { url: relUrl("index.html", htmlOf(p.page)) });
  write("reader/search.json", `${JSON.stringify(search, null, 2)}\n`, true);
  const help = helpIds(hub, pages, sections);
  write("reader/help.json", `${JSON.stringify({ schema: HELP_SCHEMA, help }, null, 2)}\n`, true);
  for (const [rel, page] of Object.entries(
    helpPages(hub, help, titles, guideBase(PLATFORM, pageGuides(so.guides, "help/x.html")), headingText),
  ))
    write(rel, page, true);

  // the reader's script, styles and fonts, as the build made them
  if (fs.existsSync(dist))
    for (const f of fs.readdirSync(dist, { recursive: true, encoding: "utf8" })) {
      const abs = path.join(dist, f),
        rel = f.split(path.sep).join("/");
      if (fs.statSync(abs).isFile() && !rel.endsWith(".map")) write(rel, fs.readFileSync(abs), true);
    }
  write("README.txt", README, true);
  const files = [...written].sort();
  fs.writeFileSync(
    path.join(folder, MARK),
    `${JSON.stringify({ schema: MARK_SCHEMA, hub: hub.id, files }, null, 2)}\n`,
  );
  const problems = checkSite({
    sections,
    hub,
    files: index.list().map((i) => i.path),
    contents: c,
    pages,
    misses,
    collisions,
    headings,
    toHeadings,
    shown,
    guides: so.guides,
    hidden: conf.hidden,
    hiddenLinks,
  });
  return { folder, pages: pages.length, files, problems };
}

/** help.json's ids: each shown note's front matter `help:` (an id, or `id#heading` for a section) to its page and
 *  heading id, then each message section of a `reference messages` block (`sections`), whose heading's id is its help
 *  id. The first to claim an id keeps it. */
export function helpIds(hub: Hub, pages: string[], sections: Section[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of helpClaims(hub, pages))
    if (HELP_NAME.test(c.id) && !(c.id in out))
      out[c.id] = c.heading ? `${pageId(c.note)}#${slug(c.heading)}` : pageId(c.note);
  for (const c of sections) if (HELP_NAME.test(c.id) && !(c.id in out)) out[c.id] = `${pageId(c.note)}#${c.id}`;
  return out;
}

/** A help page of the export itself, for a kit message: the message as the app lists it (title, what it means, what to
 *  do), read without script and without the network, and a link to the platform guide's page for it when the build
 *  knows where that guide is. */
function kitMessagePage(m: Record<string, unknown>, platformUrl?: string): string {
  const title = String(m.title ?? m.id)
    .split(/\s+/)
    .join(" ");
  const more = platformUrl
    ? `<p class="pb-shared">More in <a href="${esc(platformUrl)}" target="_blank" rel="noreferrer">the Paperboat guide</a>.</p>\n`
    : "";
  return `<!doctype html>\n<html lang="en" data-app="malachite">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex">\n<title>${esc(title)}</title>\n<link rel="stylesheet" href="../reader.css">\n</head>\n<body>\n<main class="site-page">\n<article class="doc reader-doc">\n${referenceHtml({ app: "", kind: "messages", entries: [m] })}${more}</article>\n</main>\n</body>\n</html>\n`;
}

/** The help pages, `help/<id>.html` to its HTML: one for each id of `help` (help.json's), going on to its page and
 *  heading, and one for each `kit.msg.*` id of the hub's help-ids.json files that no page documents: a page of the
 *  export itself with the message as the app's own export lists it (F1 reads it offline), else, with no such message
 *  in the hub's export files, a redirect to the platform guide's help page when the build has an address for that guide
 *  (`--guides`, or `--unreleased`'s next/); never one without a version. These are the addresses released apps open
 *  for F1 and Learn more (the kit's helpUrl), so they keep working as the docs move from Sphinx to a hub. Each is
 *  titled as the app names the id, else as its heading, else as its page. `headingText`: `page#heading id` to the
 *  heading's words. */
export function helpPages(
  hub: Hub,
  help: Record<string, string>,
  titles: Map<string, string>,
  platform: string | null = guideBase(PLATFORM),
  headingText: ReadonlyMap<string, string> = new Map(),
): Record<string, string> {
  const file = helpIdsFile(hub),
    listed = file && "ids" in file ? file.ids : [];
  const named = new Map(listed.flatMap((e) => (e.title ? [[e.id, e.title] as const] : [])));
  const out: Record<string, string> = {};
  for (const [id, at] of Object.entries(help)) {
    const [page, heading] = at.split(/#(.*)/s),
      rel = `help/${id}.html`;
    const href = relUrl(rel, htmlOf(page)) + (heading ? `#${encodeURIComponent(heading)}` : "");
    const words = heading ? headingText.get(at) : undefined;
    out[rel] = redirectHtml(named.get(id) ?? words ?? titles.get(pagePath(page)) ?? page, href);
  }
  const kit = kitMessages(hub);
  for (const { id } of listed)
    if (id.startsWith("kit.msg.") && !(id in help) && HELP_NAME.test(id)) {
      const there = platform === null ? undefined : `${platform}help/${encodeURIComponent(id)}.html`,
        m = kit.get(id);
      // no message in the hub's files and no address for the platform guide: no page (the check says the id has none)
      if (m) out[`help/${id}.html`] = kitMessagePage(m, there);
      else if (there) out[`help/${id}.html`] = redirectHtml(named.get(id) ?? id, there);
    }
  return out;
}

/** `paperboat hub site <hub> <folder>`: the hub at `root` exported without a window or a server. Its index is built
 *  as the server builds it; no session starts (a cell shows its saved output). The hub is opened read-only: nothing
 *  is written in it or in `$PAPERBOAT_HOME`, so a fresh checkout exports as it is, read-only or not, known here or
 *  not. */
export function siteOf(root: string, folder: string, dist = SITE_DIST, so: SiteOptions = {}): Promise<Exported> {
  const hub = new Hub(root, { readOnly: true }),
    index = new Index(hub);
  index.build();
  const sessions = new Sessions(
    hub,
    new Control(path.join(hub.state, "no-daemon.sock"), false),
    () => {},
    (l, from) => index.resolve(l, from),
  );
  return exportSite({ hub, index, sessions }, folder, dist, so);
}

/** Where this machine keeps the folder a hub was last exported to: beside its history, in `$PAPERBOAT_HOME`, never in
 *  the hub (the hub travels; the folder is this machine's). */
const siteFile = (hub: Hub) => path.join(paperboatHome(), "hubs", hub.id, "site.json");

/** The folder `hub` was last exported to on this machine, or null. */
export function siteFolder(hub: Hub): string | null {
  try {
    const f = JSON.parse(fs.readFileSync(siteFile(hub), "utf8")).folder;
    return typeof f === "string" && path.isAbsolute(f) ? f : null;
  } catch {
    return null;
  }
}

/** Remembers `folder` as where `hub` is exported to on this machine. */
export function rememberSite(hub: Hub, folder: string) {
  const f = siteFile(hub);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${JSON.stringify({ folder }, null, 2)}\n`);
}

export const SITE_ROUTE = "/site/";

/** `/site/…`: the hub's last export, read-only, as a static server shows it (a folder's `index.html` for the folder).
 *  Served as the kit serves a page in the hub (`servePage`): sandboxed, its scripts in an origin of their own, the
 *  files beside it loading; no dot file (the mark), nothing outside the folder. */
export function serveSite(req: http.IncomingMessage, res: http.ServerResponse, hub: Hub | undefined, pathname: string) {
  const folder = hub && siteFolder(hub);
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
    return res.end("Read-only");
  }
  const rel = pathname.slice(SITE_ROUTE.length);
  servePage(req, res, folder || undefined, PAGE_ROUTE + (rel === "" || rel.endsWith("/") ? `${rel}index.html` : rel));
}
