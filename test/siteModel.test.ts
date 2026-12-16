// reader.js's pure half (client/reader/siteModel.ts): `?embed`'s keys, a page's file and the page a URL is, the
// contents cut to one chapter, reader.css made a shadow root's, and a docs build's: its version under the embed's keys,
// the site's guides and versions, and the site's merged search.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOf,
  chapterContents,
  contentsPages,
  embedOptions,
  otherHits,
  pageFile,
  pageOfUrl,
  RELEASED,
  rootOf,
  shadowCss,
  siteDocs,
} from "../client/reader/siteModel.ts";
import {
  type BookContents,
  CONTENTS_SCHEMA,
  type ReaderContents,
  type SiteVersions,
  VERSIONS_SCHEMA,
} from "../shared/reader/book.ts";

const ROOT = "https://docs.example.org/simplicial/guide/";

test("?embed's keys: embed, bare, title, icon, chapter", () => {
  assert.deepEqual(embedOptions(""), {
    embed: false,
    bare: false,
    title: undefined,
    icon: undefined,
    chapter: undefined,
  });
  assert.deepEqual(embedOptions("?embed&chapter=stations&title=Rig%20docs&icon=logo.png"), {
    embed: true,
    bare: false,
    title: "Rig docs",
    icon: "logo.png",
    chapter: "stations",
  });
  assert.equal(embedOptions("?embed&bare").bare, true);
  assert.equal(embedOptions("?embed&title=%20").title, undefined, "an empty title is reader.toml's");
  assert.deepEqual(embedOptions("?embed&version=0.4.0&unreleased&site=/v.json&search=s.json"), {
    embed: true,
    bare: false,
    title: undefined,
    icon: undefined,
    chapter: undefined,
    version: "0.4.0",
    unreleased: true,
    site: "/v.json",
    search: "s.json",
  });
});

test("a page's file, and the page a URL is", () => {
  assert.equal(pageFile("stations/wiring"), "stations/wiring.html");
  assert.equal(pageFile("notes/a b"), "notes/a%20b.html");
  assert.deepEqual(pageOfUrl(`${ROOT}stations/wiring.html#ports`, ROOT), { page: "stations/wiring", hash: "#ports" });
  assert.deepEqual(pageOfUrl(`${ROOT}notes/a%20b.html?embed`, ROOT), { page: "notes/a b", hash: "" });
  assert.deepEqual(pageOfUrl(ROOT, ROOT), { page: "index", hash: "" });
  assert.deepEqual(pageOfUrl(`${ROOT}stations/`, ROOT), { page: "stations/index", hash: "" });
  assert.equal(pageOfUrl(`${ROOT}stations/images/rig.png`, ROOT), null, "a file, not a page");
  assert.equal(pageOfUrl("https://docs.example.org/other/page.html", ROOT), null, "out of the export");
  assert.equal(pageOfUrl("https://elsewhere.org/simplicial/guide/x.html", ROOT), null, "another site");
  assert.equal(pageOfUrl("mailto:someone@example.org", ROOT), null);
  assert.deepEqual(
    pageOfUrl(`${ROOT}reader/help.html`, ROOT),
    { page: "reader/help", hash: "" },
    "a note of a folder named reader",
  );
  assert.equal(pageOfUrl(`${ROOT}reader/contents.json`, ROOT), null, "the export's own files are no pages");
  assert.equal(rootOf(`${ROOT}stations/wiring.html?embed`, "../"), ROOT);
  assert.equal(rootOf(`${ROOT}index.html`, ""), ROOT);
});

const CONTENTS: ReaderContents = {
  root: {
    id: "index",
    title: "Rig guide",
    kids: [
      { id: "getting-started", title: "Getting started", number: "1" },
      {
        id: "stations/index",
        title: "Stations",
        number: "2",
        kids: [
          { id: "stations/placing", title: "Placing blocks", number: "2.1" },
          { id: "stations/wiring", title: "Wiring a station", number: "2.2" },
        ],
      },
    ],
  },
  other: [
    { id: "glossary", title: "Glossary" },
    { id: "stations/notes", title: "Bench notes" },
  ],
};

test("chapter: the contents cut to one chapter's folder, its Other pages with it", () => {
  const c = chapterContents(CONTENTS, "stations");
  assert.equal(c.root.id, "stations/index");
  assert.deepEqual(contentsPages(c), ["stations/index", "stations/placing", "stations/wiring", "stations/notes"]);
  assert.equal(chapterContents(CONTENTS, "stations/").root.id, "stations/index");
  assert.equal(chapterContents(CONTENTS, "nowhere"), CONTENTS, "a chapter the contents don't have: all of them");
  assert.equal(chapterContents(CONTENTS, undefined), CONTENTS);
  assert.deepEqual(contentsPages(CONTENTS), [
    "index",
    "getting-started",
    "stations/index",
    "stations/placing",
    "stations/wiring",
    "glossary",
    "stations/notes",
  ]);
});

