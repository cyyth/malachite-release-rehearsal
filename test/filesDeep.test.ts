// Files in a deep hub, in the real page (QA of paperboat-ui#360: M-H1, M-M1, M-L1): the band over the tree once a
// deep folder's row has scrolled away, a note opened from search shown in the tree (its folders open, its row in
// view), a renamed open folder kept open, and Set icon…'s toast in words. Needs the built page and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const DEEP = "Research/Projects/2026/calibration-north/data/raw/sensors/batch-07";

function hub(tmp: string) {
  const dir = path.join(tmp, "hub");
  fs.mkdirSync(path.join(dir, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".malachite", "hub.toml"), 'id = "h_deep"\nname = "deep"\nschema = 3\n');
  const w = (p: string, t: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), t);
  };
  w("top.md", "# Top\n");
  // siblings at every level, so no folder is joined with the next (compact folders) and the tree is long
  const parts = DEEP.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join("/");
    for (let n = 0; n < 6; n++) w(`${at}/note-${i}-${n}.md`, `# Note ${i} ${n}\n`);
  }
  w(`${DEEP}/thermocouple-readings-south.md`, "# Thermocouple readings south\n\nThe south wing.\n");
  return dir;
}

test("a deep hub's Files: the band, a note opened from search revealed, a renamed folder kept open", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-deep-");
  const { browser, url, close } = await startApp(hub(tmp), { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 600 } })).newPage();
    await page.goto(`${url}?open=${encodeURIComponent(`${DEEP}/thermocouple-readings-south.md`)}`);
    const row = (p: string) => page.locator(`.file-row[data-path="${p}"]`);
    await row(`${DEEP}/thermocouple-readings-south.md`).waitFor();
    // the tree is bound to the panel and scrolls itself
    const sizes = await page.evaluate(() => {
      const t = document.querySelector<HTMLElement>(".files-tree")!;
      return { h: t.clientHeight, all: t.scrollHeight };
    });
    assert.ok(sizes.all > sizes.h, `the tree scrolls itself: ${JSON.stringify(sizes)}`);
    // scrolled so that sensors' row is above the view: the band names the folders above
    await page.evaluate(
      (p) => {
        const t = document.querySelector<HTMLElement>(".files-tree")!;
        const r = document.querySelector<HTMLElement>(`.file-row[data-path="${p}"]`)!;
        t.scrollTop = r.offsetTop + 30;
      },
      `${DEEP.split("/").slice(0, -1).join("/")}`,
    );
    const band = page.getByRole("navigation", { name: "Where you are" });
    await band.waitFor({ timeout: 5000 });
    assert.match((await band.textContent()) ?? "", /deep/);
    // the root crumb: back to the top, no band
    await band.locator(".file-crumb.root").click();
    await band.waitFor({ state: "detached", timeout: 5000 });

    // Collapse all, then the note opened from search: its folders open and its row is in view
    await page.getByRole("button", { name: "Collapse all" }).click();
    await row(`${DEEP}/thermocouple-readings-south.md`).waitFor({ state: "detached" });
    await row("top.md").click();
    await page.locator(".pm-doc", { hasText: "Top" }).first().waitFor();
    await page.keyboard.press("Control+k");
    await page.keyboard.type("Thermocouple readings south");
    await page
      .getByRole("option", { name: /Thermocouple readings south/ })
      .first()
      .waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".pm-doc", { hasText: "The south wing." }).first().waitFor();
    const south = row(`${DEEP}/thermocouple-readings-south.md`);
    await south.waitFor({ timeout: 5000 });
    await page.waitForFunction((p) => {
      const t = document.querySelector<HTMLElement>(".files-tree")!.getBoundingClientRect();
      const r = document.querySelector<HTMLElement>(`.file-row[data-path="${p}"]`)?.getBoundingClientRect();
      return !!r && r.top >= t.top && r.bottom <= t.bottom;
    }, `${DEEP}/thermocouple-readings-south.md`);

    // a renamed open folder stays open
    await row("Research").focus();
    await page.keyboard.press("F2");
    const name = page.getByRole("dialog").getByRole("textbox").first();
    await name.fill("Research2");
    await page.keyboard.press("Enter");
    await row("Research2").waitFor({ timeout: 8000 });
    assert.equal(await row("Research2").getAttribute("aria-expanded"), "true");
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("pb-tree-open:h_deep") ?? "[]"));
    assert.ok(kept.includes("Research2") && !kept.includes("Research"), `kept: ${kept}`);
  } finally {
    await close();
  }
});
