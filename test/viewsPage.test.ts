// The Views page with views in `.malachite/views/` (malachite#477), in a browser: the views of an older hub move when it
// opens and the page lists them (a bookmark's ?view=views/… still finds its view), a view file written outside
// Malachite shows at once, a view saved lands in `.malachite/views/`, the general write refuses it, and an example (read-only)
// shows its views from `views/`. Needs the built page and a Chrome (set CHROME).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { skip, startApp, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const note = (title: string, kind: string) => `---\nkind: ${kind}\nstatus: open\n---\n# ${title}\n`;
const view = (name: string, filter: string) => `name = "${name}"\nshow = "board"\n\n[filter]\n${filter}\n`;
const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
const viewsMenu = (page: Page) => page.locator("button.chip", { hasText: /^Views$/ });
const names = async (page: Page) => {
  await viewsMenu(page).click();
  const got = await page.getByRole("menu", { name: "Views" }).locator('[role^="menuitem"]').allInnerTexts();
  await page.keyboard.press("Escape");
  return got.map((t) => t.split("\n")[0].trim());
};
const waitFor = async (ok: () => boolean | Promise<boolean>, ms = 8000) => {
  for (const end = Date.now() + ms; !(await ok()); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};

test("the views of an older hub move to .malachite/views; the page lists them, follows a file written outside, and saves there", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-viewspage-");
  const hub = path.join(tmp, "hub");
  write(hub, {
    ".malachite/hub.toml": 'id = "h_viewspage"\nname = "lab"\nschema = 3\n',
    "a.md": note("A", "task"),
    "b.md": note("B", "idea"),
    "views/work.toml": view("Work board", 'kind = "task"'),
    "views/notes.txt": "not a view\n",
  });
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    // opened for writing: moved, and what isn't a view stays
    assert.equal(
      fs.readFileSync(path.join(hub, ".malachite/views/work.toml"), "utf8"),
      view("Work board", 'kind = "task"'),
    );
    assert.ok(!fs.existsSync(path.join(hub, "views/work.toml")));
    assert.equal(fs.readFileSync(path.join(hub, "views/notes.txt"), "utf8"), "not a view\n");

    // a bookmark of before (?view=views/work.toml) finds the view where it is now
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(`${url}?view=views/work.toml`);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head > b", { hasText: "Work board" }).waitFor();
    await page.waitForFunction(() => decodeURIComponent(location.search).includes("view=.malachite/views/work.toml"));
    assert.equal(await page.getByRole("status").filter({ hasText: "isn't there" }).count(), 0);
    assert.deepEqual(await names(page), ["Work board", "All notes", "New view…"]);

    // a view file written outside Malachite shows at once, a changed one too
    fs.writeFileSync(path.join(hub, ".malachite/views/ideas.toml"), view("Ideas", 'kind = "idea"'));
    await waitFor(async () => (await names(page)).includes("Ideas"));
    fs.writeFileSync(path.join(hub, ".malachite/views/work.toml"), view("Work, renamed", 'kind = "task"'));
    await page.locator(".views .panel-head > b", { hasText: "Work, renamed" }).waitFor();

    // a view saved is written in .malachite/views, never in views/
    await viewsMenu(page).click();
    await page.getByRole("menuitem", { name: "New view…" }).click();
    await page.getByRole("textbox").fill("Mine");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Save view" }).click();
    await page.getByRole("textbox").fill("Mine");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await waitFor(() => fs.existsSync(path.join(hub, ".malachite/views/mine.toml")));
    assert.match(fs.readFileSync(path.join(hub, ".malachite/views/mine.toml"), "utf8"), /name = "Mine"/);
    assert.ok(!fs.existsSync(path.join(hub, "views/mine.toml")));

    // Files writes nothing there: the general write is refused, the file as it was
    const r = await fetch(`${url}api/note?path=.malachite/views/ideas.toml`, {
      method: "PUT",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ text: 'name = "Changed"\n' }),
    });
    assert.equal(r.status, 403);
    assert.equal(
      fs.readFileSync(path.join(hub, ".malachite/views/ideas.toml"), "utf8"),
      view("Ideas", 'kind = "idea"'),
    );
    // and the views' own write takes view files only
    const put = (p: string) =>
      fetch(`${url}api/view?path=${encodeURIComponent(p)}`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: url.slice(0, -1) },
        body: JSON.stringify({ text: 'id = "h_x"\n' }),
      });
    assert.equal((await put(".malachite/hub.toml")).status, 400);
    assert.match(fs.readFileSync(path.join(hub, ".malachite/hub.toml"), "utf8"), /id = "h_viewspage"/);
  } finally {
    await close();
  }
});

test("an example (read-only) shows its views from views/ and moves and writes nothing", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-viewsex-");
  const ex = path.join(tmp, "examples", "malachite", "lab");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n',
    ".malachite/hub.toml": 'id = "h_viewsex"\nname = "lab"\nschema = 3\n',
    "a.md": note("A", "task"),
    "views/board.toml": view("Tank board", 'kind = "task"'),
  });
  const bin = standInCli(tmp, [
    { app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") },
  ]);
  const before = fs.readFileSync(path.join(ex, "views/board.toml"), "utf8");
  const { browser, url, close } = await startApp(ex, { tmp, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page.getByRole("note", { name: "Lab: an example" }).waitFor({ timeout: 8000 });
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head > b", { hasText: "Tank board" }).waitFor();
    assert.deepEqual((await names(page)).slice(0, 2), ["Tank board", "All notes"]);
    assert.equal(fs.readFileSync(path.join(ex, "views/board.toml"), "utf8"), before, "the example's view is as it was");
    assert.ok(!fs.existsSync(path.join(ex, ".malachite/views")), "no .malachite/views made in it");
    // a view can't be written in an example
    const r = await fetch(`${url}api/view?path=${encodeURIComponent("views/board.toml")}`, {
      method: "PUT",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ text: 'name = "x"\n' }),
    });
    assert.equal(r.status, 403);
    assert.equal(fs.readFileSync(path.join(ex, "views/board.toml"), "utf8"), before);
  } finally {
    await close();
  }
});

