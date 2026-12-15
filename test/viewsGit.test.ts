// A hub's own .gitignore must not hide its views (malachite#484), with real Git: the history (Malachite's own, apart
// from the user's) versions `.malachite/hub.toml`, `reader.toml`, `icons.toml` and the view files whatever the hub's
// .gitignore says; the user's own repository is never staged, committed or changed, but for the one line Malachite
// adds to the hub's .gitignore when that keeps the views in Git (and says so); where no added line can help (the whole
// `.malachite/` ignored, or the rule in another file) the views stay in `views/` and work from there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { Hub } from "../server/hub.ts";
import { History } from "../server/history.ts";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-gi-")));
process.env.PAPERBOAT_HOME = tmp();

/** The examples' own .gitignore, byte for byte (paperboat-examples hubs/my-hub/.gitignore). */
const EXAMPLES = [
  "# Malachite keeps only hub.toml in Git; the rest of .malachite/ is per machine",
  "**/.malachite/*",
  "!**/.malachite/hub.toml",
  "*.tmp",
  "out/",
  "golden/build/",
  "",
].join("\n");
const LINE = "!**/.malachite/views/";
const VIEW = (name: string) => `name = "${name}"\nshow = "board"\n`;

/** The user's Git, as the user runs it: its own environment, never Malachite's. */
function ugit(cwd: string, ...args: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  return execFileSync("git", ["-c", "user.name=u", "-c", "user.email=u@example.com", ...args], {
    cwd,
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    encoding: "utf8",
  });
}
let n = 0;
const write = (root: string, files: Record<string, string>) => {
  // each hub its own id: its history is kept by id
  for (const [f, t0] of Object.entries(files)) {
    const t = f === ".malachite/hub.toml" ? t0.replace("h_gi", `h_gi${process.pid}_${++n}`) : t0;
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), t);
  }
};
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), "utf8");
const has = (dir: string, f: string) => fs.existsSync(path.join(dir, f));

const HUB_FILES = {
  ".malachite/hub.toml": 'id = "h_gi"\nname = "gi"\nschema = 3\n',
  ".malachite/reader.toml": 'title = "Reader"\n',
  ".malachite/icons.toml": '"Notes" = "📚"\n',
  "a.md": "# A\n",
  "views/board.toml": VIEW("Board"),
  "views/list.toml": VIEW("List"),
};
/** A hub as 0.7.3 left it, in a repository of the user's: its files committed (the hub's .gitignore saying what is). */
function userHub(o: { ignore?: string | null; above?: string; files?: Record<string, string>; sub?: string } = {}) {
  const top = tmp();
  const root = o.sub ? path.join(top, o.sub) : top;
  ugit(top, "init", "-q", "-b", "main");
  if (o.above !== undefined) write(top, { ".gitignore": o.above });
  if (o.ignore !== null && o.ignore !== undefined) write(root, { ".gitignore": o.ignore });
  write(root, o.files ?? HUB_FILES);
  ugit(top, "add", "-A");
  ugit(top, "commit", "-q", "-m", "the hub as it is");
  return { top, root };
}
/** What the user's repository holds right now, to show nothing in it was staged, committed or stashed. */
const repoState = (top: string) => ({
  head: ugit(top, "rev-parse", "HEAD").trim(),
  index: ugit(top, "ls-files", "-s"),
  log: ugit(top, "log", "--format=%H"),
  stash: ugit(top, "stash", "list"),
  branches: ugit(top, "branch", "--list", "-a"),
});
const status = (top: string) => ugit(top, "status", "--porcelain", "-uall").split("\n").filter(Boolean).sort();
const sorted = (l: string[]) => [...l].sort();
/** Every one of the settings and view files a history version holds. */
async function versioned(h: History, id: string, files: string[]) {
  const got: Record<string, string | null> = {};
  for (const f of files) got[f] = await h.show(id, f);
  return got;
}

