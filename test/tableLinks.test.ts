// A wikilink with a label in a table cell, its bar escaped as a table needs (`[[other\|label]]`), is a link to `other`
// wherever a note's text is read for links: the index (Links, Backlinks and their context), the graph, the missing
// links Create offers, a rename (which rewrites the target and keeps the bar escaped), the reader and the site export
// with its check, and the editor's Links panel. The first tests are plain; the last two need dist/ (npm run build),
// the site's renderer and a Chrome (set CHROME).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { missingIn } from "../client/create.ts";
import { hubLinks } from "../client/graphLinks.ts";
import { litWords, parse as parseDoc, serialize } from "../shared/noteDocument.ts";
import { Control } from "../server/control.ts";
import { Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { parse } from "../server/note.ts";
import { Index, rewriteLinks } from "../server/noteIndex.ts";
import { RENDER_JS } from "../server/reader.ts";
import { wikiLink } from "../shared/wikilink.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const bin = path.join(tmp("tablelinks-bin-"), "paperboat");
fs.writeFileSync(bin, '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("tablelinks-pb-");

/** A table of every way a link with a label is written in a cell: a note, a part of it, a file, an embed, one to nothing. */
const TABLE = [
  "# Table",
  "",
  "| a | b |",
  "| - | - |",
  "| [[other\\|label]] and [[other#Part\\|part words]] | [[fold.jl\\|the file]] and ![[fold.jl\\|run it]] |",
  "| [[nowhere\\|nothing yet]] | [[other]] and [[spaced \\|x]] |",
  "",
].join("\n");

test("the pattern: the target stops before the backslash that escapes the bar; a backslash elsewhere stays", () => {
  const read = (s: string) => {
    const m = wikiLink().exec(s);
    return m && { embed: m[1], target: m[2], part: m[3], label: m[4] };
  };
  assert.deepEqual(read("[[other|label]]"), { embed: "", target: "other", part: undefined, label: "label" });
  assert.deepEqual(read("[[other\\|label]]"), { embed: "", target: "other", part: undefined, label: "label" });
  assert.deepEqual(read("![[other#Part\\|label]]"), { embed: "!", target: "other", part: "#Part", label: "label" });
  assert.deepEqual(read("[[a\\b]]"), { embed: "", target: "a\\b", part: undefined, label: undefined });
  assert.deepEqual(read("[[a\\b\\|c]]"), { embed: "", target: "a\\b", part: undefined, label: "c" });
});

test("the note's links and embeds name `other`, not `other\\`", () => {
  const n = parse(TABLE);
  assert.deepEqual(n.links, ["other", "fold.jl", "nowhere", "spaced"]);
  assert.deepEqual(n.linkOccurrences, ["other", "other", "fold.jl", "fold.jl", "nowhere", "other", "spaced"]);
  assert.deepEqual(n.embeds, [{ target: "fold.jl", line: 4 }]);
});

function hubOf() {
  const dir = tmp("tablelinks-hub-");
  const hub = new Hub(dir);
  const w = (p: string, t: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), t);
  };
  w("notes/t.md", `${TABLE}\n[[other]] [again](other.md)\n`);
  w("notes/other.md", "# Other\n\n## Part\n\nText.\n");
  w("notes/spaced.md", "# Spaced\n");
  w("notes/back.md", "# Back\n\n| x |\n| - |\n| see [[t\\|the table]] |\n");
  w("src/fold.jl", "fold() = 1\n");
  const index = new Index(hub);
  index.build();
  return { dir, hub, index };
}

