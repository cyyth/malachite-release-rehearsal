// A hub's views are in `.malachite/views/` (malachite#477). The move of the old `views/` is tried on copies of a hub:
// one view, a name in both places, a file that isn't a view, a hub that can't be written, a hub opened twice; and what
// the move touches: the history and a restore, detach (an example's copy), the views' own write (the only one that may
// write there) and the watch of the folder. No view is lost in any of them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { Hub, detach, isViewPath } from "../server/hub.ts";
import { History } from "../server/history.ts";
import { makeFiles } from "../server/make.ts";

/** Runs `f` as another machine: its own Paperboat home (its own Git folders) and name. */
function on<T>(home: string, name: string, f: () => T): T {
  const was = [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE];
  process.env.PAPERBOAT_HOME = home;
  process.env.MALACHITE_MACHINE = name;
  try {
    return f();
  } finally {
    [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] = was as [string, string];
  }
}

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-views-")));
// a Paperboat home of their own: a hub's history is kept there
process.env.PAPERBOAT_HOME = tmp();

const VIEW = (name: string) => `name = "${name}"\nshow = "board"\n`;
/** A hub folder with its settings and the files given (a path to its text). */
function hubWith(files: Record<string, string>): string {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".malachite", "hub.toml"), 'id = "h_views"\nname = "views"\nschema = 3\n');
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  return dir;
}
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), "utf8");
const has = (dir: string, f: string) => fs.existsSync(path.join(dir, f));
/** Every file of the hub but its settings and what Malachite keeps of itself, with its text: what must not be lost. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(path.join(dir, d), { withFileTypes: true })) {
      const rel = d ? `${d}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else if (e.isSymbolicLink()) continue;
      else if (!/^\.malachite\/(log|history|hub\.toml|serving)/.test(rel)) out[rel] = read(dir, rel);
    }
  };
  walk("");
  return out;
}

test("which paths are view files: a name .toml in views/ or .malachite/views/, nothing deeper", () => {
  for (const p of ["views/a.toml", ".malachite/views/a.toml", "views/a b.toml"]) assert.ok(isViewPath(p), p);
  for (const p of [
    "views/a.md",
    "views/x/a.toml",
    "notes/views/a.toml",
    ".malachite/a.toml",
    "views/.toml/x",
    "a.toml",
  ])
    assert.ok(!isViewPath(p), p);
});

test("a view moves to .malachite/views/ when the hub opens, and views/ goes with it", () => {
  const dir = hubWith({ "views/board.toml": VIEW("Board"), "a.md": "# A\n" });
  const hub = new Hub(dir);
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board"));
  assert.ok(!has(dir, "views"), "the folder goes when nothing is left in it");
  assert.equal(read(dir, "a.md"), "# A\n");
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/board.toml"],
  );
  assert.ok(
    hub.events().some((e) => "action" in e && e.action === "views.moved"),
    "the log says it",
  );
});

test("a name in both places: files that differ are both kept and both views are listed", () => {
  const dir = hubWith({
    "views/board.toml": VIEW("Old board"),
    "views/list.toml": VIEW("List"),
    ".malachite/views/board.toml": VIEW("New board"),
  });
  const hub = new Hub(dir);
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("New board"), "the new place's file is as it was");
  assert.equal(read(dir, "views/board.toml"), VIEW("Old board"), "the old one stays where it is");
  assert.equal(read(dir, ".malachite/views/list.toml"), VIEW("List"), "the others move");
  assert.ok(!has(dir, "views/list.toml"));
  assert.deepEqual(
    hub.views().map((v) => `${v.path}=${/name = "(.*)"/.exec(v.text)![1]}`),
    [".malachite/views/board.toml=New board", ".malachite/views/list.toml=List", "views/board.toml=Old board"],
  );
  // opened again: the same, still nothing lost
  new Hub(dir);
  assert.equal(read(dir, "views/board.toml"), VIEW("Old board"));
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("New board"));
});

test("a name in both places with the same bytes: the old file is removed, nothing is lost", () => {
  const dir = hubWith({
    "views/same.toml": VIEW("Same"),
    "views/board.toml": VIEW("Board old"),
    "views/notes.txt": "not a view\n",
    ".malachite/views/same.toml": VIEW("Same"),
    ".malachite/views/board.toml": VIEW("Board new"),
  });
  const hub = new Hub(dir);
  assert.ok(!has(dir, "views/same.toml"), "the same file in both places is one");
  assert.equal(read(dir, ".malachite/views/same.toml"), VIEW("Same"));
  assert.equal(read(dir, "views/board.toml"), VIEW("Board old"), "a file that differs stays");
  assert.ok(has(dir, "views/notes.txt"));
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/board.toml", ".malachite/views/same.toml", "views/board.toml"],
  );
  // the same file linked in an interrupted move (both names, one file): the old name goes, the file stays
  const two = hubWith({ "views/a.toml": VIEW("A") });
  fs.mkdirSync(path.join(two, ".malachite", "views"));
  fs.linkSync(path.join(two, "views", "a.toml"), path.join(two, ".malachite", "views", "a.toml"));
  new Hub(two);
  assert.ok(!has(two, "views"));
  assert.equal(read(two, ".malachite/views/a.toml"), VIEW("A"));
});

test("a disk that can't link (any error but a name taken or a file gone): copied, never over a file", () => {
  for (const code of ["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EACCES", "EIO"]) {
    const dir = hubWith({
      "views/a.toml": VIEW("A"),
      "views/b.toml": VIEW("B"),
      ".malachite/views/b.toml": VIEW("B kept"),
    });
    const link = mock.method(fs, "linkSync", () => {
      throw Object.assign(new Error(`${code}: link`), { code });
    });
    try {
      const hub = new Hub(dir);
      assert.ok(link.mock.callCount() >= 2, code);
      assert.equal(read(dir, ".malachite/views/a.toml"), VIEW("A"), `${code}: copied`);
      assert.ok(!has(dir, "views/a.toml"), `${code}: and the old taken away`);
      assert.equal(read(dir, ".malachite/views/b.toml"), VIEW("B kept"), `${code}: never over a file`);
      assert.equal(read(dir, "views/b.toml"), VIEW("B"), `${code}: both kept where they differ`);
      assert.deepEqual(
        hub.views().map((v) => v.path),
        [".malachite/views/a.toml", ".malachite/views/b.toml", "views/b.toml"],
      );
    } finally {
      link.mock.restore();
    }
  }
  // a file gone before the link is no view to move; nothing is made of it
  const dir = hubWith({ "views/a.toml": VIEW("A") });
  const link = mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("ENOENT: link"), { code: "ENOENT" });
  });
  try {
    new Hub(dir);
    assert.ok(!has(dir, ".malachite/views/a.toml"), "ENOENT is not copied");
    assert.equal(read(dir, "views/a.toml"), VIEW("A"));
  } finally {
    link.mock.restore();
  }
});

test("what is not a view stays: another file, a folder, a link; views/ stays while it holds any", () => {
  const dir = hubWith({
    "views/board.toml": VIEW("Board"),
    "views/notes.txt": "mine\n",
    "views/readme.md": "# Views\n",
    "views/old/x.toml": VIEW("In a folder"),
  });
  fs.symlinkSync("board.toml", path.join(dir, "views", "link.toml")); // a link is not a file of ours to move
  const before = snapshot(dir);
  new Hub(dir);
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board"));
  for (const f of ["views/notes.txt", "views/readme.md", "views/old/x.toml"])
    assert.equal(read(dir, f), before[f], `${f} stays`);
  assert.ok(fs.lstatSync(path.join(dir, "views", "link.toml")).isSymbolicLink());
  assert.ok(!has(dir, "views/board.toml"));
  // every file of the hub is somewhere, with its text
  const after = snapshot(dir);
  for (const [f, t] of Object.entries(before)) {
    if (f === "views/board.toml") assert.equal(after[".malachite/views/board.toml"], t);
    else if (f !== "views/link.toml") assert.equal(after[f], t, f);
  }
});

test("a hub that can't be written shows its views from views/ and moves nothing", () => {
  const dir = hubWith({ "views/board.toml": VIEW("Board"), "views/notes.txt": "mine\n" });
  const before = snapshot(dir);
  const hub = new Hub(dir, { readOnly: true });
  assert.deepEqual(snapshot(dir), before, "nothing moved, nothing made");
  assert.deepEqual(
    hub.views().map((v) => v.path),
    ["views/board.toml"],
  );
  assert.throws(
    () => hub.writeView("views/board.toml", VIEW("Changed")),
    (e: Error & { status?: number }) => e.status === 403,
  );
  assert.throws(
    () => hub.writeView(".malachite/views/new.toml", VIEW("New")),
    (e: Error & { status?: number }) => e.status === 403,
  );
  assert.deepEqual(snapshot(dir), before);
  assert.deepEqual(hub.moveViews(), []);
  assert.ok(has(dir, "views/board.toml"));
  // and a folder that is read-only on disk: the move that can't be made leaves the view where it is, the hub still opens
  const locked = hubWith({ "views/board.toml": VIEW("Board") });
  fs.mkdirSync(path.join(locked, ".malachite", "views"));
  fs.chmodSync(path.join(locked, ".malachite", "views"), 0o500);
  try {
    if (process.getuid?.() !== 0) {
      const h = new Hub(locked);
      assert.equal(read(locked, "views/board.toml"), VIEW("Board"), "still in views/");
      assert.deepEqual(
        h.views().map((v) => v.path),
        ["views/board.toml"],
      );
    }
  } finally {
    fs.chmodSync(path.join(locked, ".malachite", "views"), 0o700);
  }
});

test("a hub opened twice (two servers at once): every view is in one place and none is lost", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 20; i++) files[`views/v${i}.toml`] = VIEW(`View ${i}`);
  const dir = hubWith(files);
  const a = new Hub(dir),
    b = new Hub(dir);
  a.moveViews();
  b.moveViews();
  for (let i = 0; i < 20; i++) assert.equal(read(dir, `.malachite/views/v${i}.toml`), VIEW(`View ${i}`));
  assert.ok(!has(dir, "views"));
  assert.equal(a.views().length, 20);
  assert.equal(new Hub(dir).views().length, 20);
});

test("the views' own write is the only one that may write in .malachite/views/", () => {
  const dir = hubWith({ "a.md": "# A\n" });
  const hub = new Hub(dir);
  hub.writeView(".malachite/views/work.toml", VIEW("Work"));
  assert.equal(read(dir, ".malachite/views/work.toml"), VIEW("Work"));
  assert.ok(!fs.readdirSync(path.join(dir, ".malachite", "views")).some((f) => f.endsWith(".tmp")));
  const refused = (f: () => unknown, status = 403) =>
    assert.throws(f, (e: Error & { status?: number }) => e.status === status);
  // the general writes
  refused(() => hub.write(".malachite/views/work.toml", VIEW("Other")));
  refused(() => hub.write(".malachite/views/new.toml", VIEW("New")));
  refused(() => hub.trash(".malachite/views/work.toml"));
  refused(() => hub.rename(".malachite/views/work.toml", "work.toml"));
  refused(() => hub.rename("a.md", ".malachite/views/a.md"));
  refused(() => hub.mkdir(".malachite/views/x"));
  assert.equal(read(dir, ".malachite/views/work.toml"), VIEW("Work"));
  // the views' write takes a view file's path, nothing else
  for (const p of [
    "a.md",
    ".malachite/hub.toml",
    ".malachite/views/x.md",
    "views/a/b.toml",
    "notes/views/a.toml",
    "../a.toml",
  ])
    refused(() => hub.writeView(p, "x"), 400);
  assert.match(read(dir, ".malachite/hub.toml"), /id = "h_views"/);
  // a views/ that is a link into .malachite is no way round it
  fs.symlinkSync(".malachite", path.join(dir, "views"));
  refused(() => hub.writeView("views/hub.toml", 'id = "h_x"\n'));
  assert.match(read(dir, ".malachite/hub.toml"), /id = "h_views"/);
});

test("views are versions: a change is one, and Restore of the hub brings a view back", async () => {
  const dir = hubWith({
    ".malachite/views/board.toml": VIEW("Board v1"),
    ".malachite/views/keep.toml": VIEW("Keep"),
    "a.md": "# A\n",
  });
  const hub = new Hub(dir),
    h = new History(hub);
  assert.ok(h.save("The views"));
  const v1 = h.versions()[0].id;
  assert.equal(await h.show(v1, ".malachite/views/board.toml"), VIEW("Board v1"), "the view is in the history");
  hub.writeView(".malachite/views/board.toml", VIEW("Board v2"));
  fs.writeFileSync(path.join(dir, ".malachite", "views", "notes.txt"), "not a view\n");
  assert.ok(h.save("A change"));
  const v2 = h.versions()[0].id;
  assert.equal(await h.show(v2, ".malachite/views/board.toml"), VIEW("Board v2"));
  assert.equal(await h.show(v2, ".malachite/views/notes.txt"), null, "a file there that isn't a view is not versioned");
  assert.equal(await h.isFileAt(v2, ".malachite/views/keep.toml"), true);
  // the view's own versions, in its own words
  assert.equal(h.versions(".malachite/views/board.toml")[0].what, "Edited");
  // restore the hub to the first version: the view as it was; a view file restored by itself is the views' own to write
  h.restore(v1);
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board v1"));
  assert.equal(read(dir, ".malachite/views/keep.toml"), VIEW("Keep"));
  assert.throws(
    () => h.restore(v2, ".malachite/views/board.toml"),
    (e: Error & { status?: number }) => e.status === 403,
  );
});

test("a version from before the move: Restore brings back views/, which moves, never over a view that differs", () => {
  const dir = hubWith({ "a.md": "# A\n" });
  // the hub's history as an older Malachite made it: the views in views/
  const asOlder = new Hub(dir),
    h = new History(asOlder);
  fs.mkdirSync(path.join(dir, "views"));
  fs.writeFileSync(path.join(dir, "views", "board.toml"), VIEW("Board old"));
  fs.writeFileSync(path.join(dir, "views", "list.toml"), VIEW("List old"));
  assert.ok(h.save("Before the move"));
  const oldVersion = h.versions()[0].id;
  // opened for writing now: the move, then a change to a view
  const hub = new Hub(dir);
  const h2 = new History(hub);
  assert.ok(!has(dir, "views"));
  hub.writeView(".malachite/views/board.toml", VIEW("Board new"));
  assert.ok(h2.save("After the move"));
  // back to the old version: views/ comes back, and moves again; board.toml's name is taken by a view that differs,
  // so both are kept; list.toml is the same file as the one moved before, so it is one
  h2.restore(oldVersion);
  assert.equal(read(dir, ".malachite/views/list.toml"), VIEW("List old"));
  assert.equal(
    read(dir, ".malachite/views/board.toml"),
    VIEW("Board new"),
    "the view that is there is not overwritten",
  );
  assert.equal(read(dir, "views/board.toml"), VIEW("Board old"), "and the old one is kept beside it");
  assert.ok(
    !has(dir, "views/list.toml"),
    "list.toml came back as the same file: the old one is removed, not listed twice",
  );
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/board.toml", ".malachite/views/list.toml", "views/board.toml"],
  );
});

test("two machines: a view comes by the sync with its past, and an edit on the other machine comes back", async () => {
  const a = hubWith({ ".malachite/views/board.toml": VIEW("Board v1"), "a.md": "# A\n" }),
    homeA = tmp(),
    homeB = tmp();
  on(homeA, "desk", () => {
    const h = new History(new Hub(a));
    h.save("The desk's views");
    h.pack();
  });
  const b = tmp();
  fs.cpSync(a, b, { recursive: true }); // the sync: the files, and with them the history bundles
  const idAtB = await on(homeB, "laptop", async () => {
    const hub = new Hub(b),
      h = new History(hub);
    assert.deepEqual(h.merge(), ["desk"]);
    assert.equal(hub.views()[0].text, VIEW("Board v1"), "the view came with the files");
    assert.equal(h.versions(".malachite/views/board.toml").length, 1, "and the desk's past of it with the bundle");
    hub.writeView(".malachite/views/board.toml", VIEW("Board v2"));
    h.save("The laptop's edit");
    h.pack();
    return h.versions()[0].id;
  });
  fs.cpSync(path.join(b, ".malachite", "history"), path.join(a, ".malachite", "history"), { recursive: true });
  fs.copyFileSync(path.join(b, ".malachite", "views", "board.toml"), path.join(a, ".malachite", "views", "board.toml"));
  await on(homeA, "desk", async () => {
    const hub = new Hub(a),
      h = new History(hub);
    assert.deepEqual(h.merge(), ["laptop"]);
    assert.equal(hub.views()[0].text, VIEW("Board v2"));
    assert.equal(h.versions(".malachite/views/board.toml").length, 2, "the laptop's edit is in the desk's history");
    assert.equal(await h.show(idAtB, ".malachite/views/board.toml"), VIEW("Board v2"));
  });
});

test("detach (an example's copy) keeps the views, and what Malachite's machines left is gone", () => {
  const dir = hubWith({
    ".malachite/views/board.toml": VIEW("Board"),
    ".malachite/views/other.toml": VIEW("Other"),
    ".malachite/out/x.json": "{}",
    ".malachite/history/m.bundle": "b",
    ".malachite/reader.toml": 'title = "t"\n',
    ".malachite/icons.toml": '"Literature" = "📚"\n',
    "example.toml": 'app = "malachite"\nname = "Lab"\n',
    "views/legacy.toml": VIEW("Legacy"), // an example as it ships: its views in views/
  });
  detach(dir);
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board"));
  assert.equal(read(dir, ".malachite/views/other.toml"), VIEW("Other"));
  assert.ok(!has(dir, ".malachite/out") && !has(dir, ".malachite/history"));
  assert.ok(has(dir, ".malachite/reader.toml"));
  assert.equal(read(dir, ".malachite/icons.toml"), '"Literature" = "📚"\n', "the folder icons are the copy's own");
  assert.equal(read(dir, "views/legacy.toml"), VIEW("Legacy"), "the copy has the example's views as they were");
  // opened for writing, as a hub of its own: they move, all three are listed
  const hub = new Hub(dir);
  assert.ok(hub.conf.id !== "h_views", "a new id");
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/board.toml", ".malachite/views/legacy.toml", ".malachite/views/other.toml"],
  );
});

test("a view file edited on disk is heard, so is a views folder that comes later; the tree shows them in All files", async () => {
  const dir = hubWith({ "a.md": "# A\n" });
  const hub = new Hub(dir);
  let heard = 0;
  const w = hub.watchViews(() => heard++);
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(ok(), `heard ${heard}`);
  };
  try {
    // the folder isn't there: it comes with the first view, written outside Malachite
    fs.mkdirSync(path.join(dir, ".malachite", "views"));
    fs.writeFileSync(path.join(dir, ".malachite", "views", "a.toml"), VIEW("A"));
    await until(() => heard > 0);
    const at = heard;
    fs.writeFileSync(path.join(dir, ".malachite", "views", "a.toml"), VIEW("A changed"));
    await until(() => heard > at);
    assert.equal(hub.views()[0].text, VIEW("A changed"));
    // a write that is Malachite's own is heard too, and a tmp file is not
    const now = heard;
    hub.writeView(".malachite/views/b.toml", VIEW("B"));
    await until(() => heard > now);
    // All files shows them (read-only), under .malachite/views
    const own = hub.shown().find((e) => e.path === ".malachite")!;
    const folder = own.children!.find((c) => c.path === ".malachite/views")!;
    assert.deepEqual(
      folder.children!.map((c) => c.path),
      [".malachite/views/a.toml", ".malachite/views/b.toml"],
    );
    assert.ok(folder.minor && folder.children!.every((c) => c.minor), "Important files leaves them out");
    assert.ok(!hub.files().some((f) => f.path.startsWith(".malachite")), "and the index never has them");
  } finally {
    w.close();
  }
});

test("a package is made of the hub's files, never of its views in .malachite/views (one left in views/ is a file like any)", async () => {
  const kinds = async () => [{ kind: "config", by: "app x", label: "Configs", make: [".toml"] }];
  const files = await makeFiles(kinds as never, ["notes/a.toml", ".malachite/views/a.toml", "views/left.toml"]);
  assert.deepEqual(
    files.map((f) => f.path),
    ["notes/a.toml", "views/left.toml"],
  );
  // asked for by name, a file is listed even so (the chosen ones of Files); the views are not a package's
  const dir = hubWith({ ".malachite/views/a.toml": VIEW("A"), "n.md": "# N\n" });
  assert.ok(
    !new Hub(dir).files().some((f) => f.path.startsWith(".malachite")),
    "the list Make takes from never has them",
  );
});
