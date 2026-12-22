// Undo in Files: a rename or move, Move to trash (no question now) and a new file are
// steps; Ctrl Z and Ctrl Shift Z in the tree take them back and do them again, as does the toast's key; a step the
// disk no longer allows says why and changes nothing. The trash is the kit's list. In a browser: needs the built page
// and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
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

test("undo in Files: rename and move, Move to trash with no question, Ctrl Z and Ctrl Shift Z in the tree, a refusal says why", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tempDir("mlc-fundo-"),
    hub = path.join(dir, "hub"),
    shots = process.env.PB_SHOTS;
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_fundotest"\nname = "fundo"\nschema = 3\n',
    "a.md": "# Alpha\n\none\n",
    "b.md": "# Beta\n\ntwo\n",
    "fit.jl": "x = 1\n",
    "models/keep.md": "# Keep\n",
  });
  const { browser, url, close } = await startApp(hub, { tmp: dir });
  const there = (p: string) => fs.existsSync(path.join(hub, p));
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    const row = (name: string) => page.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) });
    const toast = (text: string | RegExp) => page.getByText(text).first().waitFor({ timeout: 6000 });
    const inTree = async (name: string) => {
      await row(name).click();
      await row(name).focus();
    };

    // a rename into a folder is a move: its toast, and Undo on the toast puts it back
    await inTree("fit.jl");
    await page.keyboard.press("F2");
    await page.getByLabel("Path in the hub").fill("models/fit.jl");
    await page.keyboard.press("Enter");
    await waitFor(() => there("models/fit.jl") && !there("fit.jl"));
    await toast("Moved fit.jl to models/");
    // Edit › Undo says what it would undo, while the tree has the focus
    await row("a.md").focus();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("menuitem", { name: /Undo move of fit\.jl/ }).waitFor({ timeout: 4000 });
    await page.keyboard.press("Escape");
    // in the editor, it is the editor's: "Undo typing"
    await page.locator(".cm-content, .pm-doc").first().click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("menuitem", { name: /Undo typing/ }).waitFor({ timeout: 4000 });
    await page.keyboard.press("Escape");
    await page
      .locator(".toast", { hasText: "Moved fit.jl to models/" })
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await waitFor(() => there("fit.jl") && !there("models/fit.jl"));
    await toast("Moved fit.jl back to the root");

    // Move to trash: no question; Ctrl Z restores it, Ctrl Shift Z sends it again
    await inTree("b.md");
    await page.keyboard.press("Delete");
    await waitFor(() => !there("b.md"));
    assert.equal(await page.getByRole("dialog").count(), 0, "no question before the trash");
    await toast("Moved b.md to the trash");
    // the focus stays in the tree, on the row in its place: Ctrl Z at once
    await waitFor(() => page.evaluate(() => !!document.activeElement?.closest(".files-tree")));
    await page.keyboard.press("ControlOrMeta+z");
    await waitFor(() => there("b.md"));
    await toast("Restored b.md");
    await row("a.md").focus();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await waitFor(() => !there("b.md"));

    // a rename the disk no longer allows to undo: something else took the old name; it says why, nothing changes
    await inTree("a.md");
    await page.keyboard.press("F2");
    await page.getByLabel("Path in the hub").fill("c.md");
    await page.keyboard.press("Enter");
    await waitFor(() => there("c.md") && !there("a.md"));
    fs.writeFileSync(path.join(hub, "a.md"), "# Another\n");
    await row("c.md").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await toast("Couldn't undo the rename");
    await toast("a.md is there now · nothing changed");
    assert.ok(there("c.md") && fs.readFileSync(path.join(hub, "a.md"), "utf8") === "# Another\n", "nothing changed");

    // the trash is the kit's list: b.md is in it, with where it was
    await filesMore(page, "Trash");
    await page.locator(".trash-row", { hasText: "b.md" }).waitFor({ timeout: 4000 });
    // a trash that keeps everything has no words on how long (the owner: "kept until emptied" went), and a key back to the files
    await page.locator(".trash-head").getByRole("button", { name: /Files/ }).waitFor({ timeout: 4000 });
    assert.equal(await page.getByText("until emptied").count(), 0, "no words about files kept until emptied");
    if (shots) await page.screenshot({ path: path.join(shots, "file-undo.png") });
    assert.deepEqual(errors, [], "no error in the page");
  } catch (e) {
    if (shots)
      for (const c of browser.contexts())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, "file-undo-failed.png") }).catch(() => {});
    throw e;
  } finally {
    await close();
  }
});

