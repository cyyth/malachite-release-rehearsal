// Delete and rename a view on the Views page (malachite#480), in a browser: the ⋯ menu (the kit's), Rename… (its dialog,
// the file follows, never another view's name), Delete (the hub's trash, the toast's Undo, Restore), a view still in
// views/, a second window on the same view and the Graph following, and an example, which offers neither. With
// MALACHITE_SHOTS=<folder> it also writes the menu and the rename dialog, light and dark. Needs the built page and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { skip, startApp, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const shots = process.env.MALACHITE_SHOTS;
const note = (title: string, kind: string) => `---\nkind: ${kind}\nstatus: open\n---\n# ${title}\n`;
const view = (name: string, filter: string) => `name = "${name}"\nshow = "board"\n\n[filter]\n${filter}\n`;
const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
const waitFor = async (ok: () => boolean | Promise<boolean>, what: string, ms = 8000) => {
  for (const end = Date.now() + ms; !(await ok()); ) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const title = (page: Page) => page.locator(".views .panel-head > b");
const viewsMenu = (page: Page) => page.locator("button.chip", { hasText: /^Views$/ });
const names = async (page: Page) => {
  await viewsMenu(page).click();
  const got = await page.getByRole("menu", { name: "Views" }).locator('[role^="menuitem"]').allInnerTexts();
  await page.keyboard.press("Escape");
  return got.map((t) => t.split("\n")[0].trim());
};
const actions = (page: Page, name: string) => page.getByRole("button", { name: `${name} actions` });
const address = (page: Page) => decodeURIComponent(new URL(page.url()).search);
const exists = (hub: string, f: string) => fs.existsSync(path.join(hub, f));
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `views-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: null });
};

test("rename and delete a view: the menu, the file, the trash, Undo, a second window and the Graph follow", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("mlc-viewsmenu-");
  const hub = path.join(tmp, "hub");
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_viewsmenu"\nname = "Harbour lab"\nschema = 3\n',
    "tide.md": note("Tide tables", "task"),
    "berth.md": note("Berth plan", "task"),
    "ideas.md": note("Mooring ideas", "idea"),
    ".paperboat/views/work.toml": view("Work board", 'kind = "task"'),
    ".paperboat/views/ideas.toml": view("Ideas", 'kind = "idea"'),
    ".paperboat/views/later.toml": view("Later", 'kind = "task"'),
    // a view the move left in views/ (its name is taken in the new place by a view that differs)
    "views/work.toml": view("Work, the old one", 'kind = "task"'),
  });
  const { browser, url, close } = await startApp(hub, { tmp });
  const post = (route: string, body: unknown) =>
    fetch(`${url}api/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify(body),
    });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${url}?view=.paperboat/views/work.toml`);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await title(page).filter({ hasText: "Work board" }).waitFor();
    // a second window on the same view
    const other = await ctx.newPage();
    await other.goto(`${url}?view=.paperboat/views/work.toml`);
    await other.getByRole("button", { name: "Views", exact: true }).first().click();
    await title(other).filter({ hasText: "Work board" }).waitFor();

    // the menu: the kit's, Rename… and Delete
    await actions(page, "Work board").click();
    const menu = page.getByRole("menu", { name: "View actions" });
    assert.deepEqual(
      (await menu.locator('[role^="menuitem"]').allInnerTexts()).map((t) => t.split("\n")[0].trim()),
      ["Rename…", "Delete"],
    );
    await shoot(page, "menu");
    await menu.getByRole("menuitem", { name: "Rename…" }).click();
    const dlg = page.getByRole("dialog", { name: "Rename view" });
    await dlg.getByRole("textbox").fill("Ideas"); // another view's name, any case
    await dlg.getByRole("textbox").fill("ideas");
    await dlg.getByText("Another view is called ideas").waitFor();
    await dlg.getByRole("button", { name: "Rename", exact: true }).click();
    await page.locator(".toast").filter({ hasText: "A view is called ideas already" }).waitFor();
    assert.ok(exists(hub, ".paperboat/views/work.toml"), "a taken name changes nothing");
    assert.equal((await title(page).innerText()).trim(), "Work board");
    await page.locator(".toast").getByRole("button", { name: "Dismiss" }).first().click(); // the taken name's, for the picture
    await page.locator(".toast").waitFor({ state: "detached" });

    // a name of its own: the view and its file take it, the address follows, so does the other window
    await actions(page, "Work board").click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByRole("dialog", { name: "Rename view" }).getByRole("textbox").fill("Harbour sprint");
    await shoot(page, "rename");
    await page
      .getByRole("dialog", { name: "Rename view" })
      .getByRole("button", { name: "Rename", exact: true })
      .click();
    await waitFor(() => exists(hub, ".paperboat/views/harbour-sprint.toml"), "the renamed file");
    assert.ok(!exists(hub, ".paperboat/views/work.toml"));
    assert.match(
      fs.readFileSync(path.join(hub, ".paperboat/views/harbour-sprint.toml"), "utf8"),
      /name = "Harbour sprint"/,
    );
    assert.equal(
      fs.readFileSync(path.join(hub, "views/work.toml"), "utf8"),
      view("Work, the old one", 'kind = "task"'),
      "the other file of that name is left",
    );
    await title(page).filter({ hasText: "Harbour sprint" }).waitFor();
    await title(other).filter({ hasText: "Harbour sprint" }).waitFor();
    await waitFor(() => address(page).includes("view=.paperboat/views/harbour-sprint.toml"), "the address");
    await waitFor(
      () => address(other).includes("view=.paperboat/views/harbour-sprint.toml"),
      "the other window's address",
    );
    assert.equal(await page.locator(".toast").filter({ hasText: "isn't there" }).count(), 0, "no view is lost");
    // the Graph follows the view: its name is in its head
    await page.getByRole("button", { name: "Graph", exact: true }).first().click();
    await page.locator(".gname", { hasText: "Harbour sprint" }).waitFor();
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    // a change made to the view after the rename (its grouping, then a filter)...
    await page.getByRole("button", { name: /^group by status/ }).click();
    await page
      .getByRole("menu", { name: "Group by" })
      .locator('[role^="menuitem"]', { hasText: /^kind$/ })
      .click();
    await waitFor(
      () => /group = "kind"/.test(fs.readFileSync(path.join(hub, ".paperboat/views/harbour-sprint.toml"), "utf8")),
      "the grouping, written",
    );
    // Undo, from the toast: the old name and file are back, and the change after the rename is kept
    await page
      .getByRole("status")
      .filter({ hasText: "Renamed the view Work board to Harbour sprint" })
      .getByRole("button", { name: "Undo" })
      .click();
    await waitFor(
      () => exists(hub, ".paperboat/views/work.toml") && !exists(hub, ".paperboat/views/harbour-sprint.toml"),
      "the undo",
    );
    await title(page).filter({ hasText: "Work board" }).waitFor();
    await title(other).filter({ hasText: "Work board" }).waitFor();
    const undone = fs.readFileSync(path.join(hub, ".paperboat/views/work.toml"), "utf8");
    assert.match(undone, /name = "Work board"/);
    assert.match(undone, /group = "kind"/, "the grouping set after the rename is still there after its undo");
    assert.match(undone, /kind = "task"/, "and the filter");

    // Delete: no question; it goes to the hub's trash, and another view is shown (here and in the other window)
    await actions(page, "Work board").click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Delete" }).click();
    await waitFor(() => !exists(hub, ".paperboat/views/work.toml"), "the deleted file");
    const trashed = (await (await fetch(`${url}api/trash`)).json()) as { id: string; path: string }[];
    assert.deepEqual(
      trashed.map((t) => t.path),
      [".paperboat/views/work.toml"],
      "in the hub's trash, from where it was",
    );
    await title(page).filter({ hasText: "Work, the old one" }).waitFor(); // the one after it in the list
    await title(other).filter({ hasText: "Work, the old one" }).waitFor();
    assert.equal(await page.locator(".toast").filter({ hasText: "isn't there" }).count(), 0, "not a lost view");
    assert.deepEqual(await names(page), ["Ideas", "Later", "Work, the old one", "All notes", "New view…"]);
    // Undo puts it back, shown
    await page
      .getByRole("status")
      .filter({ hasText: "Deleted the view Work board" })
      .getByRole("button", { name: "Undo" })
      .click();
    await waitFor(() => exists(hub, ".paperboat/views/work.toml"), "the restored file");
    await title(page).filter({ hasText: "Work board" }).waitFor();
    assert.equal(((await (await fetch(`${url}api/trash`)).json()) as unknown[]).length, 0);

    // deleted again, and restored from the trash (what Trash's Restore calls): the view is listed again
    await actions(page, "Work board").click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Delete" }).click();
    await waitFor(() => !exists(hub, ".paperboat/views/work.toml"), "deleted again");
    const [t] = (await (await fetch(`${url}api/trash`)).json()) as { id: string }[];
    assert.equal((await post("trash/restore", { id: t.id })).status, 200);
    await waitFor(async () => (await names(page)).includes("Work board"), "listed after Restore");

    // a view still in views/: renamed, it goes to .paperboat/views under its new name (its file is not the other's)
    await page.goto(`${url}?view=views/work.toml`);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await title(page).filter({ hasText: "Work, the old one" }).waitFor();
    await actions(page, "Work, the old one").click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByRole("dialog", { name: "Rename view" }).getByRole("textbox").fill("Work, before");
    await page
      .getByRole("dialog", { name: "Rename view" })
      .getByRole("button", { name: "Rename", exact: true })
      .click();
    await waitFor(
      () => exists(hub, ".paperboat/views/work-before.toml") && !exists(hub, "views/work.toml"),
      "moved by the rename",
    );
    await title(page).filter({ hasText: "Work, before" }).waitFor();
    // and one deleted from views/ goes back there (one that stays: another view of its name is in .paperboat/views)
    fs.writeFileSync(path.join(hub, ".paperboat/views/stay.toml"), view("Stays, the new one", 'kind = "idea"'));
    fs.mkdirSync(path.join(hub, "views"), { recursive: true });
    fs.writeFileSync(path.join(hub, "views/stay.toml"), view("Stays in views", 'kind = "idea"'));
    await waitFor(async () => (await names(page)).includes("Stays in views"), "a view written in views/");
    await viewsMenu(page).click();
    await page
      .getByRole("menu", { name: "Views" })
      .locator('[role^="menuitem"]', { hasText: "Stays in views" })
      .click();
    await actions(page, "Stays in views").click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Delete" }).click();
    await waitFor(() => !exists(hub, "views/stay.toml"), "deleted from views/");
    const bin = (await (await fetch(`${url}api/trash`)).json()) as { id: string; path: string }[];
    assert.equal(bin[0].path, "views/stay.toml");
    assert.equal((await post("trash/restore", { id: bin[0].id })).status, 200);
    assert.ok(exists(hub, "views/stay.toml"), "back in views/");

    // the other files stay out of reach: Files' own trash and move still refuse the views
    assert.equal((await post("trash", { path: ".paperboat/views/ideas.toml" })).status, 403);
    assert.equal((await post("move", { from: ".paperboat/views/ideas.toml", to: "ideas.toml" })).status, 403);
    assert.ok(exists(hub, ".paperboat/views/ideas.toml"));
    // and the views' own routes take views only
    assert.equal((await post("view/trash", { path: ".paperboat/hub.toml" })).status, 400);
    assert.equal(
      (await post("view/rename", { from: ".paperboat/views/ideas.toml", to: ".paperboat/hub.toml", name: "x" })).status,
      400,
    );
    assert.match(fs.readFileSync(path.join(hub, ".paperboat/hub.toml"), "utf8"), /h_viewsmenu/);
  } finally {
    await close();
  }
});

test("an example (read-only) offers neither Rename nor Delete", { skip, timeout: 120_000 }, async () => {
  const tmp = tempDir("mlc-viewsmenuex-");
  const ex = path.join(tmp, "examples", "malachite", "lab");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n',
    ".paperboat/hub.toml": 'id = "h_viewsmenuex"\nname = "lab"\nschema = 3\n',
    "a.md": note("A", "task"),
    "views/board.toml": view("Tank board", 'kind = "task"'),
  });
  const bin = standInCli(tmp, [
    { app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") },
  ]);
  const { browser, url, close } = await startApp(ex, { tmp, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page.getByRole("note", { name: "Lab: an example" }).waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await title(page).filter({ hasText: "Tank board" }).waitFor();
    assert.equal(await actions(page, "Tank board").count(), 0, "no menu to rename or delete in an example");
    // and the server refuses them anyway
    for (const [route, body] of [
      ["view/trash", { path: "views/board.toml" }],
      ["view/rename", { from: "views/board.toml", to: ".paperboat/views/x.toml", name: "x" }],
    ] as const) {
      const r = await fetch(`${url}api/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: url.slice(0, -1) },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 403, route);
    }
    assert.ok(fs.existsSync(path.join(ex, "views/board.toml")));
  } finally {
    await close();
  }
});

