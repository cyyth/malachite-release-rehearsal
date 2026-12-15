// Space and Enter in the Files panel (paperboat-ui#403 chooses a row with Space in a tree that chooses several; Malachite's
// takes one row at a time): Space and Enter open the row with the focus, and in the editor and in a text field Space is
// still a space. Needs the built page and a Chrome, as filesDeep.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

function hub(tmp: string) {
  const dir = path.join(tmp, "hub");
  fs.mkdirSync(path.join(dir, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".malachite", "hub.toml"), 'id = "h_space"\nname = "space"\nschema = 3\n');
  fs.writeFileSync(path.join(dir, "alpha.md"), "# Alpha\n\nThe alpha note.\n");
  fs.writeFileSync(path.join(dir, "beta.md"), "# Beta\n\nThe beta note.\n");
  return dir;
}

test("Files: Space and Enter open the focused row; Space in the editor and in a field types a space", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-space-");
  const { browser, url, close } = await startApp(hub(tmp), { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 700 } })).newPage();
    await page.goto(url);
    const row = (p: string) => page.locator(`.file-row[data-path="${p}"]`);
    await row("beta.md").waitFor();
    // Malachite's tree takes one row at a time, so a row is a plain button: Space presses it as Enter does
    await row("beta.md").focus();
    await page.keyboard.press("Space");
    const doc = page.locator(".pm-doc", { hasText: "The beta note." }).first();
    await doc.waitFor({ timeout: 5000 });
    assert.equal(await row("beta.md").getAttribute("aria-selected"), "true");
    assert.equal(await row("alpha.md").getAttribute("aria-selected"), "false", "one row, never two");
    await row("alpha.md").focus();
    await page.keyboard.press("Enter");
    await page.locator(".pm-doc", { hasText: "The alpha note." }).first().waitFor({ timeout: 5000 });
    assert.equal(await row("alpha.md").getAttribute("aria-selected"), "true");
    assert.equal(await row("beta.md").getAttribute("aria-selected"), "false");
    await row("beta.md").click();
    await doc.waitFor({ timeout: 5000 });

    // in the editor, Space is a space
    await doc.getByText("The beta note.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" and more");
    assert.match((await doc.textContent()) ?? "", /The beta note\. and more/);

    // in a text field, too: the Ctrl K search
    await page.keyboard.press("ControlOrMeta+k");
    const field = page.getByRole("combobox");
    await field.waitFor({ timeout: 5000 });
    await page.keyboard.type("al pha");
    assert.equal(await field.inputValue(), "al pha");
  } finally {
    await close();
  }
});
