// The rail's Notes key leaves the trash: after Restore in the Files panel's trash, Notes (and Views then Notes, and
// Alt 1) shows the hub's files again. In a browser: needs the built page and a Chrome, as keys.test.ts.
// PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { filesMore, skip, startApp, tempDir } from "./browser.ts";

async function waitFor(f: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("the rail's Notes key leaves the trash, after a Restore too", { skip, timeout: 120_000 }, async () => {
  const dir = tempDir("mlc-trashrail-"),
    hub = path.join(dir, "hub"),
    shots = process.env.PB_SHOTS;
  for (const [f, text] of Object.entries({
    ".malachite/hub.toml": 'id = "h_trashrail"\nname = "trashrail"\nschema = 3\n',
    "a.md": "# Alpha\n",
    "b.md": "# Beta\n",
  })) {
    fs.mkdirSync(path.dirname(path.join(hub, f)), { recursive: true });
    fs.writeFileSync(path.join(hub, f), text);
  }
  const { browser, url, close } = await startApp(hub, { tmp: dir });
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    const row = (name: string) => page.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) });
    const rail = page.getByRole("navigation", { name: "Malachite pages" });
    const inTrash = () => page.locator(".trash").first().isVisible();
    const backInFiles = async (how: string) => {
      await row("a.md")
        .waitFor({ timeout: 4000 })
        .catch(() => {});
      assert.ok(await row("a.md").isVisible(), `${how}: the hub's files shown`);
      assert.equal(await inTrash(), false, `${how}: the trash left`);
    };
    const openTrash = async () => {
      await filesMore(page, "Trash");
      await page.locator(".trash").first().waitFor({ timeout: 4000 });
    };

    // b.md to the trash, then the trash; Restore puts it back and the list stays
    await row("b.md").click();
    await row("b.md").focus();
    await page.keyboard.press("Delete");
    await waitFor(() => !fs.existsSync(path.join(hub, "b.md")));
    await openTrash();
    await page.locator(".trash-row", { hasText: "b.md" }).getByRole("button", { name: "Restore" }).click();
    await waitFor(() => fs.existsSync(path.join(hub, "b.md")));
    assert.ok(await inTrash(), "Restore keeps the trash shown");

    // Notes, while on Notes: back to the files
    await rail.getByRole("button", { name: /^Notes/ }).click();
    await backInFiles("Notes");

    // Views, then Notes
    await openTrash();
    await rail.getByRole("button", { name: /^Views/ }).click();
    await rail.getByRole("button", { name: /^Notes/ }).click();
    await backInFiles("Views then Notes");

    // Alt 1, its key
    await openTrash();
    await page.keyboard.press("Alt+1");
    await backInFiles("Alt 1");
    if (shots) await page.screenshot({ path: path.join(shots, "trash-rail.png") });
    assert.deepEqual(errors, [], "no error in the page");
  } catch (e) {
    if (shots)
      for (const c of browser.contexts())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, "trash-rail-failed.png") }).catch(() => {});
    throw e;
  } finally {
    await close();
  }
});
