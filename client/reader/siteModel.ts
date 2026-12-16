// Malachite reader over a site export (reader.js: an exported page, its `?embed`, the <malachite-reader> element), the
// pure half: where a page's file is and which page a URL is, what `?embed` asks, the contents cut to one chapter, and
// the stylesheet made to work inside a shadow root. No DOM, no React: test/siteModel.test.ts runs it in Node.
import type { ReaderEntry, ReaderGuide, ReaderVersion } from "@paperboatlab/ui/reader";
import {
  type BookBuild,
  type BookContents,
  type ReaderContents,
  type SearchPage,
  type SiteVersions,
  slug,
} from "../../shared/reader/book.ts";

/** What an embed asks (the element's attributes, `?embed`'s query keys): `bare` leaves out the bar, the contents, On
 *  this page and the foot (F1's docs panel); `title` and `icon` override reader.toml's for this site; `chapter` limits
 *  the contents to one chapter's folder; `version`, `unreleased`, `site` and `search` override the export's own
 *  (contents.json's, a docs build's). */
export type EmbedOptions = {
  embed: boolean;
  bare: boolean;
  title?: string;
  icon?: string;
  chapter?: string;
} & BookBuild;

/** `?embed&bare&title=…&icon=…&chapter=…` read from a page's query. */
export function embedOptions(search: string): EmbedOptions {
  const q = new URLSearchParams(search);
  const val = (k: string) => q.get(k)?.trim() || undefined;
  return {
    embed: q.has("embed"),
    bare: q.has("bare"),
    title: val("title"),
    icon: val("icon"),
    chapter: val("chapter"),
    ...(val("version") ? { version: val("version") } : {}),
    ...(q.has("unreleased") ? { unreleased: true } : {}),
    ...(val("site") ? { site: val("site") } : {}),
    ...(val("search") ? { search: val("search") } : {}),
  };
}

/** A page's file in the export, from the folder: its id with `.html` (`stations/wiring.html`, `index.html`). */
export const pageFile = (id: string) => `${id.split("/").map(encodeURIComponent).join("/")}.html`;

/** The page a URL shows, when it is one of the export's (under `root`, an `.html` file or a folder's `index.html`),
 *  with its `#heading`; null for anything else. */
export function pageOfUrl(url: string, root: string): { page: string; hash: string } | null {
  let u: URL;
  try {
    u = new URL(url, root);
  } catch {
    return null;
  }
  const r = new URL(root);
  if (u.origin !== r.origin || !u.pathname.startsWith(r.pathname)) return null;
  let rest = u.pathname.slice(r.pathname.length);
  if (rest === "" || rest.endsWith("/")) rest += "index.html";
  if (!rest.toLowerCase().endsWith(".html")) return null;
  let page: string;
  try {
    page = decodeURIComponent(rest.slice(0, -5));
  } catch {
    return null;
  }
  return { page, hash: u.hash };
}

/** The export's root folder from a page's address and the page's way back to it (its `<meta name="malachite-reader">`,
 *  `../` from `stations/wiring.html`). */
export const rootOf = (pageUrl: string, up: string) => new URL(up || "./", pageUrl).href;

const findEntry = (e: ReaderEntry, id: string): ReaderEntry | null => {
  if (e.id === id) return e;
  for (const k of e.kids ?? []) {
    const f = findEntry(k, id);
    if (f) return f;
  }
  return null;
};

/** The contents limited to one chapter (`chapter="stations"`): that folder's index note as the root, with its pages,
 *  and the Other pages in that folder. A chapter the contents don't have leaves them whole. */
export function chapterContents(c: ReaderContents, chapter?: string): ReaderContents {
  const folder = chapter?.replace(/^\/+|\/+$/g, "");
  if (!folder) return c;
  const root = findEntry(c.root, `${folder}/index`);
  if (!root) return c;
  return { root, ...(c.other ? { other: c.other.filter((o) => o.id.startsWith(`${folder}/`)) } : {}) };
}

/** Every page id the contents name, in reading order then the Other pages. */
export function contentsPages(c: ReaderContents): string[] {
  const out: string[] = [];
  const walk = (e: ReaderEntry) => {
    if (e.id) out.push(e.id);
    for (const k of e.kids ?? []) walk(k);
  };
  walk(c.root);
  for (const o of c.other ?? []) out.push(o.id);
  return out;
}

