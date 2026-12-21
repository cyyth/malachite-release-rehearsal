import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { describe, History } from "../server/history.ts";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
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

test("saves are versions with words; Restore brings a file back and keeps the current one", () =>
  on(tmp("pb-"), "lab", () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub);
    assert.ok(!fs.existsSync(path.join(hub.root, ".git")), "no Git folder in the hub");
    fs.writeFileSync(path.join(hub.root, "a.md"), "one\n");
    assert.ok(h.save());
    assert.equal(h.save(), null, "nothing changed: no version");
    fs.writeFileSync(path.join(hub.root, "a.md"), "two\n");
    h.save();
    const [now, first] = h.versions("a.md");
    assert.equal(now.what, "Edited", "a file's versions in its own words");
    assert.equal(h.versions()[0].what, "Edited a.md");
    h.restore(first.id, "a.md");
    assert.equal(fs.readFileSync(path.join(hub.root, "a.md"), "utf8"), "one\n");
    assert.equal(h.versions("a.md").length, 3, "the restore is a version too");
    fs.mkdirSync(path.join(hub.root, ".paperboat", "out"), { recursive: true });
    fs.writeFileSync(path.join(hub.root, ".paperboat", "out", "x.json"), "{}");
    assert.equal(h.save(), null, "Malachite's own files are not versioned");
  }));

test("two machines: the files come by the sync, each one's bundle brings its past", () => {
  const a = tmp("hub-a-"),
    homeA = tmp("pb-a-"),
    homeB = tmp("pb-b-");
  on(homeA, "desk", () => {
    const h = new History(new Hub(a));
    fs.writeFileSync(path.join(a, "a.md"), "from the desk\n");
    h.save();
    h.pack();
  });
  const b = tmp("hub-b-");
  fs.cpSync(a, b, { recursive: true }); // the sync
  let added = "";
  on(homeB, "laptop", () => {
    const h = new History(new Hub(b));
    assert.deepEqual(h.merge(), ["desk"]);
    assert.equal(h.versions("a.md").length, 1, "the desk's past is here");
    fs.writeFileSync(path.join(b, "b.md"), "from the laptop\n");
    added = h.save()!;
    h.pack();
  });
  fs.cpSync(path.join(b, ".paperboat", "history"), path.join(a, ".paperboat", "history"), { recursive: true });
  fs.copyFileSync(path.join(b, "b.md"), path.join(a, "b.md"));
  on(homeA, "desk", () => {
    const h = new History(new Hub(a));
    assert.deepEqual(h.merge(), ["laptop"]);
    assert.ok(
      h.versions("b.md").some((v) => v.id === added),
      "the laptop's past is here",
    );
    assert.equal(h.versions("a.md").length, 1);
    assert.equal(fs.readFileSync(path.join(a, "b.md"), "utf8"), "from the laptop\n", "the files stay as they are");
  });
});