test("the examples' .gitignore: the line is added after it, the views move, the history versions them, Git is untouched", async () => {
  const { top, root } = userHub({ ignore: EXAMPLES });
  const before = repoState(top);
  const hub = new Hub(root);
  // the one line, after the rest, which is as it was
  assert.equal(read(root, ".gitignore"), `${EXAMPLES}${LINE}\n`);
  assert.ok(!has(root, "views"), "the views moved");
  assert.equal(read(root, ".malachite/views/board.toml"), VIEW("Board"));
  // the user's Git: nothing staged, committed or stashed; it shows the line, the views gone from views/ and the new place
  assert.deepEqual(repoState(top), before);
  assert.deepEqual(
    status(top),
    sorted([
      " M .gitignore",
      " D views/board.toml",
      " D views/list.toml",
      "?? .malachite/views/board.toml",
      "?? .malachite/views/list.toml",
    ]),
  );
  assert.throws(
    () => ugit(top, "check-ignore", "-q", "--no-index", ".malachite/views/board.toml"),
    { status: 1 },
    "not ignored",
  );
  // the user is told: a log line, and the notice the page shows once
  assert.ok(hub.events().some((e) => "action" in e && e.action === "gitignore.added"));
  const notes = hub.takeNotices();
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /\.gitignore/);
  assert.deepEqual(hub.takeNotices(), [], "said once");
  // Malachite's own history has them, hub.toml, reader.toml and icons.toml too, whatever the .gitignore says
  const h = new History(hub);
  const id = h.save("a version");
  assert.ok(id);
  const got = await versioned(h, id, [
    ".malachite/hub.toml",
    ".malachite/reader.toml",
    ".malachite/icons.toml",
    ".malachite/views/board.toml",
    ".malachite/views/list.toml",
  ]);
  assert.equal(got[".malachite/views/board.toml"], VIEW("Board"));
  assert.equal(got[".malachite/views/list.toml"], VIEW("List"));
  assert.match(got[".malachite/hub.toml"] ?? "", /h_gi\d+_\d+/);
  assert.match(got[".malachite/reader.toml"] ?? "", /Reader/);
  assert.match(got[".malachite/icons.toml"] ?? "", /Notes/);
  // …and what is not versioned stays out: the log, the history, the trash
  assert.equal(await h.show(id, ".malachite/log"), null);
  // a changed view is a version, and Restore brings the view back
  hub.writeView(".malachite/views/board.toml", VIEW("Board 2"));
  const second = h.save("a view changed");
  assert.ok(second);
  assert.equal(await h.show(second, ".malachite/views/board.toml"), VIEW("Board 2"));
  fs.rmSync(path.join(root, ".malachite/views/board.toml"));
  h.save("a view deleted");
  const gone = h.versions().find((v) => v.id === id)!;
  h.restore(gone.id);
  assert.equal(read(root, ".malachite/views/board.toml"), VIEW("Board"), "Restore brought it back");
  // and still nothing of the user's repository was touched by any of it
  assert.deepEqual(repoState(top), before);
});

test("the whole .malachite/ ignored: no line can help, the views stay in views/ and work from there; the history has them", async () => {
  const ignore = "node_modules/\n.malachite/\n";
  const { top, root } = userHub({ ignore });
  const before = repoState(top);
  const hub = new Hub(root);
  assert.equal(read(root, ".gitignore"), ignore, "the file is as it was");
  assert.ok(has(root, "views/board.toml") && has(root, "views/list.toml"), "nothing moved");
  assert.ok(!has(root, ".malachite/views"));
  assert.deepEqual(repoState(top), before);
  assert.deepEqual(status(top), [], "the user's Git sees no change at all");
  assert.deepEqual(hub.takeNotices(), []);
  // they work from there: listed, written, renamed, deleted in views/, and a new one is made there
  assert.deepEqual(
    hub.views().map((v) => v.path),
    ["views/board.toml", "views/list.toml"],
  );
  assert.equal(hub.viewsHome, "views");
  hub.writeView("views/new.toml", VIEW("New"));
  hub.renameView("views/new.toml", "views/newer.toml", "Newer");
  assert.ok(has(root, "views/newer.toml") && !has(root, "views/new.toml"));
  assert.throws(
    () => hub.renameView("views/newer.toml", ".malachite/views/newer.toml", "Newer"),
    /./,
    "never into the ignored place",
  );
  const h = new History(hub);
  const id = h.save("a version");
  assert.ok(id);
  const got = await versioned(h, id, [
    "views/board.toml",
    "views/newer.toml",
    ".malachite/hub.toml",
    ".malachite/reader.toml",
    ".malachite/icons.toml",
  ]);
  assert.equal(got["views/board.toml"], VIEW("Board"));
  assert.equal(got["views/newer.toml"], VIEW("Newer"));
  assert.ok(
    got[".malachite/hub.toml"] && got[".malachite/reader.toml"] && got[".malachite/icons.toml"],
    "the settings are versioned anyway",
  );
  assert.ok(hub.events().some((e) => "action" in e && e.action === "views.kept"));
});

