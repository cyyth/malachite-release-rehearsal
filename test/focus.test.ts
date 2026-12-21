// End to end in a browser: focus mode. Ctrl Shift F with the focus in a note (the block editor, then
// its Markdown source) collapses Files and Links (the rail and the bar stay), View › Focus mode is checked, and the key
// does nothing else: nothing typed, no request sent (no cell run, no Run all cells, no save), no find bar, menu or
// dialog; the same key opens them again exactly as they were. Ctrl Shift Enter stays Note › Run all cells. Needs the built page (npm run build) and a Chrome or Chromium: set CHROME, or have one where Linux keeps
// it. Skipped without either.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { END, tempDir, skip, startApp } from "./browser.ts";

type Box = { name: string; cls: string; x: number; y: number; w: number; h: number };
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".panel, .bay, .rail")].map((e) => {
      const r = e.getBoundingClientRect();
      return {
        name: e.getAttribute("aria-label") ?? e.className,
        cls: e.className,
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
      };
    }),
  ) as Promise<Box[]>;

test("Ctrl Shift F in a note: Files and Links collapse, and come back as they were", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-focus-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_focustest"\nname = "focus"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "a.md"), "x\n\n```python\n6 * 7\n```\n");
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 860 } })).newPage();
    // every request that does something (any but a read), whatever command sent it
    const sent: string[] = [];
    page.on("request", (q) => {
      if (q.method() !== "GET") sent.push(`${q.method()} ${new URL(q.url()).pathname}`);
    });
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^a/ }).first().click();
    await page.locator(".pm-doc").waitFor();
    // a layout of the user's own: Links hidden (Ctrl Alt B)
    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    const at = (bs: Box[], n: string) => bs.find((b) => b.name === n)!;
    for (const where of ["blocks", "source"] as const) {
      if (where === "source") {
        // the Markdown as it is (Ctrl K › Edit source)
        await page.keyboard.press("ControlOrMeta+k");
        await page.keyboard.type("Edit source");
        await page.keyboard.press("Enter");
        await page.locator(".cm-content").waitFor();
      }
      const editor = page.locator(where === "blocks" ? ".pm-doc" : ".cm-content");
      await editor.click();
      await page.keyboard.press(END);
      await page.waitForTimeout(900); // the panels' slide
      const before = await boxes(page),
        text = await editor.innerText();
      sent.length = 0;
      assert.ok(
        /\bhidden\b/.test(at(before, "Links").cls) && !/\bhidden\b/.test(at(before, "Files").cls),
        `${where}: Files open, Links hidden by hand`,
      );

      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      await page.waitForTimeout(900);
      const on = await boxes(page);
      for (const n of ["Files", "Links"])
        assert.ok(/\bhidden\b/.test(at(on, n).cls) && at(on, n).w <= 40, `${where}: ${n} collapsed to its slim bar`);
      assert.ok(at(on, "Malachite pages").w > 0, `${where}: the rail stays`);
      assert.equal(await editor.innerText(), text, `${where}: nothing typed in the note`);
      await page.waitForTimeout(300);
      assert.deepEqual(sent, [], `${where}: no command sent anything (no run, no Run all cells, no save)`);
      assert.equal(
        await page.locator('[role="search"], [role="dialog"], [role="menu"]').count(),
        0,
        `${where}: no find bar, dialog or menu`,
      );
      await page.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
      assert.equal(
        await page.getByRole("menuitemcheckbox", { name: /^Focus mode/ }).getAttribute("aria-checked"),
        "true",
      );
      await page.keyboard.press("Escape");
      if (process.env.PB_SHOTS && where === "blocks")
        await page.screenshot({ path: path.join(process.env.PB_SHOTS, "malachite-focus.png") });

      await editor.click();
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      await page.waitForTimeout(900);
      const after = await boxes(page);
      assert.deepEqual(
        after.map((b) => [b.name, b.cls]),
        before.map((b) => [b.name, b.cls]),
        `${where}: Files open again, Links still hidden`,
      );
      for (const [i, b] of before.entries())
        for (const k of ["x", "y", "w", "h"] as const)
          assert.ok(Math.abs(after[i][k] - b[k]) < 0.5, `${where}: ${b.name} ${k}: ${b[k]} → ${after[i][k]}`);
    }
    // Ctrl Shift Enter is still Run all cells (the watch above sees it), and leaves the panels alone
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Back to the note");
    await page.keyboard.press("Enter");
    await page.locator(".pm-doc").click();
    sent.length = 0;
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await waitFor(() => sent.includes("POST /api/run-all"));
    assert.ok(!/\bhidden\b/.test(at(await boxes(page), "Files").cls), "Files still open");
    // the page loaded again in focus mode (a reload, or Back through a morph): still in it, and the key still leaves
    // it to the layout it had (Malachite lost it)
    {
      await page.locator(".pm-doc").click();
      const before = await boxes(page);
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      await page.waitForTimeout(900);
      await page.reload();
      await page.locator(".pm-doc").waitFor(); // its tab, kept (Files is collapsed: no tree to click)
      await page.waitForTimeout(900);
      for (const n of ["Files", "Links"])
        assert.ok(/\bhidden\b/.test(at(await boxes(page), n).cls), `after a reload: ${n} still collapsed`);
      await page.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
      assert.equal(
        await page.getByRole("menuitemcheckbox", { name: /^Focus mode/ }).getAttribute("aria-checked"),
        "true",
        "after a reload: focus mode on",
      );
      await page.keyboard.press("Escape");
      await page.locator(".pm-doc").click();
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      await page.waitForTimeout(900);
      assert.deepEqual(
        (await boxes(page)).map((b) => [b.name, b.cls]),
        before.map((b) => [b.name, b.cls]),
        "left: Files open again, Links still hidden",
      );
    }
  } finally {
    await close();
  }
});

async function waitFor(ok: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
