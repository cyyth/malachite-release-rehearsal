// Malachite reader's GET routes over a fixture hub: the contents in the kit's shape (contents.json's), a page rendered
// with its headings' ids and its links to pages, search's words, Other pages listed and hidden, and nothing but GETs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { RENDER_JS } from "../server/reader.ts";
import { readerRoutes } from "../server/routes/readerRoutes.ts";
import { bookContents, githubSlug, searchPage, slug, withHeadingIds } from "../shared/reader/book.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.PAPERBOAT_HOME = tmp("book-pb-");
const built = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";

/** A small guide: the start note, a chapter with two pages, a page, and a note in no toctree. */
function guideHub(): string {
  const root = tmp("book-hub-");
  const files: Record<string, string> = {
    ".paperboat/hub.toml": 'id = "h_book"\nname = "Rig guide"\nschema = 3\n',
    "index.md": "# Rig guide\n\nRead this first.\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
    "getting-started.md":
      "# Getting started\n\n## Install\n\nInstall it.\n\n## First run\n\nSee [[stations/wiring]].\n",
    "stations/index.md": "# Stations\n\nA station is one rig.\n\n```toctree\n[[placing]]\n[[wiring]]\n```\n",
    "stations/placing.md": "# Placing blocks\n\nDrag a block in.\n",
    "stations/wiring.md": "# Wiring a station\n\n## Ports\n\nA **port** takes one wire.\n\n## Ports\n\nAgain.\n",
    "glossary.md": "# Glossary\n\nPort: where a wire goes.\n",
  };
  for (const [p, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), t);
  }
  return root;
}

test("headings get ids for On this page; a page's words for search", () => {
  assert.equal(slug("Wiring a station!"), "wiring-a-station");
  const { html, headings } = withHeadingIds(
    "<h1>T</h1><h2>Ports</h2><p>x</p><h3>A <em>b</em> &amp; c</h3><h2>Ports</h2>",
  );
  assert.equal(
    html,
    '<h1>T</h1><h2 id="ports">Ports</h2><p>x</p><h3 id="a-b-c"><span id="a-b--c"></span>A <em>b</em> &amp; c</h3><h2 id="ports-2"><span id="ports-1"></span>Ports</h2>',
  );
  assert.deepEqual(headings, [
    { id: "ports", text: "Ports", level: 2 },
    { id: "a-b-c", text: "A b & c", level: 3 },
    { id: "ports-2", text: "Ports", level: 2 },
  ]);
  assert.deepEqual(
    searchPage("a/b.md", "B", "# B\n\n## Ports\n\nA **port**, see [[wiring|the wiring]].\n\n```julia\nx = 1\n```\n"),
    { page: "a/b", title: "B", headings: ["Ports"], ids: ["ports"], text: "Ports A port , see the wiring. x = 1" },
  );
});

test("a fence closes at a fence as long as its opening and nothing after it: a longer one holds a shorter example", () => {
  const body =
    "## A\n\n````md\n```sh\n## not a heading\n```\n## nor this\n```` trailing\nstill code\n````\n\n## B\n\n~~~\n```\n## in tildes\n~~~\n\n## C\n";
  const sp = searchPage("f.md", "F", body);
  assert.deepEqual(sp.headings, ["A", "B", "C"]);
  assert.deepEqual(sp.ids, ["a", "b", "c"]);
  assert.ok(sp.text.includes("not a heading") && sp.text.includes("still code"), "code words are searchable");
  // a toctree block of four backticks, holding three, ends at the four
  const t = searchPage("t.md", "T", "````toctree\n[[a]]\n```\n[[b]]\n````\n\n## After\n\nwords\n");
  assert.equal(t.text, "After words");
  assert.deepEqual(t.headings, ["After"]);
});

