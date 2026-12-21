// The site export (malachite#323): a fixture guide exported to a folder, its files compared to the list the plan
// lays out; every link and picture in it resolves to a file of the export; each page reads without script (the
// contents, previous and next as links); Other pages hidden by the hub left out; a folder in the hub, or one with
// files no export made, refused, and the last export replaced; `paperboat hub site` gives the same folder. Needs the
// build's renderer (dist/render.js), as reader.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { Hub, type HubError } from "../server/hub.ts";
import { Index } from "../server/noteIndex.ts";
import { RENDER_JS } from "../server/reader.ts";
import { Sessions } from "../server/sessions.ts";
import { exportSite, MARK, relUrl } from "../server/site.ts";
import { tempDir } from "./browser.ts";

const skip = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const GUIDE: Record<string, string | Buffer> = {
  ".paperboat/hub.toml": 'id = "h_sitetest"\nname = "Rig hub"\nschema = 3\n',
  ".paperboat/reader.toml": 'title = "Rig guide"\nicon = "pictures/mark.png"\n',
  "index.md": "# Rig guide\n\nRead this first.\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
  "getting-started.md":
    "---\nhelp: [rig.panel.start, 'rig.dialog.run#First run']\n---\n# Getting started\n\n## Install\n\nInstall it.\n\n## First run\n\nSee [[stations/wiring|the wiring]] and [[glossary]].\n\n```julia\nx = 1 + 1\n```\n",
  "stations/index.md": "# Stations\n\nA station is one rig.\n\n```toctree\n[[placing]]\n[[wiring]]\n```\n",
  "stations/placing.md": "# Placing blocks\n\nDrag a block in.\n\n![[stations/images/rig photo.png|The rig]]\n",
  "stations/wiring.md":
    "# Wiring a station\n\n## Ports\n\nA port takes one flange coupling. Back to [[index|the start]]; the [[data/raw.csv|raw data]].\n",
  "stations/images/rig photo.png": PNG,
  "pictures/mark.png": PNG,
  "glossary.md": "# Glossary\n\nPort: where a wire goes.\n",
  "data/raw.csv": "t,x\n0,1\n",
  "drafts/unused.png": PNG,
};
const PAGES = [
  "index.html",
  "getting-started.html",
  "stations/index.html",
  "stations/placing.html",
  "stations/wiring.html",
  "glossary.html",
];
const READER = ["reader.js", "reader.css", "reader/fonts/sans.woff2"];
const EXPECTED = [
  ...PAGES,
  ...READER,
  "stations/images/rig photo.png",
  "reader/contents.json",
  "reader/search.json",
  "reader/help.json",
  "help/rig.panel.start.html",
  "help/rig.dialog.run.html",
  "reader/icon.png",
  "README.txt",
].sort();

function guide(dir: string, files = GUIDE) {
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  return dir;
}
/** What the build's site entry gives (stage 7's reader.js), stood in for. */
function dist(dir: string) {
  for (const f of READER) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), `/* ${f} */`);
  }
  fs.writeFileSync(path.join(dir, "reader.js.map"), "{}");
  return dir;
}
function open(root: string) {
  const hub = new Hub(root),
    index = new Index(hub);
  index.build();
  const sessions = new Sessions(
    hub,
    new Control(path.join(root, "none.sock"), false),
    () => {},
    (l, f) => index.resolve(l, f),
  );
  return { hub, index, sessions };
}
/** Every file in `dir`, as relative paths. */
const filesIn = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .sort();

test("relUrl: from a page to a file, each name encoded", () => {
  assert.equal(relUrl("index.html", "stations/wiring.html"), "stations/wiring.html");
  assert.equal(relUrl("stations/wiring.html", "index.html"), "../index.html");
  assert.equal(relUrl("a/b/c.html", "a/x y.png"), "../x%20y.png");
  assert.equal(relUrl("a/b.html", "a/c.html"), "c.html");
});

test("the export is the same with the hub's views in .paperboat/views (and in views/, where one is left): they go out in neither", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-site-views-");
  const out = path.join(tmp, "site"),
    plain = guide(path.join(tmp, "plain"));
  const withViews = guide(path.join(tmp, "with-views"), {
    ...GUIDE,
    ".paperboat/views/board.toml": 'name = "Board"\nshow = "board"\n',
    "views/left.toml": 'name = "Left"\n',
  });
  const r = await exportSite(open(plain), path.join(tmp, "a"), dist(path.join(tmp, "dist-a")));
  const s = await exportSite(open(withViews), out, dist(path.join(tmp, "dist-b")));
  assert.deepEqual(s.files, r.files);
  assert.ok(!filesIn(out).some((f) => /board\.toml|left\.toml|views/.test(f)));
});

