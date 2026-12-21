// End to end in a browser: the Files panel's All files toggle, in its ⋯ menu. Important files is the default and has
// no mark or chip; it leaves the settings and what a build writes out of the tree and Search; All files shows them; the
// choice is kept in settings.json, so another window has it; Ctrl K and the View menu switch it too; a minor file open
// in Important stays in the tree, marked hidden (but never in the hub's own .paperboat); an example (read-only) does the same. Needs the built page and a Chrome, as
// keys.test.ts. PB_SHOTS=<dir> keeps a screenshot of each mode, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { filesMore, skip, startApp, tempDir } from "./browser.ts";

const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
const FILES = {
  "a.md": "# A\n",
  "tools/fit.jl": "1 + 1\n",
  "Project.toml": "[deps]\n",
  "sim/build/rig.o": "",
  "views/board.toml": 'name = "Board"\n',
};

test("Important files by default, All files by the toggle, kept for every window; Ctrl K and View switch it; an example the same", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-files-");
  const hub = path.join(tmp, "hub"),
    conf = path.join(tmp, "config"),
    shots = process.env.PB_SHOTS;
  write(hub, { ".paperboat/hub.toml": 'id = "h_filestest"\nname = "files"\nschema = 3\n', ...FILES });
  // an example where a stand-in paperboat says examples are: read-only
  const ex = path.join(tmp, "examples", "malachite", "lab");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n\n[[check]]\ngolden = "index.json"\n',
    ".paperboat/hub.toml": 'id = "h_filesexample"\nname = "lab"\nschema = 3\n',
    "index.json": "{}\n",
    ...FILES,
  });
  const bin = standInCli(tmp, [
    { app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") },
  ]);

  const { browser, url, close } = await startApp(hub, { tmp, config: conf, bin });
  try {
    const file = path.join(tmp, "home", "settings.json");
    const shownIn = () => {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"))["malachite.files"];
      } catch {
        return undefined;
      }
    };
    const open = async (): Promise<Page> => {
      // a window of its own (no storage shared with the others)
      const page = await (await browser.newContext({ viewport: { width: 1100, height: 640 } })).newPage();
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a\.md/ }).waitFor();
      return page;
    };
    const rows = async (page: Page) =>
      (await page.getByRole("tree", { name: "Hub" }).getByRole("treeitem").allInnerTexts()).map((t) =>
        t.split("\n")[0].trim(),
      );
    // All files: a check in the head's ⋯; neither state has a mark on ⋯ or a chip under the head
    const toggle = (page: Page) => ({ click: () => filesMore(page, "All files") });
    const chip = async (page: Page) => (await page.locator(".files-chip").count()) === 1;
    const shoot = async (page: Page, name: string) => {
      if (!shots) return;
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(shots, `files-${name}-${scheme}.png`) });
      }
    };
    const searched = async (page: Page, q: string) => {
      // what Ctrl K offers for q, in its Files and Notes
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type(q);
      // read the list once it is q's (the whole query typed, and its hits' letters marked, or Nothing matches “q”), never
      // the one drawn before it (a slow machine reads that one: the flake)
      await page.waitForFunction((q) => {
        const field = document.querySelector<HTMLInputElement>(".search-field input"),
          list = document.querySelector("#pb-search-list");
        return (
          field?.value === q &&
          !!list &&
          (!!list.querySelector(".search-row mark") ||
            (list.querySelector(".search-empty")?.textContent ?? "").includes(q))
        );
      }, q);
      const got = await page.getByRole("option").allInnerTexts();
      await page.keyboard.press("Escape");
      return got.join("\n");
    };

    // Important files is the default: the user's own files, no chip, ⋯ not marked, nothing written
    const one = await open();
    assert.equal(await chip(one), false, "Important: no chip under the head");
    assert.equal(await one.locator(".files-more-key[data-marked]").count(), 0, "and ⋯ carries no mark");
    await one.getByRole("treeitem", { name: /^tools/ }).waitFor();
    let shown = await rows(one);
    for (const r of ["Project.toml", ".paperboat", "build"])
      assert.ok(!shown.includes(r), `${r} hidden in Important: ${shown}`);
    assert.doesNotMatch(await searched(one, "Project"), /Project\.toml/, "Search follows the mode");
    assert.equal(shownIn(), undefined, "the default is not saved");
    await shoot(one, "important");

    // All files, from ⋯: the settings, the Julia environment, the build (its view moved into .paperboat when it opened). Kept in settings.json (every Malachite
    // window's); no chip and no mark for it either
    await toggle(one).click();
    await waitFor(() => shownIn() === "all");
    assert.equal(await chip(one), false, "All files: no chip");
    assert.equal(await one.locator(".files-more-key[data-marked]").count(), 0, "and ⋯ carries no mark");
    // each row waited for (the tree may draw them over more than one paint), not one snapshot
    for (const r of ["Project.toml", ".paperboat", "sim"])
      await one
        .getByRole("treeitem", { name: new RegExp(`^${r.replace(".", "\\.")}`) })
        .first()
        .waitFor();
    assert.match(await searched(one, "Project"), /Project\.toml/);
    // sim/, of a build only, shows with it: one row, a folder holding one folder (compact folders)
    await one.getByRole("treeitem", { name: /^sim\/build/ }).waitFor();
    await shoot(one, "all");

    // this window's next paint has All files: the page reads the settings before it draws
    await one.reload();
    await one.getByRole("treeitem", { name: /^Project\.toml/ }).waitFor();

    // .paperboat/ is the hub's own: Rename and Move to trash greyed with why, Del and a drag refused, hub.toml read-only
    // (folders start closed: open it first)
    await one.locator('.file-row[data-path=".paperboat"]').focus();
    await one.keyboard.press("ArrowRight");
    const own = one.getByRole("treeitem", { name: /^hub\.toml/ });
    await own.click({ button: "right" });
    for (const name of [/^Rename/, /^Move to trash/])
      assert.equal(await one.getByRole("menuitem", { name }).getAttribute("aria-disabled"), "true");
    await one.keyboard.press("Escape");
    await own.focus();
    await one.keyboard.press("Delete");
    await one
      .getByText(/hub\.toml is the hub's own/)
      .first()
      .waitFor();
    assert.equal(await one.locator('.file-row[data-path=".paperboat"]').getAttribute("draggable"), "true"); // the kit's rows drag; .paperboat's start is stopped
    await one.locator('.file-row[data-path=".paperboat"]').dragTo(one.getByRole("treeitem", { name: /^tools/ }));
    await own.click();
    await one.locator(".cm-content").waitFor();
    await one.locator(".cm-line").first().click();
    await one.keyboard.type("zz"); // read-only: the keys move about it, the text stays
    assert.equal(await one.locator(".cm-line").first().innerText(), 'id = "h_filestest"');
    assert.ok(
      fs.existsSync(path.join(hub, ".paperboat", "hub.toml")) && !fs.existsSync(path.join(hub, "tools", ".paperboat")),
      "the hub's own stays where it is",
    );

    // another window reads it from the file; there Ctrl K › All files switches it off
    const two = await open();
    await two.getByRole("treeitem", { name: /^Project\.toml/ }).waitFor();
    assert.equal(await chip(two), false, "no chip");
    await two.getByRole("treeitem", { name: /^Project\.toml/ }).click(); // open while shown
    await two.keyboard.press("ControlOrMeta+k");
    await two.keyboard.type("All files");
    await two.getByRole("option", { name: /All files/ }).click();
    await waitFor(() => shownIn() === "important");
    // the open file stays in the tree, marked hidden; the others go
    await two
      .getByRole("treeitem", { name: /^Project\.toml/ })
      .getByText("hidden")
      .waitFor();
    assert.ok(!(await rows(two)).includes("views"), "the view moved into .paperboat when the hub opened");
    // the View menu has the same toggle, off now
    await two.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
    assert.equal(await two.getByRole("menuitemcheckbox", { name: "All files" }).getAttribute("aria-checked"), "false");
    await two.getByRole("menuitemcheckbox", { name: "All files" }).click();
    await waitFor(() => shownIn() === "all");
    await toggle(two).click();
    await waitFor(() => shownIn() === "important");

    // an example (read-only): the same toggle, the same files hidden, and its goldens with them
    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(r.status, 200, await r.text());
    const three = await open();
    await three.getByRole("note", { name: "Lab: an example" }).waitFor({ timeout: 5000 });
    shown = await rows(three);
    for (const r of ["Project.toml", "example.toml", "index.json", "views"])
      assert.ok(!shown.includes(r), `${r} hidden in the example: ${shown}`);
    await toggle(three).click();
    await three.getByRole("treeitem", { name: /^index\.json/ }).waitFor();
  } finally {
    await close();
  }
});

