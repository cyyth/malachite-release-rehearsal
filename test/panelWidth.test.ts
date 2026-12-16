// Files and Links are sized by dragging their inner edge (the kit's Panel `onWidth`): the widths follow the drag, are
// kept after a reload and held to the window; and the trash, a view of Files, has a key back to the files (Esc too)
// and no words about how long it keeps what is in it when it keeps everything. In a browser: needs the built page and
// a Chrome, as undoHistory.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { filesMore, skip, startApp, tempDir } from "./browser.ts";

test("Files and Links are sized by their inner edge and kept after a reload; the trash has a way back to the files", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tempDir("mlc-width-"),
    hub = path.join(dir, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite/hub.toml"), 'id = "h_widthtest"\nname = "width"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "a.md"), "# Alpha\n\nfirst line\n");
  const { browser, url, close } = await startApp(hub, { tmp: dir });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^a\.md/ }).click();
    await page.locator(".pm-doc h1").first().waitFor();
    const settle = () => page.waitForTimeout(700); // the panels' slide
    const width = (name: string) =>
      page
        .getByRole("region", { name, exact: true })
        .first()
        .evaluate((e) => e.getBoundingClientRect().width);
    const drag = async (name: string, dx: number) => {
      const b = await page.getByRole("separator", { name: `${name} width` }).boundingBox();
      assert.ok(b, `${name} has a handle`);
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y, { steps: 4 });
      await page.mouse.move(x + dx, y, { steps: 4 });
      await page.mouse.up();
      await settle();
    };
    await settle();

    const files0 = await width("Files");
    await drag("Files", 70);
    assert.ok(Math.abs((await width("Files")) - (files0 + 70)) <= 2, `Files grew by the drag (${files0})`);
    const links0 = await width("Links");
    await drag("Links", -50);
    assert.ok(Math.abs((await width("Links")) - (links0 + 50)) <= 2, `Links grew by the drag (${links0})`);

    const files1 = await width("Files");
    const links1 = await width("Links");
    await page.reload();
    await page.locator(".pm-doc").first().waitFor();
    await settle();
    assert.ok(Math.abs((await width("Files")) - files1) <= 2, "Files keeps its width after a reload");
    assert.ok(Math.abs((await width("Links")) - links1) <= 2, "Links keeps its width after a reload");

    // the trash: a key back to the files in its head, Esc as well; with nothing in it, no words on how long it keeps
    await filesMore(page, "Trash");
    const back = page.locator(".trash-head").getByRole("button", { name: /Files/ });
    await back.waitFor();
    assert.equal(await page.getByText("until emptied").count(), 0, "no words about files kept until emptied");
    await back.click();
    await page.getByRole("treeitem", { name: /^a\.md/ }).waitFor();
    await filesMore(page, "Trash");
    await back.waitFor();
    await back.focus(); // Esc leaves it from inside the trash
    await page.keyboard.press("Escape");
    await page.getByRole("treeitem", { name: /^a\.md/ }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