test("the export: its files, links that resolve, pages that read without script", { skip }, async () => {
  const tmp = tempDir("malachite-site-");
  const root = guide(path.join(tmp, "hub")),
    out = path.join(tmp, "site");
  const r = await exportSite(open(root), out, dist(path.join(tmp, "dist")));
  assert.equal(r.pages, 6);
  assert.deepEqual(filesIn(out), [...EXPECTED, MARK].sort());
  assert.deepEqual(r.files, EXPECTED);
  // nothing else of the hub: not .paperboat/, not a file no page shows (a link to one is no link out)
  assert.ok(!fs.existsSync(path.join(out, ".paperboat")));
  assert.ok(!fs.existsSync(path.join(out, "data/raw.csv")) && !fs.existsSync(path.join(out, "drafts")));

  for (const p of PAGES) {
    const html = fs.readFileSync(path.join(out, p), "utf8");
    // every href and src is a file of the export (or the web)
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
      if (/^(https?:|mailto:|data:|#)/.test(url)) continue;
      const file = decodeURIComponent(url.split("#")[0]);
      assert.ok(fs.existsSync(path.join(out, path.dirname(p), file)), `${p}: ${url} resolves`);
    }
    // read without script: the only script is reader.js, the note is in the page, the contents are links
    assert.deepEqual(
      [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]),
      [`<script type="module" src="${"../".repeat(p.split("/").length - 1)}reader.js">`],
    );
    assert.match(html, /<article class="doc reader-doc" data-page="[^"]+">\n<h1>/);
    assert.match(html, /<meta name="malachite-reader" content="(\.\.\/)*">/);
    assert.match(html, /<nav class="site-contents" aria-label="Contents">.*<a href=/s);
  }
  const wiring = fs.readFileSync(path.join(out, "stations/wiring.html"), "utf8");
  assert.match(wiring, /<h2 id="ports">Ports<\/h2>/, "headings carry ids");
  assert.match(wiring, /<a rel="prev" href="placing.html"><small>Previous<\/small> Placing blocks<\/a>/);
  assert.ok(!/rel="next"/.test(wiring), "the last page has no next");
  assert.match(wiring, /href="\.\.\/index.html">the start<\/a>/);
  assert.match(wiring, /<a class="wl" data-wl="data\/raw.csv">raw data<\/a>/, "a file no page shows: no link out");
  assert.match(wiring, /page 5 of 5/);
  assert.match(wiring, /<title>Wiring a station · Rig guide<\/title>/);
  const placing = fs.readFileSync(path.join(out, "stations/placing.html"), "utf8");
  assert.match(placing, /src="images\/rig%20photo.png"/);
  const start = fs.readFileSync(path.join(out, "index.html"), "utf8");
  assert.match(start, /<a rel="next" href="getting-started.html">/);
  assert.match(start, /<img src="reader\/icon.png"/, "the hub's icon in the bar");
  const glossary = fs.readFileSync(path.join(out, "glossary.html"), "utf8");
  assert.ok(!/class="site-pn"/.test(glossary), "an Other page has no previous and next");

  // the reader's data
  const contents = JSON.parse(fs.readFileSync(path.join(out, "reader/contents.json"), "utf8"));
  assert.equal(contents.schema, "malachite-reader-contents/1");
  assert.equal(contents.title, "Rig guide");
  assert.equal(contents.icon, "reader/icon.png");
  assert.deepEqual(
    contents.contents.root.kids.map((k: { id: string }) => k.id),
    ["getting-started", "stations/index"],
  );
  assert.deepEqual(
    contents.contents.other.map((k: { id: string }) => k.id),
    ["glossary"],
  );
  const search = JSON.parse(fs.readFileSync(path.join(out, "reader/search.json"), "utf8"));
  assert.equal(search.schema, "malachite-reader-search/1");
  assert.deepEqual(search.pages.map((p: { page: string }) => p.page).sort(), PAGES.map((p) => p.slice(0, -5)).sort());
  const help = JSON.parse(fs.readFileSync(path.join(out, "reader/help.json"), "utf8"));
  assert.deepEqual(help, {
    schema: "malachite-reader-help/1",
    help: { "rig.panel.start": "getting-started", "rig.dialog.run": "getting-started#first-run" },
  });
  assert.match(fs.readFileSync(path.join(out, "getting-started.html"), "utf8"), /<h2 id="first-run">First run<\/h2>/);
});

