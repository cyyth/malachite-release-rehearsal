import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { recordVisit } from "../client/noteHistory.ts";
import { makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

test("history follows the requested occurrence, branches on new visits and resets across hubs", () => {
  const a = { hub: "one", visits: ["a", "b", "a", "c"], index: 3 };
  const back = recordVisit(a, "one", "a", 2);
  assert.equal(back.index, 2);
  assert.equal(recordVisit(back, "one", null), back);
  assert.equal(recordVisit(back, "one", "a"), back);
  assert.deepEqual(recordVisit(back, "one", "d").visits, ["a", "b", "a", "d"]);
  assert.deepEqual(recordVisit(back, "two", "a").visits, ["a"]);
});
test("note dock navigates without discarding edits", { skip, timeout: 60000 }, async () => {
  const tmp = tempDir("note-dock-"),
    hub = path.join(tmp, "hub");
  makeHub(hub, { id: "h_dock", name: "Dock" });
  for (const n of ["Alpha", "Beta", "Gamma"])
    fs.writeFileSync(path.join(hub, n + ".md"), "# " + n + "\n\nSome words\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.goto(url + "?open=Alpha.md");
    const dock = page.getByRole("group", { name: "Note controls" });
    const back = dock.getByRole("button", { name: "Back", exact: true }),
      forward = dock.getByRole("button", { name: "Forward", exact: true });
    const visit = async (n: string) => page.locator(".pm-doc h1", { hasText: n }).waitFor();
    const pick = async (n: string) =>
      page
        .getByRole("treeitem", { name: new RegExp("^" + n) })
        .first()
        .click();
    await visit("Alpha");
    const reveal = async () => {
      const peek = page.locator(".note .notch-peek");
      if ((await peek.getAttribute("aria-expanded")) !== "true") await peek.hover();
      await page.locator(".note .notch[data-open] .notch-full:not([inert])").waitFor();
    };
    await reveal();
    assert.equal(await page.locator(".note .notch").getAttribute("data-edge"), "bottom");
    if (process.env.PB_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(process.env.PB_SHOTS, "note-open.png") });
    }
    assert.equal(await dock.getByRole("img", { name: "Markdown" }).count(), 1);
    assert.doesNotMatch(await dock.innerText(), /markdown/i);
    assert.ok((await back.isDisabled()) && (await forward.isDisabled()));
    await page.locator(".pm-doc p").first().click();
    await page.keyboard.type("kept");
    await pick("Beta");
    await visit("Beta");
    await reveal();
    await back.click();
    await visit("Alpha");
    await waitForFile(path.join(hub, "Alpha.md"), (text) => text.includes("kept"));
    await reveal();
    await forward.click();
    await visit("Beta");
    await reveal();
    await back.click();
    await visit("Alpha");
    await pick("Gamma");
    await visit("Gamma");
    await reveal();
    assert.ok(await forward.isDisabled());
  } finally {
    await close();
  }
});

test("the notch counts LOC for text files and words for Markdown", { skip, timeout: 60000 }, async () => {
  const tmp = tempDir("file-notch-"),
    hub = path.join(tmp, "hub");
  makeHub(hub, { id: "h_loc", name: "Files" });
  fs.writeFileSync(path.join(hub, "sample.py"), "a = 1\n\nb = 2\n");
  fs.writeFileSync(path.join(hub, "Note.md"), "# Note\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await page.goto(url + "?open=sample.py");
    const peek = page.locator(".note .notch-peek");
    await peek.filter({ hasText: "3 LOC" }).waitFor();
    await page.locator(".fedit .cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("c = 3");
    await peek.filter({ hasText: "4 LOC" }).waitFor();
    await peek.hover();
    await page.locator(".note .notch[data-open] .note-info").filter({ hasText: "4 LOC" }).waitFor();
    assert.doesNotMatch(await page.locator(".note .efoot").innerText(), /words|cells|links/i);
    await page.getByRole("treeitem", { name: /^Note/ }).first().click();
    await peek.filter({ hasText: "words" }).waitFor();
    await peek.hover();
    await page.locator(".efoot").getByRole("button", { name: "Back", exact: true }).click();
    await peek.filter({ hasText: "4 LOC" }).waitFor();
    await waitForFile(path.join(hub, "sample.py"), (text) => text.includes("c = 3"));
  } finally {
    await close();
  }
});