test("two machines: the list holds every version of both, newest first, for the hub, a folder and a note", () => {
  const a = tmp("hub-a-"),
    homeA = tmp("pb-a-"),
    homeB = tmp("pb-b-"),
    b = tmp("hub-b-");
  const dates = ["GIT_AUTHOR_DATE", "GIT_COMMITTER_DATE"],
    was = dates.map((k) => process.env[k]);
  const at = (time: string) => dates.forEach((k) => (process.env[k] = `2026-12-01T${time}:00Z`));
  let minute = 0;
  /** A version of `rel` of the hub at `root`, a minute after the one before. */
  const saved = (h: History, root: string, rel: string, text: string) => {
    at(`10:0${++minute}`);
    fs.mkdirSync(path.join(root, "notes"), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
    assert.ok(h.save());
  };
  try {
    on(homeA, "desk", () => {
      const h = new History(new Hub(a));
      saved(h, a, "notes/a.md", "from the desk\n");
      h.pack();
    });
    fs.cpSync(a, b, { recursive: true }); // the sync
    on(homeB, "laptop", () => {
      const h = new History(new Hub(b));
      h.merge();
      saved(h, b, "notes/b.md", "from the laptop\n");
      saved(h, b, "notes/a.md", "edited on the laptop\n");
      h.pack();
    });
    on(homeA, "desk", () => saved(new History(new Hub(a)), a, "top.md", "the desk, meanwhile\n"));
    fs.cpSync(path.join(b, ".paperboat", "history"), path.join(a, ".paperboat", "history"), { recursive: true });
    for (const rel of ["notes/a.md", "notes/b.md"]) fs.copyFileSync(path.join(b, rel), path.join(a, rel));
    on(homeA, "desk", () => {
      at("11:00");
      const h = new History(new Hub(a));
      assert.deepEqual(h.merge(), ["laptop"]);
      // each version's minute after ten, the merge's own "Changes on this machine" (11:00) left aside
      const minutes = (rel: string) =>
        h
          .versions(rel)
          .filter((v) => !v.time.startsWith("2026-12-01T11"))
          .map((v) => Number(v.time.slice(14, 16)));
      assert.deepEqual(minutes(""), [4, 3, 2, 1], "the whole hub");
      assert.deepEqual(minutes("notes"), [3, 2, 1], "a folder");
      assert.deepEqual(minutes("notes/a.md"), [3, 1], "a note");
      assert.deepEqual(minutes("notes/b.md"), [2]);
    });
  } finally {
    dates.forEach((k, i) => (was[i] === undefined ? delete process.env[k] : (process.env[k] = was[i])));
  }
});

test("changes in words", () => {
  assert.equal(describe(["A  notes/a.md"]), "Added notes/a.md");
  assert.equal(describe(["R  a.md -> b/a.md"]), "Moved a.md to b/a.md");
  assert.equal(
    describe(["M  x/1.csv", "M  x/2.csv", "M  x/3.csv", "M  x/4.csv"]),
    "Edited 4 files: 1.csv, 2.csv, 3.csv, …",
  );
  assert.equal(describe(["A  a", "D  b"]), "Changed 2 files: a, b");
  assert.equal(describe(["M  log/2026-11.jsonl", "M  notes/a.md"]), "Edited notes/a.md", "the log is not news");
});

test("a new hub doesn't version what apps export into an out/ folder, until out/ leaves its ignore", () =>
  on(tmp("pb-"), "lab", () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub);
    for (const f of ["model/M.mo", "model/out/M.fmu", "out/run.csv"]) {
      fs.mkdirSync(path.dirname(path.join(hub.root, f)), { recursive: true });
      fs.writeFileSync(path.join(hub.root, f), "x");
    }
    h.excludes();
    h.save();
    const tracked = () =>
      execFileSync("git", ["ls-files"], {
        env: { ...process.env, GIT_DIR: h.gitDir, GIT_WORK_TREE: hub.root },
        cwd: hub.root,
        encoding: "utf8",
      })
        .split("\n")
        .filter(Boolean);
    assert.deepEqual(tracked(), [".paperboat/hub.toml", "model/M.mo"]);
    hub.set("ignore", ".paperboat/out/ *.tmp");
    h.excludes();
    h.save();
    assert.deepEqual(tracked(), [".paperboat/hub.toml", "model/M.mo", "model/out/M.fmu", "out/run.csv"]);
  }));