test("a docs build: its version and unreleased in contents.json, the banner read without script, search's url", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-site-");
  const root = guide(path.join(tmp, "hub"));
  const read = (d: string, f: string) => fs.readFileSync(path.join(d, f), "utf8");

  // a release: its version, the site's versions and search; no banner
  const rel = path.join(tmp, "0.4.0");
  await exportSite(open(root), rel, path.join(tmp, "no-dist"), {
    version: "0.4.0",
    site: "/docs/versions.json",
    search: "../../_hub/search.json",
  });
  const c = JSON.parse(read(rel, "reader/contents.json"));
  assert.deepEqual(
    [c.version, c.unreleased, c.site, c.search],
    ["0.4.0", undefined, "/docs/versions.json", "../../_hub/search.json"],
  );
  const wiring = read(rel, "stations/wiring.html");
  assert.match(wiring, /<span>0\.4\.0 · page 5 of 5<\/span>/, "the foot names the version");
  assert.ok(!/Unreleased/.test(wiring));
  const search = JSON.parse(read(rel, "reader/search.json"));
  assert.equal(search.schema, "malachite-reader-search/1");
  const w = search.pages.find((p: { page: string }) => p.page === "stations/wiring");
  assert.deepEqual([w.version, w.url, w.guide], ["0.4.0", "stations/wiring.html", undefined]);

  // next: unreleased, the version `next` when none is given; every page says so without script, on the kit's token
  const next = path.join(tmp, "next");
  await exportSite(open(root), next, path.join(tmp, "no-dist"), { unreleased: true });
  const n = JSON.parse(read(next, "reader/contents.json"));
  assert.deepEqual([n.version, n.unreleased], ["next", true]);
  for (const p of PAGES) {
    const html = read(next, p);
    const up = "../".repeat(p.split("/").length - 1);
    assert.match(
      html,
      new RegExp(
        `<div class="example-banner pb-reader-unreleased site-unreleased" role="note" aria-label="Unreleased"><p><b>Unreleased\\.</b> These docs follow Rig guide's main branch, ahead of its next release\\.</p><a class="key sm" href="${up}\\.\\./">The released docs</a></div>`,
      ),
      p,
    );
  }
  assert.match(read(next, "stations/wiring.html"), /next · page 5 of 5/);
  assert.equal(JSON.parse(read(next, "reader/search.json")).pages[0].version, "next");
});

test("Other pages hidden by the hub are left out", { skip }, async () => {
  const tmp = tempDir("malachite-site-");
  const root = guide(path.join(tmp, "hub"), {
    ...GUIDE,
    ".paperboat/reader.toml": 'other_pages = "hidden"\n',
  });
  const out = path.join(tmp, "site");
  const r = await exportSite(open(root), out, path.join(tmp, "no-dist"));
  assert.equal(r.pages, 5);
  assert.ok(!fs.existsSync(path.join(out, "glossary.html")));
  const search = JSON.parse(fs.readFileSync(path.join(out, "reader/search.json"), "utf8"));
  assert.ok(!search.pages.some((p: { page: string }) => p.page === "glossary"));
  assert.ok(!/Other pages/.test(fs.readFileSync(path.join(out, "index.html"), "utf8")));
  // a link to a hidden page is no link out
  assert.match(
    fs.readFileSync(path.join(out, "getting-started.html"), "utf8"),
    /<a class="wl" data-wl="glossary.md">glossary<\/a>/,
  );
  // no reader.toml title: the hub's name, Malachite's mark (no icon)
  const contents = JSON.parse(fs.readFileSync(path.join(out, "reader/contents.json"), "utf8"));
  assert.equal(contents.title, undefined);
  assert.ok(!fs.existsSync(path.join(out, "reader/icon.png")));
  assert.match(fs.readFileSync(path.join(out, "index.html"), "utf8"), /<title>Rig guide · Rig hub<\/title>/);
});

test("a link to another page's heading: an href with its #heading; the check fails on no page or no heading", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-site-");
  const root = guide(path.join(tmp, "hub"), {
    ...GUIDE,
    "glossary.md":
      "# Glossary\n\nSee [ports](stations/wiring.md#ports), [no heading](stations/wiring.md#nowhere) and [no page](stations/gone.md#ports).\n",
  });
  const out = path.join(tmp, "site");
  const r = await exportSite(open(root), out, dist(path.join(tmp, "dist")));
  const html = fs.readFileSync(path.join(out, "glossary.html"), "utf8");
  assert.match(html, /<a class="wl" data-wl="stations\/wiring.md#ports" href="stations\/wiring.html#ports">ports<\/a>/);
  const said = r.problems.filter((p) => p.level === "error").map((p) => `${p.kind} ${p.note}: ${p.message}`);
  assert.ok(
    said.some((s) => s.startsWith("link-to-heading glossary.md: stations/wiring.md#nowhere")),
    said.join("\n"),
  );
  assert.ok(
    said.some((s) => s.startsWith("link-to-nothing glossary.md: stations/gone.md#ports")),
    said.join("\n"),
  );
  assert.ok(!said.some((s) => s.includes("wiring.md#ports")), said.join("\n"));
});

