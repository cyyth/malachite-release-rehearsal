// End to end in a browser: the Files panel's Important files only filter, in its ⋯ menu. All is the default; Important
// (a mark on ⋯ and a chip under the head that clears it) leaves the settings and what a build writes out of the tree and Search; All shows them; the choice is kept in
// malachite.toml, so another window has it; Ctrl K and the View menu switch it too; a minor file open in Important
// stays in the tree, marked hidden; an example (read-only) does the same. Needs the built page and a Chrome, as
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

test("Important files by default, All by the toggle, kept for every window; Ctrl K and View switch it; an example the same", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-files-");
  const hub = path.join(tmp, "hub"),
    conf = path.join(tmp, "config"),
    shots = process.env.PB_SHOTS;
  write(hub, { ".malachite/hub.toml": 'id = "h_filestest"\nname = "files"\nschema = 3\n', ...FILES });
  // an example where a stand-in paperboat says examples are: read-only
  const ex = path.join(tmp, "examples", "malachite", "lab");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n\n[[check]]\ngolden = "index.json"\n',
    ".malachite/hub.toml": 'id = "h_filesexample"\nname = "lab"\nschema = 3\n',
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
    // Important files only: a check in the head's ⋯, a mark on ⋯ and a chip under the head while it is on (Important)
    const toggle = (page: Page) => ({ click: () => filesMore(page, "Important files only") });
    const important = async (page: Page) => (await page.locator(".files-chip").count()) === 1;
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

    // All is the default: every file, no chip, ⋯ not marked
    const one = await open();
    assert.equal(await important(one), false, "All: no chip under the head");
    assert.equal(await one.locator(".files-more-key[data-marked]").count(), 0, "and ⋯ carries no mark");
    // each row waited for (the tree may draw them over more than one paint), not one snapshot
    for (const r of ["Project.toml", ".malachite", "sim", "views"])
      await one
        .getByRole("treeitem", { name: new RegExp(`^${r.replace(".", "\\.")}`) })
        .first()
        .waitFor();
    assert.match(await searched(one, "Project"), /Project\.toml/);
    // sim/, of a build only, shows with it: one row, a folder holding one folder (compact folders)
    await one.getByRole("treeitem", { name: /^sim\/build/ }).waitFor();
    await shoot(one, "all");

    // Important files only, from ⋯: the user's own files; not the hub's settings, the Julia environment, the build, the
    // view. ⋯ is marked and the chip under the head says so; it is kept in settings.json (every Malachite window's)
    await toggle(one).click();
    await waitFor(() => shownIn() === "important");
    assert.equal(await important(one), true, "Important: the chip is under the head");
    assert.equal(await one.locator(".files-more-key[data-marked]").count(), 1, "and ⋯ is marked");
    await one.getByRole("treeitem", { name: /^tools/ }).waitFor();
    let shown = await rows(one);
    for (const r of ["Project.toml", ".malachite", "build", "views"])
      assert.ok(!shown.includes(r), `${r} hidden in Important: ${shown}`);
    assert.doesNotMatch(await searched(one, "Project"), /Project\.toml/, "Search follows the mode");
    await shoot(one, "important");

    // the chip's key clears the filter: All again
    await one.locator(".files-chip").getByRole("button").click();
    await waitFor(() => shownIn() === "all");
    assert.equal(await important(one), false, "the chip is gone");
    await one
      .getByRole("treeitem", { name: /^Project\.toml/ })
      .first()
      .waitFor();

    // this window's next paint has All: the page reads the settings before it draws
    await one.reload();
    await one.getByRole("treeitem", { name: /^Project\.toml/ }).waitFor();

    // .malachite/ is the hub's own: Rename and Move to trash greyed with why, Del and a drag refused, hub.toml read-only
    // (folders start closed: open it first)
    await one.locator('.file-row[data-path=".malachite"]').focus();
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
    assert.equal(await one.locator('.file-row[data-path=".malachite"]').getAttribute("draggable"), "true"); // the kit's rows drag; .malachite's start is stopped
    await one.locator('.file-row[data-path=".malachite"]').dragTo(one.getByRole("treeitem", { name: /^tools/ }));
    await own.click();
    await one.locator(".cm-content").waitFor();
    await one.locator(".cm-line").first().click();
    await one.keyboard.type("zz"); // read-only: the keys move about it, the text stays
    assert.equal(await one.locator(".cm-line").first().innerText(), 'id = "h_filestest"');
    assert.ok(
      fs.existsSync(path.join(hub, ".malachite", "hub.toml")) && !fs.existsSync(path.join(hub, "tools", ".malachite")),
      "the hub's own stays where it is",
    );

    // another window reads it from the file; there Ctrl K › Show important files switches back
    const two = await open();
    await two.getByRole("treeitem", { name: /^Project\.toml/ }).waitFor();
    assert.equal(await important(two), false, "All: no chip");
    await two.getByRole("treeitem", { name: /^Project\.toml/ }).click(); // open while shown
    await two.keyboard.press("ControlOrMeta+k");
    await two.keyboard.type("Show important files");
    await two.getByRole("option", { name: /Show important files/ }).click();
    await waitFor(() => shownIn() === "important");
    // the open file stays in the tree, marked hidden; the others go
    await two
      .getByRole("treeitem", { name: /^Project\.toml/ })
      .getByText("hidden")
      .waitFor();
    assert.ok(!(await rows(two)).includes("views"));
    // the View menu has both, the current one checked
    await two.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
    assert.equal(
      await two.getByRole("menuitemcheckbox", { name: "Show important files" }).getAttribute("aria-checked"),
      "true",
    );
    await two.getByRole("menuitemcheckbox", { name: "Show all files" }).click();
    await waitFor(() => shownIn() === "all");
    await toggle(two).click();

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

async function waitFor(ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