test("a .gitignore above the hub (another file's rule): the views stay in views/, nothing is written outside the hub", async () => {
  const { top, root } = userHub({
    above: "**/.malachite/*\n!**/.malachite/hub.toml\n",
    sub: "work/hub",
    files: Object.fromEntries(Object.entries(HUB_FILES).map(([f, t]) => [f, t])),
  });
  const rootIgnore = read(top, ".gitignore");
  const before = repoState(top);
  const hub = new Hub(root);
  // the hub folder has no .gitignore of its own: the rule is the repository's, which is not Malachite's to change
  assert.ok(!has(root, ".gitignore"));
  assert.equal(read(top, ".gitignore"), rootIgnore);
  assert.ok(has(root, "views/board.toml"), "stayed");
  assert.ok(!has(root, ".malachite/views"));
  assert.deepEqual(repoState(top), before);
  assert.deepEqual(status(top), []);
  const h = new History(hub);
  const id = h.save("a version");
  assert.ok(id);
  assert.equal(await h.show(id, "views/board.toml"), VIEW("Board"));
  assert.ok(await h.show(id, ".malachite/reader.toml"), "reader.toml is versioned although the rule hides it");
  // a rule above the hub with a .gitignore of the hub's own that cannot change it either
  const two = userHub({ above: "**/.malachite/*\n", ignore: "*.tmp\n", sub: "hub2" });
  const hub2 = new Hub(two.root);
  assert.equal(read(two.root, ".gitignore"), "*.tmp\n", "not touched: it is not the rule that hides the folder");
  assert.ok(has(two.root, "views/board.toml"));
  assert.equal(hub2.viewsHome, "views");
});

test("no .gitignore, or no Git repository: the views move, and the history versions them", async () => {
  // a repository with no .gitignore
  const a = userHub({ ignore: null });
  const hubA = new Hub(a.root);
  assert.ok(!has(a.root, ".gitignore"), "none is made");
  assert.ok(!has(a.root, "views") && has(a.root, ".malachite/views/board.toml"));
  assert.deepEqual(hubA.takeNotices(), []);
  const hA = new History(hubA);
  const idA = hA.save("a version");
  assert.ok(idA);
  assert.equal(await hA.show(idA, ".malachite/views/board.toml"), VIEW("Board"));
  // not a repository at all
  const dir = tmp();
  write(dir, HUB_FILES);
  const hubB = new Hub(dir);
  assert.ok(!has(dir, ".gitignore") && !has(dir, ".git"));
  assert.ok(!has(dir, "views") && has(dir, ".malachite/views/list.toml"));
  const hB = new History(hubB);
  const idB = hB.save("a version");
  assert.ok(idB);
  assert.equal(await hB.show(idB, ".malachite/views/list.toml"), VIEW("List"));
  assert.ok(await hB.show(idB, ".malachite/icons.toml"));
});

