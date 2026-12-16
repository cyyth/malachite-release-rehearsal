// A damaged settings.json (cut short, a hand edit gone wrong) is moved aside at the first write; the page says so,
// once, and where the file went (malachite#522).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const kept = (home: string) => fs.readdirSync(home).filter((f) => f.startsWith("settings.json.bad-"));

for (const [name, withHub] of [
  ["a hub", true],
  ["the Start page", false],
] as const)
  test(`a damaged settings.json at the start: one toast names the kept file (${name})`, { skip }, async () => {
    const tmp = tempDir("mlc-kept-"),
      home = path.join(tmp, "home"),
      file = path.join(home, "settings.json");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(file, '{"version": 1, "theme": "dark"');
    let hub: string | null = null;
    if (withHub) {
      hub = makeHub(path.join(tmp, "hub"), { id: "h_kept", name: "Kept hub" });
      fs.writeFileSync(path.join(hub, "index.md"), "# Home\n");
    }
    const app = await startApp(hub, { tmp });
    try {
      const page = await app.browser.newPage();
      await page.goto(app.url);
      const toast = page.locator(".toast", { hasText: "Your settings file was damaged" });
      await toast.waitFor();
      const [bad] = kept(home);
      assert.ok((await toast.innerText()).includes(bad), await toast.innerText());
      assert.equal(await toast.count(), 1);
      assert.equal(fs.readFileSync(path.join(home, bad), "utf8"), '{"version": 1, "theme": "dark"');

      // the next start has nothing to say
      await page.reload();
      await page.waitForTimeout(1500);
      assert.equal(await toast.count(), 0);

      // damaged while the window is open: said at the change that finds it (the note text's size)
      if (withHub) {
        await page
          .getByRole("treeitem", { name: /^index/ })
          .first()
          .click();
        await page.locator(".livecol").waitFor();
        fs.writeFileSync(file, '{"version": 1,');
        await page.keyboard.press("ControlOrMeta+Equal");
        await toast.waitFor();
        assert.equal(await toast.count(), 1);
        assert.equal(kept(home).length, 2);
      }
    } finally {
      await app.close();
    }
  });