/** reader.css made for a shadow root: its `url()`s made whole (against the stylesheet's own address), `:root`, `html`
 *  and `body` made `:host` (a shadow root has neither, and the theme and the app's accent are attributes of the host),
 *  and its `@font-face` rules taken out, since a font declared in a shadow root isn't loaded: they go on the host
 *  page's document (`fonts`). */
export function shadowCss(css: string, base: string): { shadow: string; fonts: string } {
  const whole = css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (m, q: string, u: string) => {
    if (/^(data:|#)/.test(u)) return m;
    try {
      return `url(${q}${new URL(u, base).href}${q})`;
    } catch {
      return m;
    }
  });
  const fonts: string[] = [];
  const rest = whole.replace(/@font-face\s*\{[^}]*\}/g, (f) => {
    fonts.push(f);
    return "";
  });
  // attributes and :not(…) on :root or html become the host's: `:root[data-theme="dark"]` → `:host([data-theme="dark"])`
  const tail = String.raw`((?:\[[^\]]*\]|:not\([^()]*\)|\.[\w-]+)*)`;
  const host = (_m: string, before: string, attrs: string) => `${before}${attrs ? `:host(${attrs})` : ":host"}`;
  const shadow = rest
    .replace(new RegExp(String.raw`(^|[\s,{}>(]):root${tail}`, "g"), host)
    .replace(new RegExp(String.raw`(^|[\s,{}>])html${tail}(?=[\s,{>:.\[])`, "g"), host)
    .replace(/(^|[\s,{}>])body(?=[\s,{>:.[])/g, "$1:host");
  return { shadow, fonts: fonts.join("\n") };
}

// ── a docs build on the site (stage 11.9): its version, the site's guides and versions, search across guides ──

/** What the reader shows of a docs build: the export's own (contents.json's, its addresses relative to `root`) under
 *  the embed's keys (`opts`, its addresses whole), each address made whole. `unreleased` with no version is `next`. */
export function buildOf(file: BookContents, opts: BookBuild, root: string): BookBuild {
  const whole = (u?: string) => {
    if (!u) return undefined;
    try {
      return new URL(u, root).href;
    } catch {
      return undefined;
    }
  };
  const unreleased = !!(opts.unreleased || file.unreleased);
  const version = opts.version ?? file.version ?? (unreleased ? "next" : undefined);
  return {
    ...(version ? { version } : {}),
    ...(unreleased ? { unreleased } : {}),
    ...(opts.site || file.site ? { site: opts.site ?? whole(file.site) } : {}),
    ...(opts.search || file.search ? { search: opts.search ?? whole(file.search) } : {}),
  };
}

/** The docs site as the kit's `docs` takes it, with where each guide and version is (whole URLs). */
export type SiteDocs = {
  guides: ReaderGuide[];
  guide?: string;
  versions: ReaderVersion[];
  version?: string;
  /** A version of this guide, by id: its folder. */
  versionUrl: Record<string, string>;
  /** A guide, by id: the folder of the version it links to. */
  guideUrl: Record<string, string>;
};

/** A folder URL's path split into its last two names (`articula/next/`) and what comes before them (`/docs/`). */
function tail(url: string): { head: string; tail: string } | null {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const t = `${parts.slice(-2).join("/")}/`;
    return { head: `/${parts.slice(0, -2).join("/")}${parts.length > 2 ? "/" : ""}`, tail: t };
  } catch {
    return null;
  }
}

/** The guides and versions from the site's list (`list`, read from `listUrl`): this export is the guide and version
 *  whose folder is `root`. Each guide links to its newest release (its next from a next build, when it has one).
 *  Without the list, or when it doesn't name this export, the build's version alone, and on a next build the released
 *  docs at the guide's own address (the folder above a next build's). Null when there is nothing to show. */
export function siteDocs(build: BookBuild, list: SiteVersions | null, listUrl: string | undefined, root: string) {
  const whole = (u: string) => {
    try {
      return new URL(u, listUrl).href;
    } catch {
      return "";
    }
  };
  const guides = list && listUrl && Array.isArray(list.guides) ? list.guides : [];
  let own = guides.find((g) => g.versions?.some((v) => whole(v.url) === root));
  let at = own?.versions.find((v) => whole(v.url) === root);
  // a list whose addresses are another host's (a local build of the site, its list written for the live one) names this
  // export by its folder's last two names (`articula/next/`): the guide and version, and the site's own places moved to
  // the host this export is on
  let elsewhere: [string, string] | undefined;
  if (!at)
    for (const g of guides)
      for (const v of g.versions ?? []) {
        const a = tail(whole(v.url)),
          r = tail(root);
        if (!at && a && a.tail === r?.tail && r) {
          own = g;
          at = v;
          elsewhere = [a.head, r.head];
        }
      }
  const here = (u: string) => {
    const w = whole(u);
    if (!elsewhere) return w;
    try {
      const x = new URL(w);
      return x.pathname.startsWith(elsewhere[0])
        ? new URL(elsewhere[1] + x.pathname.slice(elsewhere[0].length), root).href
        : w;
    } catch {
      return w;
    }
  };
  const unreleased = !!(build.unreleased || at?.unreleased);
  const out: SiteDocs = { guides: [], versions: [], versionUrl: {}, guideUrl: {} };
  for (const g of guides) {
    const vs = g.versions ?? [];
    const to = (unreleased && vs.find((v) => v.unreleased)) || vs.find((v) => !v.unreleased) || vs[0];
    out.guides.push({
      id: g.id,
      name: g.name,
      ...(g.app ? { app: g.app } : {}),
      ...(g.icon ? { icon: whole(g.icon) } : {}),
      ...(to ? { version: to.label ?? to.id } : {}),
    });
    if (to) out.guideUrl[g.id] = here(to.url);
  }
  if (own && at) {
    out.guide = own.id;
    out.version = at.id;
    for (const v of own.versions) {
      out.versions.push({
        id: v.id,
        ...(v.label ? { label: v.label } : {}),
        ...(v.note ? { note: v.note } : {}),
        ...(v.unreleased || (v === at && unreleased) ? { unreleased: true } : {}),
      });
      out.versionUrl[v.id] = here(v.url);
    }
  } else if (build.version) {
    out.version = build.version;
    out.versions.push({ id: build.version, ...(unreleased ? { unreleased } : {}) });
    out.versionUrl[build.version] = root;
    if (unreleased) {
      out.versions.push(RELEASED);
      out.versionUrl[RELEASED.id] = new URL("../", root).href;
    }
  }
  return out.versions.length || out.guides.length ? out : null;
}

/** A next build's released docs when the site doesn't list its versions: the guide's own address. */
export const RELEASED: ReaderVersion = { id: "released", label: "newest release" };

/** A result in another guide (the site's merged search), its page's whole URL at the heading found. */
export type OtherHit = { guide: string; id: string; label: string; detail?: string; url: string };

/** The site's merged search (`pages`, read from `searchUrl`) for `q` (two letters at least), leaving out this guide
 *  (`own`) and this export's own pages (under `root`): each page whose title, a heading or its words hold it, the
 *  heading found or the words around it as its detail. */
export function otherHits(
  pages: readonly SearchPage[] | null,
  q: string,
  searchUrl: string,
  root: string,
  own?: string,
  max = 40,
): OtherHit[] {
  const t = q.trim().toLowerCase();
  if (t.length < 2 || !pages) return [];
  const out: OtherHit[] = [];
  for (const p of pages) {
    if (!p.guide || p.guide === own) continue;
    let url: URL;
    try {
      url = new URL(p.url ?? `${pageFile(p.page)}`, searchUrl);
    } catch {
      continue;
    }
    if (url.href.startsWith(root)) continue;
    const found = p.headings?.findIndex((h) => h.toLowerCase().includes(t)) ?? -1;
    const heading = found < 0 ? undefined : p.headings[found];
    const inTitle = p.title.toLowerCase().includes(t);
    const at = p.text?.toLowerCase().indexOf(t) ?? -1;
    if (!inTitle && !heading && at < 0) continue;
    if (heading && !inTitle) url.hash = p.ids?.[found] ?? slug(heading);
    out.push({
      guide: p.guide,
      id: `${p.version ?? ""}:${p.page}`,
      label: p.title,
      detail: inTitle ? undefined : (heading ?? `…${p.text.slice(Math.max(0, at - 30), at + t.length + 40)}…`),
      url: url.href,
    });
    if (out.length >= max) break;
  }
  return out;
}