test("a hub already moved by main (the views in .malachite/views, hidden by its .gitignore) gets the line, and is versioned", async () => {
  const files = Object.fromEntries(
    Object.entries(HUB_FILES)
      .filter(([f]) => !f.startsWith("views/"))
      .concat([
        [".malachite/views/board.toml", VIEW("Board")],
        [".malachite/views/list.toml", VIEW("List")],
      ]),
  );
  const { top, root } = userHub({ ignore: EXAMPLES, files });
  // the user's repo never had the views (the .gitignore hid them): a commit is what they have
  const before = repoState(top);
  const hub = new Hub(root);
  assert.equal(read(root, ".gitignore"), `${EXAMPLES}${LINE}\n`);
  assert.ok(has(root, ".malachite/views/board.toml"));
  assert.deepEqual(repoState(top), before);
  assert.deepEqual(
    status(top),
    [" M .gitignore", "?? .malachite/views/board.toml", "?? .malachite/views/list.toml"].sort(),
  );
  const h = new History(hub);
  const id = h.save("a version");
  assert.ok(id);
  assert.equal(await h.show(id, ".malachite/views/board.toml"), VIEW("Board"));
  // opened again: the line is there, once, and nothing more is said
  assert.equal(hub.takeNotices().length, 1);
  const again = new Hub(root);
  assert.equal(read(root, ".gitignore"), `${EXAMPLES}${LINE}\n`);
  assert.deepEqual(again.takeNotices(), []);
});

test("the line keeps the file as it was: CRLF endings, no final newline, a file that already has it", () => {
  // CRLF
  const crlf = EXAMPLES.replace(/\n/g, "\r\n");
  const a = userHub({ ignore: crlf });
  new Hub(a.root);
  assert.equal(read(a.root, ".gitignore"), `${crlf}${LINE}\r\n`);
  // no newline at the end of the last line
  const bare = "**/.malachite/*\n!**/.malachite/hub.toml";
  const b = userHub({ ignore: bare });
  new Hub(b.root);
  assert.equal(read(b.root, ".gitignore"), `${bare}\n${LINE}\n`);
  // CRLF and no final newline
  const both = "**/.malachite/*\r\n!**/.malachite/hub.toml";
  const c = userHub({ ignore: both });
  new Hub(c.root);
  assert.equal(read(c.root, ".gitignore"), `${both}\r\n${LINE}\r\n`);
  // the bytes before are the same bytes
  assert.ok(fs.readFileSync(path.join(c.root, ".gitignore")).subarray(0, both.length).equals(Buffer.from(both)));
  // a file that has the line already, and a later line that hides the folder again: not added twice, not touched
  const twice = `${EXAMPLES}${LINE}\n.malachite/views/\n`;
  const d = userHub({ ignore: twice });
  const hubD = new Hub(d.root);
  assert.equal(read(d.root, ".gitignore"), twice);
  assert.ok(has(d.root, "views/board.toml"), "stayed: no line can help");
  assert.equal(hubD.viewsHome, "views");
});

test("views already in .malachite/views under a rule no line can change: they stay, new ones go to views/, the history has all", async () => {
  const files = { ...HUB_FILES, ".malachite/views/old.toml": VIEW("Old") } as Record<string, string>;
  delete files["views/board.toml"];
  delete files["views/list.toml"];
  const { top, root } = userHub({ ignore: ".malachite/\n", files });
  const hub = new Hub(root);
  assert.equal(read(root, ".gitignore"), ".malachite/\n");
  assert.equal(hub.viewsHome, "views");
  assert.deepEqual(
    hub.views().map((v) => v.path),
    [".malachite/views/old.toml"],
  );
  hub.writeView("views/fresh.toml", VIEW("Fresh"));
  const h = new History(hub);
  const id = h.save("a version");
  assert.ok(id);
  assert.equal(await h.show(id, ".malachite/views/old.toml"), VIEW("Old"));
  assert.equal(await h.show(id, "views/fresh.toml"), VIEW("Fresh"));
  assert.deepEqual(status(top), ["?? views/fresh.toml"], "Git sees the new view, in the place it does not ignore");
});

