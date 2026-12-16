// Settings › Hub › Reader in the page: Title, Icon, Start, Other pages and Margin write .malachite/reader.toml, a key
// back at its default leaves it, and an icon that isn't square says so under its row. Margin sets the reader's column.
// Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shoot } from "./shots.ts";
import { makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

/** A PNG's signature and IHDR, of this size. */
const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

test("Settings › Hub › Reader: the six rows write reader.toml; a picture that isn't square says so", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-readerset-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_readerset", name: "Guide hub" });
  fs.writeFileSync(path.join(hub, "index.md"), "# Guide\n");
  fs.mkdirSync(path.join(hub, "guide"));
  fs.writeFileSync(path.join(hub, "guide", "start.md"), "# Start\n");
  fs.mkdirSync(path.join(hub, "assets"));
  fs.writeFileSync(path.join(hub, "assets", "mark.png"), png(64, 64));
  fs.writeFileSync(path.join(hub, "assets", "wide.png"), png(200, 100));
  const bin = path.join(tmp, "paperboat-standin");
  fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n", { mode: 0o755 }); // the hub asks for no packages
  const file = path.join(hub, ".malachite", "reader.toml");

  const { browser, url, close } = await startApp(hub, { tmp, bin });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.waitForFunction(() => document.title.startsWith("Guide hub"), null, { timeout: 10_000 });
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("button", { name: "Hub", exact: true })
      .or(page.getByRole("tab", { name: "Hub" }))
      .first()
      .click();
    const pane = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Reader" }) });
    await pane.waitFor({ timeout: 10_000 });
    // Packages, above, loaded: its rows move the pane, and a Select's menu closes when its well moves
    await page.getByText("The hub asks for no packages", { exact: false }).waitFor({ timeout: 10_000 });
    const row = (label: string) => pane.locator(".set-row").filter({ has: page.getByText(label, { exact: true }) });
    const choose = async (label: string, option: string) => {
      // scrolled to first: the scroll's event, late, would close the menu it opened (the kit's Select closes when its
      // well moves)
      const well = pane.getByRole("button", { name: label });
      await well.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await well.click();
      await page.locator(".select-menu .menu-item", { hasText: option }).click(); // in a portal, as create.test.ts
    };

    // the defaults: no file, the reader's own title as the well's hint, Malachite's mark, index.md, Listed, Normal
    assert.equal(await pane.getByLabel("Title").inputValue(), "");
    assert.equal(await pane.getByLabel("Title").getAttribute("placeholder"), "Malachite reader");
    assert.match(await row("Icon").innerText(), /Malachite's mark/);
    assert.match(await row("Start").innerText(), /index\.md/);
    assert.equal(await row("Other pages").getByRole("radio", { name: "Listed" }).getAttribute("aria-checked"), "true");
    assert.equal(await row("On this page").getByRole("radio", { name: "Shown" }).getAttribute("aria-checked"), "true");
    assert.equal(await pane.getByRole("radio", { name: "Normal" }).getAttribute("aria-checked"), "true");
    assert.deepEqual(
      await row("Margin").getByRole("radio").allInnerTexts(),
      ["Zen", "Normal", "Fill"],
      "the same three presets as Settings › Malachite › Margin",
    );
    assert.ok(!fs.existsSync(file));

    await pane.getByLabel("Title").fill("Simplicial user guide");
    await pane.getByLabel("Title").press("Enter");
    await waitForFile(file, (t) => /^title = "Simplicial user guide"$/m.test(t));

    await choose("Icon", "assets/wide.png");
    await row("Icon").getByText("The icon assets/wide.png isn't square").waitFor();
    assert.match(await row("Icon").innerText(), /200 × 100: the reader shows Malachite's mark/);
    await shoot(page, "hub-reader");
    await choose("Icon", "assets/mark.png");
    await waitForFile(file, (t) => /^icon = "assets\/mark\.png"$/m.test(t));
    await row("Icon").getByRole("status").waitFor({ state: "detached" });

    await choose("Start", "guide/start.md");
    await row("Other pages").getByRole("radio", { name: "Hidden" }).click();
    await waitForFile(file, (t) => /^start = "guide\/start\.md"$/m.test(t) && /^other_pages = "hidden"$/m.test(t));
    await row("On this page").getByRole("radio", { name: "Hidden" }).click();
    await waitForFile(file, (t) => /^on_this_page = "hidden"$/m.test(t));
    await pane.getByRole("radio", { name: "Zen" }).click();
    await waitForFile(file, (t) => /^margin = "zen"$/m.test(t));

    // back to the defaults: each line leaves the file, and the file goes with the last
    await pane.getByRole("radio", { name: "Normal" }).click();
    await waitForFile(file, (t) => !/margin/.test(t));
    await row("Other pages").getByRole("radio", { name: "Listed" }).click();
    await waitForFile(file, (t) => !/other_pages/.test(t));
    await row("On this page").getByRole("radio", { name: "Shown" }).click();
    await waitForFile(file, (t) => !/on_this_page/.test(t));
    await choose("Start", "index.md");
    await waitForFile(file, (t) => !/^start/m.test(t));
    await choose("Icon", "Malachite's mark");
    await waitForFile(file, (t) => !/^icon/m.test(t));
    await pane.getByLabel("Title").fill("");
    await pane.getByLabel("Title").press("Enter");
    for (let i = 0; i < 80 && fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!fs.existsSync(file), "only defaults: no reader.toml");
  } finally {
    await close();
  }
});

test("Settings › Hub › Reader › Margin: the reader's column, 24 px beside it, 8 px on a phone", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-readermargin-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_readermargin", name: "Guide hub" });
  fs.writeFileSync(path.join(hub, "index.md"), "# Guide\n\nSome text.\n");
  const bin = path.join(tmp, "paperboat-standin");
  fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n", { mode: 0o755 }); // the hub asks for no packages
  const file = path.join(hub, ".malachite", "reader.toml");
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const look = () =>
      page.locator(".doc.reader-doc").evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.maxWidth, s.paddingLeft, s.paddingRight];
      });
    const reader = async () => {
      await page.goto(`${url}reader/`);
      await page.locator(".doc.reader-doc").getByRole("heading", { name: "Guide", level: 1 }).waitFor({
        timeout: 10_000,
      });
    };

    // no reader.toml: Normal, the 760 px column with the web docs' 24 px gutter
    await reader();
    assert.deepEqual(await look(), ["760px", "24px", "24px"]);

    // the hub's reader.toml wins in the reader: Zen, then Fill
    fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
    fs.writeFileSync(file, 'margin = "zen"\n');
    await reader();
    assert.deepEqual(await look(), ["580px", "24px", "24px"]);
    fs.writeFileSync(file, 'margin = "wide"\n');
    await reader();
    assert.deepEqual(await look(), ["760px", "24px", "24px"], "a value that isn't a preset: Normal");

    // set in the pane, the reader follows at once
    await page.goto(url);
    await page.waitForFunction(() => document.title.startsWith("Guide hub"), null, { timeout: 10_000 });
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("button", { name: "Hub", exact: true })
      .or(page.getByRole("tab", { name: "Hub" }))
      .first()
      .click();
    const pane = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Reader" }) });
    await pane.waitFor({ timeout: 10_000 });
    await pane.getByRole("radio", { name: "Fill" }).click();
    await waitForFile(file, (t) => /^margin = "fill"$/m.test(t));
    await reader();
    assert.deepEqual(await look(), ["100%", "24px", "24px"]);

    // a phone: 8 px beside the text, whatever the column's width
    await page.setViewportSize({ width: 420, height: 800 });
    assert.deepEqual(await look(), ["100%", "8px", "8px"]);
  } finally {
    await close();
  }
});
