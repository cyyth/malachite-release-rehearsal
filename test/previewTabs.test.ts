// Preview tabs (the hub's "Preview tabs" note): a click in Files opens a note in one italic tab, the
// next click takes its place; a double click, typing, Enter on the shown preview keeps it; a reload keeps the strip as
// it was. Needs the built page and a Chrome, as fileMenu.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { END, tempDir, skip, startApp } from "./browser.ts";

/** The strip as names, the preview marked with *: "c *a". */
const strip = (page: Page) =>
  page
    .locator('[role="tablist"][aria-label="Open notes"] [role="tab"]')
    .evaluateAll((ts) =>
      ts
        .map((t) => `${t.classList.contains("preview") ? "*" : ""}${t.querySelector(".editor-tab-name")!.textContent}`)
        .join(" "),
    );

test("preview tabs: a click looks, the next look takes its place, a double click, typing or Enter keeps it", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-preview-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_preview"\nname = "preview"\nschema = 3\n');
  for (const n of ["a", "b", "c", "d", "e"])
    fs.writeFileSync(path.join(hub, `${n}.md`), `# Note ${n}\n\nThe words of ${n}.\n`);

  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    const row = (n: string) => page.getByRole("treeitem", { name: new RegExp(`^${n}\\b`) });
    const shows = (n: string) =>
      page
        .locator(".pm-doc", { hasText: `The words of ${n}.` })
        .first()
        .waitFor({ timeout: 5000 });
    const until = async (want: string) => {
      for (let i = 0; i < 50 && (await strip(page)) !== want; i++) await page.waitForTimeout(100);
      assert.equal(await strip(page), want);
    };

    await row("a").click();
    await shows("a");
    await until("*a");
    assert.equal(
      await page.getByRole("tab", { name: "a, preview" }).count(),
      1,
      "a screen reader hears it is a preview",
    );
    await row("b").click();
    await shows("b");
    await until("*b"); // the next look takes its place

    await row("c").dblclick();
    await shows("c");
    await until("c"); // a double click in Files keeps it
    await row("a").click();
    await shows("a");
    await until("c *a"); // a new preview opens right of the shown tab

    await page.locator(".pm-doc", { hasText: "The words of a." }).first().click();
    await page.keyboard.press(END);
    await page.keyboard.type(" More.");
    await until("c a"); // the first edit keeps it

    await row("b").click();
    await shows("b");
    await until("c a *b");
    await page.getByRole("tab", { name: "b, preview" }).dblclick();
    await until("c a b"); // a double click on the tab keeps it

    await row("d").click();
    await shows("d");
    await until("c a b *d");
    await page.reload();
    await shows("d");
    await until("c a b *d"); // a reload keeps the preview a preview
    await page.getByRole("tab", { name: "d, preview" }).focus();
    await page.keyboard.press("Enter");
    await until("c a b d"); // Enter on the shown preview keeps it

    // typed in a kept note, then a look at another whose first key comes while the first one's save is still out:
    // that key keeps the preview too (the draft held is the other file's)
    await page.route(/\/api\/note\?path=d\.md/, async (r) => {
      if (r.request().method() === "PUT") await new Promise((ok) => setTimeout(ok, 2000));
      await r.fallback();
    });
    await page.locator(".pm-doc", { hasText: "The words of d." }).first().click();
    await page.keyboard.press(END);
    await page.keyboard.type(" Later.");
    await row("e").click();
    await shows("e");
    await until("c a b d *e");
    await page.locator(".pm-doc", { hasText: "The words of e." }).first().click();
    await page.keyboard.press(END);
    await page.keyboard.type(" Too.");
    await until("c a b d e");
  } finally {
    await close();
  }
});
