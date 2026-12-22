// An example's note can't be edited, but it takes the focus on a click, so Ctrl Shift Enter (Run all cells) is heard there
// as in any note (malachite#353). Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

test("in an example's note, a click and Ctrl Shift Enter run all its cells; typing changes nothing", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-exkeys-");
  const ex = path.join(tmp, "examples", "malachite", "lab");
  fs.mkdirSync(path.join(ex, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(ex, "example.toml"), 'app = "malachite"\nname = "Lab"\n');
  fs.writeFileSync(path.join(ex, ".paperboat", "hub.toml"), 'id = "h_exkeys"\nname = "lab"\nschema = 3\n');
  const text = "# Lab\n\nSome words.\n\n```python\n6 * 7\n```\n";
  fs.writeFileSync(path.join(ex, "a.md"), text);
  const bin = standInCli(tmp, [
    { app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") },
  ]);
  const { browser, url, close } = await startApp(ex, { tmp, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 860 } })).newPage();
    const sent: string[] = [];
    page.on("request", (q) => {
      if (q.method() !== "GET") sent.push(`${q.method()} ${new URL(q.url()).pathname}`);
    });
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^a/ }).first().click();
    const doc = page.locator(".pm-doc");
    await doc.waitFor();
    assert.equal(await doc.getAttribute("contenteditable"), "false", "an example's note is not editable");
    await doc.getByText("Some words.").click();
    sent.length = 0;
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    const end = Date.now() + 8000;
    while (!sent.includes("POST /api/run-all") && Date.now() < end) await page.waitForTimeout(50);
    assert.ok(sent.includes("POST /api/run-all"), `Run all cells was asked for: ${sent}`);
    // typing there changes nothing
    await page.keyboard.type("hello");
    await page.waitForTimeout(500);
    assert.equal(await doc.getByText("Some words.").count(), 1);
    assert.ok(!(await doc.innerText()).includes("hello"), "nothing typed shows");
    assert.equal(fs.readFileSync(path.join(ex, "a.md"), "utf8"), text);
  } finally {
    await close();
  }
});
