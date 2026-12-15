// Ctrl K lists each command once (QA 0.4.0 N4): Restart the Julia session and Restart the Python session had the ids
// of Insert Julia cell and Insert Python cell (note.jl, note.py), so the list showed each Restart twice. Every row of
// Ctrl K has an id of its own. Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { standInCli } from "./standIn.ts";
import { skip, startApp, tempDir } from "./browser.ts";

test("Ctrl K: Restart the Julia and the Python session once each, and no two rows with one id", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-cmdids-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_cmdids"\nname = "ids"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "a.md"), "# A\n");
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^a/ }).first().click();
    await page.locator(".pm-doc").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    const list = page.locator("#pb-search-list");
    await list.waitFor();
    const ids = await list.locator("[id^=pb-search-]").evaluateAll((els) => els.map((e) => e.id));
    assert.ok(ids.length > 10, `Ctrl K lists the commands (${ids.length})`);
    assert.deepEqual(
      ids.filter((x, i) => ids.indexOf(x) !== i),
      [],
      "no two rows with one id",
    );
    await page.keyboard.type("Restart the");
    await list.getByText("Restart the Python session").first().waitFor();
    const rows = (await list.locator("[id^=pb-search-]").allTextContents()).filter((t) =>
      /Restart the (Julia|Python) session/.test(t),
    );
    assert.equal(rows.length, 2, `each Restart once: ${JSON.stringify(rows)}`);
  } finally {
    await close();
  }
});
