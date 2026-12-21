// The Files menu by the mouse: a right click on a file, then a press on Open opens it. The kit's tree closes its menu
// on any press in the page, which took the item away before its click (since paperboat-ui fb871a1; ui#138 fixed it).
// Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { standInCli } from "./standIn.ts";
import { skip, startApp, tempDir } from "./browser.ts";

test("the Files menu: a mouse press on Open opens the file", { skip, timeout: 60_000 }, async () => {
  const tmp = tempDir("malachite-filemenu-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_filemenu"\nname = "filemenu"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "pump.md"), "# Pump\n\nThe pump's own words.\n");

  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^pump/ }).click({ button: "right" });
    assert.equal(await page.locator(".pm-doc", { hasText: "own words" }).count(), 0, "not open before the press");
    await page
      .locator(".file-menu")
      .getByRole("menuitem", { name: /^Open\b/ })
      .first()
      .click(); // the mouse: pointerdown, then click
    await page.locator(".pm-doc", { hasText: "The pump's own words." }).first().waitFor({ timeout: 5000 });
    assert.equal(await page.locator(".file-menu").count(), 0, "the menu closed after its item ran");
  } finally {
    await close();
  }
});

test("a folder's Set icon…: the kit's picker, a search, a pick; drawn, in .paperboat/icons.toml; Ctrl Z; Reset icon", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-foldericon-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_icon"\nname = "icon"\nschema = 3\n');
  fs.mkdirSync(path.join(hub, "Literature"));
  fs.writeFileSync(path.join(hub, "Literature", "paper.md"), "# Paper\n");
  fs.writeFileSync(path.join(hub, "pump.md"), "# Pump\n");
  const icons = () => {
    try {
      return fs.readFileSync(path.join(hub, ".paperboat", "icons.toml"), "utf8");
    } catch {
      return "";
    }
  };
  const until = async (f: () => boolean, what: string) => {
    for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(f(), what);
  };

  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    const folder = page.locator('.file-row[data-path="Literature"]');
    // a file has no Set icon…
    await page.getByRole("treeitem", { name: /^pump/ }).click({ button: "right" });
    assert.equal(await page.getByRole("menuitem", { name: /^Set icon/ }).count(), 0);
    await page.keyboard.press("Escape");
    // the folder's: Set icon… after Rename…, no Reset icon yet
    await folder.click({ button: "right" });
    assert.equal(await page.getByRole("menuitem", { name: /^Reset icon/ }).count(), 0);
    await page.getByRole("menuitem", { name: /^Set icon/ }).click();
    await page.locator(".pb-emoji-picker").waitFor();
    await page.keyboard.type("books");
    await page.keyboard.press("Enter");
    await until(() => icons().includes('"Literature" = "📚"'), `icons.toml: ${icons()}`);
    await folder.locator(".file-emoji", { hasText: "📚" }).waitFor({ timeout: 5000 });
    await page.getByText("Set the icon of Literature").first().waitFor({ timeout: 5000 });
    // one step of undo in Files
    await folder.focus();
    await page.keyboard.press("ControlOrMeta+z");
    await until(() => !icons().includes("Literature"), `undone: ${icons()}`);
    await folder.locator(".file-emoji").waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await folder.locator(".file-emoji", { hasText: "📚" }).waitFor({ timeout: 5000 });
    // Reset icon
    await folder.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Reset icon/ }).click();
    await until(() => !icons().includes("Literature"), `reset: ${icons()}`);
    await folder.locator(".file-emoji").waitFor({ state: "detached", timeout: 5000 });
  } finally {
    await close();
  }
});