test("Links, Backlinks and their context, the graph and the missing links read it as a link to `other`", () => {
  const { index } = hubOf();
  assert.deepEqual(index.links("notes/t.md"), [
    { link: "other", path: "notes/other.md" },
    { link: "fold.jl", path: "src/fold.jl" },
    { link: "nowhere", path: null },
    { link: "spaced", path: "notes/spaced.md" },
  ]);
  assert.deepEqual(index.backlinks("notes/other.md"), ["notes/t.md"]);
  assert.deepEqual(index.backlinkCounts("notes/other.md"), [{ path: "notes/t.md", count: 5 }]);
  assert.deepEqual(index.backlinks("notes/t.md"), ["notes/back.md"]);
  assert.equal(index.context("notes/back.md", "notes/t.md"), "| see [[t\\|the table]] |");
  assert.match(index.context("notes/t.md", "notes/other.md"), /\[\[other\\\|label\]\]/);
  // the graph's edges
  const edges = hubLinks(index.list(), (l) => index.resolve(l, "notes/t.md")).filter((e) => e.from === "notes/t.md");
  assert.deepEqual(edges.map((e) => [e.to, e.count ?? 1]).sort(), [
    ["notes/other.md", 5],
    ["notes/spaced.md", 1],
    ["src/fold.jl", 2],
  ]);
  // what Create offers: the one that names nothing
  assert.deepEqual(
    missingIn(TABLE, "notes/t.md", (l) => index.resolve(l, "notes/t.md")),
    ["notes/nowhere.md"],
  );
});

test("a rename rewrites the target and keeps the bar escaped", () => {
  const r = rewriteLinks(TABLE, new Map([["other", "renamed"]]));
  assert.equal(r.count, 3);
  assert.equal(
    r.text,
    TABLE.replace("[[other\\|label]]", "[[renamed\\|label]]")
      .replace("[[other#Part\\|part words]]", "[[renamed#Part\\|part words]]")
      .replace("| [[other]] and", "| [[renamed]] and"),
  );
  const f = rewriteLinks(TABLE, new Map([["fold.jl", "src/run.jl"]]));
  assert.equal(f.count, 2);
  assert.ok(f.text.includes("[[src/run.jl\\|the file]] and ![[src/run.jl\\|run it]]"), f.text);
});