test("what no tree shows is not versioned, even what was before", () =>
  on(tmp("pb-"), "lab", () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub);
    fs.writeFileSync(path.join(hub.root, "a.md"), "one\n");
    fs.mkdirSync(path.join(hub.root, ".julix"));
    fs.writeFileSync(path.join(hub.root, ".julix", "fig.png"), "png");
    h.save();
    const tracked = () =>
      execFileSync("git", ["ls-files"], {
        env: { ...process.env, GIT_DIR: h.gitDir, GIT_WORK_TREE: hub.root },
        cwd: hub.root,
        encoding: "utf8",
      })
        .split("\n")
        .filter(Boolean);
    assert.deepEqual(tracked(), [".paperboat/hub.toml", "a.md"]);
    hub.set("ignore", "*.csv");
    h.excludes();
    fs.writeFileSync(path.join(hub.root, "b.csv"), "x");
    execFileSync("git", ["add", "-f", "b.csv"], {
      env: { ...process.env, GIT_DIR: h.gitDir, GIT_WORK_TREE: hub.root },
      cwd: hub.root,
    });
    h.save();
    assert.deepEqual(
      tracked(),
      [".paperboat/hub.toml", "a.md"],
      "a file versioned before it was ignored leaves the history",
    );
    assert.ok(fs.existsSync(path.join(hub.root, "b.csv")), "and stays on disk");
  }));

test("a history made before the settings moved to .paperboat/ takes the new list when the hub opens, and keeps its past", () =>
  on(tmp("pb-"), "lab", () => {
    const root = tmp("hub-");
    const g = (h: History) => ({ GIT_DIR: h.gitDir, GIT_WORK_TREE: root });
    const git = (h: History, ...args: string[]) =>
      execFileSync("git", args, { env: { ...process.env, ...g(h) }, cwd: root, encoding: "utf8" });
    const tracked = (h: History) => git(h, "ls-files").split("\n").filter(Boolean);
    const at = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    // the hub as it was in 0.13.0: its settings in `.malachite/`, and the history's own list naming that folder
    const first = new History(new Hub(root));
    const old = [
      ".*",
      "!/.malachite/",
      "/.malachite/*",
      "!/.malachite/hub.toml",
      "!/.malachite/reader.toml",
      "!/.malachite/icons.toml",
      "!/.malachite/views/",
      "/.malachite/views/*",
      "!/.malachite/views/*.toml",
      "*.tmp",
    ];
    fs.writeFileSync(path.join(first.gitDir, "info", "exclude"), old.join("\n") + "\n");
    const config = fs.readFileSync(path.join(root, ".paperboat", "hub.toml"), "utf8");
    fs.rmSync(path.join(root, ".paperboat"), { recursive: true });
    at("a.md", "one\n");
    at(".malachite/hub.toml", config);
    at(".malachite/reader.toml", 'title = "Lab"\n');
    at(".malachite/icons.toml", '"notes" = "📓"\n');
    at(".malachite/views/board.toml", 'name = "Board"\n');
    at(".malachite/history/lab.bundle", "bundle");
    at(".malachite/trash/t1/a.md", "gone\n");
    git(first, "add", "-A");
    git(first, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "As 0.13.0 left it");
    assert.deepEqual(tracked(first), [
      ".malachite/hub.toml",
      ".malachite/icons.toml",
      ".malachite/reader.toml",
      ".malachite/views/board.toml",
      "a.md",
    ]);
    // the folder renamed by hand, as the owner did; the history is the one that was there
    fs.renameSync(path.join(root, ".malachite"), path.join(root, ".paperboat"));
    const h = new History(new Hub(root));
    assert.equal(h.gitDir, first.gitDir, "the same history, not a new one");
    const list = fs.readFileSync(path.join(h.gitDir, "info", "exclude"), "utf8");
    assert.ok(!list.includes(".malachite"), "the list no longer names the old folder");
    for (const line of ["!/.paperboat/hub.toml", "!/.paperboat/reader.toml", "!/.paperboat/icons.toml"])
      assert.ok(list.split("\n").includes(line), line);
    assert.ok(h.save(), "the rename is a version");
    assert.deepEqual(tracked(h), [
      ".paperboat/hub.toml",
      ".paperboat/icons.toml",
      ".paperboat/reader.toml",
      ".paperboat/views/board.toml",
      "a.md",
    ]);
    assert.equal(git(h, "status", "--porcelain").trim(), "", "nothing shows as deleted, nothing is left out");
    assert.equal(h.versions().length, 2, "the version of before is still there");
    assert.equal(h.versions()[1].what, "As 0.13.0 left it");
    // what the hub's own folder holds besides them stays out: history bundles, trash, log, serving.pid, outputs
    at(".paperboat/log/lab/2026-12.jsonl", "{}\n");
    at(".paperboat/serving.pid", "1");
    at(".paperboat/out/x.json", "{}");
    at(".paperboat/views/draft.tmp", "x");
    assert.equal(h.save(), null, "none of them is a version");
    assert.deepEqual(tracked(h), [
      ".paperboat/hub.toml",
      ".paperboat/icons.toml",
      ".paperboat/reader.toml",
      ".paperboat/views/board.toml",
      "a.md",
    ]);
    // and an edit of a setting goes on in it
    at(".paperboat/views/board.toml", 'name = "Board"\nshow = "board"\n');
    assert.ok(h.save(), "a view's edit is a version");
    assert.equal(h.versions().length, 3);
    assert.equal(h.last(".paperboat/views/board.toml")?.toString(), 'name = "Board"\nshow = "board"\n');
  }));

