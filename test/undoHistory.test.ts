// Undo history: a note or file keeps its undo while other files show, in Blocks, in
// Edit source and in the code editor; a note changed on disk while it shows is drawn again (it wasn't: the editor
// kept its first text), and that change is one more step to undo. In a browser: needs the built page and a Chrome,
// as keys.test.ts. PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { shoot } from "./shots.ts";
import { END, filesMore, tempDir, skip, startApp } from "./browser.ts";

const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
async function waitFor(f: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("back to a note or a file, Ctrl Z still takes back the typing; a change on disk is drawn and is one more step", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tempDir("mlc-undo-"),
    hub = path.join(dir, "hub"),
    shots = process.env.PB_SHOTS;
  write(hub, {
    ".malachite/hub.toml": 'id = "h_undotest"\nname = "undo"\nschema = 3\n',
    "a.md": "# Alpha\n\nfirst line\n",
    "b.md": "# Beta\n\nother\n",
    "fit.jl": "x = 1\n",
  });
  const { browser, url, close } = await startApp(hub, { tmp: dir });
  const read = (p: string) => fs.readFileSync(path.join(hub, p), "utf8");
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    const doc = page.locator(".pm-doc");
    const show = async (name: string, ready: string) => {
      await page.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) }).click();
      await page.locator(ready).first().waitFor();
    };

    // Blocks: type, look at another note, come back, Ctrl Z
    await show("a.md", ".pm-doc h1");
    await doc.getByText("first line").click();
    await page.keyboard.press(END);
    await page.keyboard.type(" typed");
    await waitFor(() => read("a.md").includes("first line typed"));
    await show("b.md", ".pm-doc h1:text('Beta')");
    await show("a.md", ".pm-doc h1:text('Alpha')");
    await doc.getByText("first line typed").waitFor();
    await doc.click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press("ControlOrMeta+z");
    await doc.getByText("first line", { exact: true }).waitFor({ timeout: 4000 });
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await doc.getByText("first line typed").waitFor({ timeout: 4000 });
    await new Promise((r) => setTimeout(r, 1500)); // the redo's own save first: what is typed wins over the disk
    assert.match(read("a.md"), /first line typed/);

    // changed on disk while it shows (git, another editor): drawn again, and Ctrl Z goes back to what was there
    fs.writeFileSync(path.join(hub, "a.md"), "# Alpha\n\nfirst line typed\n\nadded by git\n");
    await doc.getByText("added by git").waitFor({ timeout: 6000 });
    await doc.getByText("first line typed").click();
    await page.keyboard.press("ControlOrMeta+z");
    await waitFor(async () => (await doc.getByText("added by git").count()) === 0);
    if (shots) await page.screenshot({ path: path.join(shots, "undo-note.png") });

    // the code editor: the same across a switch
    await show("fit.jl", ".cm-content");
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("y = 2");
    await waitFor(() => read("fit.jl").includes("y = 2"));
    await show("b.md", ".pm-doc h1:text('Beta')");
    await show("fit.jl", ".cm-content");
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+z");
    await waitFor(async () => !(await page.locator(".cm-content").innerText()).includes("y = 2"));

    // renamed while it shows: its history goes with it (it stayed under the old name, and the new one started afresh)
    await show("b.md", ".pm-doc h1:text('Beta')");
    await doc.getByText("other").click();
    await page.keyboard.press(END);
    await page.keyboard.type(" more");
    await waitFor(() => read("b.md").includes("other more"));
    await page.getByRole("treeitem", { name: /^b\.md/ }).focus();
    await page.keyboard.press("F2");
    await page.getByLabel("Path in the hub").fill("c.md");
    await page.keyboard.press("Enter");
    await waitFor(() => fs.existsSync(path.join(hub, "c.md")));
    await page.locator(".crumb").getByText("c.md").waitFor();
    await doc.getByText("other more").click();
    await page.keyboard.press("ControlOrMeta+z");
    await doc.getByText("other", { exact: true }).waitFor({ timeout: 4000 });

    // trashed while it shows, then restored: it starts a new history (its old one was kept again as its tab closed)
    await doc.getByText("other", { exact: true }).click();
    await page.keyboard.press(END);
    await page.keyboard.type(" again");
    await waitFor(() => read("c.md").includes("other again"));
    await page.getByRole("treeitem", { name: /^c\.md/ }).focus();
    await page.keyboard.press("Delete");
    if (await page.getByRole("dialog").count())
      await page.getByRole("dialog").getByRole("button", { name: "Move to trash" }).click();
    await waitFor(() => !fs.existsSync(path.join(hub, "c.md")));
    await filesMore(page, "Trash");
    const trashed = page.locator(".trow, .trash-row", { hasText: "c.md" });
    await trashed.waitFor();
    await shoot(page, "trash");
    await trashed.hover(); // its keys show on hover
    await trashed.getByRole("button", { name: "Restore" }).click();
    await waitFor(() => fs.existsSync(path.join(hub, "c.md")));
    await page.locator(".trash-head").getByRole("button", { name: /Files/ }).click(); // the way back
    await show("c.md", ".pm-doc h1:text('Beta')");
    await doc.getByText("other again").click();
    await page.keyboard.press("ControlOrMeta+z");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(await doc.getByText("other again").count(), 1, "nothing to undo: a new history");
    assert.deepEqual(errors, [], "no error in the page");
  } catch (e) {
    if (shots)
      for (const c of browser.contexts())
        for (const p of c.pages()) await p.screenshot({ path: path.join(shots, "undo-failed.png") }).catch(() => {});
    throw e;
  } finally {
    await close();
  }
});

test("another hub in the window keeps nothing of the last one's: Ctrl Z in a note at the same path never brings the other hub's text", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tempDir("mlc-undo2-"),
    one = path.join(dir, "one"),
    two = path.join(dir, "two");
  write(one, {
    ".malachite/hub.toml": 'id = "h_undoone"\nname = "one"\nschema = 3\n',
    "a.md": "# Alpha\n\nfrom hub one\n",
  });
  write(two, {
    ".malachite/hub.toml": 'id = "h_undotwo"\nname = "two"\nschema = 3\n',
    "a.md": "# Alpha\n\nfrom hub two\n",
  });
  const { browser, url, close } = await startApp(one, { tmp: dir });
  const read = (root: string) => fs.readFileSync(path.join(root, "a.md"), "utf8");
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    const doc = page.locator(".pm-doc");
    await page.getByRole("treeitem", { name: /^a\.md/ }).click();
    await doc.getByText("from hub one").click();
    await page.keyboard.press(END);
    await page.keyboard.type(" typed");
    await waitFor(() => read(one).includes("from hub one typed"));

    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: two }),
    });
    assert.equal(r.status, 200, await r.text());
    await page.getByRole("treeitem", { name: /^a\.md/ }).click();
    await doc.getByText("from hub two").waitFor({ timeout: 8000 });
    await doc.getByText("from hub two").click();
    await page.keyboard.press("ControlOrMeta+z");
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await doc.getByText("from hub one").count(), 0, "nothing of hub one's note in hub two's");
    assert.equal(read(two), "# Alpha\n\nfrom hub two\n");
    assert.match(read(one), /from hub one typed/);
  } finally {
    await close();
  }
});
