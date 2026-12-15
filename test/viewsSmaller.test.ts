// The six smaller problems of views in .malachite/views (malachite#485), on the server and the page's pure parts:
// a `views/` that can't be written, a version restored from before the move, a name too long for a file, and the empty
// `views/` left behind. (The page ones, a views/ that comes back while open and Ctrl Z, are in viewsPage.test.ts and
// viewsMenu.test.ts.)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { viewPath } from "../client/viewFiles.ts";
import { Hub } from "../server/hub.ts";
import { History } from "../server/history.ts";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-small-")));
process.env.PAPERBOAT_HOME = tmp();
let n = 0;
const VIEW = (name: string) => `name = "${name}"\nshow = "board"\n`;
function hubWith(files: Record<string, string>): string {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, ".malachite"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".malachite", "hub.toml"),
    `id = "h_small${process.pid}_${++n}"\nname = "s"\nschema = 3\n`,
  );
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  return dir;
}
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), "utf8");
const has = (dir: string, f: string) => fs.existsSync(path.join(dir, f));
const refused = (code: number) => (e: unknown) => (e as { status?: number }).status === code;

test("1. views/ can't be written: the copy is taken back, each view is listed once, the log has one line", {
  skip: process.getuid?.() === 0 && "root can write anywhere",
}, () => {
  const dir = hubWith({ "views/a.toml": VIEW("A"), "views/b.toml": VIEW("B"), "views/c.toml": VIEW("C") });
  fs.chmodSync(path.join(dir, "views"), 0o555);
  const err = mock.method(console, "error", () => {});
  try {
    const hub = new Hub(dir);
    assert.deepEqual(
      hub.views().map((v) => v.path),
      ["views/a.toml", "views/b.toml", "views/c.toml"],
      "each view once, where it is",
    );
    assert.ok(!has(dir, ".malachite/views/a.toml"), "no copy left in the new place");
    assert.equal(read(dir, "views/a.toml"), VIEW("A"));
    assert.ok(err.mock.callCount() <= 1, `one line at most, not one per file (${err.mock.callCount()})`);
    // opened again: the same, and the same one line
    const again = new Hub(dir);
    assert.equal(again.views().length, 3);
    assert.ok(err.mock.callCount() <= 2);
    // once the folder can be written the move is made
    fs.chmodSync(path.join(dir, "views"), 0o755);
    const third = new Hub(dir);
    assert.deepEqual(
      third.views().map((v) => v.path),
      [".malachite/views/a.toml", ".malachite/views/b.toml", ".malachite/views/c.toml"],
    );
    assert.ok(!has(dir, "views"));
  } finally {
    err.mock.restore();
  }
});

test("1. a disk with no links, the old file can't be removed: the copy is taken back too", () => {
  const dir = hubWith({ "views/a.toml": VIEW("A") });
  const link = mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("ENOSYS: link"), { code: "ENOSYS" });
  });
  const unlink = mock.method(fs, "unlinkSync", (p: fs.PathLike) => {
    if (String(p).endsWith(`${path.sep}views${path.sep}a.toml`) && !String(p).includes(".malachite"))
      throw Object.assign(new Error("EACCES: unlink"), { code: "EACCES" });
    return fs.rmSync(p);
  });
  const err = mock.method(console, "error", () => {});
  try {
    const hub = new Hub(dir);
    assert.ok(!has(dir, ".malachite/views/a.toml"), "the copy was taken back");
    assert.equal(read(dir, "views/a.toml"), VIEW("A"));
    assert.deepEqual(
      hub.views().map((v) => v.path),
      ["views/a.toml"],
    );
  } finally {
    link.mock.restore();
    unlink.mock.restore();
    err.mock.restore();
  }
});

test("1. a name that was in both places with the same bytes, and can't be removed: left as it is, not taken back", () => {
  const dir = hubWith({ "views/a.toml": VIEW("A"), ".malachite/views/a.toml": VIEW("A") });
  const unlink = mock.method(fs, "unlinkSync", (p: fs.PathLike) => {
    if (String(p).endsWith(`${path.sep}views${path.sep}a.toml`) && !String(p).includes(".malachite"))
      throw Object.assign(new Error("EACCES: unlink"), { code: "EACCES" });
    return fs.rmSync(p);
  });
  const err = mock.method(console, "error", () => {});
  try {
    new Hub(dir);
    assert.equal(read(dir, ".malachite/views/a.toml"), VIEW("A"), "the view that was there is never removed");
    assert.equal(read(dir, "views/a.toml"), VIEW("A"));
  } finally {
    unlink.mock.restore();
    err.mock.restore();
  }
});

