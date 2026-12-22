// A linked file that isn't written yet, created from its link: the starters, where a link puts its
// file, a note's links that could be created, and the hub's createFile. Then in a browser: a missing link and a
// missing embed create in one click (a .jl embed then a run card, a diagram drawn), Undo puts them in the trash,
// Note › Create all missing, and an example that never offers it. The browser part needs the built page and a
// Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { createPath, createIn, decoded, missingIn, newFilePath, newFileTypes } from "../client/create.ts";
import { fromSvg, toSvg } from "../shared/diagram.ts";
import { Hub } from "../server/hub.ts";
import { split } from "../server/note.ts";
import { starter } from "../shared/starters.ts";
import { CTRL, skip, startApp, tempDir } from "./browser.ts";

const tmp = () => tempDir("mlc-create-");
const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};

test("createIn: a name from an embed picker is created where its link finds it, never outside the hub", () => {
  assert.equal(createIn("Valve log", "notes/test.md"), "notes/Valve log.md", "a name: a note beside this one");
  assert.equal(
    createIn("logs/valve", "notes/test.md"),
    "logs/valve.md",
    "a path: from the hub's root, as a wikilink resolves it",
  );
  assert.equal(createIn("logs/../valve", "notes/test.md"), "valve.md", "normalised");
  assert.equal(createIn("../outside", "notes/test.md"), null, "above the hub's root: refused");
  assert.equal(createIn("../../../outside", "notes/test.md"), null);
  assert.equal(createIn("a/../../outside", "notes/test.md"), null);
  assert.equal(createIn("  ", "notes/test.md"), null, "no name");
  assert.equal(createIn("photo.xlsx", "notes/test.md"), null, "a file Malachite doesn't start");
  for (const n of ["a#b", "a|b", "a[b", "a]b", "a]]b", "a^b"])
    assert.equal(createIn(n, "notes/test.md"), null, `${n}: a wikilink would read it otherwise`);
});

test("a starter per kind of our apps' files, and none for any other", () => {
  assert.equal(starter("notes/pump-check.md"), "\n# pump check\n\n");
  assert.equal(starter("models/tank_plant.jl"), "# tank_plant.jl\n\nmodule TankPlant\n\nend\n");
  assert.equal(starter("fit.py"), '"""fit."""\n');
  assert.equal(starter("Plant.mo"), "model Plant\nend Plant;\n");
  assert.equal(starter("data/run.csv"), "time,value\n");
  assert.deepEqual(JSON.parse(starter("flows/step.psf")!), {
    paperboat: 1,
    station: { name: "" },
    flow: { nodes: [], edges: [] },
  });
  assert.equal(
    starter("diagrams/loop.diagram.svg"),
    toSvg({ shapes: [], arrows: [] }),
    "byte for byte what the diagram editor writes",
  );
  assert.deepEqual(
    fromSvg(starter("diagrams/loop.diagram.svg")!),
    { shapes: [], arrows: [] },
    "and it opens as an empty diagram",
  );
  for (const p of ["a.svg", "a.png", "a.toml", "a.xlsx", "a", ".md"]) assert.equal(starter(p), undefined, p);
});

test("where a link makes its file; a note's links that could be created", () => {
  assert.equal(createPath("pump check", true, "notes/a.md"), "notes/pump check.md", "a name: a note beside it");
  assert.equal(createPath("models/plant.jl", true, "notes/a.md"), "models/plant.jl", "a path: from the hub's root");
  assert.equal(
    createPath("runs.v2/summary", true, "notes/a.md"),
    "runs.v2/summary.md",
    "a dot in a folder is no type: a note",
  );
  assert.equal(
    createPath("runs.v2\\fit.jl", true, "notes/a.md"),
    "runs.v2/fit.jl",
    "a type on the last name, behind a \\",
  );
  assert.equal(
    createPath("../models/plant%20b.jl", false, "notes/a.md"),
    "models/plant b.jl",
    "a Markdown path: from the note's folder",
  );
  const body =
    "[[here]] [[gone]] ![[models/plant.jl]] [[data.xlsx]] [t](sub/x.csv) ![d](d/loop.diagram.svg) [w](https://x.org/a.md)\n`[[code]]`\n```\n[[fenced]]\n```\n[[gone]]\n";
  const resolve = (l: string) => (l === "here" ? "notes/here.md" : null);
  assert.deepEqual(missingIn(body, "notes/a.md", resolve), [
    "notes/gone.md",
    "models/plant.jl",
    "notes/sub/x.csv",
    "notes/d/loop.diagram.svg",
  ]);
  assert.deepEqual(
    missingIn("[[.paperboat/x.py]] [[~/x.md]] [o](../.paperboat/y.csv)", "notes/a.md", resolve),
    [],
    "the hub's own and a home path are never offered",
  );
});

