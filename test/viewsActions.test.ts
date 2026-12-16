// A view's delete and rename (malachite#480), on the server: the views' own routes' work (`Hub.trashView`,
// `Hub.renameView`) and what they must keep: the file in the hub's trash and back from it, in either place, never over
// a file, nothing else in `.malachite/` reachable by them, and an example or any other hub that can't be written refused.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Hub, withName } from "../server/hub.ts";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-viewact-")));
process.env.PAPERBOAT_HOME = tmp();
const VIEW = (name: string) => `name = "${name}"\nshow = "board"\n`;
function hubWith(files: Record<string, string>, toml = 'id = "h_viewact"\nname = "viewact"\nschema = 3\n'): string {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".malachite", "hub.toml"), toml);
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  return dir;
}
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), "utf8");
const has = (dir: string, f: string) => fs.existsSync(path.join(dir, f));
const refused = (code: number) => (e: unknown) => (e as { status?: number }).status === code;

test("a delete puts the view in the hub's trash, Trash lists it, Restore brings it back where it was", () => {
  const dir = hubWith({ ".malachite/views/board.toml": VIEW("Board"), ".malachite/views/list.toml": VIEW("List") });
  const hub = new Hub(dir);
  const r = hub.trashView(".malachite/views/board.toml");
  assert.equal(r.path, ".malachite/views/board.toml");
  assert.ok(!has(dir, ".malachite/views/board.toml"));
  assert.ok(has(dir, ".malachite/views/list.toml"), "the others stay");
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/list.toml"],
  );
  assert.deepEqual(
    hub.trashed().map((t) => t.path),
    [".malachite/views/board.toml"],
  );
  assert.ok(hub.events().some((e) => "action" in e && e.action === "file.trashed"));
  assert.equal(hub.restore(r.id, true), ".malachite/views/board.toml");
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Board"));
  assert.equal(hub.trashed().length, 0);
});

test("a name taken while it was in the trash: Restore keeps both, beside it, as another view", () => {
  const dir = hubWith({ ".malachite/views/board.toml": VIEW("Board") });
  const hub = new Hub(dir);
  const r = hub.trashView(".malachite/views/board.toml");
  hub.writeView(".malachite/views/board.toml", VIEW("Newer"));
  const back = hub.restore(r.id);
  assert.notEqual(back, ".malachite/views/board.toml");
  assert.match(back, /^\.malachite\/views\/.+\.toml$/, "still a view file");
  assert.equal(read(dir, ".malachite/views/board.toml"), VIEW("Newer"));
  assert.equal(read(dir, back), VIEW("Board"));
  assert.equal(hub.views().length, 2);
});

test("a view still in views/ is deleted and comes back there", () => {
  const dir = hubWith({ "views/old.toml": VIEW("Old"), ".malachite/views/other.toml": VIEW("Other") });
  const hub = new Hub(dir);
  // the move leaves a name taken in the new place; make this one stay by putting it back after the move
  fs.mkdirSync(path.join(dir, "views"), { recursive: true });
  fs.writeFileSync(path.join(dir, "views", "stay.toml"), VIEW("Stay"));
  const r = hub.trashView("views/stay.toml");
  assert.equal(r.path, "views/stay.toml");
  assert.ok(!has(dir, "views/stay.toml"));
  assert.equal(hub.restore(r.id), "views/stay.toml");
  assert.equal(read(dir, "views/stay.toml"), VIEW("Stay"));
});

test("a delete takes a view file and nothing else; a link out is refused", () => {
  const dir = hubWith({ "a.md": "# A\n", ".malachite/views/board.toml": VIEW("Board"), "views/notes.txt": "x\n" });
  const hub = new Hub(dir);
  for (const p of [
    ".malachite/hub.toml",
    "a.md",
    "views/notes.txt",
    ".malachite/views",
    "../x.toml",
    ".malachite/views/a/b.toml",
  ])
    assert.throws(() => hub.trashView(p), refused(400), p);
  assert.throws(() => hub.trashView(".malachite/views/none.toml"), refused(404), "a file that isn't there");
  assert.ok(has(dir, "a.md") && has(dir, ".malachite/hub.toml") && has(dir, ".malachite/views/board.toml"));
  // a view that is a link into the hub's own settings
  const out = tmp();
  fs.writeFileSync(path.join(out, "outside.toml"), VIEW("Outside"));
  fs.symlinkSync(path.join(out, "outside.toml"), path.join(dir, ".malachite/views/link.toml"));
  assert.throws(() => hub.trashView(".malachite/views/link.toml"));
  assert.ok(has(out, "outside.toml"));
});