test("reader.css in a shadow root: :root, html and body are the host; fonts go to the page; urls made whole", () => {
  const css = [
    ':root{--accent:green}:root[data-theme="dark"]{--accent:lime}',
    '@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--x:1}}',
    "html[data-window] .frame>.bar{a:b}html.pb-shooting *{c:d}",
    "html, body, #root{height:100%}body{background:red}body:has(>.morph) .notch{e:f}",
    ".pb-reader-body{overflow:auto}table tbody tr{g:h}.help-html h1{i:j}",
    '@font-face{font-family:Funnel Display;src:url("reader/fonts/f.woff2") format("woff2")}',
    ".x{background:url(data:image/png;base64,AAAA)}.y{mask:url(icons/a.svg)}",
  ].join("");
  const { shadow, fonts } = shadowCss(css, "https://docs.example.org/guide/reader.css");
  assert.equal(
    fonts,
    '@font-face{font-family:Funnel Display;src:url("https://docs.example.org/guide/reader/fonts/f.woff2") format("woff2")}',
  );
  assert.ok(!shadow.includes("@font-face"));
  for (const want of [
    ":host{--accent:green}",
    ':host([data-theme="dark"]){--accent:lime}',
    ':host(:not([data-theme="light"])){--x:1}',
    ":host([data-window]) .frame>.bar{a:b}",
    ":host(.pb-shooting) *{c:d}",
    ":host, :host, #root{height:100%}",
    ":host{background:red}",
    ":host:has(>.morph) .notch{e:f}",
    ".pb-reader-body{overflow:auto}",
    "table tbody tr{g:h}",
    ".help-html h1{i:j}",
    ".x{background:url(data:image/png;base64,AAAA)}",
    ".y{mask:url(https://docs.example.org/guide/icons/a.svg)}",
  ])
    assert.ok(shadow.includes(want), `${want} in\n${shadow}`);
});

const FILE = (o: Partial<BookContents> = {}): BookContents => ({
  schema: CONTENTS_SCHEMA,
  contents: { root: { id: "index", title: "Rig guide" } },
  ...o,
});

test("a docs build: the export's own, under the embed's keys, its addresses whole", () => {
  assert.deepEqual(buildOf(FILE(), {}, ROOT), {});
  assert.deepEqual(
    buildOf(FILE({ version: "0.4.0", site: "../versions.json", search: "/_hub/search.json" }), {}, ROOT),
    {
      version: "0.4.0",
      site: "https://docs.example.org/simplicial/versions.json",
      search: "https://docs.example.org/_hub/search.json",
    },
  );
  assert.deepEqual(buildOf(FILE({ unreleased: true }), {}, ROOT), { version: "next", unreleased: true });
  assert.deepEqual(
    buildOf(
      FILE({ version: "0.4.0", site: "v.json" }),
      { version: "0.5.0", unreleased: true, site: "https://x.org/v.json" },
      ROOT,
    ),
    { version: "0.5.0", unreleased: true, site: "https://x.org/v.json" },
  );
});

const SITE = "https://docs.example.org/versions.json";
const LIST: SiteVersions = {
  schema: VERSIONS_SCHEMA,
  guides: [
    {
      id: "simplicial",
      name: "Simplicial",
      versions: [
        { id: "next", unreleased: true, url: "simplicial/next/" },
        { id: "0.4.0", note: "newest", url: "simplicial/guide/" },
        { id: "0.3.1", note: "older site", url: "https://docs.example.org/simplicial/0.3.1/" },
      ],
    },
    {
      id: "julix",
      name: "Julix",
      versions: [
        { id: "next", unreleased: true, url: "julix/next/" },
        { id: "0.3.0", url: "julix/0.3.0/" },
      ],
    },
    { id: "develop", name: "Developers", app: "paperboat", icon: "dev.png", versions: [{ id: "0.1.0", url: "dev/" }] },
  ],
};

test("the site's guides and versions: this export found by its folder, each guide at the version it links to", () => {
  const d = siteDocs({ version: "0.4.0" }, LIST, SITE, ROOT)!;
  assert.equal(d.guide, "simplicial");
  assert.equal(d.version, "0.4.0");
  assert.deepEqual(d.versions, [
    { id: "next", unreleased: true },
    { id: "0.4.0", note: "newest" },
    { id: "0.3.1", note: "older site" },
  ]);
  assert.deepEqual(d.guides, [
    { id: "simplicial", name: "Simplicial", version: "0.4.0" },
    { id: "julix", name: "Julix", version: "0.3.0" },
    { id: "develop", name: "Developers", app: "paperboat", icon: "https://docs.example.org/dev.png", version: "0.1.0" },
  ]);
  assert.equal(d.versionUrl.next, "https://docs.example.org/simplicial/next/");
  assert.equal(d.versionUrl["0.3.1"], "https://docs.example.org/simplicial/0.3.1/");
  assert.equal(d.guideUrl.julix, "https://docs.example.org/julix/0.3.0/");

  // from a next build, a guide links to its next when it has one
  const n = siteDocs({ version: "next", unreleased: true }, LIST, SITE, "https://docs.example.org/simplicial/next/")!;
  assert.equal(n.version, "next");
  assert.equal(n.guideUrl.julix, "https://docs.example.org/julix/next/");
  assert.equal(n.guideUrl.develop, "https://docs.example.org/dev/");
  assert.equal(n.guides[1].version, "next");
});

