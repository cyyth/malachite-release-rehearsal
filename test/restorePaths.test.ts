// Restore writes a version's files itself, and a version can come with another machine's bundle: a path that leads out
// of the hub, into a .git folder or to another file on some system refuses the whole Restore, and no link leads a write
// out. The versions are made here with Git's plumbing; nothing in them is run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { History, safePath } from "../server/history.ts";
import { Hub } from "../server/hub.ts";
import { tempDir } from "./browser.ts";

type Entry = { mode: "100644" | "100755" | "120000" | "40000"; name: string; sha: string };
type Plumbing = {
  blob: (text: string) => string;
  tree: (entries: Entry[]) => string;
  /** `path` as nested trees, one per part, holding `text`. */
  nest: (path: string, text?: string, mode?: Entry["mode"]) => Entry;
};

/** A hub with `a.md`, a file outside it, and versions made by hand: each of `versions` is one commit of the root
 *  entries it returns. They are written into the hub's own history; with `bundle`, they come as another machine's
 *  bundle, merged in as the hub opens. `run` gets the hub's History and the commits' ids. */
function withVersions(
  versions: ((git: Plumbing) => Entry[])[],
  run: (at: { hub: string; outside: string; history: History; ids: string[] }) => void,
  { bundle = false, newest = false } = {},
) {
  const tmp = tempDir("mlc-paths-"),
    hub = path.join(tmp, "hub"),
    outside = path.join(tmp, "outside");
  const was = [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] as const;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  process.env.MALACHITE_MACHINE = "lab";
  try {
    fs.mkdirSync(hub);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(hub, "a.md"), "now\n");
    fs.writeFileSync(path.join(outside, "diary.md"), "private\n");
    let history: History | undefined,
      dir = path.join(tmp, "other.git");
    if (!bundle) {
      history = new History(new Hub(hub));
      history.save();
      dir = history.gitDir;
    }
    const git = (args: string[], input?: Buffer | string) =>
      execFileSync("git", args, {
        input,
        env: {
          ...process.env,
          GIT_DIR: dir,
          GIT_AUTHOR_NAME: "other",
          GIT_AUTHOR_EMAIL: "other@other",
          GIT_COMMITTER_NAME: "other",
          GIT_COMMITTER_EMAIL: "other@other",
        },
      })
        .toString()
        .trim();
    if (bundle) git(["init", "-q", "--bare", "-b", "main"]);
    const blob = (text: string) => git(["hash-object", "-w", "--stdin"], text);
    // --literally: a tree no Git command would make, in the order Git sorts one
    const tree = (entries: Entry[]) => {
      const key = (e: Entry) => Buffer.from(e.mode === "40000" ? `${e.name}/` : e.name);
      const body = [...entries]
        .sort((a, b) => Buffer.compare(key(a), key(b)))
        .map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.sha, "hex")]));
      return git(["hash-object", "-w", "-t", "tree", "--literally", "--stdin"], Buffer.concat(body));
    };
    const nest = (p: string, text = "from the version\n", mode: Entry["mode"] = "100644"): Entry => {
      const parts = p.split("/");
      let entry: Entry = { mode, name: parts.pop()!, sha: blob(text) };
      for (const name of parts.reverse()) entry = { mode: "40000", name, sha: tree([entry]) };
      return entry;
    };
    const ids: string[] = [];
    for (const [i, root] of versions.entries()) {
      const top = tree(root({ blob, tree, nest }));
      ids.push(git(["commit-tree", top, ...(i ? ["-p", ids[i - 1]] : []), "-m", `version ${i}`]));
    }
    if (!history) {
      // the newest one is an ordinary version, the hub opens on it and the others are its past; or (`newest`) it is
      // the last of those given
      const now = () => git(["commit-tree", tree([nest("a.md", "now\n")]), "-p", ids.at(-1) as string, "-m", "now"]);
      const last = newest ? (ids.at(-1) as string) : now();
      git(["update-ref", "refs/heads/main", last]);
      fs.mkdirSync(path.join(hub, ".paperboat", "history"), { recursive: true });
      git(["bundle", "create", "-q", path.join(hub, ".paperboat", "history", "other.bundle"), "main"]);
      history = new History(new Hub(hub));
      assert.deepEqual(history.merge(), ["other"]);
    }
    run({ hub, outside, history, ids });
  } finally {
    [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] = was as [string, string];
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Every file and link under `dir` with what it holds, but Malachite's own folder. */
function held(dir: string, under = ""): string[] {
  return fs
    .readdirSync(path.join(dir, under), { withFileTypes: true })
    .filter((d) => under || d.name !== ".paperboat")
    .flatMap((d) => {
      const rel = under ? `${under}/${d.name}` : d.name,
        abs = path.join(dir, rel);
      if (d.isDirectory()) return [`${rel}/`, ...held(dir, rel)];
      return [`${rel}: ${d.isSymbolicLink() ? `-> ${fs.readlinkSync(abs)}` : fs.readFileSync(abs, "utf8")}`];
    })
    .sort();
}

/** Paths no version may hold: what Git itself refuses, and what another system reads as `.git` or somewhere else. */
const UNSAFE: [string, (git: Plumbing) => Entry][] = [
  ["a way out through ..", (g) => g.nest("sub/../../outside/diary.md")],
  ["the same as one name", (g) => ({ ...g.nest("x"), name: "sub/../../outside/diary.md" })],
  ["an absolute path", (g) => ({ ...g.nest("x"), name: "/tmp/mlc-absolute" })],
  ["an empty part", (g) => ({ mode: "40000", name: "sub", sha: g.tree([{ ...g.nest("x"), name: "" }]) })],
  ["a . part", (g) => g.nest("sub/./x")],
  [".git", (g) => g.nest(".git/hooks/pre-commit", "#!/bin/sh\n", "100755")],
  [".GIT", (g) => g.nest(".GIT/config")],
  ["git~1", (g) => g.nest("git~1/config")],
  [".git and a dot", (g) => g.nest(".git./config")],
  [".git and a space", (g) => g.nest(".git /config")],
  [".git as an NTFS stream", (g) => g.nest(".git::$INDEX_ALLOCATION/config")],
  [".git with a character macOS ignores", (g) => g.nest(".g\u200cit/config")],
  [".. with a character macOS ignores", (g) => g.nest("sub/.\u200c./x")],
  [
    "a link in Malachite's own folder",
    (g) => ({ mode: "40000", name: ".paperboat", sha: g.tree([g.nest("trash", "../../outside", "120000")]) }),
  ],
  ["Malachite's own folder as a link", (g) => g.nest(".Paperboat", "../outside", "120000")],
];

/** Names only Windows reads as another: refused there, ordinary files anywhere else. */
const WINDOWS_ONLY = [
  "sub\\..\\..\\outside\\diary.md",
  "C:/x",
  "C:x",
  "A: notes.md",
  "sub./x",
  "sub /x",
  ".. /x",
  ".../x",
  "x.",
];

test("Windows's own rules: a drive letter, a backslash, an end in a dot or a space", () => {
  for (const rel of WINDOWS_ONLY) {
    assert.equal(safePath(rel, true), false, rel);
    assert.equal(safePath(rel, false), true, rel);
  }
  for (const rel of ["..", "sub/.\u200c./x", "\u200c", "a//b"])
    for (const windows of [true, false]) assert.equal(safePath(rel, windows), false, rel);
});

test("a name only Windows can't take is restored everywhere else", { skip: process.platform === "win32" }, () =>
  withVersions(
    WINDOWS_ONLY.map((rel) => (g) => [g.nest(rel)]),
    ({ hub, outside, history, ids }) => {
      const kept = held(outside);
      for (const [i, rel] of WINDOWS_ONLY.entries()) {
        history.restore(ids[i]);
        assert.equal(fs.readFileSync(path.join(hub, rel), "utf8"), "from the version\n", rel);
        assert.deepEqual(held(outside), kept, rel);
      }
    },
  ),
);

test("a version with a path not to be written to restores nothing, not even its files that are fine", () =>
  withVersions(
    UNSAFE.map(([, entry]) => (g) => [g.nest("a.md"), entry(g)]),
    ({ hub, outside, history, ids }) => {
      const before = [held(hub), held(outside), history.versions().length];
      for (const [i, [what]] of UNSAFE.entries()) {
        for (const rel of ["", "a.md"])
          assert.throws(() => history.restore(ids[i], rel), /^Error: Nothing was restored: /, what);
        assert.deepEqual([held(hub), held(outside), history.versions().length], before, what);
      }
    },
  ));

test("such a version, come with another machine's bundle, is refused as the hub has it", () =>
  withVersions(
    [(g) => [g.nest("a.md"), g.nest("sub/../../outside/diary.md")]],
    ({ hub, outside, history, ids }) => {
      const before = [held(hub), held(outside)];
      assert.throws(
        () => history.restore(ids[0]),
        /^Error: Nothing was restored: .*: sub\/\.\.\/\.\.\/outside\/diary\.md$/,
      );
      assert.deepEqual([held(hub), held(outside)], before);
    },
    { bundle: true },
  ));

test("a hub whose only history is a bundle with such a path in its newest version opens, the first time too", () =>
  withVersions(
    [(g) => [g.nest("a.md")], (g) => [g.nest("a.md", "now\n"), g.nest(".git/config")]],
    ({ hub, history, ids }) => {
      assert.equal(fs.readFileSync(path.join(hub, "a.md"), "utf8"), "now\n", "the files stay");
      fs.writeFileSync(path.join(hub, "a.md"), "later\n");
      assert.ok(history.save(), "and versions go on");
      assert.ok(
        history.versions().some((v) => ids[0].startsWith(v.id)),
        "with the other machine's past",
      );
      assert.throws(() => history.restore(ids[1]), /^Error: Nothing was restored: /);
    },
    { bundle: true, newest: true },
  ));

test("no link leads a Restore's write out of the hub: there before, or written by the same Restore", {
  skip: process.platform === "win32",
}, () => {
  // a folder that is a link now, a file that is one, a link at the name of the temporary file
  withVersions(
    [(g) => [g.nest("a.md"), g.nest("linked/diary.md"), g.nest("page.md"), g.nest("diary.md")]],
    ({ hub, outside, history, ids }) => {
      const kept = held(outside),
        target = path.join(outside, "diary.md");
      fs.symlinkSync(outside, path.join(hub, "linked"));
      fs.symlinkSync(target, path.join(hub, "page.md"));
      fs.symlinkSync(target, path.join(hub, `diary.md.${process.pid}.tmp`));
      history.restore(ids[0]);
      assert.deepEqual(held(outside), kept);
      for (const rel of ["linked/diary.md", "page.md", "diary.md"]) {
        assert.ok(fs.lstatSync(path.join(hub, rel)).isFile(), rel);
        assert.equal(fs.readFileSync(path.join(hub, rel), "utf8"), "from the version\n", rel);
      }
      assert.ok(fs.lstatSync(path.join(hub, "linked")).isDirectory());
    },
  );
  // one name as a link out and as a folder, in one version
  withVersions(
    [(g) => [g.nest("sub", "../outside", "120000"), g.nest("sub/diary.md")]],
    ({ hub, outside, history, ids }) => {
      const kept = held(outside);
      history.restore(ids[0]);
      assert.deepEqual(held(outside), kept);
      assert.equal(fs.readFileSync(path.join(hub, "sub", "diary.md"), "utf8"), "from the version\n");
    },
  );
});

test("a Restore brings links and runnable files back as they were", { skip: process.platform === "win32" }, () =>
  withVersions(
    [(g) => [g.nest("a.md"), g.nest("run.sh", "#!/bin/sh\n", "100755"), g.nest("to-a", "a.md", "120000")]],
    ({ hub, history, ids }) => {
      history.restore(ids[0]);
      assert.equal(fs.readFileSync(path.join(hub, "a.md"), "utf8"), "from the version\n");
      assert.ok(fs.statSync(path.join(hub, "run.sh")).mode & 0o100);
      assert.equal(fs.readlinkSync(path.join(hub, "to-a")), "a.md");
    },
  ),
);