test("what is typed goes with a move or Move to trash, never back to the old path; a folder of over 100 files asks before a drag moves it", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tempDir("mlc-fundo2-"),
    hub = path.join(dir, "hub");
  const big = Object.fromEntries(
    Array.from({ length: 101 }, (_, i) => [`big/f${String(i).padStart(3, "0")}.md`, `# F${i}\n`]),
  );
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_fundotwo"\nname = "fundo2"\nschema = 3\n',
    "a.md": "# Alpha\n\none\n",
    "dest/keep.md": "# Keep\n",
    ...big,
  });
  const { browser, url, close } = await startApp(hub, { tmp: dir });
  const there = (p: string) => fs.existsSync(path.join(hub, p));
  const read = (p: string) => fs.readFileSync(path.join(hub, p), "utf8");
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    const row = (name: string) => page.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) });
    const doc = page.locator(".pm-doc");

    // typed, then renamed before the save comes: the typing goes with it, and a.md isn't written again
    await row("a.md").click();
    await doc.getByText("one").click();
    await page.keyboard.press(END);
    await page.keyboard.type(" typed");
    await row("a.md").focus();
    await page.keyboard.press("F2");
    await page.getByLabel("Path in the hub").fill("moved.md");
    await page.keyboard.press("Enter");
    await waitFor(() => there("moved.md"));
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!there("a.md"), "a.md not written again by the save that was waiting");
    assert.match(read("moved.md"), /one typed/);

    // typed, then moved to the trash before the save comes: the trash has the typing, and moved.md stays gone
    await page.locator(".crumb").getByText("moved.md").waitFor();
    await doc.getByText("one typed").click();
    await page.keyboard.press(END);
    await page.keyboard.type(" again");
    await row("moved.md").focus();
    await page.keyboard.press("Delete");
    await waitFor(() => !there("moved.md"));
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!there("moved.md"), "moved.md not written again");
    const trash = path.join(hub, ".paperboat", "trash");
    assert.ok(
      fs
        .readdirSync(trash)
        .some(
          (id) =>
            fs.existsSync(path.join(trash, id, "moved.md")) &&
            fs.readFileSync(path.join(trash, id, "moved.md"), "utf8").includes("one typed again"),
        ),
    );

    // a drag of a folder holding over 100 files asks; Cancel moves nothing, Move moves it
    const folder = (name: string) => page.locator(`.file-row[data-path="${name}"]`);
    // folded (folders start closed), so the tree doesn't scroll under the drag
    await page.waitForFunction(
      () => document.querySelector('.file-row[data-path="big"]')?.getAttribute("aria-expanded") === "false",
    );
    await folder("big").dragTo(folder("dest"));
    const ask = page.getByRole("dialog");
    await ask.getByText(/101 files/).waitFor({ timeout: 4000 });
    await page.keyboard.press("Escape");
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(there("big/f000.md") && !there("dest/big"), "nothing moved");
    await folder("big").dragTo(folder("dest"));
    await page.getByRole("dialog").getByRole("button", { name: "Move", exact: true }).click();
    await waitFor(() => there("dest/big/f100.md") && !there("big"));
  } finally {
    await close();
  }
});

test("⌘ Backspace in Files (a Mac) moves a note to the trash and the toast offers Undo, as Delete does", {
  skip,
  timeout: 90_000,
}, async () => {
  const dir = tempDir("mlc-fmac-"),
    hub = path.join(dir, "hub");
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_fmactest"\nname = "fmac"\nschema = 3\n',
    "a.md": "# Alpha\n\none\n",
    "b.md": "# Beta\n\ntwo\n",
  });
  const { browser, url, close } = await startApp(hub, { tmp: dir });
  const there = (p: string) => fs.existsSync(path.join(hub, p));
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    // the page takes this machine for a Mac (its key is ⌘ Backspace, not Delete)
    await ctx.addInitScript(() =>
      Object.defineProperty(navigator, "userAgentData", { get: () => ({ platform: "macOS" }) }),
    );
    const page: Page = await ctx.newPage();
    await page.goto(url);
    const row = (name: string) => page.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")}`) });
    // the note is open and was typed in; the focus goes to its row in Files
    await row("a.md").click();
    await page.locator(".livecol .pm-doc").first().click();
    await page.keyboard.type(" typed");
    await row("a.md").focus();
    await page.keyboard.press("Meta+Backspace");
    await waitFor(() => !there("a.md"));
    const toast = page.locator(".toast", { hasText: "Moved a.md to the trash" });
    await toast.waitFor({ timeout: 6000 });
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await waitFor(() => there("a.md"));
    assert.match(fs.readFileSync(path.join(hub, "a.md"), "utf8"), /typed/, "what was typed comes back with it");
  } finally {
    await close();
  }
});
