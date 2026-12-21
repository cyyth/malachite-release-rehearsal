// What the reader leaves out (reader.toml's `hidden`, malachite#519): the key read and kept as written; folders, files
// and globs; the export without the hidden pages but with the pictures a shown page embeds, a hidden note embedded in a
// shown page drawn inline, and its two warnings; the reader's routes (a page 404, the contents, search); the editor's
// Contents card reading them all. Needs the build's renderer (dist/render.js), as site.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { Index } from "../server/noteIndex.ts";
import { RENDER_JS } from "../server/reader.ts";
import { readerConf, readerValues, setReader, withReaderKey } from "../server/readerConf.ts";
import { Sessions } from "../server/sessions.ts";
import { exportSite } from "../server/site.ts";
import { contents } from "../shared/reader/contents.ts";
import { hiddenBy, hiddenEntry, hiddenUnused } from "../shared/reader/hidden.ts";
import { tempDir } from "./browser.ts";

const skip = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>';

test("hiddenBy: a folder is all of it, a file is itself, a glob stays within a name unless it is **", () => {
  const is = (entries: string[], p: string) => hiddenBy(entries)(p);
  assert.ok(is(["assets"], "assets/a.png") && is(["assets"], "assets/deep/b.png") && is(["assets"], "assets"));
  assert.ok(!is(["assets"], "assets-old/a.png") && !is(["assets"], "notes/assets/a.png"), "from the hub's root");
  assert.ok(is(["assets/"], "assets/a.png") && is(["./assets"], "assets/a.png"), "a closing / and ./ are left off");
  assert.ok(is(["notes/draft.md"], "notes/draft.md") && !is(["notes/draft.md"], "notes/draft.md.bak"));
  assert.ok(is(["diagrams/*.svg"], "diagrams/a.svg") && !is(["diagrams/*.svg"], "diagrams/deep/a.svg"));
  assert.ok(!is(["diagrams/*.svg"], "diagrams/a.png"));
  assert.ok(is(["diagrams/**/*.svg"], "diagrams/deep/er/a.svg") && is(["diagrams/**/*.svg"], "diagrams/a.svg"));
  assert.ok(is(["**/draft-*"], "a/b/draft-1.md") && is(["**/draft-*"], "draft-2.md"));
  assert.ok(is(["notes/*/old"], "notes/x/old/y.md"), "a glob that matches a folder hides what is in it");
  assert.ok(is(["a?.md"], "ab.md") && !is(["a?.md"], "a/.md"));
  assert.ok(is(["a (1).md"], "a (1).md"), "a name's own punctuation is as written");
  assert.ok(!is([], "a.md") && !is(["", "/etc", "../x"], "x"), "no entry, or one that is no path, hides nothing");
  assert.equal(hiddenEntry("  ./a/b/ "), "a/b");
  assert.equal(hiddenEntry("../a"), null);
  assert.equal(hiddenEntry("/a"), null);
  assert.equal(hiddenEntry("a/../b"), null);
});

test("hiddenUnused: the entries that match no file of the hub", () => {
  const files = ["assets/a.png", "diagrams/x.svg", "index.md"];
  assert.deepEqual(hiddenUnused(["assets", "diagrams/*.svg", "shots", "*.csv", "../x"], files), [
    "shots",
    "*.csv",
    "../x",
  ]);
});

test("reader.toml's hidden: read as written (one line or several, comments, quotes), kept by every other change", () => {
  const text = [
    "# my reader",
    'title = "Guide"',
    "hidden = [",
    '  "assets",   # pictures',
    "  'diagrams/*.svg',",
    '  "notes/draft.md",',
    "]",
    'margin = "zen"',
    "",
  ].join("\n");
  assert.deepEqual(JSON.parse(readerValues(text).hidden!), ["assets", "diagrams/*.svg", "notes/draft.md"]);
  assert.equal(readerValues('title = "x"\n').hidden, "", "absent: no value");
  assert.equal(readerValues("hidden = []\n").hidden, "[]");
  assert.equal(readerValues('hidden = ["a", "b"]  # two\n').hidden, '["a","b"]');
  assert.equal(readerValues('hidden = "assets"\n').hidden, null, "a text is not a list");
  assert.equal(readerValues("hidden = [1, 2]\n").hidden, null, "a list of numbers is not a list of paths");
  // another key changed: the list's lines, comments and all, stay as written
  const margin = withReaderKey(text, "margin", "fill")!;
  assert.equal(margin, text.replace('"zen"', '"fill"'));
  // the list changed: rewritten in its place, on one line, the rest as it was
  const now = withReaderKey(text, "hidden", '["assets","shots"]')!;
  assert.equal(
    now,
    ["# my reader", 'title = "Guide"', 'hidden = ["assets", "shots"]', 'margin = "zen"', ""].join("\n"),
  );
  // the empty list is the default: the key goes, the span of lines with it
  assert.equal(
    withReaderKey(text, "hidden", "[]"),
    ["# my reader", 'title = "Guide"', 'margin = "zen"', ""].join("\n"),
  );
  // a key to add comes after the last top-level key
  assert.equal(withReaderKey('title = "G"\n', "hidden", '["a/b"]'), 'title = "G"\nhidden = ["a/b"]\n');
});

