// An example opened where it is is read-only: every write is refused (403), what Malachite keeps
// of it (the log, the cells' outputs) goes outside it, it never joins the hubs this machine knows nor recent.json,
// and the folder is left byte for byte as it was, its checkout's `git status` clean. A copy of it is a hub like
// any other. Run against a real paperboat-examples checkout with PAPERBOAT_EXAMPLES_DIR set; else a stand-in.
// paperboat says which folders are examples: PAPERBOAT_EXAMPLE for the one a server was started on, and
// `example list --json`'s `root`; a stand-in CLI (PAPERBOAT_BIN) answers here, as a newer or an older paperboat.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { History } from "../server/history.ts";
import { Hub, detach, exampleAbove, exampleAt, launched } from "../server/hub.ts";
import { addRecent, known, recent, remember } from "../server/knownHubs.ts";
import { serve } from "../server/main.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const home = tmp("ex-pb-");
process.env.PAPERBOAT_HOME = home;

/** A stand-in paperboat-examples checkout (golden.py at its top), a Git repository with everything committed. */
function standIn(): string {
  const root = tmp("ex-examples-"),
    ex = path.join(root, "malachite", "tank-lab");
  const files: Record<string, string> = {
    "golden.py": "# the golden harness\n",
    "malachite/tank-lab/example.toml": 'kind = "malachite"\napp = "malachite"\nname = "Tank Lab"\n',
    "malachite/tank-lab/.paperboat/hub.toml": 'id = "h_tanklabgolden"\nname = "tank-lab"\nschema = 3\nauthor = "lab"\n',
    "malachite/tank-lab/start-here.md":
      "---\nid: n_start\nstatus: open\n---\n\n# Start here\n\n```python\n6 * 7\n```\n",
    "malachite/tank-lab/projects/a.md": "# A\n",
    "malachite/tank-lab/views/board.toml": 'name = "Board"\nshow = "board"\ngroup = "status"\n',
    "hubs/my-hub/example.toml": 'kind = "hub"\napp = "malachite"\nname = "My Hub"\n',
    "hubs/my-hub/.paperboat/hub.toml": 'id = "h_myhubexample"\nname = "my-hub"\nschema = 2\n', // older: a writable hub would upgrade it
    "hubs/my-hub/start-here.md": "# Start here\n",
    "hubs/my-hub/log/2026-01.jsonl": "{}\n", // schema 2's log at the root: a writable hub would move it
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  const git = (...a: string[]) =>
    execFileSync("git", a, {
      cwd: root,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "examples");
  void ex;
  return root;
}
const checkout = process.env.PAPERBOAT_EXAMPLES_DIR ? fs.realpathSync(process.env.PAPERBOAT_EXAMPLES_DIR) : standIn();
const tank = path.join(checkout, "malachite", "tank-lab"),
  myHub = path.join(checkout, "hubs", "my-hub");
const TANK = { id: "malachite/tank-lab", name: "Tank Lab" },
  MY_HUB = { id: "hubs/my-hub", name: "My Hub" };

/** A stand-in paperboat CLI whose `example list --json` answers `entries`: with `root`, or as an older
 *  paperboat without. Each call is a new one, so Malachite asks it afresh. */
function cli(entries: object[]) {
  const dir = tmp("ex-cli-"),
    bin = path.join(dir, "paperboat");
  fs.writeFileSync(path.join(dir, "list.json"), JSON.stringify(entries));
  fs.writeFileSync(bin, `#!/bin/sh\ncat ${JSON.stringify(path.join(dir, "list.json"))}\n`, { mode: 0o755 });
  process.env.PAPERBOAT_BIN = bin;
}
const newer = () =>
  cli([
    { app: "malachite", id: "hubs/my-hub", kind: "hub", name: "My Hub", path: myHub, root: checkout },
    { app: "malachite", id: "malachite/tank-lab", kind: "malachite", name: "Tank Lab", path: tank, root: checkout },
  ]);
newer();

/** Every file and folder under `dir`, with its bytes' hash, mode and mtime: what "left as it was" means. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name),
        st = fs.lstatSync(p),
        rel = path.relative(dir, p);
      if (e.name === ".git" && d === checkout) continue;
      if (e.isDirectory()) {
        out[`${rel}/`] = `${st.mode}`;
        walk(p);
      } else out[rel] = `${st.mode}:${st.mtimeMs}:${createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`;
    }
  };
  walk(dir);
  return out;
}
const gitStatus = () =>
  fs.existsSync(path.join(checkout, ".git"))
    ? execFileSync("git", ["status", "--porcelain", "--ignored"], { cwd: checkout, encoding: "utf8" })
    : "";

test("an example is found where paperboat says examples are; a copy of it isn't one", () => {
  assert.deepEqual(exampleAt(tank), TANK);
  assert.deepEqual(exampleAt(myHub), MY_HUB);
  assert.deepEqual(exampleAbove(path.join(tank, "projects")), { ...TANK, root: tank });
  assert.equal(exampleAt(checkout), null);
  const mine = path.join(tmp("ex-mine-"), "tank-lab");
  fs.cpSync(tank, mine, { recursive: true });
  assert.equal(exampleAt(mine), null, "a copy is the user's");
  assert.equal(new Hub(mine).example, null);
  // paperboat names its roots: a folder elsewhere that looks like one (the cache, when it isn't the root) is none
  const cached = path.join(home, "cache", "examples", "malachite", "tank-lab");
  fs.cpSync(tank, cached, { recursive: true });
  assert.equal(exampleAt(cached), null);
  fs.rmSync(path.join(home, "cache", "examples"), { recursive: true });
});

test("an older paperboat names no root: $PAPERBOAT_EXAMPLES_DIR and GitHub's copy, nothing guessed", () => {
  const was = process.env.PAPERBOAT_EXAMPLES_DIR;
  try {
    cli([{ app: "malachite", id: "malachite/tank-lab", name: "Tank Lab", path: tank }]); // no root
    delete process.env.PAPERBOAT_EXAMPLES_DIR;
    assert.equal(exampleAt(tank), null, "a checkout is no example by itself (its golden.py is no sign)");
    const cached = path.join(home, "cache", "examples", "malachite", "tank-lab");
    fs.cpSync(tank, cached, { recursive: true });
    assert.deepEqual(exampleAt(cached), TANK, "GitHub's copy, in <home>/cache/examples");
    fs.rmSync(path.join(home, "cache", "examples"), { recursive: true });
    process.env.PAPERBOAT_EXAMPLES_DIR = checkout;
    assert.deepEqual(exampleAt(tank), TANK, "$PAPERBOAT_EXAMPLES_DIR");
    process.env.PAPERBOAT_BIN = path.join(home, "no-paperboat"); // no CLI at all: the same markers
    assert.deepEqual(exampleAt(myHub), MY_HUB);
  } finally {
    if (was === undefined) delete process.env.PAPERBOAT_EXAMPLES_DIR;
    else process.env.PAPERBOAT_EXAMPLES_DIR = was;
    newer();
  }
});

test("PAPERBOAT_EXAMPLE says the folder this server started on is an example, wherever it is", async () => {
  const dir = path.join(tmp("ex-flag-"), "lab"); // in no root paperboat names, and no hub (.paperboat/) yet
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "example.toml"), 'app = "malachite"\nname = "Flag Lab"\n');
  fs.writeFileSync(path.join(dir, "a.md"), "# A\n");
  const before = snapshot(dir);
  assert.equal(exampleAt(dir), null);
  assert.equal(launched(dir, {}), null, "no variable: a plain folder");
  try {
    assert.deepEqual(launched(dir, { PAPERBOAT_EXAMPLE: "malachite/flag-lab" }), {
      id: "malachite/flag-lab",
      root: dir,
    });
    assert.deepEqual(exampleAt(dir), { id: "malachite/flag-lab", name: "Flag Lab" });
    assert.deepEqual(exampleAbove(path.join(dir, "sub")), { id: "malachite/flag-lab", name: "Flag Lab", root: dir });
    // the server, opened on it however the window was (no ?example=): the page gets its id and name for the banner
    const { server } = serve(dir, 0, new Control(path.join(home, "none.sock"), false));
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    try {
      const ws = await fetch(`${base}/api/workspace`).then((r) => r.json());
      assert.deepEqual(ws.workspace?.example, { id: "malachite/flag-lab", name: "Flag Lab" }, JSON.stringify(ws));
      const r = await fetch(`${base}/api/note?path=a.md`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ text: "x" }),
      });
      assert.equal(r.status, 403);
    } finally {
      await new Promise((r) => server.close(r));
    }
    assert.ok(!known().some((k) => k.path === dir) && !recent().some((e) => e.path.startsWith(dir)), "in no list");
  } finally {
    launched(null);
  }
  assert.equal(exampleAt(dir), null, "another server on it, not started as the example: a folder of the user's");
  assert.deepEqual(snapshot(dir), before, "nothing written in it");
});

test("every write to an example is refused, a run writes nothing in it, and it joins no list", async () => {
  const before = { tank: snapshot(tank), myHub: snapshot(myHub), git: gitStatus() };
  const { server } = serve(null, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const call = (method: string, p: string, body?: object | Blob) =>
    fetch(`${base}${p}`, {
      method,
      headers: { "content-type": body instanceof Blob ? "application/octet-stream" : "application/json", origin: base },
      body: body instanceof Blob ? body : body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    for (const [dir, x] of [
      [myHub, MY_HUB],
      [tank, TANK],
    ] as const) {
      const opened = await call("POST", "/api/workspace", { path: dir });
      assert.equal(opened.status, 200, JSON.stringify(opened.json));
      assert.deepEqual(opened.json.workspace.example, x);
      assert.deepEqual((await call("GET", "/api/hub")).json.example, x);
    }
    const md = "start-here.md";
    assert.ok(
      fs.existsSync(path.join(tank, md)) || !process.env.PAPERBOAT_EXAMPLES_DIR,
      "the checkout has Tank Lab's start-here.md",
    );
    const note = (await call("GET", `/api/note?path=${md}`)).json;
    const refused: [string, string, (object | Blob)?][] = [
      ["PUT", `/api/note?path=${md}`, { text: "changed" }],
      ["PUT", "/api/note?path=new.md", { text: "new" }], // Save as… into the example
      ["POST", "/api/note", { dir: "", title: "New" }],
      ["POST", "/api/folder", { path: "new" }],
      ["POST", "/api/move", { from: md, to: "moved.md" }],
      ["POST", "/api/trash", { path: md }],
      ["POST", "/api/trash/restore", { id: "x" }],
      ["POST", "/api/trash/delete", { id: "x" }],
      ["POST", "/api/trash/empty", {}],
      ["POST", "/api/prop", { path: md, key: "status", value: "done" }],
      ["POST", "/api/seal", { path: md }],
      ["POST", "/api/hub/config", { key: "name", value: "mine" }],
      ["POST", "/api/versions/restore", { id: "abcdef12", path: md }],
      ["POST", "/api/upload?path=dropped.png", new Blob([new Uint8Array([1, 2, 3])])],
      ["POST", "/api/upload?path=pic.png&replace=1", new Blob([new Uint8Array([1])])],
    ];
    for (const [m, p, b] of refused) {
      const r = await call(m, p, b);
      assert.equal(r.status, 403, `${m} ${p}: ${JSON.stringify(r.json)}`);
      assert.match(r.json.error, /is an example: copy/, `${m} ${p}`);
    }
    // Open in <app> isn't a change: the other app opens the example as the example; here no
    // Julix is installed, so it says that, never "is an example"
    const openIn = await call("POST", "/api/apps/open", { app: "julix", path: md, copy: false });
    assert.notEqual(openIn.status, 403, JSON.stringify(openIn.json));
    assert.doesNotMatch(String(openIn.json.error), /is an example/);
    assert.equal(
      (await call("POST", "/api/workspace", { path: path.join(tank, "projects"), make: true })).json.workspace?.example
        ?.id,
      "malachite/tank-lab",
      "a folder in it opens the example, made no hub",
    );
    assert.equal(
      (await call("POST", "/api/examples/copy", { id: "malachite/tank-lab", to: path.join(tank, "projects") })).status,
      400,
      "never copied into an example",
    );
    assert.deepEqual((await call("GET", "/api/versions")).json.versions, [], "an example keeps no versions");

    // a run: its outputs and its log line go outside the example (no daemon here: the cell fails, and says so)
    const cell = note.cells[0];
    if (cell) {
      await call("POST", "/api/run", { path: md, hash: cell.hash });
      const outs = path.join(home, "cache", "malachite", "examples", "malachite", "tank-lab", "out");
      for (let i = 0; i < 100 && !fs.existsSync(outs); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(fs.readdirSync(outs).length, "the run's output is kept outside the example");
      const again = (await call("GET", `/api/note?path=${md}`)).json;
      assert.ok(again.outputs[cell.hash], "and shown with the note");
      assert.ok(((await call("GET", "/api/log")).json as { action?: string }[]).some((e) => e.action === "cell.ran"));
    }
    await new Promise((r) => setTimeout(r, 300)); // the watcher's batch, a history save would come after

    // never in the lists: hubs.toml (the selector, the picker, hub list), recent.json
    assert.ok(!known().some((k) => k.path === tank || k.path === myHub));
    assert.ok(
      !((await call("GET", "/api/hubs")).json as { path: string }[]).some((h) => h.path === tank || h.path === myHub),
    );
    assert.ok(!recent().some((e) => e.path.startsWith(checkout)));
    assert.ok(!fs.existsSync(path.join(home, "hubs", "h_tanklabgolden")), "no history folder made for it");
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.deepEqual(snapshot(tank), before.tank, "Tank Lab is byte for byte as it was");
  assert.deepEqual(snapshot(myHub), before.myHub, "My Hub too (not even upgraded)");
  assert.equal(gitStatus(), before.git, "git status of the examples checkout is as it was");
});

test("example entries an earlier Malachite wrote leave hubs.toml and recent.json; a copy joins the list", () => {
  const mine = path.join(tmp("ex-copy-"), "tank-lab");
  fs.cpSync(tank, mine, { recursive: true });
  fs.writeFileSync(
    path.join(home, "hubs.toml"),
    `# old\n\n[[hub]]\nid = "h_tanklabgolden"\npath = ${JSON.stringify(tank)}\nplace = "local"\n\n[[hub]]\nid = "h_myhubexample"\npath = ${JSON.stringify(myHub)}\nplace = "local"\n`,
  );
  fs.writeFileSync(
    path.join(home, "recent.json"),
    JSON.stringify({
      version: 1,
      recent: [
        { kind: "hub", path: tank, hub: "h_tanklabgolden", app: "malachite", at: 3 },
        { kind: "file", path: path.join(myHub, "start-here.md"), app: "malachite", at: 2 },
        { kind: "folder", path: "/elsewhere", app: "julix", at: 1 },
      ],
    }),
  );
  assert.deepEqual(known(), []);
  assert.ok(!fs.readFileSync(path.join(home, "hubs.toml"), "utf8").includes(tank), "pruned in the file too");
  assert.deepEqual(
    recent().map((e) => e.path),
    ["/elsewhere"],
  );
  remember("h_tanklabgolden", tank);
  addRecent({ kind: "hub", path: tank });
  assert.deepEqual(known(), []);
  assert.deepEqual(
    recent().map((e) => e.path),
    ["/elsewhere"],
  );
  const copy = new Hub(mine);
  remember(copy.id, copy.root);
  assert.deepEqual(
    known().map((k) => k.path),
    [copy.root],
    "the copy is a hub of the user's",
  );
  copy.write("start-here.md", "# Mine\n");
  assert.equal(fs.readFileSync(path.join(mine, "start-here.md"), "utf8"), "# Mine\n", "and writable");
});

/** A folder with the files given (a path to its text). */
function folderWith(prefix: string, files: Record<string, string>): string {
  const dir = tmp(prefix);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

test("a copy of an example in the old layout is left as it is by detach; a leftover .malachite/ is never touched", () => {
  // an examples package from before the hub's settings moved from .malachite/ to .paperboat/: Malachite reads the
  // new folder only, so the copy is no hub to it (it opens as a plain folder, asking to become one) and nothing of it
  // is read, rewritten or removed: not the settings, not what Malachite's machines left beside them
  const OLD = {
    ".malachite/hub.toml": 'id = "h_oldgolden"\nname = "old"\nschema = 3\n',
    ".malachite/log/lab/2026-11.jsonl": "{}\n",
    ".malachite/history/lab.bundle": "b",
    ".malachite/views/board.toml": 'name = "Board"\n',
    "start-here.md": "# Start\n",
  };
  const old = folderWith("ex-old-", OLD),
    before = snapshot(old);
  detach(old); // the CLI has copied it already: this threw ENOENT on .paperboat/ and the Copy answered 500
  assert.deepEqual(snapshot(old), before, "no byte, mode or time changed, no .paperboat/ made");

  // .paperboat/ with no hub.toml in it is no hub either: as it is
  const bare = folderWith("ex-bare-", {
    ".paperboat/reader.toml": 'title = "t"\n',
    ".paperboat/out/x.json": "{}",
    ...OLD,
  });
  const bareBefore = snapshot(bare);
  detach(bare);
  assert.deepEqual(snapshot(bare), bareBefore);

  // both layouts in the copy: .paperboat/ is detached as always, and the leftover .malachite/ is not part of it
  const both = folderWith("ex-both-", {
    ".paperboat/hub.toml": 'id = "h_newgolden"\nname = "new"\nschema = 3\n',
    ".paperboat/out/x.json": "{}",
    ".paperboat/views/b.toml": 'name = "B"\n',
    ...OLD,
  });
  const leftover = snapshot(path.join(both, ".malachite"));
  detach(both);
  assert.deepEqual(snapshot(path.join(both, ".malachite")), leftover, "the leftover folder is as it was");
  assert.deepEqual(
    fs.readdirSync(path.join(both, ".paperboat")).sort(),
    ["hub.toml", "views"],
    "the machines' files go",
  );
  const conf = fs.readFileSync(path.join(both, ".paperboat", "hub.toml"), "utf8");
  assert.match(conf, /^id = "h_\w+"$/m);
  assert.doesNotMatch(conf, /h_newgolden/, "a new id");
  assert.equal(fs.readFileSync(path.join(both, "start-here.md"), "utf8"), "# Start\n");
});

test("the Hub and History refuse an example's changes themselves, not only the routes", () => {
  const before = snapshot(tank);
  const hub = new Hub(tank),
    history = new History(hub);
  assert.equal(history.ok, false);
  for (const f of [
    () => hub.write("x.md", "x"),
    () => hub.create("", "x"),
    () => hub.mkdir("x"),
    () => hub.rename("start-here.md", "y.md"),
    () => hub.trash("start-here.md"),
    () => hub.seal("start-here.md"),
    () => hub.setProp("start-here.md", "status", "x"),
    () => hub.set("name", "x"),
    () => hub.purge(),
    () => history.restore("abcdef12"),
  ])
    assert.throws(f, /is an example: copy it to change it/);
  hub.log("note.opened", "start-here.md");
  assert.equal(history.save(), null);
  history.pack();
  history.merge();
  assert.ok((hub.events(1)[0] as { action: string }).action === "note.opened", "its log is kept outside it");
  assert.deepEqual(snapshot(tank), before);
});