test("the general trash still refuses .malachite; Restore of an entry from there that isn't a view is refused", () => {
  const dir = hubWith({ ".malachite/views/board.toml": VIEW("Board") });
  const hub = new Hub(dir);
  assert.throws(() => hub.trash(".malachite/views/board.toml"), refused(403));
  assert.throws(() => hub.restore("nothing", false, ".malachite/views/x.toml"), refused(403), "and to a path in it");
  // an entry in the trash whose path is the hub's settings (made by hand) is not put back
  const id = "20261215-000000-x";
  const t = path.join(dir, ".malachite/trash", id);
  fs.mkdirSync(path.join(t, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(t, ".malachite/hub.toml"), 'id = "h_other"\n');
  fs.writeFileSync(
    path.join(t, "trashed.json"),
    JSON.stringify({
      id,
      path: ".malachite/hub.toml",
      from: ".malachite/hub.toml",
      at: new Date().toISOString(),
      by: "x",
      kind: "file",
    }),
  );
  const entry = hub.trashed().find((x) => x.path === ".malachite/hub.toml");
  if (entry) assert.throws(() => hub.restore(entry.id), refused(403));
  assert.match(read(dir, ".malachite/hub.toml"), /h_viewact/);
});

test("Restore reads an entry's path in its plain form: no way round to .malachite", () => {
  const dir = hubWith({});
  const hub = new Hub(dir);
  const ways = ["x/../.malachite/serving.pid", "views/../.malachite/hub.toml", "./.malachite/serving.pid"];
  if (process.platform !== "win32") {
    fs.symlinkSync(".malachite", path.join(dir, "settings"));
    ways.push("settings/serving.pid");
  }
  const settings = read(dir, ".malachite/hub.toml");
  ways.forEach((way, i) => {
    // an entry as a folder that came from elsewhere may hold one
    const id = `20261215-000000-${i}`,
      t = path.join(dir, ".malachite/trash", id);
    fs.mkdirSync(t, { recursive: true });
    fs.writeFileSync(path.join(t, "held"), "planted\n");
    const time = new Date().toISOString();
    fs.writeFileSync(path.join(t, "trashed.json"), JSON.stringify({ path: way, stored: "held", kind: "file", time }));
    assert.throws(() => hub.restore(id), refused(403), way);
    assert.ok(fs.existsSync(path.join(t, "held")), way);
  });
  assert.ok(!fs.existsSync(path.join(dir, ".malachite/serving.pid")));
  assert.equal(read(dir, ".malachite/hub.toml"), settings);
});

test("the trash itself stays out of what Malachite keeps: history, log, saved outputs", () => {
  const hub = new Hub(hubWith({ ".malachite/out/n/c.json": "{}" }));
  // the Hub refuses all of .malachite on its own; this holds for a way in that forgets to ask it
  for (const own of ["history", "log", "out"])
    assert.throws(() => hub["bin"].put(`.malachite/${own}`), /stays out of/, own);
});

test("a rename writes the new file, then takes the old one; a name that is taken is 409 and nothing changes", () => {
  const dir = hubWith({
    ".malachite/views/board.toml": VIEW("Board"),
    ".malachite/views/other.toml": VIEW("Other"),
  });
  const hub = new Hub(dir);
  hub.renameView(".malachite/views/board.toml", ".malachite/views/tasks.toml", "Tasks");
  assert.ok(!has(dir, ".malachite/views/board.toml"));
  assert.equal(read(dir, ".malachite/views/tasks.toml"), VIEW("Tasks"));
  assert.ok(!fs.readdirSync(path.join(dir, ".malachite/views")).some((f) => f.endsWith(".tmp")), "no half file left");
  // over another view's file: refused, both as they were
  assert.throws(
    () => hub.renameView(".malachite/views/tasks.toml", ".malachite/views/other.toml", "Other, again"),
    refused(409),
  );
  assert.equal(read(dir, ".malachite/views/tasks.toml"), VIEW("Tasks"));
  assert.equal(read(dir, ".malachite/views/other.toml"), VIEW("Other"));
  // the same file: only its text
  hub.renameView(".malachite/views/tasks.toml", ".malachite/views/tasks.toml", "Tasks 2");
  assert.equal(read(dir, ".malachite/views/tasks.toml"), VIEW("Tasks 2"));
  // a file that isn't there
  assert.throws(() => hub.renameView(".malachite/views/no.toml", ".malachite/views/x.toml", "x"), refused(404));
  const names = hub.events().map((e) => ("action" in e ? e.action : ""));
  assert.ok(names.includes("view.renamed"));
});

test("a view still in views/ is renamed into .malachite/views; nothing else may be the destination or the source", () => {
  const dir = hubWith({ ".malachite/views/other.toml": VIEW("Other") });
  const hub = new Hub(dir);
  fs.mkdirSync(path.join(dir, "views"));
  fs.writeFileSync(path.join(dir, "views/old.toml"), VIEW("Old"));
  hub.renameView("views/old.toml", ".malachite/views/fresh.toml", "Fresh");
  assert.ok(!has(dir, "views/old.toml"));
  assert.equal(read(dir, ".malachite/views/fresh.toml"), VIEW("Fresh"));
  for (const [from, to] of [
    [".malachite/hub.toml", ".malachite/views/x.toml"],
    [".malachite/views/fresh.toml", ".malachite/hub.toml"],
    [".malachite/views/fresh.toml", "views/x.toml"],
    [".malachite/views/fresh.toml", "a.md"],
    [".malachite/views/fresh.toml", ".malachite/views/../hub.toml"],
  ])
    assert.throws(
      () => hub.renameView(from, to, "X"),
      (e: unknown) => [400, 403].includes((e as { status?: number }).status ?? 0),
      `${from} → ${to}`,
    );
  assert.match(read(dir, ".malachite/hub.toml"), /h_viewact/);
  assert.equal(read(dir, ".malachite/views/fresh.toml"), VIEW("Fresh"));
});

test("a hub that can't be written (an example is the same refusal; the browser test has a real one) deletes and renames nothing", () => {
  const dir = hubWith({ "views/board.toml": VIEW("Board"), ".malachite/views/other.toml": VIEW("Other") });
  const ro = new Hub(dir, { readOnly: true });
  for (const p of ["views/board.toml", ".malachite/views/other.toml"]) {
    assert.throws(() => ro.trashView(p), refused(403), p);
    assert.throws(() => ro.renameView(p, ".malachite/views/x.toml", "x"), refused(403), p);
  }
  assert.ok(has(dir, "views/board.toml") && has(dir, ".malachite/views/other.toml"));
  assert.ok(!has(dir, ".malachite/views/x.toml"));
});

test("a rename changes the name and the file and nothing else: an undo or a redo keeps what was changed after it", () => {
  const dir = hubWith({
    ".malachite/views/board.toml":
      '# my board\nname = "Board"\nshow = "board"\ngroup = "status"\nextra = "kept"\n\n[filter]\nkind = "task"\n',
  });
  const hub = new Hub(dir);
  hub.renameView(".malachite/views/board.toml", ".malachite/views/sprint.toml", "Sprint");
  assert.equal(
    read(dir, ".malachite/views/sprint.toml"),
    '# my board\nname = "Sprint"\nshow = "board"\ngroup = "status"\nextra = "kept"\n\n[filter]\nkind = "task"\n',
    "only the name line differs: comments and keys it doesn't know stay",
  );
  // changed after the rename: the grouping and a filter
  hub.writeView(
    ".malachite/views/sprint.toml",
    'name = "Sprint"\nshow = "list"\ngroup = "kind"\n\n[filter]\nkind = "task"\nstatus = "open"\n',
  );
  // undo: the old name and file, and that change is kept
  hub.renameView(".malachite/views/sprint.toml", ".malachite/views/board.toml", "Board");
  assert.ok(!has(dir, ".malachite/views/sprint.toml"));
  const undone = 'name = "Board"\nshow = "list"\ngroup = "kind"\n\n[filter]\nkind = "task"\nstatus = "open"\n';
  assert.equal(read(dir, ".malachite/views/board.toml"), undone);
  // redo: the same the other way
  hub.renameView(".malachite/views/board.toml", ".malachite/views/sprint.toml", "Sprint");
  assert.equal(read(dir, ".malachite/views/sprint.toml"), undone.replace('"Board"', '"Sprint"'));
  // a name that is not a name is 400, nothing changes
  for (const bad of ["", "  "])
    assert.throws(() => hub.renameView(".malachite/views/sprint.toml", ".malachite/views/z.toml", bad), refused(400));
  assert.ok(has(dir, ".malachite/views/sprint.toml") && !has(dir, ".malachite/views/z.toml"));
});

test("withName: the first top-level name line, else a line at the top; a table's own name is not the view's", () => {
  assert.equal(withName('name = "A"\nshow = "board"\n', 'B "x"'), 'name = "B \\"x\\""\nshow = "board"\n');
  assert.equal(
    withName('show = "board"\n[filter]\nname = "task"\n', "V"),
    'name = "V"\nshow = "board"\n[filter]\nname = "task"\n',
  );
  assert.equal(withName("", "V"), 'name = "V"\n');
});