test("renames: each old path to where it went last, from the history", () =>
  on(tmp("pb-"), "lab", () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub),
      f = (p: string) => path.join(hub.root, p);
    assert.deepEqual([...h.renames()], [], "no versions: none");
    fs.mkdirSync(f("stations"));
    fs.writeFileSync(f("stations/wiring.md"), "# Wiring\n\nHow the blocks are wired, port by port.\n");
    fs.writeFileSync(f("a b.md"), "# A note with a space in its name, long enough to be found again\n");
    h.save();
    fs.renameSync(f("stations/wiring.md"), f("stations/wiring-a-station.md"));
    fs.renameSync(f("a b.md"), f("c d.md"));
    h.save();
    fs.renameSync(f("stations/wiring-a-station.md"), f("stations/wiring-blocks.md"));
    h.save();
    assert.deepEqual(Object.fromEntries(h.renames()), {
      "stations/wiring.md": "stations/wiring-blocks.md",
      "stations/wiring-a-station.md": "stations/wiring-blocks.md",
      "a b.md": "c d.md",
    });
  }));

test("a version's file: its text then, null before it was added, never outside the hub", async () =>
  on(tmp("pb-"), "lab", async () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub),
      f = (p: string) => path.join(hub.root, p);
    fs.mkdirSync(f("notes"));
    fs.writeFileSync(f("a.md"), "one\n");
    const first = h.save();
    fs.writeFileSync(f("a.md"), "two\n");
    fs.writeFileSync(f("notes/b.md"), "new\n");
    fs.writeFileSync(f("pic.png"), Buffer.from([0x89, 0x50, 0, 0]));
    const second = h.save();
    assert.equal(await h.show(first!, "a.md"), "one\n");
    assert.equal(await h.show(second!, "a.md"), "two\n");
    assert.equal(await h.show(first!, "notes/b.md"), null, "not there yet");
    assert.equal(await h.show(first!, "notes"), null, "a folder is no file");
    assert.equal(await h.show(first!, "pic.png"), null, "not text");
    assert.equal(await h.show(first!, "missing.md"), null);
    assert.equal(await h.isFileAt(first!, "a.md"), true);
    assert.equal(await h.isFileAt(first!, "notes"), false);
    for (const out of ["../outside.md", "notes/../../outside.md", ".."])
      await assert.rejects(h.show(first!, out), /outside the hub/, out);
    await assert.rejects(h.show(first!, ""), /bad path/);
    await assert.rejects(h.show("not-a-version", "a.md"), /no version/);
  }));

