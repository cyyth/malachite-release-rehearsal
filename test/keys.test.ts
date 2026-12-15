// End to end in a browser: the editor's keys (Standard, Vim, Helix) chosen in Settings › Editor reach every
// Malachite window through settings.json (malachite.toml's of before moves in once), and in Vim (and Helix, for `:w`) the mode shows, `i` inserts, `:w` saves the note through
// Malachite's Save, Malachite's own keys (Ctrl Enter, the cell) still go first, and in an example `:w` says it is
// read-only. Needs the built page (npm run build) and a Chrome or Chromium: set CHROME, or have one where Linux
// keeps it. Skipped without either.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { HOME, tempDir, skip, startApp } from "./browser.ts";

const NOTE = "x\n\n```python\n6 * 7\n```\n";

test("Vim chosen in Settings: every window has it, i inserts, :w saves, Ctrl Enter runs the cell, an example says it is read-only", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-keys-");
  const hub = path.join(tmp, "hub"),
    conf = path.join(tmp, "config");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_keystest"\nname = "keys"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "a.md"), NOTE);
  // an example where paperboat says examples are (a stand-in CLI: `example list --json`'s root): read-only
  const ex = path.join(tmp, "examples", "malachite", "lab");
  fs.mkdirSync(path.join(ex, ".malachite"), { recursive: true });
  const cli = standInCli(tmp, [
    { app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") },
  ]);
  fs.writeFileSync(path.join(ex, "example.toml"), 'app = "malachite"\nname = "Lab"\n');
  fs.writeFileSync(path.join(ex, ".malachite", "hub.toml"), 'id = "h_keysexample"\nname = "lab"\nschema = 3\n');
  fs.writeFileSync(path.join(ex, "a.md"), NOTE);

  const { browser, url, close } = await startApp(hub, { tmp, config: conf, bin: cli });
  try {
    const file = path.join(tmp, "home", "settings.json"),
      toml = path.join(conf, "paperboat", "malachite.toml");
    const keymap = () => {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"))["editor.keymap"];
      } catch {
        return undefined;
      }
    };
    const open = async (): Promise<Page> => {
      // a window of its own (no storage shared with the others)
      const page = await (await browser.newContext()).newPage();
      let streams = 0;
      page.on("request", (q) => {
        if (new URL(q.url()).pathname === "/events") streams++;
      });
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a/ }).first().click();
      // the Markdown as it is (Ctrl K › Edit source): the cell is text the cursor goes in
      await page.locator(".pm-doc").waitFor();
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type("Edit source");
      await page.keyboard.press("Enter");
      await page.locator(".cm-content").waitFor();
      assert.equal(streams, 1, "one /events stream per page, however many listen");
      return page;
    };
    const choose = async (page: Page, keys: string) => {
      // Settings › Editor › Keys
      await page.keyboard.press("ControlOrMeta+Comma");
      await page.getByRole("dialog").getByText("Editor", { exact: true }).click();
      // the kit's dropdown: a well with the choice and a chevron, opening a menu (a bare <select> read as a text field)
      await page.getByRole("dialog").getByRole("button", { name: "Keys", exact: true }).click();
      await page.getByRole("menuitemcheckbox", { name: new RegExp(`^${keys}`, "i") }).click();
      assert.equal(
        (await page.getByRole("dialog").getByRole("button", { name: "Keys", exact: true }).innerText()).toLowerCase(),
        keys,
      );
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await waitFor(() => keymap() === keys);
    };
    const status = (page: Page) =>
      page
        .locator(".cm-vim-panel")
        .innerText()
        .catch(() => "");

    // Standard to start: no mode; Settings › Editor › Keys: Vim, kept in settings.json
    const one = await open();
    assert.equal(await one.locator(".cm-vim-panel").count(), 0);
    await choose(one, "vim");
    assert.match(await status(one), /NORMAL/);
    if (process.env.PB_SHOTS) await one.screenshot({ path: path.join(process.env.PB_SHOTS, "malachite-vim.png") });
    // the Edit menu has it too (and so Ctrl K): Editor keys, Vim checked
    await one.getByRole("menubar").getByRole("menuitem", { name: "Edit", exact: true }).click();
    assert.equal(
      await one.getByRole("menuitemcheckbox", { name: "Editor keys: Vim" }).getAttribute("aria-checked"),
      "true",
    );
    await one.keyboard.press("Escape");

    // another window (another port's page has none of this one's storage) reads it from the file
    const two = await open();
    assert.match(await status(two), /NORMAL/);
    await two.locator(".cm-line").first().click();
    await two.keyboard.press("0");
    await two.keyboard.type("iy");
    assert.match(await status(two), /INSERT/);
    await two.keyboard.press("Escape");
    assert.match(await status(two), /NORMAL/);
    await two.keyboard.type(":w");
    await two.keyboard.press("Enter");
    await waitFor(() => fs.readFileSync(path.join(hub, "a.md"), "utf8") === `y${NOTE}`);

    // Malachite's keys go ahead of the mode: Ctrl Enter in the cell runs it
    // (caught here: the run would start a Python session, which this test doesn't need)
    await two.route("**/api/run", (r) =>
      r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"not in this test"}' }),
    );
    const run = two.waitForRequest((r) => r.url().endsWith("/api/run") && r.method() === "POST");
    await two.keyboard.type("Gk"); // the last line is the closing fence: one up is the code
    await two.keyboard.press("ControlOrMeta+Enter");
    assert.equal(JSON.parse((await run).postData() ?? "{}").path, "a.md");

    // Helix: its `:w` saves too
    await choose(two, "helix");
    await two.locator(".cm-line").first().click();
    await two.keyboard.press(HOME);
    await two.keyboard.type("iz");
    await two.keyboard.press("Escape");
    await two.keyboard.type(":w");
    await two.keyboard.press("Enter");
    await waitFor(() => fs.readFileSync(path.join(hub, "a.md"), "utf8") === `zy${NOTE}`);
    await choose(two, "vim");

    // an example: `:w` doesn't save, it says why
    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(r.status, 200, await r.text());
    const three = await open();
    // its banner and Copy, though the window's URL has no ?example= (the server says it is one)
    await three
      .getByRole("note", { name: "Lab: an example" })
      .getByRole("button", { name: /Copy/ })
      .waitFor({ timeout: 5000 });
    assert.match(await status(three), /NORMAL/);
    await three.locator(".cm-line").first().click();
    await three.keyboard.press("0");
    await three.keyboard.type("iz"); // the mode moves about it, the text stays as it is
    await three.keyboard.press("Escape");
    assert.equal(await three.locator(".cm-line").first().innerText(), "x");
    await three.keyboard.type(":w");
    await three.keyboard.press("Enter");
    await three.getByText("Not saved: the example is read-only").waitFor({ timeout: 5000 });
    assert.equal(fs.readFileSync(path.join(ex, "a.md"), "utf8"), NOTE);

    // malachite.toml of before (the editor's, Files' choice) moves into settings.json once, for what it doesn't hold;
    // after that settings.json wins
    fs.rmSync(file);
    fs.mkdirSync(path.dirname(toml), { recursive: true });
    fs.writeFileSync(toml, '[editor]\nkeymap = "helix"\nfont_size = 15\n\n[files]\nshow = "all"\n');
    const four = await open();
    await waitFor(() => keymap() === "helix");
    const moved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(moved["editor.fontSize"], 15);
    assert.equal(moved["malachite.files"], "all");
    assert.equal(moved["moved.malachite.toml"], true); // moved once: never read again
    await choose(four, "vim");
    const five = await open();
    assert.match(await status(five), /NORMAL/);
    assert.equal(keymap(), "vim");
  } finally {
    await close();
  }
});

async function waitFor(ok: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
