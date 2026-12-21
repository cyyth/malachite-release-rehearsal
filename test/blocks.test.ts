// End to end in a browser: the one-mode editor's line shortcuts. In Blocks, # ## ### - * 1. 1) []
// and > then a space turn the line into its kind and the characters go; Backspace right after one brings them back
// as text (written \#, so the file reads as the note looks); Backspace at a heading's start makes it text again.
// Opening a note and typing nothing writes nothing. Needs the built page and a Chrome, as keys.test.ts.
// PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fromSvg, toSvg } from "../shared/diagram.ts";
import { chrome, END, HOME, makeHub, tempDir, skip, startApp, waitForFile } from "./browser.ts";

const NOTE =
  "---\ntags: [tank]\n---\n# Tank fill\n\nThe level follows $\\dot h = q/A$, see [[Pump notes]].\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";

test("Blocks: the line shortcuts make headings, lists, to-dos and quotes, and the file stays Markdown", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-blocks-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_blockstest", name: "blocks" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  fs.writeFileSync(path.join(hub, "notes", "Pump notes.md"), "# Pump notes\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc");
    await doc.waitFor();
    // drawn, no syntax: the heading, the link's words, the math drawn, the table kept as written
    await doc.locator("h1", { hasText: "Tank fill" }).waitFor();
    assert.equal(await doc.locator(".cm-lp-wiki").innerText(), "Pump notes");
    assert.equal(await doc.locator(".pm-grid").count(), 1, "the table drawn as a grid (#147)");
    assert.doesNotMatch(await doc.locator("p").first().innerText(), /\[\[|\$/, "no [[ or $ showing");
    await page.waitForTimeout(1200);
    assert.equal(read(), NOTE, "opened, nothing typed: nothing written");

    // the end of the note, then the shortcuts, one per line (a click on the line's first word: one on its math or link opens that)
    await doc
      .locator("p")
      .first()
      .click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    for (const s of ["## Readings", "### Setup", "- zero the gauge", "open the valve"]) {
      await page.keyboard.type(s);
      await page.keyboard.press("Enter");
    }
    await page.keyboard.press("Enter"); // an empty item ends the list
    for (const s of ["1) one", "two"]) {
      await page.keyboard.type(s);
      await page.keyboard.press("Enter");
    }
    await page.keyboard.press("Enter");
    await page.keyboard.type("[] check the outlet");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("> a quote");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    // Backspace right after a shortcut: the characters come back, as text
    await page.keyboard.type("# ");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("1 is not a heading");
    await saved(
      NOTE.replace(
        "[[Pump notes]].\n",
        "[[Pump notes]].\n\n## Readings\n\n### Setup\n\n- zero the gauge\n- open the valve\n\n1) one\n2) two\n\n- [ ] check the outlet\n\n> a quote\n\n\\# 1 is not a heading\n",
      ),
    );
    assert.equal(await doc.locator("h2", { hasText: "Readings" }).count(), 1);
    assert.equal(await doc.locator("ul li").count(), 3, "two items, and the to-do's");
    assert.equal(await doc.locator("input.pm-check").count(), 1, "the to-do is a checkbox, not [ ]");
    assert.equal(await doc.locator("ol li").count(), 2);
    assert.equal(await doc.locator("blockquote").count(), 1);
    assert.equal(
      await doc.locator("p", { hasText: "# 1 is not a heading" }).count(),
      1,
      "shown as typed, without the backslash",
    );

    // the to-do's box: a click ticks it, [x] on disk
    await doc.locator("input.pm-check").click();
    await saved(read().replace("- [ ] check the outlet", "- [x] check the outlet"));
    // Backspace at a heading's start: it is text again
    await doc.locator("h3", { hasText: "Setup" }).click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("Backspace");
    await saved(read().replace("### Setup\n", "Setup\n"));
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `blocks-lines-${scheme}.png`) });
      }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '/' opens the menu on its line, below it or above it, and the field never moves", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-slash-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_slashtest", name: "slash" });
  fs.mkdirSync(path.join(hub, "notes"));
  const body =
    "# Tank fill\n\nThe first line.\n\n" +
    Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of filler text.\n`).join("\n");
  fs.writeFileSync(file, body);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (ok: (t: string) => boolean) => waitForFile(file, ok);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc");
    await doc.locator("p", { hasText: "The first line." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    // below: the field on top, just under the line, on the text's left edge
    await page.keyboard.type("/");
    const box = page.locator(".search.line .search-box"),
      field = page.locator(".search.line .search-field");
    await box.waitFor();
    await page.waitForTimeout(400); // the kit's rise in
    assert.match((await page.locator(".search.line").getAttribute("class"))!, /\bbelow\b/);
    const line = (await doc.locator("p").nth(1).boundingBox())!,
      b1 = (await box.boundingBox())!,
      f1 = (await field.boundingBox())!;
    assert.ok(
      Math.abs(b1.y - (line.y + line.height + 4)) <= 2,
      `the box's top just under the line (${b1.y} vs ${line.y + line.height})`,
    );
    assert.ok(Math.abs(b1.x - line.x) <= 2, `on the text's left edge (${b1.x} vs ${line.x})`);
    assert.ok(Math.abs(f1.y - b1.y) <= 2, "the field is the box's top");
    if (shots) await page.screenshot({ path: path.join(shots, "slash-below-light.png") });
    await page.keyboard.type("heading 2");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Readings");
    await saved((t) => t.includes("The first line.\n\n## Readings\n\nLine 1"));
    assert.doesNotMatch(read(), /\//, "the '/' went with the pick");

    // above: near the window's bottom the box's bottom sits on the line, the field at the bottom, the list over it
    await page.setViewportSize({ width: 1200, height: 560 });
    await doc.locator("p", { hasText: "Line 30 of filler text." }).scrollIntoViewIfNeeded();
    await doc.locator("p", { hasText: "Line 30 of filler text." }).click();
    await page.keyboard.press(END);
    await page.keyboard.type(" /");
    await box.waitFor();
    await page.waitForTimeout(400);
    assert.match((await page.locator(".search.line").getAttribute("class"))!, /\babove\b/);
    const last = (await doc.locator("p", { hasText: "Line 30" }).boundingBox())!,
      b2 = (await box.boundingBox())!,
      f2 = (await field.boundingBox())!;
    assert.ok(
      Math.abs(b2.y + b2.height - (last.y - 4)) <= 2,
      `the box's bottom just over the line (${b2.y + b2.height} vs ${last.y})`,
    );
    assert.ok(Math.abs(f2.y + f2.height - (b2.y + b2.height)) <= 2, "the field is the box's bottom, touching the line");
    const rows = page.locator(".search.line .search-row");
    const firstY = (await rows.first().boundingBox())!.y,
      secondY = (await rows.nth(1).boundingBox())!.y;
    assert.ok(firstY > secondY, "read upward: the best match next to the field, the next one above it");
    if (shots) await page.screenshot({ path: path.join(shots, "slash-above-light.png") });
    // filtering: the list shrinks upward, the field doesn't move
    await page.keyboard.type("quo");
    const f3 = (await field.boundingBox())!;
    assert.ok(Math.abs(f3.y - f2.y) <= 1, `the field stays (${f3.y} vs ${f2.y})`);
    assert.ok((await box.boundingBox())!.height < b2.height, "the list shrank");
    // Esc: the '/' stays as typed
    await page.keyboard.press("Escape");
    await saved((t) => t.includes("Line 30 of filler text. /"));
    // a slash inside a word is just a slash
    await page.keyboard.type("a/b");
    assert.equal(await page.locator(".search.line").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a '/' pick is one step: one undo after each kind gives the line back as typed", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-undo-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "u.md");
  makeHub(hub, { id: "h_undotest", name: "undo" });
  fs.mkdirSync(path.join(hub, "notes"));
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const kinds: [string, string][] = [
      ["Heading 1", "# x\n"],
      ["Heading 2", "## x\n"],
      ["Heading 3", "### x\n"],
      ["Bulleted list", "- x\n"],
      ["Numbered list", "1. x\n"],
      ["To-do", "- [ ] x\n"],
      ["Quote", "> x\n"],
    ];
    for (const [label, want] of kinds) {
      fs.writeFileSync(file, "Start.\n\nx\n");
      await page.goto(`${url}?open=notes/u.md&mode=blocks`);
      const doc = page.locator(".pm-doc");
      await doc.locator("p", { hasText: /^x$/ }).click();
      await page.keyboard.press(END);
      await page.keyboard.type(" /");
      await page.locator(".search.line").waitFor();
      await page.keyboard.type(label);
      await page.keyboard.press("Enter");
      await saved(`Start.\n\n${want}`); // the space before the '/' went with it
      await page.keyboard.press("ControlOrMeta+z");
      await saved("Start.\n\nx /\n");
    }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: an equation opens in place, LaTeX on top and drawn below; '/' makes one; left empty it goes", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-eq-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_eqtest", name: "eq" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_EQ = "# Tank fill\n\nThe level falls as\n\n$$\nh(t) = h_0 - k t\n$$\n\nEnd.\n";
  fs.writeFileSync(file, NOTE_EQ);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      eq = doc.locator(".pm-math").first();
    await eq.locator(".katex").waitFor();
    assert.equal(await eq.locator(".pm-math-src").isVisible(), false, "drawn: no LaTeX showing");
    // a click opens it in place: the LaTeX on top, the drawn equation below, redrawn as you type
    await eq.locator(".pm-math-block").click();
    await doc.locator(".pm-math.pm-editing").waitFor();
    assert.equal(await eq.locator(".pm-math-src").innerText(), "h(t) = h_0 - k t");
    await page.keyboard.type(" + c");
    await page.waitForFunction(() =>
      document.querySelector(".pm-math.pm-editing .pm-math-block .katex")?.textContent?.includes("c"),
    );
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `equation-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    // Esc closes it: drawn again, the file plain Markdown
    await page.keyboard.press("Escape");
    assert.equal(await doc.locator(".pm-math.pm-editing").count(), 0);
    await saved(NOTE_EQ.replace("h_0 - k t\n", "h_0 - k t + c\n"));
    // '/' makes one on an empty line; a click away closes it
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("equation");
    await page.keyboard.press("Enter");
    await doc.locator(".pm-math.pm-editing").waitFor();
    await page.keyboard.type("q = k \\sqrt{h}");
    await doc.locator("h1").click();
    await saved(
      NOTE_EQ.replace("h_0 - k t\n", "h_0 - k t + c\n").replace("End.\n", () => "End.\n\n$$\nq = k \\sqrt{h}\n$$\n"),
    );
    // one left empty goes
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("equation");
    await page.keyboard.press("Enter");
    await doc.locator(".pm-math.pm-editing").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1200);
    assert.equal(await doc.locator(".pm-math").count(), 2, "the empty one is gone");
    assert.doesNotMatch(read(), /\$\$\n\n\$\$/);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: out of an equation that ends (or starts) the note; read-only never opens it; Ctrl A takes the block first", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-eq2-");
  const hub = path.join(tmp, "hub"),
    dir = path.join(hub, "notes");
  makeHub(hub, { id: "h_eq2test", name: "eq2" });
  fs.mkdirSync(dir);
  const files: Record<string, string> = {
    "last.md": "Text\n\n$$\nx\n$$\n",
    "first.md": "$$\ny\n$$\n\nText\n",
    "sealed.md": "---\nid: n_s\nsealed: 2026-11-29T10:00:00Z\n---\n$$\nz\n$$\n",
    "all.md": "# T\n\nOne two.\n\nThree.\n",
  };
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
  const saved = (f: string, want: string) => waitForFile(path.join(dir, f), want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const base = url;
    const open = async (f: string) => {
      await page.goto(`${base}?open=notes/${f}&mode=blocks`);
      await page.locator(".pm-doc").waitFor();
      await page.waitForTimeout(300);
    };
    const doc = page.locator(".pm-doc");
    // Esc on the note's last block: the gap cursor after it, which writes nothing unless typed at
    await open("last.md");
    await doc.locator(".pm-math .pm-math-block").click();
    await doc.locator(".pm-math.pm-editing").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await doc.locator(".pm-math.pm-editing").count(), 0, "closed");
    await page.waitForTimeout(1000);
    assert.equal(read("last.md"), files["last.md"], "the empty line after it writes nothing");
    await page.keyboard.type("after");
    await saved("last.md", "Text\n\n$$\nx\n$$\n\nafter\n");
    // ↓ from its last line leaves it too
    await doc.locator(".pm-math .pm-math-block").click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    assert.equal(await doc.locator(".pm-math.pm-editing").count(), 0);
    // ↑ from the first block's first line: a line above it
    await open("first.md");
    await doc.locator(".pm-math .pm-math-block").click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("ArrowUp");
    assert.equal(await doc.locator(".pm-math.pm-editing").count(), 0);
    await page.keyboard.type("above");
    await saved("first.md", "above\n\n$$\ny\n$$\n\nText\n");
    // read-only (a sealed note, as an example's): drawn only, a click opens nothing
    await open("sealed.md");
    await doc.locator(".pm-math .pm-math-block").click();
    await page.waitForTimeout(300);
    assert.equal(await doc.locator(".pm-math.pm-editing").count(), 0, "read-only: never an editor");
    // Ctrl A: the block first, then the note
    await open("all.md");
    await doc.locator("p", { hasText: "One two." }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("X");
    await saved("all.md", "# T\n\nX\n\nThree.\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a snippet's code is edited in place; a julia one has Run (Ctrl Enter, after a save) and its cell below", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-code-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "fit.md");
  makeHub(hub, { id: "h_codetest", name: "code" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_C = "# Fit\n\n```julia\nh = [0.42, 0.57]\n```\n\n```toml\ntolerance = 1e-6\n```\n\nEnd.\n";
  fs.writeFileSync(file, NOTE_C);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const runs: { hash: string; text: string }[] = [];
    // the manifest has a julia session and no python one (runtimes.list): '/' offers a Julia snippet only
    await page.route("**/api/runtimes", (route) =>
      route.fulfill({
        json: {
          sessions: [],
          runtimes: [
            { name: "julia", version: "1.11.9" },
            { name: "modelica", version: "4.0" },
          ],
        },
      }),
    );
    await page.route("**/api/run", async (route) => {
      runs.push({ hash: JSON.parse(route.request().postData()!).hash, text: read() });
      await route.fulfill({ json: { state: "queued", outputs: [] } });
    });
    await page.goto(`${url}?open=notes/fit.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      jl = doc.locator(".pm-code").first(),
      toml = doc.locator(".pm-code").nth(1);
    await jl.locator(".pm-code-out .chd").waitFor();
    assert.equal(await doc.locator(".pm-convert:visible").count(), 0, "Convert to a drawing is a Mermaid fence's only");
    assert.equal(await jl.locator(".pm-code-src").innerText(), "h = [0.42, 0.57]");
    assert.equal(await jl.locator(".pm-lang").inputValue(), "julia");
    assert.equal(await toml.locator(".pm-code-out").count(), 0, "a toml block isn't run: no cell");
    // the code edited in place
    await jl.locator(".pm-code-src").click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("sum(h) / length(h)");
    const after = NOTE_C.replace("h = [0.42, 0.57]\n", "h = [0.42, 0.57]\nsum(h) / length(h)\n");
    assert.equal(await page.locator(".search.line").count(), 0, "a '/' in code is a slash, not the menu");
    // Ctrl Enter: saved first, then run, by the code's hash
    await page.keyboard.press("ControlOrMeta+Enter");
    const end = Date.now() + 8000;
    while (!runs.length && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    const crypto = await import("node:crypto");
    assert.equal(
      runs[0]?.hash,
      crypto.createHash("sha256").update("julia\nh = [0.42, 0.57]\nsum(h) / length(h)").digest("hex").slice(0, 16),
    );
    assert.equal(runs[0].text, after, "the note was saved before the run");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `snippet-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    // the language: toml → python makes it a cell
    await toml.locator(".pm-lang").fill("python");
    await page.keyboard.press("Enter");
    await toml.locator(".pm-code-out .chd").waitFor();
    await saved(after.replace("```toml", "```python"));
    // '/' Julia snippet: a fence with its language, the caret in it
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("snippet");
    await page.getByRole("option", { name: /Julia snippet/ }).waitFor();
    assert.deepEqual(
      await page
        .getByRole("option", { name: /snippet/i })
        .allInnerTexts()
        .then((l) => l.filter((t) => /python|modelica/i.test(t))),
      [],
      "no snippet in a runtime the manifest hasn't",
    );
    for (let i = 0; i < "snippet".length; i++) await page.keyboard.press("Backspace");
    await page.keyboard.type("julia snip");
    await page.keyboard.press("Enter");
    await page.keyboard.type("x = 1");
    await saved(after.replace("```toml", "```python").replace("End.\n", "End.\n\n```julia\nx = 1\n```\n"));
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a table is a grid in place: cells, Tab, Enter adds a row, the toolbar's column, alignment and delete; '/' Table", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-grid-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "r.md");
  makeHub(hub, { id: "h_gridtest", name: "grid" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_T = "## Readings\n\n| step | level |\n| ---- | ----: |\n| 1    |  0.42 |\n\nEnd.\n";
  fs.writeFileSync(file, NOTE_T);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/r.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      grid = doc.locator(".pm-grid").first();
    await grid.locator("td", { hasText: "0.42" }).waitFor();
    assert.equal(await grid.locator(".tbw.on").count(), 0, "no toolbar until the caret is in it");
    assert.equal(
      await grid
        .locator("td")
        .nth(1)
        .evaluate((e) => getComputedStyle(e).textAlign),
      "right",
      "the level column is right-aligned, as its ----:",
    );
    // type in a cell: the table rewritten aligned, the toolbar shown
    await grid.locator("td", { hasText: "0.42" }).click();
    await page.keyboard.press(END);
    await page.keyboard.type("5");
    await grid.locator(".tbw.on .tbar").waitFor();
    await saved(NOTE_T.replace("| 1    |  0.42 |", "| 1    | 0.425 |"));
    // Enter on the last row: a new row, the caret in it, same column
    await page.keyboard.press("Enter");
    await page.keyboard.type("0.57");
    await saved(NOTE_T.replace("| 1    |  0.42 |", "| 1    | 0.425 |\n|      |  0.57 |"));
    // Shift Tab back to the step column: the new row's
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("2");
    await saved(NOTE_T.replace("| 1    |  0.42 |", "| 1    | 0.425 |\n| 2    |  0.57 |"));
    // the toolbar: center the column, add a column, delete it again
    await grid.locator(".tbar button", { hasText: "Center" }).click();
    await saved("## Readings\n\n| step | level |\n| :--: | ----: |\n|  1   | 0.425 |\n|  2   |  0.57 |\n\nEnd.\n");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `table-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    const bar = grid.locator(".tbar"),
      more = async (item: string) => {
        await bar.getByRole("button", { name: "More" }).click();
        await page.getByRole("menuitem", { name: item }).click();
      };
    await bar.getByRole("button", { name: "Column", exact: true }).click();
    assert.equal(await grid.locator("tr").first().locator("th").count(), 3);
    await more("Delete the column");
    assert.equal(await grid.locator("tr").first().locator("th").count(), 2);
    await saved("## Readings\n\n| step | level |\n| :--: | ----: |\n|  1   | 0.425 |\n|  2   |  0.57 |\n\nEnd.\n");
    // '/' Table: a 3 × 3 grid, its first header selected to type over
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");
    await page.keyboard.type("h");
    await saved(
      "## Readings\n\n| step | level |\n| :--: | ----: |\n|  1   | 0.425 |\n|  2   |  0.57 |\n\nEnd.\n\n| h   | Column 2 | Column 3 |\n| --- | -------- | -------- |\n|     |          |          |\n|     |          |          |\n",
    );
    const second =
      "\n\nEnd.\n\n| h   | Column 2 | Column 3 |\n| --- | -------- | -------- |\n|     |          |          |\n|     |          |          |\n";
    const first = () => read().slice(0, read().indexOf(second));
    const until = async (ok: (t: string) => boolean, what: string) => {
      const end = Date.now() + 8000;
      while (!ok(first()) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      assert.ok(ok(first()), `${what}: ${first()}`);
    };
    // what the toolbar (TableBar) offers: sort, the header off and on, a column's width, a spreadsheet's paste
    await grid.locator("td", { hasText: "0.425" }).click();
    await bar.getByRole("button", { name: /^Sort/ }).click(); // sorted A–Z already: Z–A
    await until((t) => /\| {2}2 {3}\| {2}0\.57 \|\n\| {2}1 {3}\| 0\.425 \|$/.test(t), "sorted Z–A by the level");
    await bar.getByRole("button", { name: "Header" }).click();
    await until(
      (t) => /^## Readings\n\n\| +\| +\|\n\| :-+: \| -+: \|\n\| step \| level \|\n/.test(t),
      "the header off: a blank one, its words a row",
    );
    assert.equal(await grid.locator("table.pm-nohead").count(), 1, "no header row drawn");
    await bar.getByRole("button", { name: "Header" }).click();
    await until((t) => t.startsWith("## Readings\n\n| step | level |\n"), "the header on again");
    // a column's edge dragged: its width, in the comment after the table; Width: fit the text takes it away
    const grip = grid.locator(".pm-grips .rsz").first();
    await grip.waitFor();
    const g = (await grip.boundingBox())!;
    // a click on it, no drag: nothing written, the column as drawn
    const was = read();
    await page.mouse.click(g.x + 3, g.y + 10);
    await page.waitForTimeout(1200);
    assert.equal(read(), was, "a click on the grip writes nothing");
    assert.equal(
      await grid
        .locator("col")
        .first()
        .evaluate((c) => (c as HTMLElement).style.width),
      "",
      "nor sets a width",
    );
    await page.mouse.move(g.x + 3, g.y + 10);
    await page.mouse.down();
    await page.mouse.move(g.x + 90, g.y + 10, { steps: 5 });
    await page.mouse.up();
    await until((t) => /\n<!-- table widths: \d+ auto -->$/.test(t), "the step column's width kept");
    assert.ok(
      await grid
        .locator("col")
        .first()
        .evaluate((c) => (c as HTMLElement).style.width.endsWith("ch")),
      "drawn that wide",
    );
    await grid.locator("td", { hasText: "0.425" }).click();
    await grid.locator("td").first().click();
    await more("Width: fit the text");
    await until((t) => !t.includes("table widths"), "the width gone");
    // a spreadsheet's rows pasted in a cell: filled from it, a column added to hold them
    await grid.locator("td").first().click();
    await doc.evaluate((el) => {
      const dt = new DataTransfer();
      dt.setData("text/plain", "7\t0.1\tok\n8\t0.2\tok\n");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await until(
      (t) => /\| step \| level \| Column 3 \|\n[^\n]*\n\| +7 +\| +0\.1 \| ok +\|\n\| +8 +\| +0\.2 \| ok +\|$/.test(t),
      "pasted, a column more",
    );
    await page.getByText("Pasted 2 × 3").waitFor();
    await page.keyboard.press("ControlOrMeta+z");
    await until((t) => !t.includes("ok"), "one undo takes the paste back");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a diagram draws in place and Edit opens it there; '/' Diagram draws a new one, Done writes the file and its line, Cancel writes nothing", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bdiag-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_bdiagtest", name: "bdiag" });
  fs.mkdirSync(path.join(hub, "notes", "diagrams"), { recursive: true });
  const loop = toSvg({
    shapes: [
      { id: "n1", kind: "box", text: "Fill", x: 0, y: 0, w: 120, h: 48 },
      { id: "n2", kind: "box", text: "Drain", x: 200, y: 0, w: 120, h: 48 },
    ],
    arrows: [{ from: "n1", to: "n2", text: "" }],
  });
  fs.writeFileSync(path.join(hub, "notes", "diagrams", "loop.diagram.svg"), loop);
  const NOTE_D = "# Tank\n\n![The loop](diagrams/loop.diagram.svg)\n\nThe steps.\n";
  fs.writeFileSync(file, NOTE_D);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8"),
    svg1 = path.join(hub, "notes", "diagrams", "tank-1.diagram.svg");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc");
    // the diagram drawn in place; Edit opens its surface there, Done unchanged writes the same bytes
    const fig = doc.locator(".pm-embed .dg-fig");
    await fig.locator("img").waitFor();
    assert.ok(
      await fig.locator("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 100),
      "the picture draws",
    );
    if (shots) await page.locator(".note").screenshot({ path: path.join(shots, "diagram-figure.png") });
    await fig.getByRole("button", { name: "Edit" }).click();
    const again = doc.locator(".pm-embed .dg-surf");
    await again.getByText("2 shapes · 1 arrow").waitFor();
    await again.getByRole("button", { name: /^Done/ }).click();
    await fig.locator("img").waitFor();
    assert.equal(
      fs.readFileSync(path.join(hub, "notes", "diagrams", "loop.diagram.svg"), "utf8"),
      loop,
      "reopened and Done: the same bytes",
    );
    assert.equal(read(), NOTE_D, "and the note unchanged");
    // '/' Diagram: the surface in place of the line; Cancel takes it away and writes nothing
    const slashDiagram = async () => {
      await doc.locator("p", { hasText: "The steps." }).click();
      await page.keyboard.press(END);
      await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      await page.locator(".search.line").waitFor();
      await page.keyboard.type("diagram");
      await page.keyboard.press("Enter");
    };
    await slashDiagram();
    const surf = doc.locator(".pm-embed .dg-surf");
    await surf.getByText("Start a diagram").waitFor();
    await surf.getByRole("button", { name: /^Cancel/ }).click();
    await surf.waitFor({ state: "detached" });
    await page.waitForTimeout(500);
    assert.equal(read(), NOTE_D, "Cancel: the note as it was");
    assert.ok(!fs.existsSync(svg1), "and no file");
    // again, Three steps, Done: the file beside the note and its image line where '/' was
    await slashDiagram();
    await surf.getByRole("button", { name: "Three steps" }).click();
    await surf.locator(".dg-n").nth(2).waitFor();
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `diagram-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    await surf.getByRole("button", { name: /^Done/ }).click();
    await page.getByText("Saved notes/diagrams/tank-1.diagram.svg").waitFor();
    await saved(NOTE_D + "\n![Diagram](diagrams/tank-1.diagram.svg)\n");
    assert.deepEqual(fromSvg(fs.readFileSync(svg1, "utf8"))!.shapes.length, 3);
    await doc.locator(".pm-embed .dg-fig img").nth(1).waitFor();
    // one undo takes the '/' pick back, the '/' as typed (as any kind's); the file stays
    await doc.locator("p", { hasText: "The steps." }).click();
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_D + "\n/\n");
    assert.ok(fs.existsSync(svg1));
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '/' Note or file embeds one with a picker under the block: a section, a flow, Create “…”; a click picks another; Esc leaves nothing", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bembed-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "test.md");
  makeHub(hub, { id: "h_bembedtest", name: "bembed" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.mkdirSync(path.join(hub, "flows"));
  fs.writeFileSync(
    path.join(hub, "notes", "Pump notes.md"),
    "# Pump notes\n\nIntro.\n\n## Curve\n\nThe head falls with flow.\n",
  );
  fs.writeFileSync(
    path.join(hub, "flows", "mix.psf"),
    JSON.stringify({ paperboat: 1, station: { name: "barista" }, flow: { nodes: [], edges: [] } }),
  );
  const NOTE_E = "# Pump test\n\nThe run.\n";
  fs.writeFileSync(file, NOTE_E);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/test.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      picker = page.locator(".search.line");
    await doc.locator("p", { hasText: "The run." }).waitFor();
    const slashEmbed = async () => {
      // the note's end by keys (a click there can land on the embed card over it): the empty line a pick leaves, else a new one
      await doc
        .locator("p")
        .first()
        .click({ position: { x: 4, y: 8 } });
      await page.keyboard.press("ControlOrMeta+End");
      if (
        await doc
          .locator("p")
          .last()
          .innerText()
          .then((t) => t.trim() !== "")
      )
        await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      await picker.waitFor();
      await page.keyboard.type("note or file");
      await page.keyboard.press("Enter");
      await picker.locator("input[placeholder^='A note']").waitFor();
    };
    // a section: the picker under the empty block, on its left edge; the section drawn in place
    await slashEmbed();
    await page.waitForTimeout(400); // the box's opening animation
    const box = (await doc.locator(".pm-embed").last().boundingBox())!,
      field = (await picker.locator(".search-box").boundingBox())!;
    assert.ok(
      Math.abs(field.x - box.x) < 2 && Math.abs(field.y - (box.y + box.height)) < 8,
      `the picker under the block, on its left edge: ${JSON.stringify({ box, field })}`,
    );
    await page.keyboard.type("curve");
    await picker.getByRole("option", { name: /Pump notes › Curve/ }).waitFor();
    assert.equal(await picker.getByRole("option", { name: /^Create/ }).count(), 0, "a match: no Create");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `embed-pick-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    await page.keyboard.press("Enter");
    await saved(NOTE_E + "\n![[Pump notes#Curve]]\n");
    await doc.locator(".pm-embed .notebody", { hasText: "The head falls with flow." }).waitFor();
    // a flow: its card
    await slashEmbed();
    await page.keyboard.type("mix");
    await picker.getByRole("option", { name: /mix\.psf/ }).waitFor();
    await page.keyboard.press("Enter");
    await saved(NOTE_E + "\n![[Pump notes#Curve]]\n\n![[mix.psf]]\n");
    await doc.locator(".pm-embed .flowcard").waitFor();
    // a name nothing has: Create “…” writes the line and the note beside this one
    await slashEmbed();
    await page.keyboard.type("Valve log");
    await picker.getByRole("option", { name: "Create “Valve log”" }).click();
    await saved(NOTE_E + "\n![[Pump notes#Curve]]\n\n![[mix.psf]]\n\n![[Valve log]]\n");
    {
      const end = Date.now() + 8000;
      while (!fs.existsSync(path.join(hub, "notes", "Valve log.md")) && Date.now() < end)
        await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(fs.existsSync(path.join(hub, "notes", "Valve log.md")), "the note created");
    if (shots) await page.locator(".note").screenshot({ path: path.join(shots, "embed-drawn.png") });
    // a click on the section's block: the picker again, a pick changes it
    await doc
      .locator(".pm-embed .embedcard")
      .first()
      .click({ position: { x: 4, y: 4 } });
    // (what it embeds now, Pump notes › Curve, comes first: the note itself is picked by name)
    await picker.waitFor();
    await page.keyboard.type("pump notes");
    await picker
      .getByRole("option", { name: /^Pump notes(?! ›)/ })
      .first()
      .click();
    const now = NOTE_E + "\n![[Pump notes]]\n\n![[mix.psf]]\n\n![[Valve log]]\n";
    await saved(now);
    // a click, then Enter, keeps what it embeds (it comes first, chosen); another pick is one undo step
    await doc
      .locator(".pm-embed .flowcard")
      .first()
      .click({ position: { x: 4, y: 4 } });
    await picker.waitFor();
    assert.match((await picker.getByRole("option").first().textContent()) ?? "", /mix\.psf/);
    assert.equal(await picker.getByRole("option").first().getAttribute("aria-selected"), "true");
    await page.keyboard.press("Enter");
    await picker.waitFor({ state: "detached" });
    await page.waitForTimeout(500);
    assert.equal(read(), now, "Enter kept it");
    await doc
      .locator(".pm-embed .flowcard")
      .first()
      .click({ position: { x: 4, y: 4 } });
    await picker.waitFor();
    await page.keyboard.type("valve log");
    await picker
      .getByRole("option", { name: /^Valve log/ })
      .first()
      .waitFor();
    await page.keyboard.press("Enter");
    await saved(NOTE_E + "\n![[Pump notes]]\n\n![[Valve log]]\n\n![[Valve log]]\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(now);
    // Esc with nothing picked: no block, the note as it was
    await slashEmbed();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    await page.waitForTimeout(500);
    assert.equal(await doc.locator(".pm-embed").count(), 3, "the empty embed gone");
    assert.equal(read(), now);
    // no Create for a name a file has (this note's own, a diagram's) or for one outside the hub
    for (const name of ["test", "../../../outside", "../outside", "a#b", "x]]y"]) {
      await slashEmbed();
      await page.keyboard.type(name);
      await page.waitForTimeout(200);
      assert.equal(await picker.getByRole("option", { name: /^Create/ }).count(), 0, `no Create for ${name}`);
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "detached" });
    }
    await page.waitForTimeout(300);
    assert.equal(read(), now, "nothing written");
    assert.ok(!fs.existsSync(path.join(tmp, "outside.md")) && !fs.existsSync(path.join(hub, "outside.md")));
    // a create that fails writes no line and leaves no block
    await page.route("**/api/create", (route) => route.fulfill({ status: 409, json: { error: "exists" } }));
    await slashEmbed();
    await page.keyboard.type("Flow log");
    await picker.getByRole("option", { name: "Create “Flow log”" }).click();
    await page.waitForTimeout(800);
    assert.equal(read(), now, "no line");
    assert.equal(await doc.locator(".pm-embed").count(), 3, "no block");
    await page.unroute("**/api/create");
    // a name with a path is normalised: the file where the link finds it, the line with the resolved name
    await slashEmbed();
    await page.keyboard.type("logs/../Pump log");
    await picker.getByRole("option", { name: /^Create/ }).click();
    await saved(now + "\n![[Pump log]]\n");
    assert.ok(fs.existsSync(path.join(hub, "Pump log.md")));
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: an embed written with a folder path (![[flows/mix.psf]], ![[notes/Pump notes#Curve]]): a click shows it first, Embedded now, and Enter keeps it", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bembedpath-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "test.md");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.mkdirSync(path.join(hub, "flows"));
  fs.writeFileSync(
    path.join(hub, ".paperboat", "hub.toml"),
    'id = "h_bembedpathtest"\nname = "bembedpath"\nschema = 3\n',
  );
  fs.writeFileSync(
    path.join(hub, "notes", "Pump notes.md"),
    "# Pump notes\n\nIntro.\n\n## Curve\n\nThe head falls with flow.\n",
  );
  fs.writeFileSync(path.join(hub, "notes", "Blocks.md"), "# Blocks\n");
  fs.writeFileSync(
    path.join(hub, "flows", "mix.psf"),
    JSON.stringify({ paperboat: 1, station: { name: "barista" }, flow: { nodes: [], edges: [] } }),
  );
  const NOTE_P = "# Pump test\n\n![[flows/mix.psf]]\n\n![[notes/Pump notes#Curve]]\n";
  fs.writeFileSync(file, NOTE_P);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/test.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      picker = page.locator(".search.line");
    await doc.locator(".pm-embed .flowcard").waitFor();
    await doc.locator(".pm-embed .notebody", { hasText: "The head falls with flow." }).waitFor();
    for (const [card, name] of [
      [".flowcard", /mix\.psf/],
      [".embedcard", /Pump notes › Curve/],
    ] as const) {
      await doc
        .locator(`.pm-embed ${card}`)
        .first()
        .click({ position: { x: 4, y: 4 } });
      await picker.waitFor();
      const first = picker.getByRole("option").first();
      assert.match((await first.textContent()) ?? "", name, `${card}: what it embeds comes first`);
      assert.equal(await first.getAttribute("aria-selected"), "true");
      await page.keyboard.press("Enter");
      await picker.waitFor({ state: "detached" });
      await page.waitForTimeout(500);
      assert.equal(fs.readFileSync(file, "utf8"), NOTE_P, `${card}: Enter kept it, as written`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '/' Image picks a picture (the hub's, or from this computer) with a caption under it; a file pasted or dropped becomes a block", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bmedia-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "photos.md");
  makeHub(hub, { id: "h_bmediatest", name: "bmedia" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.mkdirSync(path.join(hub, "media"));
  // a 64 × 40 PNG, drawn by the browser itself
  const probe = await chromium.launch({ executablePath: chrome });
  const png = Buffer.from(
    await (await probe.newPage()).evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 40;
      const g = c.getContext("2d")!;
      g.fillStyle = "#3a7";
      g.fillRect(0, 0, 64, 40);
      return c.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  await probe.close();
  fs.writeFileSync(path.join(hub, "media", "tank.png"), png);
  fs.writeFileSync(path.join(hub, "media", "log.csv"), "t\n1\n"); // a name a dropped file will share
  const NOTE_M = "# Photos\n\nThe rig.\n";
  fs.writeFileSync(file, NOTE_M);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/photos.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      picker = page.locator(".search.line");
    await doc.locator("p", { hasText: "The rig." }).waitFor();
    const slashImage = async () => {
      // the note's end by keys (a click there can land on the embed card over it): the empty line a pick leaves, else a new one
      await doc
        .locator("p")
        .first()
        .click({ position: { x: 4, y: 8 } });
      await page.keyboard.press("ControlOrMeta+End");
      if (
        await doc
          .locator("p")
          .last()
          .innerText()
          .then((t) => t.trim() !== "")
      )
        await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      await picker.waitFor();
      await page.keyboard.type("image");
      await page.keyboard.press("Enter");
      await picker.locator("input[placeholder='Pick image']").waitFor();
    };
    // the hub's picture, from the note's folder; drawn, its caption typed in the field under it
    await slashImage();
    assert.deepEqual(
      await picker
        .getByRole("option")
        .evaluateAll((rows) => rows.map((r) => r.querySelector("span")?.firstChild?.textContent)),
      ["From this computer…", "tank.png"],
      "images only: no note, no other file",
    );
    await page.keyboard.type("tank");
    await page.keyboard.press("Enter");
    await saved(NOTE_M + "\n![](../media/tank.png)\n");
    const fig = doc.locator(".pm-embed .pm-media").first();
    await fig.locator("img").waitFor();
    await fig.locator(".pm-caption").click();
    await page.keyboard.type("The tank [at] 0.42 m");
    await saved(NOTE_M + "\n![The tank \\[at\\] 0.42 m](../media/tank.png)\n");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `media-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    // From this computer…: copied in beside the note
    await slashImage();
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.type("computer");
    await page.keyboard.press("Enter");
    await (await chooser).setFiles({ name: "valve.png", mimeType: "image/png", buffer: png });
    await saved(NOTE_M + "\n![The tank \\[at\\] 0.42 m](../media/tank.png)\n\n![](valve.png)\n");
    assert.ok(fs.existsSync(path.join(hub, "notes", "valve.png")));
    // a click on the picture: the picker again; a pick changes the file, the caption kept
    const img = (await fig.locator("img").boundingBox())!;
    await page.mouse.click(img.x + 3, img.y + img.height - 3); // off its keys (a small picture: they cover its middle)
    await picker.waitFor();
    await page.keyboard.type("valve");
    await page.keyboard.press("Enter");
    await saved(NOTE_M + "\n![The tank \\[at\\] 0.42 m](valve.png)\n\n![](valve.png)\n");
    // a picture pasted: under the caret's block; a CSV dropped on the first line: a link under it
    const now = read();
    await doc.locator("p", { hasText: "The rig." }).click();
    await doc.evaluate((el, b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, png.toString("base64"));
    {
      const end = Date.now() + 8000;
      while (!/!\[\]\(pasted-[\d-]+\.png\)/.test(read()) && Date.now() < end)
        await new Promise((r) => setTimeout(r, 100));
    }
    const pasted = /!\[\]\((pasted-[\d-]+\.png)\)/.exec(read())![1];
    assert.equal(read(), now.replace("The rig.\n", `The rig.\n\n![](${pasted})\n`));
    assert.ok(fs.existsSync(path.join(hub, "notes", pasted)));
    const h = (await doc.locator("h1").boundingBox())!;
    await doc.evaluate(
      (el, at) => {
        const dt = new DataTransfer();
        dt.items.add(new File(["a,b\n1,2\n"], "data.csv", { type: "text/csv" }));
        el.dispatchEvent(
          new DragEvent("drop", { dataTransfer: dt, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }),
        );
      },
      { x: h.x + 20, y: h.y + h.height / 2 },
    );
    await saved(
      now.replace("# Photos\n", "# Photos\n\n[[data.csv]]\n").replace("The rig.\n", `The rig.\n\n![](${pasted})\n`),
    );
    // a dropped file whose name another file has: linked by its path
    const now2 = read();
    await doc.evaluate(
      (el, at) => {
        const dt = new DataTransfer();
        dt.items.add(new File(["t\n2\n"], "log.csv", { type: "text/csv" }));
        el.dispatchEvent(
          new DragEvent("drop", { dataTransfer: dt, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }),
        );
      },
      { x: h.x + 20, y: h.y + h.height / 2 },
    );
    await saved(now2.replace("# Photos\n", "# Photos\n\n[[notes/log.csv]]\n"));
    // the source's paste (an old ?mode=edit link opens it) shares the upload: a ![[…]] line of its own
    const before = read();
    await page.goto(`${url}?open=notes/photos.md&mode=edit`);
    await page.locator(".cm-line", { hasText: "The rig." }).click();
    await page.locator(".cm-content").evaluate((el, b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "rig.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, png.toString("base64"));
    await saved(before.replace("The rig.\n", "The rig.\n![[rig.png]]\n\n")); // the source's line, as Malachite always wrote it
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '$' opens a formula popover at the caret, '[[' the link picker; afterwards only the drawn math or the link shows", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-binline-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_binlinetest", name: "binline" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(path.join(hub, "notes", "Pump notes.md"), "# Pump notes\n\n## Curve\n\nThe head falls.\n");
  fs.writeFileSync(path.join(hub, "notes", "Valve log.md"), "# Valve log\n");
  const NOTE_I = "# Tank\n\nThe level\n";
  fs.writeFileSync(file, NOTE_I);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first(),
      pop = page.locator(".pm-mathpop"),
      picker = page.locator(".search.line");
    await para.waitFor();
    // '$': the popover under the caret, the line updated as the LaTeX is typed; Enter puts it in, the caret after it
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" is ");
    const caret = await doc.evaluate(() => {
      const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
      return { x: r.left, y: r.bottom };
    });
    await page.keyboard.type("$");
    await pop.waitFor();
    await page.waitForTimeout(100);
    const box = (await pop.boundingBox())!;
    assert.ok(
      Math.abs(box.x - caret.x) < 3 && box.y >= caret.y && box.y - caret.y < 10,
      `the popover at the caret: ${JSON.stringify({ box, caret })}`,
    );
    await page.keyboard.type("\\frac{a}{b}");
    await saved("# Tank\n\nThe level is $\\frac{a}{b}$\n");
    await pop.locator(".pm-mathout .katex").waitFor();
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `inline-math-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    await page.keyboard.press("Enter");
    await pop.waitFor({ state: "detached" });
    await page.keyboard.type(" high");
    await saved("# Tank\n\nThe level is $\\frac{a}{b}$ high\n");
    assert.equal(await para.locator(".pm-imath .katex").count(), 1, "only the drawn math shows");
    assert.ok(!(await para.innerText()).includes("$"), "no $ in sight");
    // a click on the formula: its popover again, with its LaTeX
    await para.locator(".pm-imath").click();
    await pop.waitFor();
    assert.equal(await pop.locator("input").inputValue(), "\\frac{a}{b}");
    await pop.locator("input").fill("x^2");
    await saved("# Tank\n\nThe level is $x^2$ high\n");
    await page.keyboard.press("Escape");
    await pop.waitFor({ state: "detached" });
    // Esc on an empty one: a '$' as typed, written \$
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" at $");
    await pop.waitFor();
    await page.keyboard.press("Escape");
    await pop.waitFor({ state: "detached" });
    await page.keyboard.type("5");
    await saved("# Tank\n\nThe level is $x^2$ high at \\$5\n");
    // '[[': the picker at the caret; a section picked shows as a link (its words), written [[Pump notes#Curve]]
    const reads: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/raw") reads.push(r.url());
    });
    await page.keyboard.type(", see [[");
    await picker.waitFor();
    await page.keyboard.type("curve");
    await picker.getByRole("option", { name: /Pump notes › Curve/ }).waitFor();
    assert.deepEqual(reads, [], "opening links reads headings from the index");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `inline-link-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    await page.keyboard.press("Enter");
    await saved("# Tank\n\nThe level is $x^2$ high at \\$5, see [[Pump notes#Curve]]\n");
    const link = para.locator(".cm-lp-wiki");
    assert.equal(await link.evaluate((e) => e.firstChild!.textContent), "Pump notes › Curve");
    // Backspace selects it, Enter opens the picker on it: another note
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await picker.waitFor();
    await page.keyboard.type("valve");
    await page.keyboard.press("Enter");
    await saved("# Tank\n\nThe level is $x^2$ high at \\$5, see [[Valve log]]\n");
    // Alt-click: the picker, Remove the link keeps its words
    await link.click({ modifiers: ["Alt"] });
    await picker.waitFor();
    await picker.getByRole("option", { name: "Remove the link" }).click();
    await saved("# Tank\n\nThe level is $x^2$ high at \\$5, see Valve log\n");
    // '[[' then Esc: the brackets as typed
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" [[");
    await picker.waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    await page.keyboard.type("x");
    await saved("# Tank\n\nThe level is $x^2$ high at \\$5, see Valve log [[x\n");
    // a link clicked follows it
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.type("[[");
    await picker.waitFor();
    await page.keyboard.type("pump notes");
    await page.keyboard.press("Enter");
    await para.locator(".cm-lp-wiki").click();
    await page.locator(".crumb b", { hasText: "Pump notes.md" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: over the line, the formula popover's field sits at the bottom touching the line and never moves; a re-picked link keeps its words", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bmathup-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "long.md");
  makeHub(hub, { id: "h_bmathuptest", name: "bmathup" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(path.join(hub, "notes", "Valve log.md"), "# Valve log\n");
  const NOTE_L =
    "# Long\n\n" +
    Array.from({ length: 30 }, (_, i) => `Line ${i + 1}.`).join("\n\n") +
    "\n\nSee [[Pump notes|the pump]].\n\nLast\n";
  fs.writeFileSync(file, NOTE_L);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 700 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/long.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      pop = page.locator(".pm-mathpop"),
      last = doc.locator("p", { hasText: "Last" });
    await last.scrollIntoViewIfNeeded();
    await last.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(END);
    await page.keyboard.type(" ");
    const caret = await doc.evaluate(() => {
      const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    await page.keyboard.type("$");
    await pop.waitFor();
    await page.waitForTimeout(150);
    assert.match((await pop.getAttribute("class"))!, /\babove\b/, "no room under the last line: over it");
    const field = () =>
      pop
        .locator("input")
        .boundingBox()
        .then((b) => b!);
    const f0 = await field();
    assert.ok(
      Math.abs(f0.y + f0.height - caret.top) <= 8,
      `the field touches the line: ${JSON.stringify({ f0, caret })}`,
    );
    const p0 = (await pop.locator(".pm-mathout").boundingBox())!;
    assert.ok(p0.y + p0.height <= f0.y + 1, "the drawn formula over the field");
    for (const tex of ["x", "\\frac{a}{b}", "\\frac{a}{\\frac{b}{\\frac{c}{\\sum_{i=1}^{n} d_i}}}"]) {
      await pop.locator("input").fill(tex);
      await page.waitForTimeout(250);
      const f = await field();
      assert.ok(
        Math.abs(f.y - f0.y) <= 1 && Math.abs(f.x - f0.x) <= 1,
        `the field never moves (${tex}): ${f.y} vs ${f0.y}`,
      );
    }
    const p1 = (await pop.locator(".pm-mathout").boundingBox())!;
    assert.ok(p1.height > p0.height + 10 && p1.y < p0.y - 10, "the formula grew upward");
    await page.keyboard.press("Enter");
    // a re-picked link keeps its words (its |alias)
    await doc.locator(".cm-lp-wiki").click({ modifiers: ["Alt"] });
    const picker = page.locator(".search.line");
    await picker.waitFor();
    await page.keyboard.type("valve");
    await page.keyboard.press("Enter");
    {
      const end = Date.now() + 8000;
      while (!read().includes("[[Valve log") && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(read(), /See \[\[Valve log\|the pump\]\]\./);
    assert.equal(await doc.locator(".cm-lp-wiki").evaluate((e) => e.firstChild!.textContent), "the pump");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a block's kind glyph is its handle: its menu, a drag moves it, Esc / Shift click / the margin select blocks, the keys move, delete and duplicate them", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bhandle-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "h.md");
  makeHub(hub, { id: "h_bhandletest", name: "bhandle" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_H = "# Tank\n\nFirst.\n\nSecond.\n\n$$\nx^2\n$$\n\n- a\n- b\n";
  fs.writeFileSync(file, NOTE_H);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/h.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      handle = page.locator(".pm-handle");
    // the note's blocks by their place: Tank, First., Second., the equation, the list
    const NAMES = ["Tank", "First.", "Second.", "x", "a"];
    const block = (t: string) => doc.locator("> *").nth(NAMES.indexOf(t));
    await block("Second.").waitFor();
    const hover = async (t: string) => {
      const b = (await block(t).boundingBox())!;
      await page.mouse.move(b.x + 30, b.y + 6);
      await handle.waitFor();
      return b;
    };
    // the glyph is the block's kind, on its first line, in the margin before it
    for (const [t, kind] of [
      ["Tank", "Heading 1"],
      ["Second.", "Text"],
      ["x", "Equation"],
      ["a", "Bulleted list"],
    ] as const) {
      const b = await hover(t);
      assert.match((await handle.getAttribute("aria-label"))!, new RegExp(`^${kind}:`), t);
      const h = (await handle.boundingBox())!;
      assert.ok(
        h.x + h.width <= b.x && h.y >= b.y - 4 && h.y < b.y + 24,
        `${t}: the handle before its first line ${JSON.stringify({ h, b })}`,
      );
    }
    // a click: the block's menu (the block selected); Move up
    await hover("Second.");
    await handle.click();
    const menu = page.locator(".pm-bmenu .menu");
    await menu.waitFor();
    assert.equal(await doc.locator(".pm-bsel").count(), 1);
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `handle-menu-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    await menu.getByRole("menuitem", { name: /Move up/ }).click();
    await saved("# Tank\n\nSecond.\n\nFirst.\n\n$$\nx^2\n$$\n\n- a\n- b\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_H);
    // Turn into: Heading 2, its words kept
    await hover("Second.");
    await handle.click();
    await menu.getByRole("menuitem", { name: /Turn into/ }).hover(); // the kit opens a submenu on hover
    await page.locator(".menu-sub").getByText("Heading 2", { exact: true }).click();
    await saved(NOTE_H.replace("Second.", "## Second."));
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_H);
    // a drag: Second. under the equation, one undo step
    const from = await hover("Second."),
      h = (await handle.boundingBox())!,
      list = (await block("a").boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + 5, from.y + 40, { steps: 4 });
    await page.mouse.move(h.x + 5, list.y + 3, { steps: 6 });
    await page.locator(".pm-dropline").waitFor();
    if (shots) await page.locator(".note").screenshot({ path: path.join(shots, "handle-drag.png") });
    await page.mouse.up();
    await saved("# Tank\n\nFirst.\n\n$$\nx^2\n$$\n\nSecond.\n\n- a\n- b\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_H);
    // Esc selects the caret's block, Shift ↓ one more, Alt Shift ↓ moves them, Backspace deletes them
    await block("First.").click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Shift+ArrowDown");
    assert.equal(await doc.locator(".pm-bsel").count(), 2);
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await saved("# Tank\n\n$$\nx^2\n$$\n\nFirst.\n\nSecond.\n\n- a\n- b\n");
    assert.equal(await doc.locator(".pm-bsel").count(), 2, "still selected after the move");
    await page.keyboard.press("Backspace");
    await saved("# Tank\n\n$$\nx^2\n$$\n\n- a\n- b\n");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_H);
    // Ctrl D at the caret: the block again, under it
    await block("Second.").click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("ControlOrMeta+d");
    await saved(NOTE_H.replace("Second.\n\n", "Second.\n\nSecond.\n\n"));
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_H);
    // Shift click on a handle grows the selection to its block; a drag down the margin selects what it crosses
    await block("First.").click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("Escape");
    await hover("x");
    await handle.click({ modifiers: ["Shift"] });
    assert.equal(await doc.locator(".pm-bsel").count(), 3, "First, Second and the equation");
    const t1 = (await block("Tank").boundingBox())!,
      s2 = (await block("Second.").boundingBox())!;
    // (in the margin: left of the handles, inside the note's column)
    const mx = (await page.locator(".livecol").boundingBox())!.x + 3;
    await page.mouse.move(mx, t1.y + 10);
    await page.mouse.down();
    await page.mouse.move(mx, s2.y + 8, { steps: 6 });
    await page.mouse.up();
    assert.equal(await doc.locator(".pm-bsel").count(), 3, "Tank, First and Second");
    assert.equal(await doc.locator("h1.pm-bsel").count(), 1, "from Tank (not the Shift click's three)");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: the clipboard: a copy is Markdown (and HTML for other apps), selected blocks copy and cut whole, pasted Markdown becomes blocks", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bclip-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "c.md");
  makeHub(hub, { id: "h_bcliptest", name: "bclip" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_C =
    "# Clip\n\nThe level follows $x^2$, see [[Pump notes|the pump]].\n\n| a |b|\n|-|-|\n| 1 | 2|\n\n$$\nq = k\\sqrt{h}\n$$\n\nEnd.\n";
  fs.writeFileSync(file, NOTE_C);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/c.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      line = doc.locator("p").first(),
      end = doc.locator("p", { hasText: "End." });
    await line.waitFor();
    const clip = () =>
      page.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const t = (k: string) => (item.types.includes(k) ? item.getType(k).then((b) => b.text()) : "");
        return { text: await t("text/plain"), html: await t("text/html") };
      });
    // a part of a line: Markdown as the text, the link's words and the math in the HTML
    await line.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(HOME);
    await page.keyboard.press(`Shift+${END}`);
    await page.keyboard.press("ControlOrMeta+c");
    let c = await clip();
    assert.equal(c.text, "The level follows $x^2$, see [[Pump notes|the pump]].");
    assert.match(c.html, /<a [^>]*data-lit="wiki"[^>]*>the pump<\/a>/, "other apps see the link's words");
    // pasted at the end of the last line: it merges into that line, the link and math kept
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" ");
    await page.keyboard.press("ControlOrMeta+v");
    await saved(NOTE_C.replace("End.\n", "End. The level follows $x^2$, see [[Pump notes|the pump]].\n"));
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_C);
    // selected blocks (the table and the equation): copied whole, byte for byte; cut, then pasted back after End.
    await line.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    assert.equal(await doc.locator(".pm-bsel").count(), 2);
    await page.keyboard.press("ControlOrMeta+c");
    c = await clip();
    assert.equal(c.text, "| a |b|\n|-|-|\n| 1 | 2|\n\n$$\nq = k\\sqrt{h}\n$$");
    await page.keyboard.press("ControlOrMeta+x");
    await saved("# Clip\n\nThe level follows $x^2$, see [[Pump notes|the pump]].\n\nEnd.\n");
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+v");
    await saved(
      "# Clip\n\nThe level follows $x^2$, see [[Pump notes|the pump]].\n\nEnd.\n\n| a |b|\n|-|-|\n| 1 | 2|\n\n$$\nq = k\\sqrt{h}\n$$\n",
    );
    // Markdown from elsewhere (plain text): blocks
    await page.evaluate(() => navigator.clipboard.writeText("## From elsewhere\n\n- one\n- [[Valve log]]"));
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+v");
    await saved(
      "# Clip\n\nThe level follows $x^2$, see [[Pump notes|the pump]].\n\nEnd.\n\n## From elsewhere\n\n- one\n- [[Valve log]]\n\n| a |b|\n|-|-|\n| 1 | 2|\n\n$$\nq = k\\sqrt{h}\n$$\n",
    );
    assert.equal(await doc.locator("h2", { hasText: "From elsewhere" }).count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: one history: typing, a property, a '/' pick, a move, a paste, a table cell and an equation each undo and redo in order", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bundo-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "u.md");
  makeHub(hub, { id: "h_bundotest", name: "bundo" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_U =
    "---\ntags: [tank, fill]\n---\n# Undo\n\nOne.\n\nTwo.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n$$\nx\n$$\n";
  fs.writeFileSync(file, NOTE_U);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/u.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      one = doc.locator("p", { hasText: "One" });
    await one.waitFor();
    const states = [NOTE_U];
    const step = async (want: string) => {
      await saved(want);
      states.push(want);
      await page.waitForTimeout(600);
    }; // apart: each its own undo step
    // typing
    await one.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(END);
    await page.keyboard.type(" More");
    await step(NOTE_U.replace("One.", "One. More"));
    // a property: a tag removed (in the table over the note)
    await page.getByRole("button", { name: "Remove fill" }).click();
    await step(states.at(-1)!.replace("tags: [tank, fill]", "tags: [tank]"));
    // a '/' pick: Two. made a heading (the '/' typed is a step of its own: the pick's undo gives it back, as typed)
    await doc.locator("p", { hasText: "Two." }).click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(HOME);
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await step(states.at(-1)!.replace("Two.", "/Two."));
    await page.keyboard.type("heading 2");
    await page.keyboard.press("Enter");
    await step(states.at(-1)!.replace("/Two.", "## Two."));
    // a move: Alt Shift ↑ on One.
    await one.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await step(states.at(-1)!.replace("# Undo\n\nOne. More\n", "One. More\n\n# Undo\n"));
    // a paste: Markdown at the end of Two.
    await page.evaluate(() => navigator.clipboard.writeText(" and [[Pump notes]]"));
    await doc.locator("h2", { hasText: "Two." }).click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(END);
    await page.keyboard.press("ControlOrMeta+v");
    await step(states.at(-1)!.replace("Two.", "Two. and [[Pump notes]]"));
    // a table cell
    await doc.locator(".pm-grid td", { hasText: "2" }).click();
    await page.keyboard.press(END);
    await page.keyboard.type("5");
    await step(
      states.at(-1)!.replace("| a | b |\n| - | - |\n| 1 | 2 |", "| a   | b   |\n| --- | --- |\n| 1   | 25  |"),
    );
    // an equation, in place
    await doc.locator(".pm-math .pm-math-block").click();
    await doc.locator(".pm-math.pm-editing").waitFor();
    await page.keyboard.press(END);
    await page.keyboard.type("^2");
    await page.keyboard.press("Escape");
    await step(states.at(-1)!.replace("$$\nx\n$$", () => "$$\nx^2\n$$")); // a function: "$$" in a replacement string is one "$"
    // undo, all the way back, one state at a time; then redo, all the way forward
    for (let i = states.length - 2; i >= 0; i--) {
      await page.keyboard.press("ControlOrMeta+z");
      await saved(states[i]);
    }
    for (let i = 1; i < states.length; i++) {
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await saved(states[i]);
    }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a paste from elsewhere can't forge our literals, and a javascript: link is never kept, pasted or loaded", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bclipsafe-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "s.md");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(
    path.join(hub, ".paperboat", "hub.toml"),
    'id = "h_bclipsafetest"\nname = "bclipsafe"\nschema = 3\n',
  );
  const NOTE_S = "# Safe\n\nA [bad](javascript:alert(1)) link and a [good](https://example.org) one.\n\nEnd.\n";
  fs.writeFileSync(file, NOTE_S);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(url).origin });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/s.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      end = doc.locator("p", { hasText: "End." });
    await end.waitFor();
    // loaded: the file's bytes kept (untouched), but no live javascript: anchor in the editor; the good one is a link
    assert.equal(await doc.locator('a[href^="javascript"]').count(), 0, "no live javascript: anchor");
    assert.equal(await doc.locator('a[href="https://example.org"]').count(), 1);
    // foreign HTML that forges our literal's attributes and a ProseMirror slice, with a javascript: link
    const evil =
      '<div data-pm-slice="0 0 []" data-malachite-blocks><p>Hi <span data-lit="text" data-src="<script>alert(1)</script>">x</span> ' +
      '<a data-lit="wiki" data-src="<iframe src=//evil.example>">y</a> <a href="javascript:alert(2)">click</a> <a href=" JAVASCRIPT:alert(3)">two</a> <a href="https://ok.example">ok</a></p></div>';
    // as a paste event carries it (raw, as from another app: the async clipboard would sanitise it first)
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await doc.evaluate((el, html) => {
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", "<script>alert(4)</script>");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, evil);
    const wait = async (ok: () => boolean) => {
      const t = Date.now() + 8000;
      while (!ok() && Date.now() < t) await new Promise((r) => setTimeout(r, 100));
    };
    await wait(() => read().includes("ok.example"));
    let text = read();
    assert.ok(text.includes("[ok](https://ok.example)"), text);
    assert.ok(!/<script|<iframe|alert\(4\)/i.test(text), `no forged literal, no plain-text fallback: ${text}`);
    assert.ok(!/javascript:alert\((2|3)\)/i.test(text), `no pasted javascript: link: ${text}`);
    assert.match(text, /Hi x y click two \[ok\]/, "their words kept");
    // Markdown from elsewhere with a javascript: link: the words, not the link
    await page.evaluate(() =>
      navigator.clipboard.writeText("see [this](javascript:alert(5)) and [that](mailto:a@b.org)"),
    );
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+v");
    await wait(() => read().includes("mailto:a@b.org"));
    text = read();
    assert.ok(!text.includes("alert(5)") && text.includes("see this and [that](mailto:a@b.org)"), text);
    assert.equal(await doc.locator('a[href^="javascript"]').count(), 0);
    assert.ok(text.includes("A [bad](javascript:alert(1)) link"), "the loaded file's own bytes stay as written");
    // another Malachite tab's copy (its own nonce, not ours): its Markdown text, so its [[link]] stays a link
    const paste = (html: string, plain: string) =>
      doc.evaluate(
        (el, [h, t]) => {
          const dt = new DataTransfer();
          if (h) dt.setData("text/html", h);
          dt.setData("text/plain", t);
          el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
        },
        [html, plain],
      );
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await paste(
      '<p>see <a data-lit="wiki">Valve log</a></p><span data-malachite-copy="another-tab"></span>',
      "see [[Valve log]] now",
    );
    await wait(() => read().includes("[[Valve log]]"));
    assert.ok(read().includes("see [[Valve log]] now"), read());
    // plain text with a script and a tag: written as their text, escaped, never as HTML
    await end.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await paste("", "<script>alert(6)</script>\n\nand <img src=x onerror=alert(7)>");
    await wait(() => read().includes("alert(7)"));
    text = read();
    assert.ok(
      text.includes("\\<script>alert(6)\\</script>") && text.includes("and \\<img src=x onerror=alert(7)>"),
      text,
    );
    assert.ok(!/(?<!\\)<(script|img)/.test(text), text);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a callout is drawn: its kind's icon and colour, the title line; a folding one opens and shuts; nothing written", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bcallout-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "c.md");
  makeHub(hub, { id: "h_bcallouttest", name: "bcallout" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_C =
    "# Callouts\n\n> [!tip] Remember the valve\n> Close it before the run.\n\n> [!warning]- Folded\n> The hidden words.\n\n> [!note]\n> No title of its own.\n\n> A plain quote.\n";
  fs.writeFileSync(file, NOTE_C);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/c.md`);
    const doc = page.locator(".pm-doc"),
      tip = doc.locator('blockquote[data-callout="tip"]');
    await tip.waitFor();
    assert.match((await tip.getAttribute("class"))!, /\bcallout accent\b/, "the tip's colour, as Read's");
    assert.equal(await tip.locator(".pm-callout-first .callout-icon").count(), 1, "its icon on the title line");
    assert.equal(
      (await tip.locator(".callout-title-text").innerText()).trim(),
      "Remember the valve",
      "the title, its first line",
    );
    assert.ok(!(await tip.innerText()).includes("[!tip]"), "no [!tip] showing");
    // folded at first (-): the title only; a click on its icon opens it, again shuts it
    const warn = doc.locator('blockquote[data-callout="warning"]');
    assert.equal(await warn.getByText("The hidden words.").isVisible(), false, "folded");
    assert.equal((await warn.innerText()).trim(), "Folded", "the title only, no - showing");
    await warn.locator(".pm-callout-mark").click();
    await warn.getByText("The hidden words.").waitFor();
    await warn.locator(".pm-callout-mark").click();
    await warn.getByText("The hidden words.").waitFor({ state: "hidden" });
    // no title: its kind's name; a plain quote stays a quote
    assert.equal(
      (await doc.locator('blockquote[data-callout="note"] .pm-callout-first').innerText()).split("\n")[0].trim(),
      "Note",
    );
    assert.equal(await doc.locator("blockquote:not([data-callout])").count(), 1);
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `callouts-${scheme}.png`) });
      }
    await page.waitForTimeout(800);
    assert.equal(fs.readFileSync(file, "utf8"), NOTE_C, "nothing written");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a snippet's code is coloured as the editor colours it, in the theme, light and dark", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bhl-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "h.md");
  makeHub(hub, { id: "h_bhltest", name: "bhl" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(
    file,
    "# Code\n\n```python\nx = 42  # the answer\n```\n\n```julia\nf(x) = 2x + 1\n```\n\n```nolang\nplain words 42\n```\n",
  );
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/h.md`);
    const code = (i: number) => page.locator(".pm-doc .pm-code-src").nth(i);
    await code(0).waitFor();
    const colour = (i: number, text: string) =>
      code(i).evaluate((el, t) => {
        const span = [...el.querySelectorAll("span")].find((s) => s.textContent === t);
        return span ? getComputedStyle(span).color : null;
      }, text);
    const plain = await code(0).evaluate((el) => getComputedStyle(el).color);
    const num = await colour(0, "42"),
      comment = await colour(0, "# the answer");
    assert.ok(
      num && comment && num !== plain && comment !== plain && num !== comment,
      `python: ${JSON.stringify({ plain, num, comment })}`,
    );
    assert.ok((await code(1).locator("span").count()) > 0, "julia too");
    assert.equal(await code(2).locator("span").count(), 0, "a language Malachite doesn't know: plain");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `highlight-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);
    assert.notEqual(await colour(0, "42"), num, "dark: the theme's dark colours");
    await page.emulateMedia({ colorScheme: "light" });
    // typed in: coloured as it is typed
    await code(0).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("y = 'hi'");
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".pm-code-src")][0].querySelectorAll("span").length > 0 &&
        [...[...document.querySelectorAll(".pm-code-src")][0].querySelectorAll("span")].some(
          (s) => s.textContent === "'hi'",
        ),
    );
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: Ctrl Shift Enter in the note runs every cell; Edit › Undo and Redo are the note's", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bkeys-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "k.md");
  makeHub(hub, { id: "h_bkeystest", name: "bkeys" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_K = "# Keys\n\nSome words.\n\n```python\nx = 1\n```\n\n```julia\ny = 2\n```\n";
  fs.writeFileSync(file, NOTE_K);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const asked: string[] = [];
    await page.route("**/api/run-all", async (route) => {
      asked.push(JSON.parse(route.request().postData()!).path);
      await route.fulfill({ json: [] });
    });
    await page.goto(`${url}?open=notes/k.md`);
    const doc = page.locator(".pm-doc"),
      words = doc.locator("p", { hasText: "Some words." });
    await words.waitFor();
    // Ctrl Shift Enter, the caret in the words: the note's cells run, as Note › Run all cells
    await words.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    const end = Date.now() + 5000;
    while (!asked.length && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(asked, ["notes/k.md"]);
    // Edit › Undo and Redo: the note's history
    const edit = async (item: string) => {
      await page.getByRole("menubar").getByRole("menuitem", { name: "Edit", exact: true }).click();
      return page.getByRole("menuitem", { name: new RegExp(`^${item}`) });
    };
    let undo = await edit("Undo");
    assert.equal(await undo.getAttribute("aria-disabled"), "true", "nothing to undo yet");
    await page.keyboard.press("Escape");
    await words.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(END);
    await page.keyboard.type(" More");
    await saved(NOTE_K.replace("Some words.", "Some words. More"));
    undo = await edit("Undo");
    assert.notEqual(await undo.getAttribute("aria-disabled"), "true");
    await undo.click();
    await saved(NOTE_K);
    await (await edit("Redo")).click();
    await saved(NOTE_K.replace("Some words.", "Some words. More"));
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: Ctrl F finds in the note (CodeMirror's panel's parts): next, case, regexp, by word, replace, replace all, one undo", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bfind-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "f.md");
  makeHub(hub, { id: "h_bfindtest", name: "bfind" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_F = "# Tank notes\n\nThe tank fills; a Tankard is not a tank.\n\n- tank 2\n\n```python\ntank = 3\n```\n";
  fs.writeFileSync(file, NOTE_F);
  // an example (read-only), as the Launcher lists one
  const ex = path.join(tmp, "examples", "malachite", "lab"),
    bin = path.join(tmp, "paperboat");
  makeHub(ex, { id: "h_bfindexample", name: "lab" });
  fs.writeFileSync(path.join(ex, "example.toml"), 'app = "malachite"\nname = "Lab"\n');
  fs.writeFileSync(path.join(ex, "tank.md"), NOTE_F);
  fs.writeFileSync(
    bin,
    `#!/bin/sh\necho '${JSON.stringify([{ app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") }])}'\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/f.md`);
    const doc = page.locator(".pm-doc");
    await doc.locator("h1").waitFor();
    await doc
      .locator("p")
      .first()
      .click({ position: { x: 4, y: 8 } });
    await page.keyboard.press("ControlOrMeta+f");
    const bar = page.getByRole("search", { name: "Find in the note" }),
      count = bar.locator(".pm-find-count");
    await bar.waitFor();
    await page.keyboard.type("tank");
    // the heading, the paragraph (twice and Tankard), the list, the code: case ignored
    await count.getByText("6").waitFor();
    assert.equal(await doc.locator(".pm-match").count(), 6, "every match marked");
    await bar.getByRole("checkbox", { name: "by word" }).check();
    await count.getByText("5").waitFor(); // not Tankard
    await bar.getByRole("checkbox", { name: "match case" }).check();
    await count.getByText("4").waitFor(); // not Tank in the heading
    await bar.getByRole("textbox", { name: "Find" }).press("Enter");
    await count.getByText("1 of 4").waitFor();
    assert.deepEqual(await doc.locator(".pm-match-on").allInnerTexts(), ["tank"], "the current match, outlined");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `find-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    // replace: the current one; replace all: the rest, one undo step
    await bar.getByRole("textbox", { name: "Replace" }).fill("vessel");
    await bar.getByRole("button", { name: "replace", exact: true }).click();
    await saved(NOTE_F.replace("The tank fills", "The vessel fills"));
    await bar.getByRole("button", { name: "replace all" }).click();
    const all =
      "# Tank notes\n\nThe vessel fills; a Tankard is not a vessel.\n\n- vessel 2\n\n```python\nvessel = 3\n```\n";
    await saved(all);
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    assert.equal(await doc.locator(".pm-match").count(), 0, "the marks go with the bar");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_F.replace("The tank fills", "The vessel fills"));
    // a regexp with a group
    await page.keyboard.press("ControlOrMeta+f");
    await bar.getByRole("textbox", { name: "Find" }).fill("(\\d)");
    await bar.getByRole("checkbox", { name: "regexp" }).check();
    await count.getByText("2").waitFor();
    await bar.getByRole("textbox", { name: "Replace" }).fill("#$1");
    await bar.getByRole("button", { name: "replace all" }).click();
    await saved(
      NOTE_F.replace("The tank fills", "The vessel fills")
        .replace("tank 2", "tank #2")
        .replace("tank = 3", "tank = #3"),
    );
    assert.deepEqual(errors, []);
    // a read-only example: Ctrl F finds there too (the window's Edit › Find and replace: its note takes no focus), even
    // after a click outside the note; no replace, nothing written
    const w = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(w.status, 200, await w.text());
    const two = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    await two.goto(url);
    await two.getByRole("treeitem", { name: /^tank/ }).click();
    await two.locator(".pm-doc h1").waitFor();
    assert.equal(await two.locator(".pm-doc").getAttribute("contenteditable"), "false");
    await two.locator(".crumb").click(); // outside the note
    await two.keyboard.press("ControlOrMeta+f");
    const roBar = two.getByRole("search", { name: "Find in the note" });
    await roBar.waitFor();
    await two.keyboard.type("tank");
    await roBar.locator(".pm-find-count").getByText("6").waitFor();
    await two.keyboard.press("Enter");
    await roBar.locator(".pm-find-count").getByText("1 of 6").waitFor();
    assert.equal(await roBar.getByRole("textbox", { name: "Replace" }).count(), 0, "nothing to replace in");
    assert.equal(fs.readFileSync(path.join(ex, "tank.md"), "utf8"), NOTE_F, "the example as it was");
  } finally {
    await close();
  }
});

test("Blocks: a picture embedded mid-sentence is drawn in its line; a note embedded so stays a link", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-binl-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "i.md");
  makeHub(hub, { id: "h_binltest", name: "binl" });
  fs.mkdirSync(path.join(hub, "notes", "media"), { recursive: true });
  const probe = await chromium.launch({ executablePath: chrome });
  const png = Buffer.from(
    await (await probe.newPage()).evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 48;
      c.height = 24;
      const g = c.getContext("2d")!;
      g.fillStyle = "#37a";
      g.fillRect(0, 0, 48, 24);
      return c.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  await probe.close();
  fs.writeFileSync(path.join(hub, "notes", "pic.png"), png);
  fs.writeFileSync(path.join(hub, "notes", "media", "b.png"), png);
  fs.writeFileSync(path.join(hub, "notes", "Other.md"), "# Other\n");
  const NOTE_I =
    "# Inline\n\nHere ![[pic.png]] sits mid-sentence, ![the b](media/b.png) too, and ![[Other]] is a note.\n";
  fs.writeFileSync(file, NOTE_I);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/i.md`);
    const line = page.locator(".pm-doc p").first(),
      pics = line.locator(".pm-inline-embed img");
    await pics.nth(1).waitFor();
    for (const i of [0, 1])
      assert.ok(
        await pics.nth(i).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 48),
        `picture ${i} drawn from the hub`,
      );
    const words = await line.evaluate((p) => {
      const c = p.cloneNode(true) as HTMLElement;
      c.querySelectorAll(".pm-inline-embed").forEach((e) => e.remove());
      return c.textContent!.replace(/\s+/g, " ").trim();
    });
    assert.equal(
      words,
      "Here sits mid-sentence, too, and Other is a note.",
      "the words around them, no syntax, the note a link",
    );
    assert.equal(await line.locator(".pm-embed-link", { hasText: "Other" }).count(), 1);
    if (shots) await page.locator(".note").screenshot({ path: path.join(shots, "inline-media.png") });
    await page.waitForTimeout(800);
    assert.equal(fs.readFileSync(file, "utf8"), NOTE_I, "nothing written");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a right click in the note opens the Note menu there; its Insert makes the cell, the table or the diagram at the click", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-bctx-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "x.md");
  makeHub(hub, { id: "h_bctxtest", name: "bctx" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_X = "# Menu\n\nFirst.\n\nSecond.\n";
  fs.writeFileSync(file, NOTE_X);
  const SEALED_X = "---\nid: n_sx\nsealed: 2026-11-29T10:00:00Z\n---\n# Sealed\n\nKept as it is.\n";
  fs.writeFileSync(path.join(hub, "notes", "s.md"), SEALED_X);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/x.md`);
    const doc = page.locator(".pm-doc"),
      first = doc.locator("p", { hasText: "First." });
    await first.waitFor();
    await first.click({ button: "right" });
    const menu = page.locator(".ctxmenu").getByRole("menu", { name: "Note" });
    await menu.waitFor();
    for (const item of ["Insert Julia cell", "Insert Python cell", "Insert table", "Insert diagram"])
      await menu.getByRole("menuitem", { name: item }).waitFor();
    await menu.getByRole("menuitem", { name: "Insert Python cell" }).click();
    await page.keyboard.type("x = 1");
    await saved("# Menu\n\nFirst.\n\n```python\nx = 1\n```\n\nSecond.\n");
    // under Second.: a table
    await doc.locator("p", { hasText: "Second." }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Insert table" }).click();
    await page.keyboard.type("A");
    await saved(
      "# Menu\n\nFirst.\n\n```python\nx = 1\n```\n\nSecond.\n\n| A   | Column 2 | Column 3 |\n| --- | -------- | -------- |\n|     |          |          |\n|     |          |          |\n",
    );
    // a right click on a cell's own parts is theirs: no Note menu
    await page.keyboard.press("Escape");
    await doc.locator(".pm-code-head").first().click({ button: "right" });
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".ctxmenu").count(), 0);
    // a sealed note: the menu all the same, its inserts greyed with why (0.1.7's), nothing written
    await page.goto(`${url}?open=notes/s.md`);
    const kept = page.locator(".pm-doc p", { hasText: "Kept as it is." });
    await kept.waitFor();
    await kept.click({ button: "right" });
    await menu.waitFor();
    for (const item of ["Insert Julia cell", "Insert Python cell", "Insert table", "Insert diagram"])
      assert.equal(
        await menu.getByRole("menuitem", { name: item }).getAttribute("aria-disabled"),
        "true",
        `${item} greyed`,
      );
    await page.keyboard.press("Escape");
    assert.equal(fs.readFileSync(path.join(hub, "notes", "s.md"), "utf8"), SEALED_X);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks is the one view: old ?mode= links open it (edit, the source), Ctrl K › Edit source and back, no view switch", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-onemode-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_onemode", name: "onemode" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const base = `${url}?open=notes/tank.md`;
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    // a link with any mode (read and live from older links) opens the note in Blocks; no mode switch in its foot
    for (const m of ["", "&mode=read", "&mode=live", "&mode=blocks"]) {
      await page.goto(base + m);
      await page.locator(".pm-doc h1", { hasText: "Tank fill" }).waitFor();
      assert.equal(await page.locator(".note .cm-editor").count(), 0, `${m || "no mode"}: no Markdown editor`);
    }
    assert.equal(await page.locator('.efoot [role="radio"]').count(), 0, "no view switch");
    // Ctrl K › Edit source: the Markdown, raw, as it is on disk; back to the note
    const command = async (name: string) => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type(name);
      await page.keyboard.press("Enter");
    };
    await command("Edit source");
    await page.locator(".note .cm-content", { hasText: "tags: [tank]" }).waitFor();
    assert.equal(await page.locator(".pm-doc").count(), 0);
    await page.locator(".note .notch-peek").hover();
    await page.locator(".efoot").getByRole("button", { name: "Back to the note" }).click();
    await page.locator(".pm-doc h1", { hasText: "Tank fill" }).waitFor();
    await command("Edit source");
    await page.locator(".note .cm-content").waitFor();
    await command("Back to the note");
    await page.locator(".pm-doc h1").waitFor();
    // an old Edit link opens the source
    await page.goto(base + "&mode=edit");
    await page.locator(".note .cm-content", { hasText: "# Tank fill" }).waitFor();
    assert.equal(fs.readFileSync(file, "utf8"), NOTE, "nothing written");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: read-only (a sealed note, as an example's): a snippet's language field can't change, and nothing is saved", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-rocode-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "s.md");
  makeHub(hub, { id: "h_rocode", name: "rocode" });
  fs.mkdirSync(path.join(hub, "notes"));
  const SEALED = "---\nid: n_s\nsealed: 2026-11-29T10:00:00Z\n---\n```toml\nx = 1\n```\n";
  fs.writeFileSync(file, SEALED);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().includes("/api/note")) writes.push(r.url());
    });
    await page.goto(`${url}?open=notes/s.md&mode=blocks`);
    const lang = page.locator(".pm-doc .pm-lang");
    await lang.waitFor();
    assert.equal(await lang.getAttribute("readonly"), "", "the language field is read-only");
    await lang.click();
    await page.keyboard.press(END);
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1200);
    assert.equal(await lang.inputValue(), "toml");
    // no handle, and neither a drag down the margin nor Esc selects a block
    const code = (await page.locator(".pm-doc .pm-code").boundingBox())!;
    await page.mouse.move(code.x + 40, code.y + 10);
    await page.mouse.move(code.x - 30, code.y + 4);
    await page.mouse.down();
    await page.mouse.move(code.x - 30, code.y + code.height - 4, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".pm-handle").count(), 0, "no handle");
    assert.equal(await page.locator(".pm-doc .pm-bsel").count(), 0, "nothing selected");
    assert.deepEqual(writes, [], "no save asked for");
    assert.equal(fs.readFileSync(file, "utf8"), SEALED);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

// The gap cursor (prosemirror-gapcursor): a place with no line to click, after a note's final table, equation, embed,
// diagram or snippet, or between two of them. A click there or the arrows past a block's edge put it there; typing,
// Enter or '/' makes the line; nothing typed writes nothing. One hub for the three tests below.
const GAP_NOTES: Record<string, string> = {
  "table.md": "# T\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
  "equation.md": "# T\n\n$$\nx\n$$\n",
  "embed.md": "# T\n\n![[Pump notes]]\n",
  "diagram.md": "# T\n\n![The loop](diagrams/loop.diagram.svg)\n",
  "snippet.md": "# T\n\n```toml\nx = 1\n```\n",
  "gap.md": "# T\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n$$\nx\n$$\n\n```toml\nx = 1\n```\n\nEnd.\n",
  "sealed.md": "---\nid: n_s\nsealed: 2026-11-29T10:00:00Z\n---\n# T\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
  "embeds.md": "# T\n\n![[Pump notes]]\n\n![The loop](diagrams/loop.diagram.svg)\n",
};
async function gapHub(
  name: string,
  body: (h: {
    page: import("playwright-core").Page;
    base: string;
    dir: string;
    ex: string;
    open: (f: string) => Promise<void>;
    saved: (f: string, want: string) => Promise<void>;
    writes: string[];
  }) => Promise<void>,
  touch = false,
) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `malachite-${name}-`)));
  const hub = path.join(tmp, "hub"),
    dir = path.join(hub, "notes");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.mkdirSync(path.join(dir, "diagrams"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), `id = "h_${name}test"\nname = "${name}"\nschema = 3\n`);
  for (const [f, t] of Object.entries(GAP_NOTES)) fs.writeFileSync(path.join(dir, f), t);
  fs.writeFileSync(path.join(dir, "Pump notes.md"), "# Pump notes\n\nThe head falls with flow.\n");
  fs.writeFileSync(
    path.join(dir, "diagrams", "loop.diagram.svg"),
    toSvg({ shapes: [{ id: "n1", kind: "box", text: "Fill", x: 0, y: 0, w: 120, h: 48 }], arrows: [] }),
  );
  // an example (read-only), as the Launcher lists one
  const ex = path.join(tmp, "examples", "malachite", "lab"),
    bin = path.join(tmp, "paperboat");
  fs.mkdirSync(path.join(ex, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(ex, "example.toml"), 'app = "malachite"\nname = "Lab"\n');
  fs.writeFileSync(path.join(ex, ".paperboat", "hub.toml"), `id = "h_${name}example"\nname = "lab"\nschema = 3\n`);
  fs.writeFileSync(path.join(ex, "table.md"), GAP_NOTES["table.md"]);
  fs.writeFileSync(
    bin,
    `#!/bin/sh\necho '${JSON.stringify([{ app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") }])}'\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  const saved = (f: string, want: string) => waitForFile(path.join(dir, f), want);
  try {
    const page = await (
      await browser.newContext({ viewport: { width: 1200, height: 900 }, hasTouch: touch })
    ).newPage();
    const errors: string[] = [],
      writes: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().includes("/api/note")) writes.push(r.url());
    });
    const base = url;
    const open = async (f: string) => {
      await page.goto(`${base}?open=notes/${f}&mode=blocks`);
      await page.locator(".pm-doc > h1").waitFor();
      await page.waitForTimeout(500);
    };
    await body({ page, base, dir, ex, open, saved, writes });
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
}
/** The gap cursor's neighbours: the classes of the blocks before and after it ("" at the note's end), or null: none. */
const gapAt = (page: import("playwright-core").Page) =>
  page.locator(".pm-doc .ProseMirror-gapcursor").evaluateAll((l) => {
    if (l.length !== 1) return null;
    const side = (e: Element | null, dir: "previousElementSibling" | "nextElementSibling") => {
      while (e && /pm-gap-hover/.test(e.className)) e = e[dir];
      return e?.className ?? "";
    };
    return [
      side(l[0].previousElementSibling, "previousElementSibling"),
      side(l[0].nextElementSibling, "nextElementSibling"),
    ] as [string, string];
  });

test("Blocks: a click under a final table, equation, embed, diagram or snippet puts the gap cursor there; typing makes the line; else nothing is written", {
  skip,
  timeout: 180_000,
}, async () => {
  await gapHub("gapend", async ({ page, open, saved, dir }) => {
    const doc = page.locator(".pm-doc");
    for (const [f, last, far] of [
      ["table.md", /pm-grid/, true],
      ["equation.md", /pm-math/, false],
      ["embed.md", /pm-embed/, false],
      ["diagram.md", /pm-embed/, false],
      ["snippet.md", /pm-code/, true],
    ] as const) {
      await open(f);
      if (f === "diagram.md") await doc.locator(".dg-fig img").waitFor();
      if (f === "embed.md") await doc.getByText("The head falls with flow.").waitFor();
      const box = (await doc.locator(":scope > *").last().boundingBox())!;
      // the space under it: just under it (in the note), or far under it (the pane below the note's text)
      const pane = (await page.locator(".note .edit.blocks").boundingBox())!;
      const at = { x: box.x + 40, y: far ? pane.y + pane.height - 16 : box.y + box.height + 24 };
      await page.mouse.move(at.x, at.y);
      assert.equal(await doc.locator(".pm-gap-hover").count(), 1, `${f}: the space is tinted under the pointer`);
      await page.mouse.click(at.x, at.y);
      const g = await gapAt(page);
      assert.ok(
        g && last.test(g[0]) && g[1] === "",
        `${f}: the gap cursor after the last block (${JSON.stringify(g)})`,
      );
      assert.equal(await doc.locator(":scope > p").count(), 0, `${f}: no line made`);
      await page.waitForTimeout(1000);
      assert.equal(
        fs.readFileSync(path.join(dir, f), "utf8"),
        GAP_NOTES[f],
        `${f}: clicked, nothing typed: byte for byte`,
      );
      await page.keyboard.type("After it");
      await saved(f, `${GAP_NOTES[f]}\nAfter it\n`);
    }
  });
});

test("Blocks: typing while an arrow has selected an embed keeps the embed: the text goes on a line after it (QA 0.4.0 N2)", {
  skip,
  timeout: 120_000,
}, async () => {
  await gapHub("gapsel", async ({ page, open, saved, dir }) => {
    const doc = page.locator(".pm-doc"),
      f = "embeds.md",
      read = () => fs.readFileSync(path.join(dir, f), "utf8");
    await open(f);
    await doc.locator(".dg-fig img").waitFor();
    await doc.getByText("The head falls with flow.").waitFor();
    // under the last block (the end gap), then ↑: the diagram selected; a word typed
    const box = (await doc.locator(":scope > *").last().boundingBox())!;
    await page.mouse.click(box.x + 40, box.y + box.height + 24);
    await page.keyboard.press("ArrowUp");
    assert.equal(await doc.locator(".ProseMirror-selectednode").count(), 1, "↑ from the end gap: the diagram selected");
    await page.keyboard.type("Kept");
    await saved(f, `${GAP_NOTES[f]}\nKept\n`);
    // ↓ from the heading: the first embed selected; a word typed goes after it, the embed stays
    await doc.locator(":scope > h1").click();
    await page.keyboard.press(END);
    await page.keyboard.press("ArrowDown");
    assert.equal(await doc.locator(".ProseMirror-selectednode").count(), 1, "↓ from the heading: the embed selected");
    await page.keyboard.type("Also");
    await saved(f, "# T\n\n![[Pump notes]]\n\nAlso\n\n![The loop](diagrams/loop.diagram.svg)\n\nKept\n");
    assert.match(read(), /!\[\[Pump notes\]\]/);
  });
});

test("Blocks: End and Home on a heading before an embed keep the caret in the heading (⌘ → and ⌘ ← on a Mac, malachite#461)", {
  skip,
  timeout: 120_000,
}, async () => {
  await gapHub("lineend", async ({ page, open, saved }) => {
    const doc = page.locator(".pm-doc"),
      f = "embeds.md";
    await open(f);
    await doc.getByText("The head falls with flow.").waitFor();
    const where = () =>
      page.evaluate(() => {
        const n = getSelection()?.anchorNode;
        const el = n && (n.nodeType === 1 ? (n as Element) : n.parentElement);
        return el?.closest(".pm-doc > h1") ? "heading" : `${el?.tagName}.${el?.className}`;
      });
    // End in the heading, and End again there: still in the heading, and what's typed goes on it
    await doc.locator(":scope > h1").click();
    await page.keyboard.press(END);
    assert.equal(await where(), "heading", "End: the caret still in the heading");
    await page.keyboard.press(END);
    assert.equal(await where(), "heading", "End again: the caret still in the heading");
    await page.keyboard.type("ank");
    await saved(f, "# Tank\n\n![[Pump notes]]\n\n![The loop](diagrams/loop.diagram.svg)\n");
    // Home, then Shift End: the heading's words selected, typed over
    await page.keyboard.press(HOME);
    assert.equal(await where(), "heading", "Home: the caret still in the heading");
    await page.keyboard.press(`Shift+${END}`);
    await page.keyboard.type("Pump");
    await saved(f, "# Pump\n\n![[Pump notes]]\n\n![The loop](diagrams/loop.diagram.svg)\n");
  });
});

test("Blocks: Ctrl Home and Ctrl End go to the note's start and end, the gap cursor where the first or last block has no line (QA 0.4.0 N3)", {
  skip,
  timeout: 120_000,
}, async () => {
  await gapHub("gaphome", async ({ page, open, saved, dir }) => {
    const doc = page.locator(".pm-doc"),
      f = "embed.md";
    await open(f);
    await doc.getByText("The head falls with flow.").waitFor();
    // from the heading, Ctrl End: under the last block (an embed), where typing makes a line after it
    await doc.locator(":scope > h1").click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("ControlOrMeta+End");
    const g = await gapAt(page);
    assert.ok(
      g && /pm-embed/.test(g[0]) && g[1] === "",
      `Ctrl End: the gap cursor after the last embed (${JSON.stringify(g)})`,
    );
    await page.keyboard.type("End");
    await saved(f, `${GAP_NOTES[f]}\nEnd\n`);
    // a note that starts with an embed: Ctrl Home from its end, the gap cursor above it
    fs.writeFileSync(path.join(dir, "top.md"), "![[Pump notes]]\n\nLast line.\n");
    await page.goto(page.url().replace(/open=[^&]*/, "open=notes/top.md"));
    await doc.getByText("Last line.").waitFor();
    await page.waitForTimeout(500);
    await doc.getByText("Last line.").click();
    await page.keyboard.press(END);
    await page.keyboard.press("ControlOrMeta+Home");
    const h = await gapAt(page);
    assert.ok(
      h && h[0] === "" && /pm-embed/.test(h[1]),
      `Ctrl Home: the gap cursor before the first embed (${JSON.stringify(h)})`,
    );
    await page.keyboard.type("Top");
    await saved("top.md", "Top\n\n![[Pump notes]]\n\nLast line.\n");
  });
});

test("Blocks: the gap cursor between two blocks: a click in the gap, the arrows in and out; a letter, Enter, '/' and Backspace there", {
  skip,
  timeout: 180_000,
}, async () => {
  await gapHub("gapmid", async ({ page, open, saved, dir }) => {
    const doc = page.locator(".pm-doc"),
      f = "gap.md",
      NOTE_G = GAP_NOTES[f],
      read = () => fs.readFileSync(path.join(dir, f), "utf8");
    await open(f);
    const tb = (await doc.locator(".pm-grid").boundingBox())!,
      mb = (await doc.locator(".pm-math").boundingBox())!;
    const gap = { x: tb.x + 60, y: (tb.y + tb.height + mb.y) / 2 };
    // a click in the gap between the table and the equation (no line there to click)
    await page.mouse.move(gap.x, gap.y);
    assert.equal(await doc.locator(".pm-gap-hover").count(), 1, "the gap is tinted under the pointer");
    await page.mouse.click(gap.x, gap.y);
    let g = await gapAt(page);
    assert.ok(
      g && /pm-grid/.test(g[0]) && /pm-math/.test(g[1]),
      `between the table and the equation: ${JSON.stringify(g)}`,
    );
    // the arrows: ↓ into the equation, ↓ out of it to the gap before the snippet, ↓ into the snippet; ← back to the gap,
    // ↑ into the equation, ↑ out to the first gap, ↑ into the table; ↓ from the table's last row back to the gap
    await page.keyboard.press("ArrowDown");
    assert.equal(await doc.locator(".pm-math.pm-editing").count(), 1, "↓: in the equation");
    await page.keyboard.press("ArrowDown");
    g = await gapAt(page);
    assert.ok(
      g && /pm-math/.test(g[0]) && /pm-code/.test(g[1]),
      `↓ out of the equation: the gap before the snippet: ${JSON.stringify(g)}`,
    );
    await page.keyboard.press("ArrowDown");
    assert.equal(await gapAt(page), null, "↓: in the snippet");
    assert.equal(
      await page.evaluate(() => document.getSelection()?.anchorNode?.parentElement?.closest(".pm-code") != null),
      true,
      "the caret in the snippet's code",
    );
    await page.keyboard.press("ArrowLeft");
    g = await gapAt(page);
    assert.ok(
      g && /pm-math/.test(g[0]) && /pm-code/.test(g[1]),
      `← from the snippet's start: the gap: ${JSON.stringify(g)}`,
    );
    await page.keyboard.press("ArrowRight");
    assert.equal(await gapAt(page), null, "→: back in the snippet");
    await page.keyboard.press("ArrowUp");
    g = await gapAt(page);
    assert.ok(g && /pm-math/.test(g[0]) && /pm-code/.test(g[1]), `↑ from the snippet: the gap: ${JSON.stringify(g)}`);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    g = await gapAt(page);
    assert.ok(
      g && /pm-grid/.test(g[0]) && /pm-math/.test(g[1]),
      `↑ ↑ (through the equation): the gap after the table: ${JSON.stringify(g)}`,
    );
    await page.keyboard.press("ArrowUp");
    assert.equal(await gapAt(page), null, "↑: in the table");
    await doc.locator("td", { hasText: "2" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("ArrowDown");
    g = await gapAt(page);
    assert.ok(
      g && /pm-grid/.test(g[0]) && /pm-math/.test(g[1]),
      `↓ from the table's last row: the gap: ${JSON.stringify(g)}`,
    );
    await page.waitForTimeout(1000);
    assert.equal(read(), NOTE_G, "the gap cursor alone writes nothing");
    // Enter: an empty line there, which writes nothing; Backspace: the gap cursor again
    const lines = await doc.locator(":scope > p").count();
    await page.keyboard.press("Enter");
    assert.equal(await doc.locator(":scope > p").count(), lines + 1, "Enter: an empty line");
    assert.equal(await gapAt(page), null);
    await page.keyboard.press("Backspace");
    assert.equal(await doc.locator(":scope > p").count(), lines, "Backspace: the line goes");
    g = await gapAt(page);
    assert.ok(
      g && /pm-grid/.test(g[0]) && /pm-math/.test(g[1]),
      `Backspace: the gap cursor again: ${JSON.stringify(g)}`,
    );
    await page.waitForTimeout(1000);
    assert.equal(read(), NOTE_G, "an empty line left: nothing written");
    // '/': the menu, on the line it made there
    await page.keyboard.type("/");
    const menu = page.locator(".search.line");
    await menu.waitFor();
    await page.locator(".search.line .search-box").waitFor();
    await page.waitForTimeout(400); // the kit's rise in
    const line = (await doc.locator(":scope > p", { hasText: "/" }).boundingBox())!,
      mbox = (await page.locator(".search.line .search-box").boundingBox())!;
    assert.ok(
      Math.abs(mbox.y - (line.y + line.height + 4)) <= 2 && Math.abs(mbox.x - line.x) <= 2,
      `the menu anchored under the new line (${JSON.stringify([mbox, line])})`,
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    g = await gapAt(page);
    assert.ok(
      g && /pm-grid/.test(g[0]) && /pm-math/.test(g[1]),
      `'/' taken back, Backspace: the gap cursor: ${JSON.stringify(g)}`,
    );
    // a letter: the line, holding it
    await page.keyboard.type("Between them");
    await saved(f, NOTE_G.replace("| 1 | 2 |\n\n", "| 1 | 2 |\n\nBetween them\n\n"));
    // the gap before the snippet, clicked; '/' Heading 1 there
    const mb2 = (await doc.locator(".pm-math").boundingBox())!,
      cb = (await doc.locator(".pm-code").boundingBox())!;
    await page.mouse.click(cb.x + 60, (mb2.y + mb2.height + cb.y) / 2);
    g = await gapAt(page);
    assert.ok(
      g && /pm-math/.test(g[0]) && /pm-code/.test(g[1]),
      `a click between the equation and the snippet: ${JSON.stringify(g)}`,
    );
    await page.keyboard.type("/");
    await menu.waitFor();
    await page.keyboard.type("heading 1");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Code");
    await saved(
      f,
      read().replace("$$\n\n```toml", () => "$$\n\n# Code\n\n```toml"),
    );
  });
});

test("Blocks: read-only (a sealed note, an example): a click under the last block or a key there never makes a line", {
  skip,
  timeout: 120_000,
}, async () => {
  await gapHub("gapro", async ({ page, base, dir, ex, open, writes }) => {
    const doc = page.locator(".pm-doc");
    const tryIt = async () => {
      const box = (await doc.locator(".pm-grid").boundingBox())!;
      await page.mouse.click(box.x + 40, box.y + box.height + 24);
      const pane = (await page.locator(".note .edit.blocks").boundingBox())!;
      await page.mouse.click(box.x + 40, pane.y + pane.height - 16);
      await page.keyboard.type("x/");
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowDown");
      assert.equal(await gapAt(page), null, "no gap cursor");
      assert.equal(await doc.locator(":scope > p").count(), 0, "no line");
      assert.equal(await page.locator(".search.line").count(), 0, "no '/' menu");
    };
    await open("sealed.md");
    await tryIt();
    await page.waitForTimeout(1200);
    assert.equal(fs.readFileSync(path.join(dir, "sealed.md"), "utf8"), GAP_NOTES["sealed.md"]);
    const w = await fetch(`${base}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(w.status, 200, await w.text());
    await page.goto(base);
    await page.getByRole("treeitem", { name: /^table/ }).click();
    await doc.locator("h1").waitFor();
    assert.equal(await doc.getAttribute("contenteditable"), "false");
    await tryIt();
    await page.waitForTimeout(1200);
    assert.equal(fs.readFileSync(path.join(ex, "table.md"), "utf8"), GAP_NOTES["table.md"], "the example as it was");
    assert.deepEqual(writes, [], "no save asked for");
  });
});

test("Blocks: a tap (touch) under a final table or in the gap puts the gap cursor there, as a click does; a tap in a cell keeps the caret there", {
  skip,
  timeout: 120_000,
}, async () => {
  await gapHub(
    "gaptap",
    async ({ page, open, saved, dir }) => {
      const doc = page.locator(".pm-doc");
      await open("table.md");
      const tb = (await doc.locator(".pm-grid").boundingBox())!;
      await page.touchscreen.tap(tb.x + 40, tb.y + tb.height + 24);
      const g = await gapAt(page);
      assert.ok(
        g && /pm-grid/.test(g[0]) && g[1] === "",
        `a tap under the table: the gap cursor after it (${JSON.stringify(g)})`,
      );
      await page.waitForTimeout(1000);
      assert.equal(
        fs.readFileSync(path.join(dir, "table.md"), "utf8"),
        GAP_NOTES["table.md"],
        "tapped, nothing typed: byte for byte",
      );
      await page.keyboard.type("After it");
      await saved("table.md", `${GAP_NOTES["table.md"]}\nAfter it\n`);
      await open("gap.md");
      const t0 = (await doc.locator(".pm-grid").boundingBox())!,
        mb = (await doc.locator(".pm-math").boundingBox())!;
      await page.touchscreen.tap(t0.x + 60, (t0.y + t0.height + mb.y) / 2);
      const g2 = await gapAt(page);
      assert.ok(
        g2 && /pm-grid/.test(g2[0]) && /pm-math/.test(g2[1]),
        `a tap in the gap: the gap cursor there (${JSON.stringify(g2)})`,
      );
      await page.keyboard.type("Tapped");
      await saved("gap.md", GAP_NOTES["gap.md"].replace("| 1 | 2 |\n\n", "| 1 | 2 |\n\nTapped\n\n"));
      const cell = (await doc.locator("td", { hasText: "2" }).boundingBox())!;
      await page.touchscreen.tap(cell.x + cell.width / 2, cell.y + cell.height / 2);
      assert.equal(await gapAt(page), null, "a tap in a cell: no gap cursor");
      assert.ok(
        await page.evaluate(() => !!document.getSelection()?.anchorNode?.parentElement?.closest("td")),
        "the caret in the cell",
      );
    },
    true,
  );
});

test("Blocks: a toctree block is the Contents card: titles, a missing note dashed, Add here, the lines as text with Alt ↑ ↓", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-toc-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "stations", "index.md");
  makeHub(hub, { id: "h_toctest", name: "guide" });
  fs.mkdirSync(path.join(hub, "stations"));
  const NOTE_TOC =
    "# Stations\n\nA station is one rig.\n\n```toctree\n[[what-a-station-is]]\n[[placing-blocks]]\n[[scopes-in-depth]]\n```\n";
  fs.writeFileSync(path.join(hub, "index.md"), "# Guide\n\n```toctree\n[[stations/index]]\n```\n");
  fs.writeFileSync(file, NOTE_TOC);
  fs.writeFileSync(path.join(hub, "stations", "what-a-station-is.md"), "# What a station is\n");
  fs.writeFileSync(path.join(hub, "stations", "placing-blocks.md"), "# Placing blocks\n");
  fs.writeFileSync(path.join(hub, "stations", "old-wiring-notes.md"), "# Old wiring notes\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=stations/index.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      toc = doc.locator(".pm-toc"),
      card = toc.locator(".pm-toc-card");
    await card.waitFor();
    // the card: its head, each line a numbered link by the note's title, the missing one dashed with "no such note"
    assert.match(await card.locator(".chd").innerText(), /Contents\s*toctree/);
    assert.equal(await toc.locator(".pm-toc-src").isVisible(), false, "no fence showing");
    // a row's words, without its fixes' keys
    const rows = () =>
      card.locator("li").evaluateAll((ls) =>
        ls.map((l) =>
          [...l.childNodes]
            .filter((n) => !(n instanceof HTMLElement && n.classList.contains("pm-toc-keys")))
            .map((n) => n.textContent)
            .join("")
            .trim(),
        ),
      );
    assert.deepEqual(await rows(), ["What a station is", "Placing blocks", "scopes-in-depth no such note"]);
    // the missing note's fixes, at the right of its row
    assert.deepEqual(await card.locator("li .pm-toc-keys").locator("button").allInnerTexts(), [
      "Create",
      "Pick…",
      "Remove",
    ]);
    assert.equal(await card.locator("a.wl.miss").innerText(), "scopes-in-depth");
    // the folder's note in no toctree: its line under the block, with Add here (the hub's contents, as saved)
    const warn = toc.locator(".pm-toc-warn");
    await warn.waitFor();
    assert.match(await warn.innerText(), /old-wiring-notes is in no toctree; the reader lists it under Other pages/);
    await page.waitForTimeout(1200);
    assert.equal(read(), NOTE_TOC, "opened, nothing typed: nothing written");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `toctree-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    // Add here: its link appended, its row on the card by title, its line gone
    await warn.getByRole("button", { name: "Add here" }).click();
    const added = NOTE_TOC.replace("[[scopes-in-depth]]\n", "[[scopes-in-depth]]\n[[old-wiring-notes]]\n");
    await saved(added);
    await page.waitForFunction(() => document.querySelectorAll(".pm-toc-card li").length === 4);
    assert.equal((await rows())[3], "Old wiring notes");
    assert.equal(await warn.count(), 0);
    // a click on the card (not on a link): the fence and the lines as text, the caret at their end
    await card.locator(".chd").click();
    await doc.locator(".pm-toc.pm-editing").waitFor();
    assert.equal(await card.isVisible(), false);
    if (shots) await page.locator(".note").screenshot({ path: path.join(shots, "toctree-lines-light.png") });
    assert.equal(
      await toc.locator(".pm-toc-src").innerText(),
      "```toctree\n[[what-a-station-is]]\n[[placing-blocks]]\n[[scopes-in-depth]]\n[[old-wiring-notes]]\n```",
    );
    // Alt ↑ moves the caret's line up, twice; Alt ↓ once back
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowDown");
    await saved(NOTE_TOC.replace("[[placing-blocks]]\n", "[[placing-blocks]]\n[[old-wiring-notes]]\n"));
    // the caret out: the card again, in the new order
    await doc.locator("h1").click();
    await card.waitFor();
    assert.deepEqual(await rows(), [
      "What a station is",
      "Placing blocks",
      "Old wiring notes",
      "scopes-in-depth no such note",
    ]);
    // a link on the card follows it
    await card.getByText("What a station is").click();
    await doc.locator("h1", { hasText: "What a station is" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: the Markdown task syntax makes a checkbox: '- [ ] ', '- [x] ' and '[ ] ' in a list; '/' finds it by 'checkbox' or 'task'", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-task-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "t.md");
  makeHub(hub, { id: "h_tasktest", name: "task" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, "Start.\n\nEnd.\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    const doc = page.locator(".pm-doc");
    await doc.locator("p", { hasText: "End." }).waitFor();
    // a new line, then the Markdown task syntax: a box, the file plain Markdown
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("- [ ] milk");
    await saved("Start.\n\nEnd.\n\n- [ ] milk\n");
    assert.equal(await doc.locator("input.pm-check").count(), 1, "the box is drawn, not [ ]");
    assert.equal(await doc.locator("input.pm-check").isChecked(), false);
    // Enter in a to-do is a to-do; '[ ] ' and '[x] ' in a plain item (its box taken away) open the box in that item
    await page.keyboard.press("Enter");
    // one Backspace takes the new empty to-do away (QA M7): back at "milk"'s end
    await page.keyboard.press("Backspace");
    await saved("Start.\n\nEnd.\n\n- [ ] milk\n");
    await page.keyboard.press("Enter");
    await page.keyboard.press(`Shift+${HOME}`); // the box and its space
    await page.keyboard.press("Backspace");
    await page.keyboard.type("[x] bread");
    await saved("Start.\n\nEnd.\n\n- [ ] milk\n- [x] bread\n");
    assert.equal(await doc.locator("input.pm-check").count(), 2, "two boxes");
    assert.equal(await doc.locator("input.pm-check").nth(1).isChecked(), true, "the second one is ticked");
    await page.keyboard.press("Enter");
    await page.keyboard.press(`Shift+${HOME}`);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("[ ] eggs");
    await saved("Start.\n\nEnd.\n\n- [ ] milk\n- [x] bread\n- [ ] eggs\n");
    assert.equal(await doc.locator("input.pm-check").count(), 3, "three boxes");
    // '- [x] ' on a line of its own: a box too, ticked
    await doc.locator("p", { hasText: "Start." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("- [X] jam");
    await saved("Start.\n\n- [x] jam\n\nEnd.\n\n- [ ] milk\n- [x] bread\n- [ ] eggs\n");
    assert.equal(await doc.locator("input.pm-check").count(), 4, "four boxes");
    // '/' finds the to-do by 'task', and by 'checkbox'
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("task");
    await page.getByRole("option", { name: /To-do/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".search.line").waitFor({ state: "detached" });
    await page.keyboard.press("Backspace"); // the '/' as typed goes
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("checkbox");
    await page.getByRole("option", { name: /To-do/ }).waitFor();
    await page.keyboard.press("Enter");
    await saved("Start.\n\n- [x] jam\n\nEnd.\n\n- [ ] \n\n- [ ] milk\n- [x] bread\n- [ ] eggs\n");
    assert.equal(await doc.locator("input.pm-check").count(), 5, "the picked box");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `tasks-${scheme}.png`) });
      }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: Tab never takes the focus out of the note: a list's item nests, a table's cell moves on", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-tab-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "t.md");
  makeHub(hub, { id: "h_tabtest", name: "tab" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_T = "A line.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
  fs.writeFileSync(file, NOTE_T);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      grid = doc.locator(".pm-grid").first();
    await grid.locator("td", { hasText: "1" }).waitFor();
    const inNote = () => page.evaluate(() => !!document.activeElement?.closest(".pm-doc"));
    // Tab in a line: the focus stays in the note, the line as it was
    await doc.locator("p", { hasText: "A line." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Tab");
    assert.ok(await inNote(), "the focus stays in the note");
    assert.equal(await doc.locator("p", { hasText: "A line." }).innerText(), "A line.", "the line is as it was");
    // Tab in the first item of a list: it cannot nest, but the focus stays
    await doc.locator("ul li", { hasText: "one" }).click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("Tab");
    assert.ok(await inNote(), "the focus stays in the note");
    await saved(NOTE_T);
    // Tab in the second item: it nests
    await doc.locator("ul li", { hasText: "two" }).click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("Tab");
    await saved(NOTE_T.replace("- one\n- two\n", "- one\n  - two\n"));
    // Shift Tab: it lifts back
    await page.keyboard.press("Shift+Tab");
    await saved(NOTE_T);
    // Tab in a table: the next cell, the focus in the note
    await grid.locator("td", { hasText: "1" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Tab");
    assert.ok(await inNote(), "the focus stays in the note");
    assert.equal(await doc.locator("td", { hasText: "2" }).innerText(), "2", "the cell after it");
    await page.waitForTimeout(1200);
    assert.equal(read(), NOTE_T, "nothing written");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: Backspace in a list takes the empty item away: the caret to the line before, the next Backspace edits that line", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-backspace-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "t.md");
  makeHub(hub, { id: "h_backtest", name: "back" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_B = "- one\n- two\n";
  fs.writeFileSync(file, NOTE_B);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    const doc = page.locator(".pm-doc");
    await doc.locator("ul li", { hasText: "two" }).waitFor();
    // Enter: a new, empty item
    await doc.locator("ul li", { hasText: "two" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await saved(`${NOTE_B}- \n`);
    assert.equal(await doc.locator("ul li").count(), 3, "three items");
    // Backspace: the empty item goes, the caret to the end of the line before
    await page.keyboard.press("Backspace");
    await saved(NOTE_B);
    assert.equal(await doc.locator("ul li").count(), 2, "two items: the empty one is gone");
    // Backspace again: the last character of the line before, not the empty item back
    await page.keyboard.press("Backspace");
    await saved("- one\n- tw\n");
    assert.equal(await doc.locator("ul li").count(), 2, "still two items: the empty one did not come back");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