test("what changed since a version, by the files on disk: one file, a folder, the hub", async () =>
  on(tmp("pb-"), "lab", async () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub),
      f = (p: string) => path.join(hub.root, p);
    fs.mkdirSync(f("notes"));
    fs.mkdirSync(f("data"));
    fs.writeFileSync(f("a.md"), "one\ntwo\n");
    fs.writeFileSync(f("notes/b.md"), "b\n");
    fs.writeFileSync(f("notes/gone.md"), "gone\n");
    fs.writeFileSync(f("data/keep.csv"), "x\n");
    const id = h.save()!;
    assert.deepEqual(await h.diffSummary(id), [], "nothing changed yet");
    fs.writeFileSync(f("a.md"), "one\ntwo\nthree\nfour\n");
    fs.writeFileSync(f("notes/b.md"), "bee\nb\n");
    fs.rmSync(f("notes/gone.md"));
    fs.writeFileSync(f("notes/new.md"), "new\n");
    fs.writeFileSync(f("data/keep.csv"), "x\ny\n");
    fs.mkdirSync(f(".paperboat/out"), { recursive: true });
    fs.writeFileSync(f(".paperboat/out/x.json"), "{}");
    fs.writeFileSync(f("scratch.tmp"), "tmp");
    assert.deepEqual(await h.diffSummary(id, "a.md"), [{ path: "a.md", status: "modified", added: 2, removed: 0 }]);
    assert.deepEqual(await h.diffSummary(id, "notes"), [
      { path: "notes/b.md", status: "modified", added: 1, removed: 0 },
      { path: "notes/gone.md", status: "deleted", added: 0, removed: 1 },
      { path: "notes/new.md", status: "added", added: 1, removed: 0 },
    ]);
    assert.deepEqual(await h.diffSummary(id), [
      { path: "a.md", status: "modified", added: 2, removed: 0 },
      { path: "data/keep.csv", status: "modified", added: 1, removed: 0 },
      { path: "notes/b.md", status: "modified", added: 1, removed: 0 },
      { path: "notes/gone.md", status: "deleted", added: 0, removed: 1 },
      { path: "notes/new.md", status: "added", added: 1, removed: 0 },
    ]);
    assert.deepEqual(await h.diffSummary(id, "notes/b.md"), [
      { path: "notes/b.md", status: "modified", added: 1, removed: 0 },
    ]);
    assert.deepEqual(await h.diffSummary(id, "data"), [
      { path: "data/keep.csv", status: "modified", added: 1, removed: 0 },
    ]);
    await assert.rejects(h.diffSummary(id, "../elsewhere"), /outside the hub/);
    await assert.rejects(h.diffSummary("nope", ""), /no version/);
    // the hub's own index is left as it was: the next save is one version of everything
    assert.equal(h.save(), h.versions()[0].id);
    assert.equal(fs.existsSync(path.join(h.gitDir, "index.lock")), false);
  }));