// a hub as Malachite leaves it (malachite#476): its own folder holds the settings, the history, the activity log and the
// trash. Important files, which is what a hub shows first, leaves all of it out of the tree, Ctrl K and the count,
// even when a file in it is open; All files shows it, and the choice is kept.
test("a hub's own .paperboat is never in Important files, the default; All files shows it", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-own-");
  const hub = path.join(tmp, "hub");
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_owntest"\nname = "own"\nschema = 3\n',
    ".paperboat/history/laptop.bundle": "bundle",
    ".paperboat/log/laptop/2026-12.jsonl": "{}\n",
    ".paperboat/trash/2026-12-10T15-50-53-467Z-b58a85/old.md": "# old\n",
    "a.md": "# A\n",
    "tools/fit.jl": "1 + 1\n",
  });
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const settings = path.join(tmp, "home", "settings.json");
    const saved = () => {
      try {
        return JSON.parse(fs.readFileSync(settings, "utf8"))["malachite.files"];
      } catch {
        return undefined;
      }
    };
    const open = async (): Promise<Page> => {
      const page = await (await browser.newContext({ viewport: { width: 1100, height: 640 } })).newPage();
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a\.md/ }).waitFor();
      return page;
    };
    const rows = async (page: Page) =>
      (await page.getByRole("tree", { name: "Hub" }).getByRole("treeitem").allInnerTexts()).map((t) =>
        t.split("\n")[0].trim(),
      );
    const count = async (page: Page) => (await page.locator(".mfiles small").first().innerText()).trim();
    const searched = async (page: Page, q: string) => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type(q);
      await page.waitForTimeout(600);
      const got = await page.getByRole("option").allInnerTexts();
      await page.keyboard.press("Escape");
      return got.join("\n");
    };

    // no saved choice: Important files, with nothing to say so (no chip, ⋯ unmarked), and none of .paperboat
    const one = await open();
    await one.getByRole("treeitem", { name: /^tools/ }).waitFor();
    assert.deepEqual(await rows(one), ["tools", "a.md"]);
    assert.equal(await one.locator(".files-chip").count(), 0, "the default has no chip");
    assert.equal(await one.locator(".files-more-key[data-marked]").count(), 0, "and ⋯ carries no mark");
    assert.equal(await count(one), "2", "the count has its two files");
    assert.equal(await searched(one, "hub.toml"), "", "Ctrl K finds nothing of .paperboat");
    assert.equal(saved(), undefined, "the default is not written");

    // ⋯ offers All files, off: one check in the menu, and the other two places have the same name
    await one.getByRole("button", { name: /^More in Files/ }).click();
    const item = one.getByRole("menu", { name: "Files" }).getByRole("menuitemcheckbox", { name: "All files" });
    assert.equal(await item.getAttribute("aria-checked"), "false");
    await item.click();
    await waitFor(() => saved() === "all");
    await one.getByRole("treeitem", { name: /^\.paperboat/ }).waitFor();
    assert.equal(await one.locator(".files-chip").count(), 0, "All files has no chip either");
    await one.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
    assert.equal(await one.getByRole("menuitemcheckbox", { name: "All files" }).getAttribute("aria-checked"), "true");
    await one.keyboard.press("Escape");
    await one.locator('.file-row[data-path=".paperboat"]').focus();
    await one.keyboard.press("ArrowRight");
    await one.getByRole("treeitem", { name: /^hub\.toml/ }).waitFor();

    // the hub's settings open in All files: it is a file of the open hub like any other. Turn All files off from Ctrl K
    // (the same name), and .paperboat goes from the tree although its file stays open in its tab
    await one.getByRole("treeitem", { name: /^hub\.toml/ }).click();
    await one.locator(".cm-content").waitFor();
    await one.keyboard.press("ControlOrMeta+k");
    await one.keyboard.type("All files");
    await one.getByRole("option", { name: /All files/ }).click();
    await waitFor(() => saved() === "important");
    await one.getByRole("treeitem", { name: /^tools/ }).waitFor();
    await one.waitForTimeout(500);
    assert.deepEqual(await rows(one), ["tools", "a.md"], "the open .paperboat/hub.toml has no row in Important files");
    await one.reload();
    await one.getByRole("treeitem", { name: /^tools/ }).waitFor();
    await one.waitForTimeout(500);
    assert.deepEqual(await rows(one), ["tools", "a.md"], "and still none when the window opens again");

    // a saved choice is kept: All
    fs.writeFileSync(settings, '{"malachite.files":"all"}');
    const two = await open();
    await two.getByRole("treeitem", { name: /^\.paperboat/ }).waitFor();
    assert.equal(await count(two), "2");
  } finally {
    await close();
  }
});

async function waitFor(ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