test("a move through the server rewrites the table's link and keeps its bar", async () => {
  const dir = makeHub(tmp("tablelinks-move-"), { id: "h_tablelinks_move", name: "tablelinks" });
  fs.mkdirSync(path.join(dir, "notes"));
  fs.writeFileSync(path.join(dir, "notes", "t.md"), TABLE);
  fs.writeFileSync(path.join(dir, "notes", "other.md"), "# Other\n\n## Part\n");
  fs.writeFileSync(path.join(dir, "notes", "spaced.md"), "# Spaced\n");
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const ask = (method: string, url: string, body?: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const impact = await ask("GET", "/api/link-impact?path=notes/other.md");
    assert.deepEqual(impact.json, { links: 3, notes: 1, sealed: [], stale: [] });
    const links = await ask("GET", "/api/links?path=notes/t.md");
    assert.deepEqual(
      links.json.links.map((l: { link: string }) => l.link),
      ["other", "fold.jl", "nowhere", "spaced"],
    );
    const moved = await ask("POST", "/api/move", { from: "notes/other.md", to: "notes/renamed.md" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    const want = TABLE.replace("[[other\\|label]]", "[[renamed\\|label]]")
      .replace("[[other#Part\\|part words]]", "[[renamed#Part\\|part words]]")
      .replace("| [[other]] and", "| [[renamed]] and");
    const end = Date.now() + 5000;
    while (fs.readFileSync(path.join(dir, "notes", "t.md"), "utf8") !== want && Date.now() < end)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.readFileSync(path.join(dir, "notes", "t.md"), "utf8"), want);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the editor reads the cell's link as `other` and writes the bar escaped as it was", () => {
  const doc = parseDoc(TABLE);
  assert.equal(serialize(doc), TABLE);
  const lits: string[] = [];
  doc.descendants((n) => {
    if (n.type.name === "lit" && n.attrs.kind === "wiki") lits.push(litWords(n.attrs.src as string, "wiki"));
  });
  assert.ok(lits.includes("label") && lits.includes("the file"), lits.join(" | "));
  assert.ok(lits.includes("other"), lits.join(" | "));
});

test("the site export and its check: a table's labelled link is a link to its note, none is missing", {
  skip: fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)",
}, () => {
  const t = tempDir("malachite-tablelinks-site-");
  const root = path.join(t, "hub"),
    home = path.join(t, "home"),
    out = path.join(t, "site");
  makeHub(root, { id: "h_tablelinks_site", name: "Table links" });
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "fold.jl"), "fold() = 1\n");
  fs.writeFileSync(path.join(root, "other.md"), "# Other\n\n## Part\n\nText.\n");
  fs.writeFileSync(path.join(root, "spaced.md"), "# Spaced\n");
  fs.writeFileSync(
    path.join(root, "index.md"),
    `${TABLE.replace("| [[nowhere\\|nothing yet]] |", "| [[spaced\\|nothing missing]] |")}\n\`\`\`toctree\n[[other]]\n[[spaced]]\n\`\`\`\n`,
  );
  try {
    const cli = path.join(import.meta.dirname, "..", "bin", "malachite");
    const env = { ...process.env, HOME: home, PAPERBOAT_HOME: home };
    const r = spawnSync(cli, ["hub", "site", root, out, "--check", "--json"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(JSON.parse(r.stdout).problems, []);
    const page = fs.readFileSync(path.join(out, "index.html"), "utf8");
    assert.match(page, /data-wl="other\.md"[^>]*>label</);
    assert.match(page, /data-wl="other\.md"[^>]*>part words</);
    assert.match(page, /data-wl="other\.md" href="other\.html#part">part words</), "the heading is in the href only";
    assert.match(page, /data-wl="spaced\.md"[^>]*>nothing missing</);
    assert.doesNotMatch(page, /class="wl miss"/);
  } finally {
    fs.rmSync(t, { recursive: true, force: true });
  }
});

test("the Links panel lists `other`, the Backlinks panel's line reads as words, and no link of the table is drawn missing", {
  skip,
  timeout: 120_000,
}, async () => {
  const t = tempDir("malachite-tablelinks-ui-");
  const hub = path.join(t, "hub");
  makeHub(hub, { id: "h_tablelinks_ui", name: "tablelinks" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.mkdirSync(path.join(hub, "src"));
  fs.writeFileSync(path.join(hub, "src", "fold.jl"), "fold() = 1\n");
  fs.writeFileSync(path.join(hub, "notes", "t.md"), TABLE);
  fs.writeFileSync(path.join(hub, "notes", "other.md"), "# Other\n\n## Part\n");
  fs.writeFileSync(path.join(hub, "notes", "spaced.md"), "# Spaced\n");
  fs.writeFileSync(path.join(hub, "notes", "back.md"), "# Back\n\n| x |\n| - |\n| see [[t\\|the table]] |\n");
  const { browser, url, close } = await startApp(hub, { tmp: t });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    await page.locator(".pm-doc").waitFor();
    await page.waitForFunction(() => document.body.innerText.includes("1 backlinks"), null, { timeout: 10_000 });
    const text = await page.locator("body").innerText();
    assert.match(text, /\b4 links\b/, "four links: other, fold.jl, nowhere, spaced");
    assert.ok(!/other\\|nowhere\\|spaced\\/.test(text), "no target listed with the backslash");
    // the table's links in the note: the missing one only is drawn so
    const missing = await page.locator(".pm-doc td .miss").allInnerTexts();
    assert.deepEqual(missing, ["nothing yet"]);
    // the note it points at: its Backlinks line shows the words of the link
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    await page.locator(".bl").first().waitFor();
    assert.match(await page.locator(".bl").first().innerText(), /the table/);
    assert.doesNotMatch(await page.locator(".bl").first().innerText(), /\\/);
    assert.equal(await page.locator(".bl small").first().innerText(), "1");
    fs.writeFileSync(path.join(hub, "notes", "back.md"), "# Back\n\n[[t]] [[notes/t.md|same note]] [again](t.md)\n");
    await page.waitForFunction(() => document.querySelector(".bl small")?.textContent === "3");
    const header = page.locator(".sh").filter({ hasText: "Backlinks" }).locator("code");
    assert.equal(await header.innerText(), "1", "the heading counts source notes, not link occurrences");
    assert.equal(new URL(page.url()).searchParams.get("open"), "notes/t.md", "the panel updates without navigation");
    fs.writeFileSync(path.join(hub, "notes", "back.md"), "# Back\n\nNo link.\n");
    await page.waitForFunction(() => document.querySelector(".bl") === null);
    assert.equal(await header.innerText(), "0", "removing the links updates the distinct note count too");
    await page.context().close();
  } finally {
    await close();
  }
});