test("the API: a version diff, a checkpoint, and versions that wait for the files to be still", async () =>
  on(tmp("pb-api-"), "lab", async () => {
    const dir = tmp("hub-api-");
    const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false), undefined, {
      historyIdleMs: 800,
    });
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as import("node:net").AddressInfo).port;
    const get = (url: string) =>
      fetch(`http://127.0.0.1:${port}${url}`).then(async (r) => ({ status: r.status, json: await r.json() }));
    const post = (url: string, body: object) =>
      fetch(`http://127.0.0.1:${port}${url}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, json: await r.json() }));
    const versions = async () => (await get("/api/versions")).json.versions as { id: string; what: string }[];
    /** Waits for the versions to be `n`, or fails after a while. */
    const until = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        const v = await versions();
        if (v.length === n) return v;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`never ${n} versions: ${JSON.stringify(await versions())}`);
    };
    try {
      const [first] = await versions();
      assert.ok(first, "the hub's first version");
      // two changes in a burst: one version, once the files have been still (and none sooner)
      fs.writeFileSync(path.join(dir, "a.md"), "one\n");
      fs.writeFileSync(path.join(dir, "b.md"), "bee\n");
      assert.equal((await versions()).length, 1, "not while the files are changing");
      const two = await until(2);
      await new Promise((r) => setTimeout(r, 600));
      assert.equal((await versions()).length, 2, "the burst is one version");
      assert.match(two[0].what, /^Added 2 files: /);
      // a checkpoint makes the version at once, without waiting
      fs.writeFileSync(path.join(dir, "a.md"), "one\ntwo\n");
      const c = await post("/api/versions/checkpoint", {});
      assert.equal(c.status, 200);
      assert.equal(c.json.id, (await versions())[0].id);
      assert.equal((await versions()).length, 3);
      assert.deepEqual((await post("/api/versions/checkpoint", {})).json, { id: null }, "nothing changed: no version");
      // what a version would bring back: one file
      fs.writeFileSync(path.join(dir, "a.md"), "one\ntwo\nthree\n");
      fs.writeFileSync(path.join(dir, "notes.md"), "new\n");
      const one = await get(`/api/version-diff?id=${first.id}&path=a.md`);
      assert.equal(one.status, 200, JSON.stringify(one.json));
      assert.deepEqual(one.json, {
        id: first.id,
        path: "a.md",
        before: null,
        after: "one\ntwo\nthree\n",
        files: [{ path: "a.md", status: "added", added: 3, removed: 0 }],
      });
      const c3 = (await versions())[0].id; // the checkpoint's version, made before the last edits
      const d = await get(`/api/version-diff?id=${c3}&path=a.md`);
      assert.deepEqual(d.json, {
        id: c3,
        path: "a.md",
        before: "one\ntwo\n",
        after: "one\ntwo\nthree\n",
        files: [{ path: "a.md", status: "modified", added: 1, removed: 0 }],
      });
      // the whole hub: every changed file, and the first changed one that is text on both sides
      const all = await get(`/api/version-diff?id=${c3}`);
      assert.equal(all.status, 200, JSON.stringify(all.json));
      assert.deepEqual(all.json.files, [
        { path: "a.md", status: "modified", added: 1, removed: 0 },
        { path: "notes.md", status: "added", added: 1, removed: 0 },
      ]);
      assert.deepEqual([all.json.path, all.json.before, all.json.after], ["", "one\ntwo\n", "one\ntwo\nthree\n"]);
      // a folder, and refusals
      const folder = await get(`/api/version-diff?id=${c3}&path=.`);
      assert.deepEqual(folder.json.files, all.json.files);
      assert.equal((await get(`/api/version-diff?id=zzz`)).status, 400);
      assert.equal((await get(`/api/version-diff`)).status, 400);
      assert.equal((await get(`/api/version-diff?id=${c3}&path=../outside.md`)).status, 400);
      // Restore with edits that were not a version yet: they become one, then the old file comes back
      const r = await post("/api/versions/restore", { id: c3, path: "a.md" });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(fs.readFileSync(path.join(dir, "a.md"), "utf8"), "one\ntwo\n");
      const mine = (await get("/api/versions?path=a.md")).json.versions as { id: string; what: string }[];
      assert.deepEqual(
        mine.slice(0, 2).map((v) => v.what),
        ["Restored from " + mine[0].what.split(" from ").pop(), "Edited"],
      );
      const lost = await get(`/api/version-diff?id=${mine[1].id}&path=a.md`);
      assert.deepEqual(
        [lost.json.before, lost.json.after],
        ["one\ntwo\nthree\n", "one\ntwo\n"],
        "the edits are kept in a version of their own",
      );
      assert.equal(fs.readFileSync(path.join(dir, "notes.md"), "utf8"), "new\n", "and the other file stays");
    } finally {
      await new Promise((r) => server.close(r));
    }
  }));

test("Restore of many files reads them in batches, each file whole, with the line endings Git is set to", () =>
  on(tmp("pb-"), "lab", () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub),
      at = (i: number) => path.join(hub.root, "many", `${i}.txt`),
      names = [...Array(450).keys()];
    fs.mkdirSync(path.join(hub.root, "many"));
    for (const i of names) fs.writeFileSync(at(i), `file ${i}\nsecond line\n`);
    fs.writeFileSync(path.join(hub.root, "many", "empty.txt"), "");
    const first = h.save() as string;
    for (const i of names) fs.writeFileSync(at(i), "changed\n");
    fs.writeFileSync(path.join(hub.root, "many", "empty.txt"), "not empty\n");
    // Git writes CRLF on a checkout: what it hands over is longer than what it keeps
    const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "true" };
    Object.assign(process.env, env);
    try {
      h.restore(first, "many");
    } finally {
      for (const k of Object.keys(env)) delete process.env[k];
    }
    for (const i of names) assert.equal(fs.readFileSync(at(i), "utf8"), `file ${i}\r\nsecond line\r\n`);
    assert.equal(fs.readFileSync(path.join(hub.root, "many", "empty.txt"), "utf8"), "");
  }));

test("a file's path is a name to Git, never a pattern: Restore and Versions take that file only", () =>
  on(tmp("pb-"), "lab", () => {
    const hub = new Hub(tmp("hub-")),
      h = new History(hub),
      // Windows has no ":" in a name
      odd = ["[g]lob.md", ...(process.platform === "win32" ? [] : [":(top).md", "a*.md"])],
      all = [...odd, "glob.md", "ab.md"],
      read = (f: string) => fs.readFileSync(path.join(hub.root, f), "utf8");
    for (const f of all) fs.writeFileSync(path.join(hub.root, f), "one\n");
    const first = h.save() as string;
    for (const f of all) fs.writeFileSync(path.join(hub.root, f), "two\n");
    h.save();
    for (const f of odd) {
      h.restore(first, f);
      assert.equal(read(f), "one\n", f);
      assert.equal(h.versions(f).length, 3, f);
      assert.equal(read("glob.md"), "two\n", f);
      assert.equal(read("ab.md"), "two\n", f);
    }
  }));

test("two histories with no version in common (each machine began before the other's came) open in the app's server", async () => {
  const a = tmp("hub-a-"),
    b = tmp("hub-b-"),
    homeA = tmp("pb-a-"),
    homeB = tmp("pb-b-");
  fs.mkdirSync(path.join(a, ".paperboat"));
  fs.writeFileSync(path.join(a, ".paperboat", "hub.toml"), 'schema = 1\nid = "h_apart"\nname = "Apart"\n');
  fs.cpSync(a, b, { recursive: true }); // synced before either machine had a version
  for (const [home, machine, dir, file] of [
    [homeA, "desk", a, "desk.md"],
    [homeB, "laptop", b, "laptop.md"],
  ])
    on(home, machine, () => {
      const h = new History(new Hub(dir));
      fs.writeFileSync(path.join(dir, file), `from the ${machine}\n`);
      h.save();
      h.pack();
    });
  // the sync brings the laptop's bundle and its file to the desk
  fs.cpSync(path.join(b, ".paperboat", "history"), path.join(a, ".paperboat", "history"), { recursive: true });
  fs.copyFileSync(path.join(b, "laptop.md"), path.join(a, "laptop.md"));
  const was = [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] as const;
  process.env.PAPERBOAT_HOME = homeA;
  process.env.MALACHITE_MACHINE = "desk";
  try {
    for (const open of ["first", "again"]) {
      const { server } = serve(a, 0, new Control(path.join(homeA, "none.sock"), false));
      try {
        await new Promise((r) => server.once("listening", r));
        const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/versions`;
        const { versions } = (await (await fetch(at)).json()) as { versions: unknown[] };
        assert.ok(versions.length, `${open}: the hub is open, with its versions`);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }
    // the laptop's past is in this one now: nothing of it is new
    assert.deepEqual(new History(new Hub(a)).merge(), []);
    for (const f of ["desk.md", "laptop.md"]) assert.ok(fs.existsSync(path.join(a, f)), f);
  } finally {
    [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] = was as [string, string];
  }
});