function hubWith(files: Record<string, string | Buffer>) {
  const root = tempDir("malachite-hidden-");
  for (const [f, t] of Object.entries({
    ".paperboat/hub.toml": 'id = "h_hidden"\nname = "Hid"\nschema = 3\n',
    ...files,
  })) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), t);
  }
  return root;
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

test("setReader hidden: a list or comma-separated paths, written as a list, back at [] it goes; a bad path is refused", () => {
  const root = hubWith({ "index.md": "# Hi\n", "assets/a.png": PNG });
  const hub = new Hub(root);
  const file = path.join(root, ".paperboat", "reader.toml");
  setReader(hub, "hidden", "assets, ./shots/ , assets");
  assert.equal(
    fs.readFileSync(file, "utf8"),
    '# How Malachite reader shows this hub. Set from Settings › Hub › Reader or `paperboat hub config`.\nhidden = ["assets", "shots"]\n',
  );
  assert.deepEqual(readerConf(hub, ["index.md"]).hidden, ["assets", "shots"]);
  assert.equal(readerConf(hub, []).written.hidden, '["assets","shots"]');
  setReader(hub, "hidden", '["diagrams/*.svg"]');
  assert.deepEqual(readerConf(hub, []).hidden, ["diagrams/*.svg"]);
  for (const bad of ["/etc", "../x", "a/../b", '["a", 1]', "[oops"])
    assert.throws(
      () => setReader(hub, "hidden", bad),
      (e: Error) => /hidden|path/.test(e.message),
      bad,
    );
  assert.deepEqual(readerConf(hub, []).hidden, ["diagrams/*.svg"], "a refused value changes nothing");
  setReader(hub, "hidden", "");
  assert.ok(!fs.existsSync(file), "no key left: no file");
  // a file that says it wrong reads as nothing hidden, and says why
  fs.writeFileSync(file, 'hidden = "assets"\n');
  const wrong = readerConf(hub, []);
  assert.deepEqual(wrong.hidden, []);
  assert.equal(wrong.wrong.hidden?.id, "malachite.msg.reader-hidden");
  fs.writeFileSync(file, 'hidden = ["assets", "../out", "shots/"]\n');
  const mixed = readerConf(hub, []);
  assert.deepEqual(mixed.hidden, ["assets", "shots"], "the entry that is no path is left out");
  assert.equal(mixed.wrong.hidden?.id, "malachite.msg.reader-hidden-path");
});

test("contents: a hidden note is no row, no Other page, its toctree unread; a line naming it is a warning", () => {
  const notes = ["index.md", "a.md", "drafts/b.md", "drafts/c.md", "loose.md", "assets/readme.md"].map((p) => ({
    path: p,
    title: p,
  }));
  const body: Record<string, string> = {
    "index.md": "```toctree\n[[a]]\n[[drafts/b]]\n```\n",
    "a.md": "",
  };
  const of = (hidden?: (p: string) => boolean) =>
    contents({
      notes,
      body: (p) => body[p] ?? "",
      resolve: (l) => notes.find((n) => n.path === `${l}.md` || n.path === l)?.path ?? null,
      hidden,
    });
  const all = of();
  assert.deepEqual(all.order, ["index.md", "a.md", "drafts/b.md"]);
  assert.equal(all.other.length, 3);
  const some = of(hiddenBy(["drafts", "assets", "index.md"]));
  assert.deepEqual(some.order, ["index.md", "a.md"], "the start is never hidden");
  assert.deepEqual(
    some.other.map((n) => n.path),
    ["loose.md"],
  );
  assert.deepEqual(
    some.problems.map((p) => p.kind),
    ["lists-hidden", "not-listed"],
    "the toctree line naming a hidden note is said (a warning); loose.md is the same warning as without hiding",
  );
  assert.deepEqual(
    all.problems.map((p) => p.kind),
    ["not-listed"],
    "nothing hidden: nothing of it said",
  );
});