test("a link's % that isn't an escape stays as written: never an error (it blanked the page)", () => {
  assert.equal(decoded("results-50%.csv"), "results-50%.csv");
  assert.equal(decoded("a%20b.csv"), "a b.csv");
  assert.equal(createPath("results-50%.csv", false, "notes/a.md"), "notes/results-50%.csv");
  assert.deepEqual(
    missingIn("The [results](results-50%.csv) and ![p](50%25.diagram.svg).", "notes/a.md", () => null),
    ["notes/results-50%.csv", "notes/50%.diagram.svg"],
  );
});

test("the hub creates a linked file at its path, folders and all; refuses one that exists or isn't ours", () => {
  const dir = tmp();
  process.env.PAPERBOAT_HOME = path.join(dir, "home");
  fs.mkdirSync(path.join(dir, "hub"));
  const hub = new Hub(path.join(dir, "hub"));
  assert.deepEqual(
    hub.createFile("models/deep/plant.jl"),
    { path: "models/deep/plant.jl", dirs: ["models/deep", "models"] },
    "the folders it made, deepest first",
  );
  assert.equal(hub.read("models/deep/plant.jl"), starter("models/deep/plant.jl"));
  const note = split(hub.read(hub.createFile("notes/pump-check.md").path));
  assert.match(String(note.props.id), /^n_/);
  assert.equal(note.body, "\n# pump check\n\n");
  assert.throws(() => hub.createFile("models/deep/plant.jl"), /exists/);
  assert.throws(() => hub.createFile("a.xlsx"), /isn't a file Malachite starts/);
  assert.throws(() => hub.createFile(".paperboat/x.md"), /the hub's own/);
  assert.deepEqual(
    hub.events(3).map((e) => (e as { action?: string }).action),
    ["note.created", "file.created", "hub.created"],
  );
  // the path as the hub writes paths, whatever the link wrote
  assert.deepEqual(hub.createFile("a/../b.md"), { path: "b.md", dirs: [] });
  assert.equal(hub.createFile("./c.csv").path, "c.csv");
  assert.equal(hub.createFile("d//e.jl").path, "d/e.jl");
  assert.equal((hub.events(1)[0] as { target?: string }).target, "d/e.jl");
  // made by something else between the check and the write: a 409 that says so, and its text kept
  fs.writeFileSync(path.join(hub.root, "race.py"), "theirs\n");
  const exists = fs.existsSync;
  fs.existsSync = ((p: fs.PathLike) => (String(p).endsWith("race.py") ? false : exists(p))) as typeof fs.existsSync;
  try {
    assert.throws(
      () => hub.createFile("race.py"),
      (e: any) => e.status === 409 && /race\.py exists: something else made it just now/.test(e.message),
    );
  } finally {
    fs.existsSync = exists;
  }
  assert.equal(hub.read("race.py"), "theirs\n");
  // Undo: the files to the trash, the folders made for them gone while empty
  const made = hub.createFile("x/y/z.py");
  fs.mkdirSync(path.join(hub.root, "x", "keep"));
  hub.uncreate([made.path], made.dirs);
  assert.ok(!fs.existsSync(path.join(hub.root, "x/y")), "an empty folder it made goes");
  assert.ok(fs.existsSync(path.join(hub.root, "x/keep")), "one that holds something stays");
  hub.uncreate(["models/deep/plant.jl"], ["models/deep", "models"]);
  assert.ok(!fs.existsSync(path.join(hub.root, "models")));
});

const NOTE =
  "# Draft\n\nThe plan: [[pump check]], the model below, [the data](data/run.csv), [the 50 % run](results-50%.csv) and the loop:\n\n![[models/plant.jl]]\n\n![loop](diagrams/loop.diagram.svg)\n\n[[sheet.xlsx]]\n";

test("in the page: a missing link or embed creates in one click, Undo trashes it, Create all missing; an example never offers it", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tmp(),
    hub = path.join(dir, "hub"),
    shots = process.env.PB_SHOTS;
  write(hub, { ".paperboat/hub.toml": 'id = "h_createtest"\nname = "create"\nschema = 3\n', "a.md": NOTE });
  const ex = path.join(dir, "examples", "malachite", "lab"),
    bin = path.join(dir, "paperboat");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n',
    ".paperboat/hub.toml": 'id = "h_createexample"\nname = "lab"\nschema = 3\n',
    "a.md": NOTE,
  });
  fs.writeFileSync(
    bin,
    `#!/bin/sh\necho '${JSON.stringify([{ app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(dir, "examples") }])}'\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp: dir, bin });
  const has = (p: string) => fs.existsSync(path.join(hub, p));
  try {
    const open = async (): Promise<Page> => {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a\.md/ }).click();
      await page.locator(".pm-doc h1").waitFor();
      return page;
    };
    const doc = (page: Page) => page.locator(".pm-doc");
    const noteMenu = async (page: Page) => {
      await page.getByRole("menubar").getByRole("menuitem", { name: "Note", exact: true }).click();
    };

    const one = await open();
    const errors: string[] = [];
    one.on("pageerror", (e) => errors.push(e.message));
    // a % that isn't an escape ([the 50 % run](results-50%.csv)) is a link like any other: the page stays up (it blanked)
    assert.equal(
      await doc(one).getByText("the 50 % run").getAttribute("title"),
      "Not written yet: click to create results-50%.csv",
    );
    // to its source and back (Ctrl K › Edit source, Back to the note): the page stays up
    for (const cmd of ["Edit source", "Back to the note"]) {
      await one.keyboard.press("ControlOrMeta+k");
      await one.keyboard.type(cmd);
      await one.keyboard.press("Enter");
      await one.locator(".crumb").getByText("a.md").waitFor();
    }
    await doc(one).locator("h1").waitFor();
    // what isn't ours to start says so, and offers nothing
    assert.equal(await doc(one).getByText("sheet.xlsx").getAttribute("title"), "Not written yet");
    if (shots) await doc(one).screenshot({ path: path.join(shots, "create-missing.png") });

    // the embed: Create in one click; it is a run card at once
    await doc(one).getByTitle("Create models/plant.jl").click();
    await one.getByRole("group", { name: "Run card models/plant.jl" }).waitFor();
    assert.equal(fs.readFileSync(path.join(hub, "models/plant.jl"), "utf8"), starter("models/plant.jl"));
    // Undo: in the trash, the card a missing embed again
    await one.getByRole("button", { name: "Undo" }).click();
    await doc(one).getByTitle("Create models/plant.jl").waitFor();
    await waitFor(() => !has("models")); // the file in the trash, the folder made for it gone

    // the Links panel's "not yet": the same note beside this one (it was handed the bare name and refused it)
    await one.locator("button.miss", { hasText: "pump check" }).click();
    await waitFor(() => has("pump check.md"));
    // its own toast's Undo (the one before may still be leaving, its keys with it)
    await one.locator(".toast", { hasText: "Created pump check.md" }).getByRole("button", { name: "Undo" }).click();
    await waitFor(() => !has("pump check.md"));
    await one.getByRole("treeitem", { name: /^a\.md/ }).click();
    await doc(one).locator("h1").waitFor();

    // a link: created beside the note, and opened
    await doc(one).getByText("pump check").click();
    await one.locator(".crumb").getByText("pump check.md").waitFor();
    assert.match(fs.readFileSync(path.join(hub, "pump check.md"), "utf8"), /^---\nid: n_[\s\S]*\n# pump check\n/);

    // Note › Create all missing: the rest, in one go (not the .xlsx)
    await one.getByRole("treeitem", { name: /^a\.md/ }).click();
    await doc(one).locator("h1").waitFor();
    await noteMenu(one);
    await one.getByRole("menuitem", { name: /^Create all missing/ }).click();
    await waitFor(
      () => has("models/plant.jl") && has("data/run.csv") && has("diagrams/loop.diagram.svg") && has("results-50%.csv"),
    );
    await one.getByRole("group", { name: "Run card models/plant.jl" }).waitFor();
    await doc(one).locator(".pm-embed .dg-fig img").waitFor();
    assert.ok(!has("sheet.xlsx"));
    if (shots) await doc(one).screenshot({ path: path.join(shots, "create-created.png") });
    await noteMenu(one);
    assert.equal(
      await one.getByRole("menuitem", { name: /^Create all missing/ }).getAttribute("aria-disabled"),
      "true",
      "nothing left to create",
    );
    await one.keyboard.press("Escape");
    // its Undo takes all four, and the folders made for them
    await one.locator(".toast", { hasText: "Created 4 files" }).getByRole("button", { name: "Undo" }).click();
    await waitFor(() => !has("models") && !has("data") && !has("diagrams") && !has("results-50%.csv"));
    assert.deepEqual(errors, [], "no error in the page");

    // an example: the links say "not written yet" and offer nothing, and the menu has no Create all missing
    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(r.status, 200, await r.text());
    const two = await open();
    await two.getByRole("note", { name: "Lab: an example" }).waitFor({ timeout: 5000 });
    assert.equal(
      await doc(two)
        .getByTitle(/^Create /)
        .count(),
      0,
    );
    assert.equal(await doc(two).getByText("pump check").getAttribute("title"), "Not written yet");
    await noteMenu(two);
    assert.equal(await two.getByRole("menuitem", { name: /^Create all missing/ }).count(), 0);
  } catch (e) {
    if (shots)
      for (const [i, c] of browser.contexts().entries())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, `create-failed-${i}.png`) }).catch(() => {});
    throw e;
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

test("New file offers Malachite's types and the installed apps', never Simplicial's .psf or .pst", () => {
  const values = (apps: { name: string }[]) => newFileTypes(apps).map((t) => t.value);
  assert.deepEqual(values([]), [".md", ".diagram.svg", ".csv", ".py"]);
  assert.deepEqual(values([{ name: "julix" }, { name: "articula" }, { name: "simplicial" }]), [
    ".md",
    ".diagram.svg",
    ".csv",
    ".py",
    ".jl",
    ".mo",
  ]);
  assert.equal(newFileTypes([{ name: "julix" }]).find((t) => t.value === ".jl")?.label, "Julia (.jl), Julix");
  // where it goes: the name as typed, the type's end added once
  assert.equal(newFilePath("models", "tank plant", ".jl"), "models/tank plant.jl");
  assert.equal(newFilePath("", "Data.CSV", ".csv"), "Data.CSV");
  assert.equal(newFilePath("a", "flow.diagram.svg", ".diagram.svg"), "a/flow.diagram.svg");
  assert.equal(newFilePath("", "x/y", ".py"), "x-y.py");
});

test("in the page: New file lets you pick a type, Malachite's or an installed app's; none of Simplicial's", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tmp(),
    hub = path.join(dir, "hub"),
    bin = path.join(dir, "paperboat");
  write(hub, { ".paperboat/hub.toml": 'id = "h_newfiletest"\nname = "new"\nschema = 3\n', "a.md": "# A\n" });
  // installed: Julix and Simplicial; Articula isn't
  const apps = [
    { name: "malachite", label: "Malachite", installed: {} },
    { name: "julix", label: "Julix", installed: {} },
    { name: "simplicial", label: "Simplicial", installed: {} },
    { name: "articula", label: "Articula", installed: null },
  ];
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncase "$1 $2" in\n  "app list") echo '${JSON.stringify(apps)}' ;;\n  *) echo '[]' ;;\nesac\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp: dir, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const apps = page.waitForResponse((r) => r.url().endsWith("/api/apps")); // New file offers what it says
    await page.goto(url);
    await apps;
    await page.getByRole("treeitem", { name: /^a\.md/ }).waitFor();
    const make = async (name: string, type: string) => {
      await page.getByRole("button", { name: `New note (${CTRL} N)` }).click();
      await page.getByRole("dialog", { name: "New file" }).waitFor();
      await page.getByRole("textbox", { name: "Name" }).fill(name);
      await page.locator('button.select[aria-label="Type"]').click();
      const offered = await page.locator(".select-menu .menu-item").allTextContents();
      if (process.env.PB_SHOTS)
        await page.screenshot({ path: path.join(process.env.PB_SHOTS, `new-file-${name}.png`) });
      await page.locator(".select-menu .menu-item", { hasText: type }).click();
      await page.getByRole("dialog", { name: "New file" }).getByRole("button", { name: "Create" }).click();
      await page.getByRole("dialog", { name: "New file" }).waitFor({ state: "detached" });
      return offered.map((s) => s.trim());
    };
    const offered = await make("tank", "Julia (.jl), Julix");
    assert.deepEqual(
      offered,
      ["Note", "Diagram", "Table (.csv)", "Python (.py)", "Julia (.jl), Julix"],
      "Malachite's and Julix's; no .psf or .pst, no Articula's",
    );
    await waitFor(() => fs.existsSync(path.join(hub, "tank.jl")));
    assert.match(fs.readFileSync(path.join(hub, "tank.jl"), "utf8"), /module Tank/);
    await make("runs", "Table (.csv)");
    await waitFor(() => fs.existsSync(path.join(hub, "runs.csv")));
    await make("Pump check", "Note"); // a note: its title, id and author, as New note made them
    await waitFor(() => fs.existsSync(path.join(hub, "pump-check.md")));
    assert.match(fs.readFileSync(path.join(hub, "pump-check.md"), "utf8"), /# Pump check/);
    // the new note has the focus, the caret at the end of its title: what the user types lands there (QA M-N1)
    await page.locator(".pm-doc.ProseMirror-focused").waitFor({ timeout: 5000 });
    await page.keyboard.type(" today");
    const pump = () => fs.readFileSync(path.join(hub, "pump-check.md"), "utf8");
    await waitFor(() => /^# Pump check today$/m.test(pump()), 10_000).catch(() =>
      assert.fail(`typed into the title: ${JSON.stringify(pump())}`),
    );
  } finally {
    await close();
  }
});

test("in the page: keys typed at once after New note's Enter go into the new note, never the one before (QA N1)", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tmp(),
    hub = path.join(dir, "hub");
  const bin = path.join(dir, "paperboat");
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_fasttest"\nname = "fast"\nschema = 3\n',
    "motor.md": "# Motor notes\n\nThe rack.\n",
  });
  fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
  const { browser, url, close } = await startApp(hub, { tmp: dir, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    // a busy machine: the new note comes a while after Enter (QA saw ~150 ms; here 600)
    await page.route("**/api/note", async (route) => {
      await new Promise((r) => setTimeout(r, 600));
      await route.continue();
    });
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^motor\.md/ }).click();
    await page.locator(".pm-doc p", { hasText: "The rack." }).click();
    await page.locator(".pm-doc.ProseMirror-focused").waitFor({ timeout: 5000 });
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("dialog", { name: "New file" }).waitFor();
    await page.keyboard.type("Fast");
    await page.keyboard.press("Enter");
    await page.keyboard.type(" typed-at-once"); // at once: the note isn't there yet
    const fast = path.join(hub, "fast.md");
    await waitFor(
      () => fs.existsSync(fast) && /^# Fast typed-at-once$/m.test(fs.readFileSync(fast, "utf8")),
      10_000,
    ).catch(() =>
      assert.fail(`the new note: ${fs.existsSync(fast) ? JSON.stringify(fs.readFileSync(fast, "utf8")) : "not made"}`),
    );
    await new Promise((r) => setTimeout(r, 1500)); // a save of the old note would be on its way by now
    assert.equal(
      fs.readFileSync(path.join(hub, "motor.md"), "utf8"),
      "# Motor notes\n\nThe rack.\n",
      "nothing went into the note before",
    );
  } finally {
    await close();
  }
});