// malachite#484: a hub in the user's Git repository, its own .gitignore hiding .malachite
function inGit(root: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  const git = (...a: string[]) =>
    execFileSync("git", ["-c", "user.name=u", "-c", "user.email=u@example.com", ...a], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "the hub");
  return git;
}

test("a line added to the hub's .gitignore is said once, on a toast; where none can help, a new view is saved in views/", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-viewsgit-");
  const hub = path.join(tmp, "hub");
  const EXAMPLES = "**/.malachite/*\n!**/.malachite/hub.toml\n";
  write(hub, {
    ".gitignore": EXAMPLES,
    ".malachite/hub.toml": 'id = "h_viewsgit"\nname = "lab"\nschema = 3\n',
    "a.md": note("A", "task"),
    "views/work.toml": view("Work board", 'kind = "task"'),
  });
  const git = inGit(hub);
  const head = git("rev-parse", "HEAD");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    assert.equal(fs.readFileSync(path.join(hub, ".gitignore"), "utf8"), `${EXAMPLES}!**/.malachite/views/\n`);
    assert.ok(fs.existsSync(path.join(hub, ".malachite/views/work.toml")));
    assert.equal(git("rev-parse", "HEAD"), head, "nothing committed");
    assert.equal(git("diff", "--cached", "--name-only"), "", "nothing staged");
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page.locator(".toast", { hasText: "so Git keeps your views" }).waitFor();
    assert.match(
      await page.locator(".toast").first().innerText(),
      /!\*\*\/\.malachite\/views\/.*\.gitignore|\.gitignore.*views/s,
    );
    // said once: a window opened later has no such toast
    const later = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await later.goto(url);
    await later.getByRole("button", { name: "Views", exact: true }).first().click();
    await later.locator(".views .panel-head > b", { hasText: "Work board" }).waitFor();
    assert.equal(await later.locator(".toast", { hasText: "so Git keeps your views" }).count(), 0);
  } finally {
    await close();
  }

  // the whole .malachite/ ignored: the views stay, and a view saved goes to views/
  const tmp2 = tempDir("mlc-viewsgit2-");
  const hub2 = path.join(tmp2, "hub");
  write(hub2, {
    ".gitignore": ".malachite/\n",
    ".malachite/hub.toml": 'id = "h_viewsgit2"\nname = "lab"\nschema = 3\n',
    "a.md": note("A", "task"),
    "views/work.toml": view("Work board", 'kind = "task"'),
  });
  inGit(hub2);
  const two = await startApp(hub2, { tmp: tmp2 });
  try {
    assert.ok(fs.existsSync(path.join(hub2, "views/work.toml")), "stayed");
    const page = await (await two.browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(two.url);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head > b", { hasText: "Work board" }).waitFor();
    assert.equal(await page.locator(".toast", { hasText: "so Git keeps your views" }).count(), 0, "nothing was added");
    await viewsMenu(page).click();
    await page.getByRole("menuitem", { name: "New view…" }).click();
    await page.getByRole("textbox").fill("Mine");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Save view" }).click();
    await page.getByRole("textbox").fill("Mine");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await waitFor(() => fs.existsSync(path.join(hub2, "views/mine.toml")));
    assert.ok(!fs.existsSync(path.join(hub2, ".malachite/views")), "never in the place Git ignores");
    // and renamed, it stays in views/
    await page.getByRole("button", { name: "Mine actions" }).click();
    await page.getByRole("menu", { name: "View actions" }).getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByRole("dialog", { name: "Rename view" }).getByRole("textbox").fill("Mine, again");
    await page
      .getByRole("dialog", { name: "Rename view" })
      .getByRole("button", { name: "Rename", exact: true })
      .click();
    await waitFor(
      () =>
        fs.existsSync(path.join(hub2, "views/mine-again.toml")) && !fs.existsSync(path.join(hub2, "views/mine.toml")),
    );
    assert.ok(!fs.existsSync(path.join(hub2, ".malachite/views")));
  } finally {
    await two.close();
  }
});

test("a views/ folder that comes back while the hub is open (synced from an older computer) moves too, and the views are listed once", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-viewsback-");
  const hub = path.join(tmp, "hub");
  write(hub, {
    ".malachite/hub.toml": 'id = "h_viewsback"\nname = "lab"\nschema = 3\n',
    "a.md": note("A", "task"),
    ".malachite/views/work.toml": view("Work board", 'kind = "task"'),
  });
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head > b", { hasText: "Work board" }).waitFor();
    // a sync brings views/ back
    fs.mkdirSync(path.join(hub, "views"));
    fs.writeFileSync(path.join(hub, "views/old.toml"), view("From the other computer", 'kind = "idea"'));
    await waitFor(
      () => fs.existsSync(path.join(hub, ".malachite/views/old.toml")) && !fs.existsSync(path.join(hub, "views")),
      15_000,
    );
    await waitFor(async () => (await names(page)).includes("From the other computer"), 15_000);
    assert.deepEqual(await names(page), ["From the other computer", "Work board", "All notes", "New view…"]);
  } finally {
    await close();
  }
});