const GUIDE: Record<string, string | Buffer> = {
  ".paperboat/reader.toml": 'hidden = ["assets", "diagrams/*.svg", "notes/draft.md", "gone-folder"]\n',
  "index.md": "# Guide\n\n```toctree\n[[start]]\n[[notes/draft]]\n```\n",
  "start.md":
    "# Start\n\nThe flow ![[diagrams/flow.svg]] and ![shot](assets/shot.png).\n\nSee [[notes/draft|the draft]] and [[notes/final]].\n\n![[notes/draft]]\n",
  "notes/final.md": "# Final\n\nDone.\n",
  "notes/draft.md": "# Draft\n\nTHE-HIDDEN-WORDS inline.\n",
  "notes/old/other.md": "# Other\n",
  "assets/shot.png": PNG,
  "assets/readme.md": "# Assets readme\n",
  "assets/unused.png": PNG,
  "diagrams/flow.svg": SVG,
  "diagrams/other.svg": SVG,
};

test("the export without the hidden pages, with the pictures a shown page embeds, and the hidden note drawn inline", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-hidden-site-");
  const out = path.join(tmp, "site");
  const r = await exportSite(open(hubWith(GUIDE)), out, path.join(tmp, "no-dist"));
  const has = (f: string) => fs.existsSync(path.join(out, f));
  assert.deepEqual(["index.html", "start.html", "notes/final.html"].map(has), [true, true, true]);
  assert.ok(!has("notes/draft.html") && !has("assets/readme.html"), "a hidden note has no page");
  assert.equal(r.pages, 4, "index, start, final and the one in notes/old");
  // the pictures a shown page embeds still go; the others of the hidden folders do not
  assert.ok(has("assets/shot.png") && has("diagrams/flow.svg"), "embedded pictures are copied");
  assert.ok(!has("assets/unused.png") && !has("diagrams/other.svg"));
  // the hidden note, embedded, draws in the page; a link to it is no link
  const start = fs.readFileSync(path.join(out, "start.html"), "utf8");
  assert.match(start, /THE-HIDDEN-WORDS inline/);
  assert.match(start, /See the draft and /, "a link to it is its words, no link and no path");
  // not in the contents, the search, or previous and next
  const book = JSON.parse(fs.readFileSync(path.join(out, "reader/contents.json"), "utf8"));
  assert.deepEqual(
    book.contents.root.kids.map((k: { id: string }) => k.id),
    ["start"],
  );
  assert.deepEqual(
    (book.contents.other ?? []).map((k: { id: string }) => k.id),
    ["notes/final", "notes/old/other"],
  );
  const search = JSON.parse(fs.readFileSync(path.join(out, "reader/search.json"), "utf8"));
  assert.ok(!search.pages.some((p: { page: string }) => /draft|assets/.test(p.page)));
  assert.doesNotMatch(fs.readFileSync(path.join(out, "start.html"), "utf8"), /next:.*draft/i);
  // the check: warnings, no error
  const said = r.problems.map((p) => `${p.level} ${p.kind} ${p.note}: ${p.message}`);
  assert.deepEqual(
    r.problems.filter((p) => p.level === "error"),
    [],
    said.join("\n"),
  );
  assert.ok(
    said.some((s) => s.startsWith("warning hidden-unused .paperboat/reader.toml: hidden: gone-folder matches no file")),
    said.join("\n"),
  );
  assert.equal(
    said.filter((s) => s.includes("hidden-unused")).length,
    1,
    "the entries that match something are not said",
  );
  assert.ok(
    said.some((s) => s.startsWith("warning link-to-hidden start.md: notes/draft.md")),
    said.join("\n"),
  );
  assert.ok(
    said.some((s) => s.startsWith("warning lists-hidden index.md") && s.includes("notes/draft.md")),
    said.join("\n"),
  );
});

