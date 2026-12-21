// A .mo file with a /* block comment */ opens in the editor (no Articula installed: it opens here), highlighted,
// with no error on the page: the kit's Modelica grammar called this.token, which CodeMirror calls bare, so it threw
// and the page could blank. Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { standInCli } from "./standIn.ts";
import { skip, startApp, tempDir } from "./browser.ts";

test("a .mo with a /* block comment */ opens, highlighted, and nothing throws", { skip, timeout: 60_000 }, async () => {
  const tmp = tempDir("malachite-modelica-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_modelica"\nname = "modelica"\nschema = 3\n');
  fs.writeFileSync(
    path.join(hub, "Tank.mo"),
    "model Tank /* the tank,\n  over two lines */\n  Real h(start = 1); // its level\nend Tank;\n",
  );

  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext()).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^Tank\.mo/ }).click();
    // the editor shows the file, or the page throws (the old grammar: the page blanks, the editor never comes)
    await page
      .locator(".cm-content", { hasText: "end Tank;" })
      .waitFor({ timeout: 10_000 })
      .catch(() => {});
    await page.waitForTimeout(500); // the highlighter has run over the whole file
    assert.deepEqual(errors, []);
    await page.locator(".cm-content", { hasText: "end Tank;" }).waitFor({ timeout: 1000 });
    // the comment's second line is highlighted as one; `Real` after it is code again
    const comment = await page
      .locator(".cm-line", { hasText: "over two lines" })
      .locator("span")
      .first()
      .evaluate((s) => getComputedStyle(s).fontStyle + " " + getComputedStyle(s).color);
    const code = await page.locator(".cm-line", { hasText: "Real h" }).evaluate((l) => getComputedStyle(l).color);
    assert.notEqual(
      comment.split(" ").slice(1).join(" "),
      code,
      `the comment is coloured as one (${comment} vs ${code})`,
    );
  } finally {
    await close();
  }
});