test("the folder: never in the hub, never one with files no export made; the last export replaced", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-site-");
  const root = guide(path.join(tmp, "hub")),
    o = open(root);
  for (const inside of [root, path.join(root, "site")])
    await assert.rejects(
      exportSite(o, inside),
      (e: HubError) => e.status === 409 && /is inside Rig hub/.test(e.message),
    );
  const mine = path.join(tmp, "mine");
  fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine, "notes.txt"), "mine");
  await assert.rejects(
    exportSite(o, mine),
    (e: HubError) => e.status === 409 && /holds files no export made/.test(e.message),
  );
  assert.equal(fs.readFileSync(path.join(mine, "notes.txt"), "utf8"), "mine");

  const out = path.join(tmp, "site");
  await exportSite(o, out, path.join(tmp, "no-dist"));
  assert.ok(fs.existsSync(path.join(out, "glossary.html")));
  fs.writeFileSync(path.join(out, "CNAME"), "docs.example.org"); // added beside the export: kept
  fs.rmSync(path.join(root, "glossary.md"));
  o.index.build();
  await exportSite(o, out, path.join(tmp, "no-dist"));
  assert.ok(!fs.existsSync(path.join(out, "glossary.html")), "a page gone from the hub is gone from the export");
  assert.equal(fs.readFileSync(path.join(out, "CNAME"), "utf8"), "docs.example.org");
  // a mark with no list (an older or damaged one): the folder is all the export's, replaced whole
  fs.writeFileSync(path.join(out, MARK), "");
  await exportSite(o, out, path.join(tmp, "no-dist"));
  assert.ok(!fs.existsSync(path.join(out, "CNAME")));
  assert.ok(fs.existsSync(path.join(out, "stations/wiring.html")));
});

test("paperboat hub site gives the same folder", { skip }, async () => {
  const tmp = tempDir("malachite-site-");
  const root = guide(path.join(tmp, "hub")),
    home = path.join(tmp, "home");
  fs.mkdirSync(home);
  const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
  const cli = (...a: string[]) =>
    spawnSync(bin, ["hub", ...a], { env: { ...process.env, PAPERBOAT_HOME: home, HOME: home }, encoding: "utf8" });
  assert.equal(cli("add", root).status, 0);
  const viaCli = path.join(tmp, "cli-site"),
    r = cli("site", "Rig hub", viaCli, "--json");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).pages, 6);
  const direct = path.join(tmp, "site");
  await exportSite(open(root), direct, path.join(tmp, "no-dist"));
  // the same pages and data (the build's reader.js, its fonts and mark, when there is one, are in the CLI's only)
  const pagesOf = (d: string) => filesIn(d).filter((f) => !READER.includes(f) && !/^reader\/(fonts|marks)\//.test(f));
  assert.deepEqual(
    pagesOf(viaCli).filter((f) => f !== MARK),
    pagesOf(direct).filter((f) => f !== MARK),
  );
  for (const f of PAGES)
    assert.equal(fs.readFileSync(path.join(viaCli, f), "utf8"), fs.readFileSync(path.join(direct, f), "utf8"), f);
  // a docs build's keys, wherever they sit; a key without its value is refused
  const docs = path.join(tmp, "docs-site");
  const d = cli(
    "site",
    "--version",
    "0.5.0",
    "Rig hub",
    docs,
    "--unreleased",
    "--site",
    "/v.json",
    "--search",
    "/s.json",
  );
  assert.equal(d.status, 0, d.stderr);
  assert.deepEqual(
    (({ version, unreleased, site, search }) => ({ version, unreleased, site, search }))(
      JSON.parse(fs.readFileSync(path.join(docs, "reader/contents.json"), "utf8")),
    ),
    { version: "0.5.0", unreleased: true, site: "/v.json", search: "/s.json" },
  );
  const bad = cli("site", "Rig hub", docs, "--version");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /which version\? paperboat hub site --version <version>/);
  // refused: in the hub, said as the CLI says it
  const no = cli("site", "Rig hub", path.join(root, "out"));
  assert.equal(no.status, 2);
  assert.match(no.stderr, /^paperboat hub: .* is inside Rig hub/);
});