test("the reader's routes: a hidden note is no page (404), not in the reader's contents or search; the editor reads all", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-hidden-routes-");
  const was = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const root = hubWith(GUIDE);
  const { server } = serve(root, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = async (route: string) => {
    const r = await fetch(base + route);
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.equal((await get("/api/reader/page?page=notes%2Fdraft")).status, 404);
    assert.equal((await get("/api/reader/page?page=assets%2Freadme")).status, 404);
    assert.equal((await get("/api/reader/page?page=notes%2Ffinal")).status, 200);
    const reader = (await get("/api/reader/contents?reader=1")).body;
    assert.deepEqual(
      reader.tree.map((e: { path: string }) => e.path),
      ["start.md"],
    );
    assert.deepEqual(
      reader.other.map((e: { path: string }) => e.path),
      ["notes/final.md", "notes/old/other.md"],
    );
    const editor = (await get("/api/reader/contents")).body;
    assert.deepEqual(
      editor.tree.map((e: { path: string }) => e.path),
      ["start.md", "notes/draft.md"],
      "the editor's Contents card reads the hub's toctree whole",
    );
    assert.ok(editor.other.some((e: { path: string }) => e.path === "assets/readme.md"));
    const words = (await get("/api/reader/search")).body.pages.map((p: { page: string }) => p.page);
    assert.ok(!words.includes("notes/draft") && !words.includes("assets/readme") && words.includes("notes/final"));
    assert.deepEqual((await get("/api/reader/conf")).body.hidden, [
      "assets",
      "diagrams/*.svg",
      "notes/draft.md",
      "gone-folder",
    ]);
  } finally {
    await new Promise((r) => (server.closeAllConnections(), server.close(r)));
    if (was === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = was;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// malachite#522: nothing a shown page or the export prints of a hidden note, its title above all. The notes are named
// apart from what the pages write of them, so a name or a path that gets out is seen.
const SECRET: Record<string, string> = {
  ".paperboat/reader.toml": 'hidden = ["sealed", "notes/kept-back.md"]\n',
  "index.md": "# Guide\n\n```toctree\n[[open]]\n[[kept-back]]\n[[sealed/zq-one]]\n[[wrapper]]\n```\n",
  "open.md":
    "# Open\n\n```toctree\n[[sealed/zq-one]]\n[[notes/kept-back]]\n```\n\nSee [[kept-back|the plan]] and [the other](sealed/zq-one.md).\n\n![[wrapper]]\n",
  "wrapper.md": "# Wrapper\n\nWords.\n\n```toctree\n[[sealed/zq-one]]\n[[open]]\n```\n",
  "notes/kept-back.md": "---\nhelp: hidden.page.plan\n---\n# Zebraquartz plan\n\n## Zebraquartz heading\n",
  "sealed/zq-one.md": "# Zebraquartz draft\n",
};

test("a hidden note leaves no trace: its title and its path in no page, no file of the export, no answer of the reader", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-hidden-trace-");
  const out = path.join(tmp, "site");
  const was = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const root = hubWith(SECRET);
  const { server } = serve(root, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // neither title, nor the paths as the page would write them
  const trace = /zebraquartz|data-wl="(sealed|notes\/kept-back)|sealed\/zq-one\.html|kept-back\.html/i;
  try {
    await exportSite(open(root), out, path.join(tmp, "no-dist"));
    for (const f of fs.readdirSync(out, { recursive: true, encoding: "utf8" })) {
      const abs = path.join(out, f);
      if (fs.statSync(abs).isFile()) assert.doesNotMatch(fs.readFileSync(abs, "utf8"), trace, `export: ${f}`);
    }
    const page = fs.readFileSync(path.join(out, "open.html"), "utf8");
    // the links keep their words, without a link or a path; the toctree of hidden notes is no list
    assert.match(page, /See the plan and the other\./);
    assert.doesNotMatch(page, /class="toctree"/, "a list of nothing but hidden notes is not drawn");
    assert.match(fs.readFileSync(path.join(out, "index.html"), "utf8"), /<ul class="toctree">\s*<li><a[^>]*>Open</);
    for (const route of [
      "/api/reader/page?page=index",
      "/api/reader/page?page=open",
      "/api/reader/contents?reader=1",
      "/api/reader/search",
    ])
      assert.doesNotMatch(await (await fetch(base + route)).text(), trace, route);
  } finally {
    await new Promise((r) => (server.closeAllConnections(), server.close(r)));
    if (was === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = was;
  }
});