test("search's headings carry the ids the page gives them: duplicates, links, code, and none inside a fence", () => {
  const body =
    "# T\n\n## Ports\n\n```sh\n## not a heading\n```\n\n### The [[wiring|wiring]] and `code` ###\n\n## Ports\n\n#### See [x](https://e.org/)\n";
  const sp = searchPage("t.md", "T", body);
  assert.deepEqual(sp.headings, ["Ports", "The wiring and code", "Ports", "See x"]);
  assert.deepEqual(sp.ids, ["ports", "the-wiring-and-code", "ports-2", "see-x"]);
  // the page's own HTML gives the same ids
  const html =
    "<h1>T</h1><h2>Ports</h2><h3>The <a>wiring</a> and <code>code</code></h3><h2>Ports</h2><h4>See <a>x</a></h4>";
  assert.deepEqual(
    withHeadingIds(html).anchors.map((a) => a.id),
    sp.ids,
  );
});

test("a heading with a key role: search's words and ids are the page's", () => {
  const sp = searchPage("t.md", "T", "# T\n\n## Run with {kbd}`Ctrl Shift Enter`\n\n## Pick {menu}`Edit > Undo`\n");
  assert.deepEqual(sp.headings, ["Run with Ctrl Shift Enter", "Pick Edit > Undo"]);
  const html =
    '<h1>T</h1><h2>Run with <span class="keys"><kbd class="kbd">Ctrl</kbd><span class="role-sep">+</span><kbd class="kbd">Shift</kbd><span class="role-sep">+</span><kbd class="kbd">Enter</kbd></span></h2>' +
    '<h2>Pick <span class="menu-path"><span class="kbd role-item">Edit</span><span class="role-sep">›</span><span class="kbd role-item">Undo</span></span></h2>';
  assert.deepEqual(
    withHeadingIds(html).anchors.map((a) => a.id),
    sp.ids,
  );
});

test("every heading level has an id; GitHub's id answers too where it differs from ours", () => {
  const { html, headings, anchors, aliases } = withHeadingIds(
    "<h2>Read-only projects: examples (pb#85)</h2><h4>A deep one</h4><h5>Deeper</h5><h4>A deep one</h4><h2>Plain</h2>",
  );
  assert.equal(
    html,
    '<h2 id="read-only-projects-examples-pb-85"><span id="read-only-projects-examples-pb85"></span>Read-only projects: examples (pb#85)</h2>' +
      '<h4 id="a-deep-one">A deep one</h4><h5 id="deeper">Deeper</h5><h4 id="a-deep-one-2"><span id="a-deep-one-1"></span>A deep one</h4><h2 id="plain">Plain</h2>',
  );
  assert.deepEqual(
    headings.map((h) => h.id),
    ["read-only-projects-examples-pb-85", "plain"],
    "On this page keeps h2 and h3",
  );
  assert.deepEqual(
    anchors.map((a) => [a.level, a.id]),
    [
      [2, "read-only-projects-examples-pb-85"],
      [4, "a-deep-one"],
      [5, "deeper"],
      [4, "a-deep-one-2"],
      [2, "plain"],
    ],
  );
  assert.deepEqual(aliases, ["read-only-projects-examples-pb85", "a-deep-one-1"]);
  assert.equal(githubSlug("A (B), c_d: e-f!"), "a-b-c_d-e-f");
});

test("a heading's id never depends on the aliases: Ports, Ports, Ports 1 keep ports, ports-2, ports-1", () => {
  const { html, anchors, aliases } = withHeadingIds("<h2>Ports</h2><h2>Ports</h2><h2>Ports 1</h2><h3>Ports 1</h3>");
  assert.deepEqual(
    anchors.map((a) => a.id),
    ["ports", "ports-2", "ports-1", "ports-1-2"],
  );
  // GitHub's ports-1 (the second "Ports") is the third heading's own id here, so it is no alias; its ports-1-1 is free
  assert.deepEqual(aliases, ["ports-1-1"]);
  assert.ok(html.includes('<h2 id="ports-2">Ports'));
  assert.ok(html.includes('<h2 id="ports-1">Ports 1'));
  // where an alias is free, it is added after every heading has its own
  const free = withHeadingIds("<h2>A (b)</h2><h2>A (b)</h2>");
  assert.deepEqual(
    free.anchors.map((a) => a.id),
    ["a-b", "a-b-2"],
  );
  assert.deepEqual(free.aliases, ["a-b-1"]);
});