// ── where Git can't answer (malachite review of #486): the user may still commit with another client, so only a clear
// "not ignored" (exit 1), or no repository at all, moves the views; any other answer keeps them in views/ ──
const GITIGNORE_AS_IT_WAS = EXAMPLES;
/** A `git` that is not Git: `body` is its shell script; PATH finds it first. Returns what to restore. */
function withGit(body: string | null, run: () => void) {
  const was = process.env.PATH;
  const bin = tmp();
  if (body !== null) {
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${was}`;
  } else process.env.PATH = bin; // no git at all (node itself is run by its full path)
  try {
    run();
  } finally {
    process.env.PATH = was;
  }
}
/** The hub stayed as 0.7.3 left it: the views in views/, its .gitignore untouched, a log line and no notice. */
function stayed(root: string, hub: Hub) {
  assert.equal(read(root, ".gitignore"), GITIGNORE_AS_IT_WAS, "the .gitignore is as it was");
  assert.ok(has(root, "views/board.toml") && has(root, "views/list.toml"), "the views are where they were");
  assert.ok(!has(root, ".malachite/views"), "none moved");
  assert.ok(hub.events().some((e) => "action" in e && e.action === "views.kept"));
  assert.deepEqual(hub.takeNotices(), []);
}

test("Git refuses the folder (exit 128: a .git that is not a repository, dubious ownership): the views stay in views/", () => {
  const { root } = userHub({ ignore: EXAMPLES });
  fs.rmSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git"), "gitdir: /nowhere/at/all\n"); // a .git file Git can't follow
  assert.throws(() => ugit(root, "status"), { status: 128 });
  stayed(root, new Hub(root));
  const { root: r2 } = userHub({ ignore: EXAMPLES });
  withGit('echo "fatal: detected dubious ownership in repository" >&2\nexit 128', () => stayed(r2, new Hub(r2)));
});

test("Git is missing, or is only the Mac's installer stub: the views stay in views/ in a repository", () => {
  const { root } = userHub({ ignore: EXAMPLES });
  withGit(null, () => stayed(root, new Hub(root)));
  const { root: r2 } = userHub({ ignore: EXAMPLES });
  // the stub: every command says no, with exit 1, which `check-ignore` also says for "not ignored"
  withGit('echo "xcode-select: note: no developer tools were found" >&2\nexit 1', () => stayed(r2, new Hub(r2)));
});

test("a Git that times out (no answer): the views stay in views/", () => {
  const { root } = userHub({ ignore: EXAMPLES });
  withGit("kill -KILL $$", () => stayed(root, new Hub(root)));
});

test("a worktree or submodule (.git is a file) is a repository: Git answers, the line is added, the views move", () => {
  const { top } = userHub({ ignore: EXAMPLES });
  const wt = path.join(tmp(), "wt");
  ugit(top, "worktree", "add", "-q", "-b", "side", wt);
  assert.ok(fs.statSync(path.join(wt, ".git")).isFile());
  new Hub(wt);
  assert.equal(read(wt, ".gitignore"), `${EXAMPLES}${LINE}\n`);
  assert.ok(has(wt, ".malachite/views/board.toml") && !has(wt, "views"));
  // and a .git file above the hub, which Git can't follow, is a repository too: no answer, the views stay
  const { top: t2 } = userHub({ ignore: EXAMPLES, sub: "deep/hub" });
  const root2 = path.join(t2, "deep/hub");
  fs.rmSync(path.join(t2, ".git"), { recursive: true });
  fs.writeFileSync(path.join(t2, ".git"), "gitdir: /nowhere\n");
  const hub2 = new Hub(root2);
  assert.ok(has(root2, "views/board.toml") && !has(root2, ".malachite/views"), "a .git file above: unclear, kept");
  assert.ok(hub2.events().some((e) => "action" in e && e.action === "views.kept"));
});

test("a .gitignore that can't be written: the hub opens, the file is as it was, the views stay in views/", {
  skip: process.getuid?.() === 0,
}, () => {
  const { root } = userHub({ ignore: EXAMPLES });
  fs.chmodSync(path.join(root, ".gitignore"), 0o444);
  const hub = new Hub(root);
  stayed(root, hub);
  fs.chmodSync(path.join(root, ".gitignore"), 0o644);
});

test("a .gitignore that can't be read (Git says the hub's own file ignores the views): the hub opens, the views stay in views/", () => {
  const { root } = userHub({ ignore: EXAMPLES });
  fs.rmSync(path.join(root, ".gitignore"));
  fs.mkdirSync(path.join(root, ".gitignore")); // reading it is EISDIR
  const stub = [
    'case "$*" in',
    '  *"rev-parse --is-inside-work-tree"*) echo true; exit 0;;',
    '  *"rev-parse --show-toplevel"*) pwd; exit 0;;',
    '  *"check-ignore -v"*) printf ".gitignore:2:**/.malachite/*\\t.malachite/views/view.toml\\n"; exit 0;;',
    '  *"check-ignore -q"*"-- .malachite") exit 1;;',
    '  *"check-ignore -q"*) exit 0;;',
    "esac",
    "exit 1",
  ].join("\n");
  let hub: Hub | undefined;
  withGit(stub, () => {
    assert.doesNotThrow(() => {
      hub = new Hub(root);
    });
  });
  assert.ok(has(root, "views/board.toml") && !has(root, ".malachite/views"));
  assert.ok(hub?.events().some((e) => "action" in e && e.action === "views.kept"));
  assert.deepEqual(hub?.takeNotices(), []);
});

test("the line is taken back by cutting the file to its old length: the user's bytes are never written again (full disk)", () => {
  for (const [name, text] of [
    ["with a final newline", EXAMPLES],
    ["without one", EXAMPLES.trimEnd()],
    ["CRLF", EXAMPLES.replace(/\n/g, "\r\n")],
  ] as const) {
    const { root } = userHub({ ignore: text });
    const own = path.join(root, ".gitignore");
    // a Git that says the rule is the hub's file, and that the line (once added) did not help
    const stub = [
      'case "$*" in',
      '  *"rev-parse --is-inside-work-tree"*) echo true; exit 0;;',
      '  *"rev-parse --show-toplevel"*) pwd; exit 0;;',
      '  *"check-ignore -v"*) printf ".gitignore:2:**/.malachite/*\\t.malachite/views/view.toml\\n"; exit 0;;',
      '  *"check-ignore -q"*"-- .malachite") exit 1;;',
      '  *"check-ignore -q"*) exit 0;;',
      "esac",
      "exit 1",
    ].join("\n");
    // a full disk: a write that opens the file for writing empties it first, and then fails
    const real = fs.writeFileSync;
    const write = mock.method(fs, "writeFileSync", (...a: Parameters<typeof fs.writeFileSync>) => {
      // an append (the line) goes through; a rewrite of the file is what a full disk cuts short
      if (String(a[0]) !== own || (a[2] as { flag?: string } | undefined)?.flag === "a") return real(...a);
      fs.truncateSync(own, 0);
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    });
    const cut = mock.method(fs, "truncateSync");
    let hub: Hub | undefined;
    try {
      withGit(stub, () => {
        hub = new Hub(root);
      });
    } finally {
      write.mock.restore();
      cut.mock.restore();
    }
    assert.equal(read(root, ".gitignore"), text, `${name}: the file is as it was, every byte`);
    assert.equal(
      write.mock.calls.filter(
        (c) => String(c.arguments[0]) === own && (c.arguments[2] as { flag?: string } | undefined)?.flag !== "a",
      ).length,
      0,
      `${name}: the file is not written again`,
    );
    assert.ok(
      cut.mock.calls.some((c) => String(c.arguments[0]) === own && c.arguments[1] === Buffer.byteLength(text)),
      `${name}: cut to its old length`,
    );
    assert.ok(has(root, "views/board.toml") && !has(root, ".malachite/views"));
    assert.ok(hub?.events().some((e) => "action" in e && e.action === "views.kept"));
  }
});