test("3. a version from before the move: Restore puts its views in place of the ones in .malachite/views, never two", () => {
  const dir = hubWith({ "a.md": "# A\n" });
  const older = new Hub(dir);
  const h = new History(older);
  fs.mkdirSync(path.join(dir, "views"));
  fs.writeFileSync(path.join(dir, "views", "board.toml"), VIEW("Board old"));
  fs.writeFileSync(path.join(dir, "views", "list.toml"), VIEW("List old"));
  assert.ok(h.save("Before the move"));
  const oldVersion = h.versions()[0].id;
  const hub = new Hub(dir); // the move
  const h2 = new History(hub);
  assert.ok(!has(dir, "views"));
  hub.writeView(".malachite/views/board.toml", VIEW("Board new"));
  hub.writeView(".malachite/views/extra.toml", VIEW("Extra")); // a view made since: not in that version
  assert.ok(h2.save("After the move"));
  h2.restore(oldVersion);
  // the hub as it was: the old text where the view is now, no second copy
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board old"));
  assert.equal(read(dir, ".malachite/views/list.toml"), VIEW("List old"));
  assert.ok(!has(dir, "views"), "no views/ left");
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/board.toml", ".malachite/views/extra.toml", ".malachite/views/list.toml"],
    "each name once; a view made since is a file added since, as any",
  );
  // the state before the restore was saved first: the new text is in a version, and can be restored
  const before = h2.versions().find((v) => v.what === "After the move");
  assert.ok(before, "the version before the restore");
  h2.restore(before!.id);
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board new"));
  assert.ok(!has(dir, "views"));
});

test("3. a single view restored from a version of the old layout replaces the one of that name", () => {
  const dir = hubWith({ "a.md": "# A\n" });
  const older = new Hub(dir);
  const h = new History(older);
  fs.mkdirSync(path.join(dir, "views"));
  fs.writeFileSync(path.join(dir, "views", "board.toml"), VIEW("Board old"));
  fs.writeFileSync(path.join(dir, "views", "list.toml"), VIEW("List old"));
  assert.ok(h.save("Before the move"));
  const oldVersion = h.versions()[0].id;
  const hub = new Hub(dir);
  const h2 = new History(hub);
  hub.writeView(".malachite/views/board.toml", VIEW("Board new"));
  hub.writeView(".malachite/views/list.toml", VIEW("List new"));
  assert.ok(h2.save("After the move"));
  h2.restore(oldVersion, "views/board.toml");
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board old"));
  assert.equal(read(dir, ".malachite/views/list.toml"), VIEW("List new"), "only the one asked for");
  assert.ok(!has(dir, "views/board.toml") && !has(dir, "views/list.toml"));
});

test("5. a name of 300 characters: the file's name is shortened, the view keeps the name typed", () => {
  const long = "x".repeat(300);
  const p = viewPath(long, () => false);
  assert.match(p, /^\.malachite\/views\/x+\.toml$/);
  assert.ok(Buffer.byteLength(path.posix.basename(p)) <= 100, `a short file name (${p.length})`);
  // letters of other scripts take more bytes each; a file name is at most 255 bytes
  for (const name of ["日".repeat(300), "é ".repeat(300), "😀a".repeat(200), "Ünï çödé ".repeat(60)]) {
    const q = viewPath(name, () => false);
    assert.ok(Buffer.byteLength(path.posix.basename(q)) <= 100, name.slice(0, 6));
    assert.ok(!q.includes("�"), "no character cut in two");
    assert.match(q, /^\.malachite\/views\/[^/]+\.toml$/);
  }
  // numbered when the short name is taken
  assert.notEqual(
    viewPath(long, (f) => f === p),
    p,
  );
  assert.ok(Buffer.byteLength(path.posix.basename(viewPath(long, (f) => f === p))) <= 100);
  // and the server says so in words, not ENAMETOOLONG with a path, if one is asked for anyway
  const dir = hubWith({ ".malachite/views/a.toml": VIEW("A") });
  const hub = new Hub(dir);
  assert.throws(() => hub.writeView(`.malachite/views/${long}.toml`, VIEW(long)), refused(400));
  assert.throws(() => hub.renameView(".malachite/views/a.toml", `.malachite/views/${long}.toml`, long), refused(400));
  hub.renameView(".malachite/views/a.toml", p, long);
  assert.match(read(dir, p), new RegExp(`name = "${long}"`), "the whole name is in the file");
});

test("6. the last view in views/ renamed or deleted: the empty folder goes with it; one that holds more stays", () => {
  const dir = hubWith({ ".malachite/views/other.toml": VIEW("Other") });
  const hub = new Hub(dir);
  fs.mkdirSync(path.join(dir, "views"));
  fs.writeFileSync(path.join(dir, "views/one.toml"), VIEW("One"));
  fs.writeFileSync(path.join(dir, "views/two.toml"), VIEW("Two"));
  hub.renameView("views/one.toml", ".malachite/views/one.toml", "One");
  assert.ok(has(dir, "views"), "another view is in it");
  hub.trashView("views/two.toml");
  assert.ok(!has(dir, "views"), "the last one went: so does the folder");
  // a file that isn't a view keeps it
  fs.mkdirSync(path.join(dir, "views"));
  fs.writeFileSync(path.join(dir, "views/notes.txt"), "mine\n");
  fs.writeFileSync(path.join(dir, "views/three.toml"), VIEW("Three"));
  hub.trashView("views/three.toml");
  assert.ok(has(dir, "views/notes.txt"));
  // Restore from the trash makes the folder again
  const [t] = hub.trashed();
  assert.equal(hub.trashed().length, 2);
  fs.rmSync(path.join(dir, "views"), { recursive: true });
  assert.ok(hub.restore(t.id).startsWith("views/"));
  assert.ok(has(dir, t.path));
});