test("search leaves a toctree block's lines out of a page's words, and keeps its heading and other code", () => {
  const page = searchPage(
    "guides/index.md",
    "Guides",
    "# Guides\n\n## Write\n\nPick one.\n\n```toctree\n[[guides/use-the-console]]\n[[guides/run-code]]\n```\n\n~~~toctree\n[[guides/x]]\n~~~\n\n```julia\nconsole = 1\n```\n",
  );
  assert.equal(page.text, "Write Pick one. console = 1");
  assert.deepEqual(page.headings, ["Write"]);
});

test("the reader's routes are GETs only: the page can't change the hub", () => {
  for (const r of Object.keys(readerRoutes)) assert.match(r, /^GET \/api\/reader\//);
});

test("contents, a page, search; Other pages listed, then hidden", { skip: built }, async () => {
  const root = guideHub();
  const { server } = serve(root, 0, new Control(path.join(root, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const get = (url: string) =>
    fetch(`http://127.0.0.1:${port}${url}`).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    // stage 8's contents, in the kit's shape (contents.json's) as the reader page makes it
    const c = await get("/api/reader/contents");
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const book = bookContents(c.json, { hub: "Rig guide", other: "listed" });
    assert.equal(book.schema, "malachite-reader-contents/1");
    assert.equal(book.title, undefined, "no reader.toml: the default bar");
    assert.deepEqual(book.contents.root, {
      id: "index",
      title: "Rig guide",
      path: "index.md",
      kids: [
        { id: "getting-started", title: "Getting started", path: "getting-started.md", number: "1" },
        {
          id: "stations/index",
          title: "Stations",
          path: "stations/index.md",
          number: "2",
          kids: [
            { id: "stations/placing", title: "Placing blocks", path: "stations/placing.md", number: "2.1" },
            { id: "stations/wiring", title: "Wiring a station", path: "stations/wiring.md", number: "2.2" },
          ],
        },
      ],
    });
    assert.deepEqual(book.contents.other, [{ id: "glossary", title: "Glossary", path: "glossary.md" }]);
    assert.equal(bookContents(c.json, { hub: "x", other: "hidden", title: "T" }).contents.other, undefined);
    assert.equal(bookContents(c.json, { hub: "x", other: "hidden", title: "T" }).title, "T");

    const p = await get("/api/reader/page?page=getting-started");
    assert.equal(p.status, 200, JSON.stringify(p.json));
    assert.equal(p.json.title, "Getting started");
    assert.deepEqual(
      p.json.headings.map((h: { id: string }) => h.id),
      ["install", "first-run"],
    );
    assert.match(p.json.html, /<h2 id="install">Install<\/h2>/);
    assert.match(p.json.html, /data-wl="stations\/wiring\.md" href="\?page=stations%2Fwiring"/, "a link to a page");
    assert.equal((await get("/api/reader/page?page=glossary")).status, 200, "an Other page, listed");
    assert.equal((await get("/api/reader/page?page=nothing")).status, 404);

    const s = await get("/api/reader/search");
    assert.equal(s.json.schema, "malachite-reader-search/1");
    assert.deepEqual(
      s.json.pages.map((x: { page: string }) => x.page),
      ["index", "getting-started", "stations/index", "stations/placing", "stations/wiring", "glossary"],
    );
    assert.deepEqual(s.json.pages[4].headings, ["Ports", "Ports"]);

    // other_pages = "hidden": no page for an Other page, no words of one
    fs.writeFileSync(path.join(root, ".paperboat", "reader.toml"), 'other_pages = "hidden"\n');
    const gone = await get("/api/reader/page?page=glossary");
    assert.equal(gone.status, 404);
    assert.equal(gone.json.id, "malachite.msg.reader-no-page");
    assert.ok(!(await get("/api/reader/search")).json.pages.some((x: { page: string }) => x.page === "glossary"));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
