// End to end in a browser: the focus a hidden panel hands over (the kit's Panel, paperboat-ui#421, malachite#255). With
// the focus on a Files row, Ctrl B and Ctrl Shift F put it in the note, the key typed next goes into the note, and the
// same key again puts it back on the row it left; while Files is shown, its arrows and Delete work the tree and never
// reach the note. Needs the built page (npm run build) and a Chrome or Chromium: set CHROME, or have one where Linux
// keeps it. Skipped without either.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { END, skip, startApp, tempDir } from "./browser.ts";

// where the focus is: the note's editor, a Files row (its path), or somewhere else
const focused = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a) return "nothing";
    if (a.closest(".pm-doc, .cm-content")) return "note";
    const row = a.closest(".file-row");
    return row ? `row ${row.getAttribute("data-path")}` : `other ${a.tagName.toLowerCase()}.${a.className}`;
  });

for (const [key, what] of [
  ["ControlOrMeta+KeyB", "Ctrl B"],
  ["ControlOrMeta+Shift+KeyF", "Ctrl Shift F"],
] as const)
  test(`${what} with the focus on a Files row: the note has it, a key typed goes there, the same key gives it back`, {
    skip,
    timeout: 120_000,
  }, async () => {
    const tmp = tempDir("malachite-panelkeys-");
    const hub = path.join(tmp, "hub");
    fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
    fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_panelkeys"\nname = "keys"\nschema = 3\n');
    fs.writeFileSync(path.join(hub, "a.md"), "first\n");
    fs.writeFileSync(path.join(hub, "b.md"), "second\n");
    const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 860 } })).newPage();
      const sent: string[] = [];
      page.on("request", (q) => {
        if (q.method() !== "GET") sent.push(`${q.method()} ${new URL(q.url()).pathname}`);
      });
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a/ }).first().click();
      const editor = page.locator(".pm-doc");
      await editor.waitFor();
      const files = page.locator('section.panel[aria-label="Files"]');
      const row = page.locator('.file-row[data-path="a.md"]');
      await row.focus();
      assert.equal(await focused(page), "row a.md", "the focus is on a's row");
      await page.waitForTimeout(900);
      const text = await editor.innerText();

      // while Files is shown: its keys work the tree, nothing reaches the note
      sent.length = 0;
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "row b.md", "the arrows moved about the rows");
      assert.equal(await editor.innerText(), text, "no arrow reached the note");
      assert.deepEqual(sent, [], "the arrows sent nothing");
      await page.keyboard.press("ArrowUp");
      assert.equal(await focused(page), "row a.md");

      // the key: the note has the focus, and the first key typed goes into it
      await page.keyboard.press(key);
      await page.waitForTimeout(900);
      assert.ok(/\bhidden\b/.test((await files.getAttribute("class")) ?? ""), `${what}: Files hidden`);
      assert.equal(await focused(page), "note", `${what}: the focus is in the note`);
      await page.keyboard.press(END); // the end of the line, with the focus where it landed
      await page.keyboard.type("Z");
      assert.ok((await editor.innerText()).includes("Z"), `${what}: the key typed went into the note`);
      const typed = await editor.innerText();

      // the key again: back on the row it left, and the keys are the tree's again
      await page.keyboard.press(key);
      await page.waitForTimeout(900);
      assert.ok(!/\bhidden\b/.test((await files.getAttribute("class")) ?? ""), `${what}: Files shown again`);
      assert.equal(await focused(page), "row a.md", `${what}: the focus is back on the row`);
      sent.length = 0;
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "row b.md", `${what}: the arrow moves the rows`);
      assert.equal(await editor.innerText(), typed, `${what}: no arrow reached the note`);
      await page.keyboard.press("Delete"); // the row's: b moves to the trash, the note's text stays
      await page.waitForTimeout(500);
      assert.equal(await editor.innerText(), typed, `${what}: Delete did not reach the note`);
      assert.ok(!fs.existsSync(path.join(hub, "b.md")), `${what}: Delete was the tree's (b is in the trash)`);
      if (process.env.PB_SHOTS)
        await page.screenshot({
          path: path.join(process.env.PB_SHOTS, `malachite-keys-${what.replace(/ /g, "-")}.png`),
        });
    } finally {
      await close();
    }
  });