test("a list written for another host still names this export, by its folder's last names; its places are on this host", () => {
  const local = "http://localhost:8000/preview/simplicial/next/";
  const d = siteDocs({ version: "next", unreleased: true }, LIST, SITE, local)!;
  assert.equal(d.guide, "simplicial", "the guide's own name, once");
  assert.equal(d.version, "next");
  assert.deepEqual(
    d.versions.map((v) => v.id),
    ["next", "0.4.0", "0.3.1"],
    "every version of the list, not next alone",
  );
  assert.equal(d.versionUrl["0.4.0"], "http://localhost:8000/preview/simplicial/guide/");
  assert.equal(d.versionUrl["0.3.1"], "http://localhost:8000/preview/simplicial/0.3.1/");
  assert.equal(d.guideUrl.julix, "http://localhost:8000/preview/julix/next/");
  // the same under a prefix on the live host
  const live = "https://docs.example.org/docs/simplicial/next/";
  const abs: SiteVersions = {
    schema: VERSIONS_SCHEMA,
    guides: [
      {
        id: "simplicial",
        name: "Simplicial",
        versions: [
          { id: "next", unreleased: true, url: "https://paperboatlab.org/docs/simplicial/next/" },
          { id: "0.4.0", url: "https://paperboatlab.org/docs/simplicial/0.4.0/" },
        ],
      },
    ],
  };
  const a = siteDocs({ version: "next", unreleased: true }, abs, "https://paperboatlab.org/docs/versions.json", live)!;
  assert.equal(a.guide, "simplicial");
  assert.deepEqual(
    a.versions.map((v) => v.id),
    ["next", "0.4.0"],
  );
  assert.equal(a.versionUrl["0.4.0"], "https://docs.example.org/docs/simplicial/0.4.0/");
});

test("without the site's list, or not in it: the build's version alone, a next build's released docs above it", () => {
  assert.equal(siteDocs({}, null, undefined, ROOT), null, "nothing to show");
  assert.deepEqual(siteDocs({ version: "0.4.0" }, null, undefined, ROOT), {
    guides: [],
    versions: [{ id: "0.4.0" }],
    version: "0.4.0",
    versionUrl: { "0.4.0": ROOT },
    guideUrl: {},
  });
  const n = siteDocs({ version: "next", unreleased: true }, LIST, SITE, "https://elsewhere.org/rig/next/")!;
  assert.equal(n.guide, undefined, "not in the list");
  assert.equal(n.guides.length, 3, "the guides still listed");
  assert.deepEqual(n.versions, [{ id: "next", unreleased: true }, RELEASED]);
  assert.equal(n.versionUrl.released, "https://elsewhere.org/rig/");
});

test("search across guides: other guides' pages holding the words, this guide's and this export's left out", () => {
  const SEARCH = "https://docs.example.org/_hub/search.json";
  const pages = [
    {
      guide: "simplicial",
      version: "0.4.0",
      page: "a",
      title: "Wiring",
      headings: [],
      text: "wire it",
      url: "../simplicial/guide/a.html",
    },
    {
      guide: "julix",
      version: "0.3.0",
      page: "wire",
      title: "Wires in Julix",
      headings: [],
      text: "",
      url: "../julix/0.3.0/wire.html",
    },
    {
      guide: "julix",
      version: "0.3.0",
      page: "plots",
      title: "Plots",
      headings: ["Wiring a plot"],
      ids: ["wiring-a-plot-2"],
      text: "",
      url: "../julix/0.3.0/plots.html",
    },
    { guide: "develop", page: "x", title: "Building", headings: [], text: "Each wire of the build is a step." },
    { page: "nobody", title: "Wire", headings: [], text: "" },
  ];
  assert.deepEqual(otherHits(pages, "w", SEARCH, ROOT), [], "two letters at least");
  assert.deepEqual(otherHits(pages, "WIR", SEARCH, ROOT, "simplicial"), [
    {
      guide: "julix",
      id: "0.3.0:wire",
      label: "Wires in Julix",
      detail: undefined,
      url: "https://docs.example.org/julix/0.3.0/wire.html",
    },
    {
      guide: "julix",
      id: "0.3.0:plots",
      label: "Plots",
      detail: "Wiring a plot",
      url: "https://docs.example.org/julix/0.3.0/plots.html#wiring-a-plot-2",
    },
    {
      guide: "develop",
      id: ":x",
      label: "Building",
      detail: "…Each wire of the build is a step.…",
      url: "https://docs.example.org/_hub/x.html",
    },
  ]);
  // with no guide of its own (not in the site's list), its own pages are still left out by their folder
  assert.deepEqual(
    otherHits(pages, "wir", SEARCH, ROOT).map((h) => h.id),
    ["0.3.0:wire", "0.3.0:plots", ":x"],
  );
});
