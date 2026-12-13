// Actions on a note's links and embeds (malachite#327): the ⋯ and the right-click menu on a `[[link]]` and an
// `![[embed]]` in Blocks, a rename or move rewriting every link that named the file (and one undo taking the file
// and the links back), the trash leaving links as they are, and "Rewrite links to this note" after a file was
// renamed outside Malachite. The server's rules are run through the API; the menus are driven in a browser.
// Needs the built page (npm run build) and a Chrome or Chromium for the last tests: set CHROME.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { linkResolver, rewriteLinks } from "../server/noteIndex.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const bin = path.join(tmp("links-bin-"), "paperboat");
fs.writeFileSync(bin, '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("links-pb-");
process.env.HOME = tmp("links-home-");
process.env.XDG_CONFIG_HOME = tmp("links-cfg-");

/** The hub the tests share: every way a link names `alpha.md`, and the places a link must not be touched. */
const INDEX = `# Home

\`\`\`toctree
[[alpha]]
[[beta|Beta]]
\`\`\`

[[alpha]] and [[alpha|Alias]] and [[alpha#Section]] and ![[alpha]]

Inline \`[[alpha]]\` stays.

\`\`\`julia
x = 1  # [[alpha]]
\`\`\`
`;
const GAMMA = "# Gamma\n\n[[alpha]] twice: [[alpha]], and [[alpha]]\n";
const DEEP = "# Deep\n\n[[alpha]]\n";
const NOTES = ["gamma.md", "index.md", "notes/deep.md"];
/** INDEX with every link that names alpha naming `name` instead: the one in inline code and the one in the code
 *  fence stay as they are. */
const KEPT = ["Inline `[[alpha]]` stays.", "x = 1  # [[alpha]]"];
const indexNaming = (name: string) =>
  INDEX.split("\n")
    .map((line) => (KEPT.includes(line) ? line : line.replaceAll("[[alpha", `[[${name}`)))
    .join("\n");
function hubFiles(dir: string) {
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.md"), INDEX);
  fs.writeFileSync(path.join(dir, "gamma.md"), GAMMA);
  fs.writeFileSync(path.join(dir, "notes", "deep.md"), DEEP);
  fs.writeFileSync(path.join(dir, "alpha.md"), "# Alpha\n\nSee [[beta]].\n");
  fs.writeFileSync(path.join(dir, "beta.md"), "# Beta\n");
}

/** The server on a hub of its own, and a way to ask it. */
async function open(dir: string) {
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const ask = (method: string, url: string, body?: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  return { ask, close: () => server.close() };
}

/** A file's text, once it reads `want` (the watcher and the index take a moment after a change on disk). */
async function until(read: () => string, want: string, ms = 5000) {
  const end = Date.now() + ms;
  while (read() !== want && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.equal(read(), want);
}

test("rewriteLinks: aliases and #parts stay; code fences, inline code and the front matter are left alone", () => {
  const text = `---
title: "[[alpha]]"
---
[[alpha]] [[alpha|Alias]] [[alpha#Section]] ![[alpha]] [[ alpha ]] [[beta]]

Inline \`[[alpha]]\` and \`x [[alpha]] y\` stay.

\`\`\`julia
x = 1  # [[alpha]]
\`\`\`

\`\`\`toctree
[[alpha]]
[[alpha|Home]]
\`\`\`
`;
  const r = rewriteLinks(text, new Map([["alpha", "renamed"]]));
  assert.equal(
    r.text,
    `---
title: "[[alpha]]"
---
[[renamed]] [[renamed|Alias]] [[renamed#Section]] ![[renamed]] [[ renamed ]] [[beta]]

Inline \`[[alpha]]\` and \`x [[alpha]] y\` stay.

\`\`\`julia
x = 1  # [[alpha]]
\`\`\`

\`\`\`toctree
[[renamed]]
[[renamed|Home]]
\`\`\`
`,
  );
  assert.equal(r.count, 7, "five in the line, two in the toctree");
  assert.deepEqual(rewriteLinks(text, new Map()), { text, count: 0 }, "nothing to rewrite: the text as it is");
});

test("linkResolver: a path, a name (the nearest wins), a file's name with its extension", () => {
  const r = linkResolver(["notes/alpha.md", "other/alpha.md", "pic.png", "models/step.jl"]);
  assert.equal(r("notes/alpha"), "notes/alpha.md");
  assert.equal(r("notes/alpha.md"), "notes/alpha.md");
  assert.equal(r("alpha", "other/x.md"), "other/alpha.md", "beside the linking note");
  assert.equal(r("alpha", "x.md"), "notes/alpha.md", "the first of two as far away");
  assert.equal(r("./alpha", "notes/x.md"), "notes/alpha.md");
  assert.equal(r("../other/alpha", "notes/x.md"), "other/alpha.md");
  assert.equal(r("pic.png"), "pic.png");
  assert.equal(r("step.jl"), "models/step.jl");
  assert.equal(r("ALPHA", "notes/x.md"), "notes/alpha.md", "a note's name, any case");
  assert.equal(r("nope"), null);
});

test("a rename rewrites every link that named the note, and one undo takes the note and the links back", async () => {
  const dir = makeHub(tmp("links-move-"), { id: "h_links_move", name: "links" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    // what the Rename dialog says before anything moves
    const impact = await ask("GET", "/api/link-impact?path=alpha.md");
    assert.equal(impact.status, 200, JSON.stringify(impact.json));
    assert.deepEqual(impact.json, { links: 9, notes: 3, sealed: [], stale: [] });

    const moved = await ask("POST", "/api/move", { from: "alpha.md", to: "renamed.md" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.deepEqual(moved.json.links, { notes: NOTES, links: 9, sealed: [], sealedLinks: 0 });
    assert.equal(read("index.md"), indexNaming("renamed"));
    assert.equal(read("gamma.md"), GAMMA.replaceAll("[[alpha]]", "[[renamed]]"));
    assert.equal(read("notes/deep.md"), DEEP.replaceAll("[[alpha]]", "[[renamed]]"));
    assert.equal(read("renamed.md"), "# Alpha\n\nSee [[beta]].\n", "the note itself, as it was");
    assert.ok(!fs.existsSync(path.join(dir, "alpha.md")));

    // undo in Files: the file back, and every link with it
    const back = await ask("POST", "/api/move", { from: "renamed.md", to: "alpha.md", undone: true });
    assert.equal(back.status, 200, JSON.stringify(back.json));
    assert.deepEqual(back.json.links, { notes: NOTES, links: 9, sealed: [], sealedLinks: 0 });
    assert.equal(read("index.md"), INDEX);
    assert.equal(read("gamma.md"), GAMMA);
    assert.equal(read("notes/deep.md"), DEEP);
    assert.ok(fs.existsSync(path.join(dir, "alpha.md")));

    // redo: the links follow again
    const again = await ask("POST", "/api/move", { from: "alpha.md", to: "renamed.md", undone: true });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.equal(read("gamma.md"), GAMMA.replaceAll("[[alpha]]", "[[renamed]]"));
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a move keeps plain names where they still find the note, and takes a path where another file has that name", async () => {
  const dir = makeHub(tmp("links-folder-"), { id: "h_links_folder", name: "links" });
  hubFiles(dir);
  // the only beta is in other/; notes/deep.md names it by its plain name, as it names alpha
  fs.rmSync(path.join(dir, "beta.md"));
  fs.mkdirSync(path.join(dir, "other"));
  fs.writeFileSync(path.join(dir, "other", "beta.md"), "# Other beta\n");
  fs.writeFileSync(path.join(dir, "notes", "deep.md"), "# Deep\n\n[[alpha]] and [[beta]]\n");
  fs.writeFileSync(path.join(dir, "alpha.md"), "# Alpha\n\nSee [[gamma]].\n");
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    // alpha.md becomes new/beta.md: `beta` in deep.md names other/beta.md and must keep doing so
    const moved = await ask("POST", "/api/move", { from: "alpha.md", to: "new/beta.md" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.deepEqual(moved.json.links, { notes: NOTES, links: 9, sealed: [], sealedLinks: 0 });
    assert.equal(read("notes/deep.md"), "# Deep\n\n[[new/beta]] and [[beta]]\n");
    assert.equal(read("gamma.md"), GAMMA.replaceAll("[[alpha]]", "[[new/beta]]"));
    assert.equal(read("index.md"), indexNaming("new/beta"));
    assert.equal(read("new/beta.md"), "# Alpha\n\nSee [[gamma]].\n", "its own link is untouched");

    // a folder: every link into it follows
    const folder = await ask("POST", "/api/move", { from: "new", to: "old" });
    assert.equal(folder.status, 200, JSON.stringify(folder.json));
    assert.deepEqual(folder.json.links, { notes: NOTES, links: 9, sealed: [], sealedLinks: 0 });
    assert.equal(read("notes/deep.md"), "# Deep\n\n[[old/beta]] and [[beta]]\n");
    assert.equal(read("gamma.md"), GAMMA.replaceAll("[[alpha]]", "[[old/beta]]"));
    assert.equal(read("old/beta.md"), "# Alpha\n\nSee [[gamma]].\n");

    // other/beta.md becomes other/delta.md: nothing else is called delta, so the plain name still finds it
    const plain = await ask("POST", "/api/move", { from: "other/beta.md", to: "other/delta.md" });
    assert.equal(plain.status, 200, JSON.stringify(plain.json));
    assert.equal(read("notes/deep.md"), "# Deep\n\n[[old/beta]] and [[delta]]\n");
    assert.equal(read("old/beta.md"), "# Alpha\n\nSee [[gamma]].\n", "its link to the root's gamma.md is untouched");
    assert.equal(read("index.md"), indexNaming("old/beta").replace("[[beta|Beta]]", "[[delta|Beta]]"));
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the trash leaves links as they are: they name nothing until the note comes back", async () => {
  const dir = makeHub(tmp("links-trash-"), { id: "h_links_trash", name: "links" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    const trashed = await ask("POST", "/api/trash", { path: "alpha.md" });
    assert.equal(trashed.status, 200, JSON.stringify(trashed.json));
    assert.equal(read("index.md"), INDEX);
    assert.equal(read("gamma.md"), GAMMA);
    const links = await ask("GET", "/api/links?path=index.md");
    assert.deepEqual(
      links.json.links.filter((l: { link: string }) => l.link === "alpha"),
      [{ link: "alpha", path: null }],
      "the link is there, and names nothing",
    );
    const back = await ask("POST", "/api/trash/restore", { id: trashed.json.id });
    assert.equal(back.status, 200, JSON.stringify(back.json));
    assert.equal(back.json.path, "alpha.md");
    const again = await ask("GET", "/api/links?path=index.md");
    assert.deepEqual(
      again.json.links.filter((l: { link: string }) => l.link === "alpha").map((l: { path: string }) => l.path),
      ["alpha.md"],
    );
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a sealed note keeps its links: the move goes, and says which notes were left", async () => {
  const dir = makeHub(tmp("links-sealed-"), { id: "h_links_sealed", name: "links" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    assert.equal((await ask("POST", "/api/seal", { path: "gamma.md" })).status, 200);
    const sealed = read("gamma.md");
    const moved = await ask("POST", "/api/move", { from: "alpha.md", to: "renamed.md" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.deepEqual(moved.json.links, {
      notes: ["index.md", "notes/deep.md"],
      links: 6,
      sealed: ["gamma.md"],
      sealedLinks: 3,
    });
    assert.equal(read("gamma.md"), sealed);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("renamed outside Malachite: Rewrite links to this note, and its undo", async () => {
  const dir = makeHub(tmp("links-outside-"), { id: "h_links_outside", name: "links" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    await ask("POST", "/api/versions/checkpoint", {});
    // something else renames the file on disk; the next version knows it as a rename
    fs.renameSync(path.join(dir, "alpha.md"), path.join(dir, "outside.md"));
    const indexed = async () =>
      (await ask("GET", "/api/index")).json.some((i: { path: string }) => i.path === "outside.md");
    for (let n = 0; n < 100 && !(await indexed()); n++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(await indexed(), "the index follows the file");
    assert.ok((await ask("POST", "/api/versions/checkpoint", {})).json.id, "a version with outside.md");

    const impact = await ask("GET", "/api/link-impact?path=outside.md");
    assert.equal(impact.status, 200, JSON.stringify(impact.json));
    assert.deepEqual(impact.json, {
      links: 0,
      notes: 0,
      sealed: [],
      stale: [{ path: "outside.md", from: "alpha.md", links: 9, notes: 3 }],
    });
    assert.deepEqual(
      (await ask("GET", "/api/link-impact")).json.stale,
      [{ path: "outside.md", from: "alpha.md", links: 9, notes: 3 }],
      "the whole hub's stale links, for the file menu",
    );

    // nothing to do when the old name is there again (or the new one is gone)
    assert.equal((await ask("POST", "/api/rewrite-links", { from: "beta.md", to: "outside.md" })).status, 409);
    assert.equal((await ask("POST", "/api/rewrite-links", { from: "alpha.md", to: "nope.md" })).status, 404);

    const done = await ask("POST", "/api/rewrite-links", { from: "alpha.md", to: "outside.md" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.deepEqual(done.json.links, { notes: NOTES, links: 9, sealed: [], sealedLinks: 0 });
    assert.equal(read("gamma.md"), GAMMA.replaceAll("[[alpha]]", "[[outside]]"));
    assert.equal(read("index.md"), indexNaming("outside"));
    assert.deepEqual((await ask("GET", "/api/link-impact?path=outside.md")).json.stale, [], "nothing stale is left");

    const undone = await ask("POST", "/api/rewrite-links", { from: "alpha.md", to: "outside.md", undo: true });
    assert.equal(undone.status, 200, JSON.stringify(undone.json));
    assert.deepEqual(undone.json.links, { notes: NOTES, links: 9, sealed: [], sealedLinks: 0 });
    assert.equal(read("gamma.md"), GAMMA);
    assert.equal(read("index.md"), INDEX);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Blocks: a link's ⋯ and its right-click menu; Rename… says what it would rewrite; read-only has neither", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmpDir = tempDir("malachite-links-ui-");
  const dir = path.join(tmpDir, "hub");
  makeHub(dir, { id: "h_links_ui", name: "links" });
  hubFiles(dir);
  fs.writeFileSync(path.join(dir, "index.md"), "# Home\n\n[[alpha]] and [[unwritten]]\n\n![[beta]]\n");
  const { browser, url, close } = await startApp(dir, { tmp: tmpDir });
  const read = () => fs.readFileSync(path.join(dir, "index.md"), "utf8");
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=index.md&mode=blocks`);
    const link = page.locator(".pm-doc .cm-lp-wiki", { hasText: "alpha" }).first();
    await link.waitFor();

    // hovering the link shows its ⋯; the menu has the link's actions
    const key = link.getByRole("button", { name: "Link actions" });
    assert.equal(await key.isVisible(), false, "the ⋯ shows on hover only");
    await link.hover();
    await key.click();
    // (the kit's ActionKey names its menu "Actions"; the one at a right-click is named for the link)
    const keyMenu = page.getByRole("menu", { name: "Actions" });
    await keyMenu.waitFor();
    assert.deepEqual(await keyMenu.getByRole("menuitem").allInnerTexts(), [
      "Open note",
      "Rename…",
      "Copy link [[alpha]]",
      "Edit link",
      "Move to trash",
    ]);
    await page.keyboard.press("Escape");
    await keyMenu.waitFor({ state: "hidden" });

    const menu = page.getByRole("menu", { name: "Link actions" });

    // a right-click opens the same menu at the pointer, not the note's own menu
    await link.click({ button: "right" });
    await menu.waitFor();
    assert.equal(await page.getByRole("menu", { name: "Note" }).count(), 0);
    await menu.getByRole("menuitem", { name: "Rename…" }).click();

    // Rename…: what it would rewrite, then the rename rewrites it
    const dialog = page.getByRole("dialog", { name: "Rename" });
    await dialog.waitFor();
    await dialog.getByText("Rewrites 5 links across 3 notes").waitFor(); // gamma, index and notes/deep name alpha
    await dialog.getByRole("textbox", { name: "Path in the hub" }).fill("renamed.md");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await until(read, "# Home\n\n[[renamed]] and [[unwritten]]\n\n![[beta]]\n");
    await page.locator(".pm-doc .cm-lp-wiki", { hasText: "renamed" }).waitFor();

    // a link to what isn't written yet: Create & open, Edit link, Copy link
    await page.locator(".pm-doc .cm-lp-wiki", { hasText: "unwritten" }).click({ button: "right" });
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), [
      "Create & open",
      "Edit link",
      "Copy link [[unwritten]]",
    ]);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });

    // an embed: its ⋯
    const embed = page.locator(".pm-doc .pm-embed").first();
    await embed.hover();
    await embed.getByRole("button", { name: "Embed actions" }).click();
    await keyMenu.waitFor();
    assert.deepEqual(await keyMenu.getByRole("menuitem").allInnerTexts(), [
      "Open note",
      "Rename…",
      "Copy link ![[beta]]",
      "Edit embed",
      "Move to trash",
    ]);
    await page.keyboard.press("Escape");
    await keyMenu.waitFor({ state: "hidden" });

    // read-only (a sealed note): no ⋯ and no menu on a link
    fs.writeFileSync(path.join(dir, "sealed.md"), "# Sealed\n\n[[alpha]]\n");
    await page.waitForTimeout(500); // the watcher takes it in
    const sealed = await page.evaluate(async () =>
      (
        await fetch("/api/seal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: "sealed.md" }),
        })
      ).json(),
    );
    assert.deepEqual(sealed, {}, "sealed");
    await page.goto(`${url}?open=sealed.md&mode=blocks`);
    const ro = page.locator(".pm-doc .cm-lp-wiki", { hasText: "alpha" }).first();
    await ro.waitFor();
    await ro.hover();
    assert.equal(
      await page.getByRole("button", { name: "Link actions" }).count(),
      0,
      "no ⋯ in a note that can't change",
    );
    await ro.click({ button: "right" });
    assert.equal(await page.getByRole("menu", { name: "Link actions" }).count(), 0, "and no menu");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