test("Edit › Undo and Ctrl Z reach a view's rename and delete on the Views page; a 300-character name is a short file", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-viewsundo-");
  const hub = path.join(tmp, "hub");
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_viewsundo"\nname = "Harbour lab"\nschema = 3\n',
    "tide.md": note("Tide tables", "task"),
    ".paperboat/views/work.toml": view("Work board", 'kind = "task"'),
    ".paperboat/views/later.toml": view("Later", 'kind = "task"'),
  });
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(`${url}?view=.paperboat/views/work.toml`);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await title(page).filter({ hasText: "Work board" }).waitFor();
    const rename = async (to: string) => {
      await actions(page, (await title(page).innerText()).trim()).click();
      await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Rename…" }).click();
      await page.getByRole("dialog", { name: "Rename view" }).getByRole("textbox").fill(to);
      await page
        .getByRole("dialog", { name: "Rename view" })
        .getByRole("button", { name: "Rename", exact: true })
        .click();
    };
    const editItem = async (label: RegExp) => {
      await page.getByRole("menuitem", { name: "Edit" }).click();
      await page.getByRole("menuitem", { name: label }).waitFor({ timeout: 4000 });
    };

    await rename("Sprint");
    await waitFor(() => exists(hub, ".paperboat/views/sprint.toml"), "the renamed file");
    await page.locator(".toast").getByRole("button", { name: "Dismiss" }).first().click();
    // focus is on the page, not the Files tree: Edit says what it would undo
    await editItem(/Undo rename of view/);
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+z");
    await waitFor(
      () => exists(hub, ".paperboat/views/work.toml") && !exists(hub, ".paperboat/views/sprint.toml"),
      "Ctrl Z",
    );
    await title(page).filter({ hasText: "Work board" }).waitFor();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await waitFor(
      () => exists(hub, ".paperboat/views/sprint.toml") && !exists(hub, ".paperboat/views/work.toml"),
      "Ctrl Shift Z",
    );
    await title(page).filter({ hasText: "Sprint" }).waitFor();

    // a delete too
    await actions(page, "Sprint").click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Delete" }).click();
    await waitFor(() => !exists(hub, ".paperboat/views/sprint.toml"), "the deleted file");
    await editItem(/Undo delete of view/);
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+z");
    await waitFor(() => exists(hub, ".paperboat/views/sprint.toml"), "Ctrl Z after a delete");
    await title(page).filter({ hasText: "Sprint" }).waitFor();

    // a 300-character name: the view keeps it, the file's name is short, no raw error
    const long = "Q".repeat(300);
    await rename(long);
    await waitFor(
      () => fs.readdirSync(path.join(hub, ".paperboat/views")).some((f) => f.startsWith("q") && f.length < 120),
      "the long name's file",
    );
    const files = fs.readdirSync(path.join(hub, ".paperboat/views"));
    assert.ok(
      files.every((f) => Buffer.byteLength(f) < 255),
      files.join(),
    );
    const mine = files.find((f) => f.startsWith("q"));
    assert.ok(mine);
    assert.match(fs.readFileSync(path.join(hub, ".paperboat/views", mine), "utf8"), new RegExp(`name = "${long}"`));
    assert.equal(
      await page
        .locator(".toast")
        .filter({ hasText: /ENAMETOOLONG|File name too long/ })
        .count(),
      0,
    );
  } finally {
    await close();
  }
});
