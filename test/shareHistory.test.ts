// Who edited, in a hub shared with others (server/edits.ts, server/who.ts): the log and the versions have the name each
// person signed in with, two people's edits of one note are two versions, and Git knows whose each line is.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Control } from "../server/control.ts";
import { FILES, LINES } from "../server/edits.ts";
import type { Event } from "../server/hub.ts";
import type { Version } from "../server/history.ts";
import { serve } from "../server/main.ts";
import { cliIdle } from "../server/paperboatCli.ts";
import { readCode } from "../server/shareCode.ts";
import { OPEN } from "../server/shareRoutes.ts";
import { makeHub, tempDir } from "./browser.ts";
import { fullGit, standInCli } from "./standIn.ts";

const THERE = "127.0.0.2";
const skip = process.platform !== "linux" && "only Linux has 127.0.0.2 without being asked for it";
const tmp = tempDir("mlc-who-"),
  home = path.join(tmp, "home");
const was = { ...process.env };
before(() => {
  Object.assign(process.env, {
    PAPERBOAT_HOME: home,
    XDG_CONFIG_HOME: path.join(tmp, "config"),
    PAPERBOAT_BIN: standInCli(tmp, [], home),
  });
});
after(async () => {
  await cliIdle();
  process.env = was;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const NOTE = "# Pump\n\none\n\ntwo\n\nthree\n\nfour\n";
let n = 0;
/** A hub of Owner's with one note, shared; the idle version never comes by itself. */
async function shared({ share = true } = {}) {
  const id = `h_who${++n}`,
    root = makeHub(path.join(tmp, `hub${n}`), { id, name: `lab ${n}` });
  fs.appendFileSync(path.join(root, ".paperboat/hub.toml"), 'author = "Owner"\n');
  fs.writeFileSync(path.join(root, "a.md"), NOTE);
  const app = serve(root, 0, new Control(path.join(tmp, "none.sock"), false), undefined, {
    historyIdleMs: 3600_000,
    ...(share ? { share: { at: [{ ip: THERE, name: THERE }], cells: false } } : {}),
  });
  await new Promise((r) => app.server.once("listening", r));
  const port = (app.server.address() as { port: number }).port;
  await app.share?.listen(port);
  const asker = (origin: string, cookie?: string) => {
    const send = (method: string, url: string, body?: unknown) =>
      fetch(origin + url, {
        method,
        headers: { origin, ...(cookie ? { cookie } : {}) },
        ...(method === "GET"
          ? {}
          : { body: body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body ?? {}) }),
      });
    const ask = async (method: string, url: string, body?: unknown) => {
      const r = await send(method, url, body);
      const json = (await r.json()) as any;
      assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(json)}`);
      return json;
    };
    return Object.assign(ask, {
      raw: async (method: string, url: string, body?: unknown) => {
        const r = await send(method, url, body);
        return { status: r.status, text: await r.text() };
      },
      /** Saves the note with this in place of that, as it is on disk. */
      edit: (from: string, to: string, file = "a.md") => {
        const text = fs.readFileSync(path.join(root, file), "utf8");
        assert.ok(text.includes(from), `${from} in ${text}`);
        return ask("PUT", `/api/note?path=${encodeURIComponent(file)}`, { text: text.replace(from, to) });
      },
    });
  };
  const owner = asker(`http://127.0.0.1:${port}`);
  const person = async (name: string) => {
    const origin = `http://${THERE}:${port}`;
    const r = await fetch(`${origin}/share/sign-in`, {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ name, code: readCode(root)! }),
      redirect: "manual",
    });
    assert.equal(r.status, 303);
    return asker(origin, r.headers.get("set-cookie")!.split(";")[0]);
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GIT_DIR: path.join(home, "hubs", id, "git"), GIT_WORK_TREE: root },
    });
  return {
    root,
    owner,
    person,
    git,
    checkpoint: () => owner("POST", "/api/versions/checkpoint"),
    /** The note's versions, oldest first. */
    versions: async () => ((await owner("GET", "/api/versions?path=a.md")).versions as Version[]).reverse(),
    /** Each line of a note with its author, as Git says. */
    blame: (file = "a.md") =>
      [...git("blame", "--line-porcelain", "HEAD", "--", file).matchAll(/^author (.*)\n(?:[^\t].*\n)*\t(.*)$/gm)]
        .filter((m) => m[2])
        .map((m) => `${m[1]}: ${m[2]}`),
    log: async () => ((await owner("GET", "/api/log")) as Event[]).reverse(),
    close: async () => {
      app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    },
  };
}
const at = (t: { git: (...a: string[]) => string }, v: Version, file = "a.md") => t.git("show", `${v.id}:${file}`);

test("two people and the owner in one note: a version each, with only their lines, and every line's author", {
  skip,
}, async () => {
  const t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo");
    await ada.edit("one", "one by Ada");
    await bo.edit("three", "three by Bo\n\nnew by Bo");
    await t.owner.edit("four", "four by Owner");
    await ada.edit("# Pump", "# Pump of Ada");
    await t.checkpoint();
    const [first, ...rest] = await t.versions();
    assert.equal(at(t, first), NOTE);
    assert.deepEqual(
      rest.map((v) => [v.author, at(t, v)]),
      [
        ["Ada", "# Pump of Ada\n\none by Ada\n\ntwo\n\nthree\n\nfour\n"],
        ["Bo", "# Pump of Ada\n\none by Ada\n\ntwo\n\nthree by Bo\n\nnew by Bo\n\nfour\n"],
        ["Owner", "# Pump of Ada\n\none by Ada\n\ntwo\n\nthree by Bo\n\nnew by Bo\n\nfour by Owner\n"],
      ],
    );
    assert.equal(at(t, rest[2]), fs.readFileSync(path.join(t.root, "a.md"), "utf8"));
    assert.deepEqual(t.blame(), [
      "Ada: # Pump of Ada",
      "Ada: one by Ada",
      "Owner: two",
      "Bo: three by Bo",
      "Bo: new by Bo",
      "Owner: four by Owner",
    ]);
    // the log: who, and for someone signed in which sign-in it was
    const saves = (await t.log()).filter((e) => e.action === "note.updated");
    assert.deepEqual(
      saves.map((e) => [e.actor, !!e.guest]),
      [
        ["Ada", true],
        ["Bo", true],
        ["Owner", false],
        ["Ada", true],
      ],
    );
    assert.equal(saves[0].guest, saves[3].guest);
    assert.notEqual(saves[0].guest, saves[1].guest);
    assert.match(t.git("log", "-1", "--format=%ae", rest[0].id), new RegExp(`^${saves[0].guest}@guest\\.`));
    assert.equal(t.git("status", "--porcelain"), "");
  } finally {
    await t.close();
  }
});

test("two people in one line: the first one's words are a version before the second's", { skip }, async () => {
  const t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo");
    await ada.edit("one", "one Ada");
    await ada.edit("two", "two Ada");
    await bo.edit("one Ada", "one Ada Bo");
    await bo.edit("one Ada Bo", "one Ada Bo Bo");
    await t.checkpoint();
    const [, ...rest] = await t.versions();
    assert.deepEqual(
      rest.map((v) => [v.author, /one.*/.exec(at(t, v))![0]]),
      [
        ["Ada", "one Ada"],
        ["Bo", "one Ada Bo Bo"],
      ],
    );
    assert.deepEqual(t.blame().slice(1, 3), ["Bo: one Ada Bo Bo", "Ada: two Ada"]);
  } finally {
    await t.close();
  }
});

test("what someone takes out, a line like the ones beside it, and another program's change have their author", {
  skip,
}, async () => {
  const t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo");
    await ada.edit("two\n\n", "");
    await bo.edit("four\n", "four\n\n\n\n");
    fs.writeFileSync(
      path.join(t.root, "a.md"),
      fs.readFileSync(path.join(t.root, "a.md"), "utf8").replace("one", "ONE"),
    );
    await bo.edit("three", "three Bo");
    await t.checkpoint();
    const [, ...rest] = await t.versions();
    assert.deepEqual(
      rest.map((v) => [v.author, at(t, v)]),
      [
        ["Ada", NOTE.replace("two\n\n", "")],
        ["Bo", "# Pump\n\none\n\nthree Bo\n\nfour\n\n\n\n"],
        ["Owner", "# Pump\n\nONE\n\nthree Bo\n\nfour\n\n\n\n"],
      ],
    );
    // another program over a line of Ada's, before the next save here and before the next version
    const write = (text: string) => fs.writeFileSync(path.join(t.root, "a.md"), text);
    await ada.edit("ONE", "ONE Ada");
    write("ONE editor\n");
    await ada("PUT", "/api/note?path=a.md", { text: "ONE editor\nAda\n" });
    write("ONE editor\nAda editor\n");
    await ada("PUT", "/api/note?path=new.md", { text: "new\n" });
    await bo("PUT", "/api/note?path=new.md", { text: "new\nBo\n" });
    await t.checkpoint();
    assert.deepEqual(
      (await t.versions()).slice(4).map((v) => [v.author, at(t, v)]),
      [
        ["Ada", "# Pump\n\nONE Ada\n\nthree Bo\n\nfour\n\n\n\n"],
        ["Owner", "ONE editor\n"],
        ["Ada", "ONE editor\nAda\n"],
        ["Owner", "ONE editor\nAda editor\n"],
      ],
    );
    assert.deepEqual(t.blame("new.md"), ["Ada: new", "Bo: Bo"]);
  } finally {
    await t.close();
  }
});

test("a new note, a picture, a move, the trash and a restore are versions of who did them", { skip }, async () => {
  const t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo");
    await t.owner.edit("one", "one Owner"); // not a version yet: it doesn't become Ada's
    const { path: note } = await ada("POST", "/api/note", { dir: "", title: "Valve" });
    assert.match(fs.readFileSync(path.join(t.root, note), "utf8"), /^author: Ada$/m);
    await bo("POST", "/api/upload?path=p.png", Buffer.from([137, 80, 78, 71]));
    await ada("POST", "/api/move", { from: "p.png", to: "q.png" });
    await bo("POST", "/api/trash", { path: "q.png" });
    const [first] = await t.versions();
    await bo("POST", "/api/versions/restore", { id: first.id, path: "a.md" });
    const all = t
      .git("log", "--reverse", "--format=%an: %s")
      .trim()
      .split("\n")
      .slice(1)
      .map((l) => l.replace(/ from 2.*/, ""));
    assert.deepEqual(all, [
      "Owner: Edited a.md",
      `Ada: Added ${note}`,
      "Bo: Added p.png",
      "Ada: Moved p.png to q.png",
      "Bo: Removed q.png",
      "Bo: Restored a.md",
    ]);
    const trash = await t.owner("GET", "/api/trash");
    assert.match(JSON.stringify(trash), /"Bo"/);
    const who = new Map((await t.log()).map((e) => [e.action, e.actor]));
    for (const [action, name] of [
      ["note.created", "Ada"],
      ["file.added", "Bo"],
      ["file.moved", "Ada"],
      ["file.trashed", "Bo"],
    ])
      assert.equal(who.get(action), name, action);
  } finally {
    await t.close();
  }
});

test("a change can't be put under another's name: by a second path, or through a link", { skip }, async () => {
  const t = await shared();
  try {
    const ada = await t.person("Ada");
    const last = () => t.git("log", "-1", "--format=%an: %s").trim();
    fs.writeFileSync(path.join(t.root, "b.md"), "# B\n");
    fs.symlinkSync("b.md", path.join(t.root, "link.md"));
    await t.checkpoint();
    await ada("POST", "/api/prop?path=b.md", { path: "a.md", key: "status", value: "done" });
    await t.checkpoint();
    assert.equal(last(), "Ada: Edited a.md");
    await ada("PUT", "/api/note?path=link.md", { path: "a.md", text: "# Through the link\n" });
    await t.checkpoint();
    assert.equal(last(), "Ada: Edited b.md"); // where the link leads
    await ada("PUT", `/api/note?path=${encodeURIComponent("./b.md")}`, { text: "# By Ada\n" });
    await t.checkpoint();
    assert.equal(last(), "Ada: Edited b.md");
  } finally {
    await t.close();
  }
});

test("a name is anyone's text: in Git, the log and a note it is only a name", { skip }, async () => {
  const t = await shared();
  try {
    const names = [
      `<b>x</b> "; rm -rf ~; echo $(id) \``,
      "Owner <owner@lab>\nauthor evil",
      '--author="x"',
      "status: sealed",
      "#5",
      "'",
      "…, Zoë 山田.",
    ];
    const seen: string[] = [];
    for (const [i, name] of names.entries()) {
      if (name === "'") continue; // no letter: no name (share.test.ts)
      const ask = await t.person(name);
      await ask.edit("# Pump", `# Pump ${i}`);
      const { path: note } = await ask("POST", "/api/note", { dir: "", title: `by ${i}` });
      const e = (await t.log()).at(-1)!;
      assert.equal(e.action, "note.created");
      assert.doesNotMatch(e.actor, /[<>\n]/);
      const text = fs.readFileSync(path.join(t.root, note), "utf8"),
        props = text.split("\n---")[0].split("\n");
      assert.equal(props.filter((l) => /^(id|author|status|created|kind):/.test(l)).length, props.length - 1, text);
      assert.match(text, /^status: open$/m);
      seen.push(e.actor);
      // Git keeps the name but for the marks it takes off its ends
      const git = t.git("log", "-1", "--format=%an").trim();
      assert.ok(e.actor.includes(git) && git.length > e.actor.length - 4, `${e.actor} / ${git}`);
      assert.match(t.git("log", "-1", "--format=%ae"), /^[\w-]+@guest\.[^<>\s]+\n$/);
    }
    assert.equal(new Set(seen).size, names.length - 1);
  } finally {
    await t.close();
  }
});

test("no room for a version: refused in plain words, nothing half restored, and each change keeps its author", {
  skip,
}, async () => {
  const t = await shared();
  const bin = path.join(tmp, "bin"),
    full = path.join(tmp, "full"),
    real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(),
    before = process.env.PATH;
  // a git that finds no room for a version, as settingsFull.test.ts has it; `full` holds how many it still makes
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh
if [ -e '${full}' ]; then
  left=$(cat '${full}')
  case "$1" in commit) [ "$left" -gt 0 ] && echo $((left - 1)) > '${full}' && exec '${real}' "$@";; esac
  case "$1" in init|commit) echo "fatal: unable to write: No space left on device" >&2; exit 128;; esac
  [ "$1" = add ] && [ "$left" -eq 0 ] && { echo "fatal: unable to write: No space left on device" >&2; exit 128; }
fi
exec '${real}' "$@"
`,
    { mode: 0o755 },
  );
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo");
    for (const f of ["gone.md", "here.md"]) fs.writeFileSync(path.join(t.root, f), "a\n\nb\n");
    await t.checkpoint();
    const [first] = await t.versions(),
      picture = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 254]);
    process.env.PATH = `${bin}${path.delimiter}${before}`;
    fs.writeFileSync(full, "0");
    // everything goes on, without a version
    await ada.edit("one", "one Ada");
    await bo.edit("three", "three Bo");
    const { path: note } = await ada("POST", "/api/note", { dir: "", title: "Valve" });
    await bo("POST", "/api/upload?path=p.png", picture);
    await bo("POST", "/api/folder", { path: "x" });
    await ada("POST", "/api/move", { from: "p.png", to: "x/q.png" });
    await bo.edit("# Valve", "# Valve of Bo", note);
    await ada("POST", "/api/trash", { path: "gone.md" });
    await bo.edit("b", "b Bo", "here.md");
    await ada("POST", "/api/move", { from: "here.md", to: "there.md" });
    await t.owner.edit("four", "four Owner");
    assert.equal((await t.checkpoint()).id, null);
    // a restore would write over what no version has: it isn't done
    const text = fs.readFileSync(path.join(t.root, "a.md"), "utf8");
    const r = await bo.raw("POST", "/api/versions/restore", { id: first.id, path: "a.md" });
    assert.ok(r.status >= 500, String(r.status));
    assert.doesNotMatch(r.text, new RegExp(`${tmp}|${os.homedir()}`));
    assert.equal(fs.readFileSync(path.join(t.root, "a.md"), "utf8"), text);
    // room for two versions only, then for all: none twice, none under another's name
    fs.writeFileSync(full, "2");
    assert.equal((await t.checkpoint()).id, null);
    await ada.edit("two", "two Ada");
    fs.rmSync(full);
    await t.checkpoint();
    assert.equal(t.git("status", "--porcelain"), "");
    assert.deepEqual(t.blame(), ["Owner: # Pump", "Ada: one Ada", "Ada: two Ada", "Bo: three Bo", "Owner: four Owner"]);
    const who = (f: string) => t.git("log", "--format=%an", "--", f).trim().split("\n");
    assert.deepEqual(who("x/q.png"), ["Bo"], "its bytes are Bo's, wherever Ada put it");
    assert.deepEqual(who(note), ["Bo", "Ada"]);
    assert.deepEqual(who("gone.md"), ["Ada", "Owner"]);
    assert.ok(t.blame("there.md").includes("Bo: b Bo"), t.blame("there.md").join());
    assert.deepEqual(fs.readFileSync(path.join(t.root, "x/q.png")), picture);
    for (const v of (await t.versions()).slice(1))
      for (const l of t.git("show", "--format=", v.id, "--", "a.md").matchAll(/^\+(?!\+)\w+ (\w+)$/gm))
        assert.equal(l[1], v.author);
  } finally {
    process.env.PATH = before;
    fs.rmSync(full, { force: true });
    await t.close();
  }
});

/** Each version of the note after the first: who, and its first lines that aren't in the one before. */
const story = async (t: Awaited<ReturnType<typeof shared>>) =>
  (await t.versions())
    .slice(1)
    .map((v) => [
      v.author,
      ...[...t.git("show", "--format=", v.id, "--", "a.md").matchAll(/^\+(?!\+)(.+)$/gm)].map((m) => m[1]),
    ]);

test("no room for a version: nobody's words are written over; what is added to them is a version of its own later", {
  skip,
}, async () => {
  const disk = fullGit(tmp),
    t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo"),
      text = () => fs.readFileSync(path.join(t.root, "a.md"), "utf8"),
      put = (who: typeof ada, from: string, to: string) =>
        who.raw("PUT", "/api/note?path=a.md", { text: text().replace(from, to) });
    await t.checkpoint();
    disk.fill();
    await bo.edit("four", "four Bo");
    await ada.edit("one", "one by Ada");
    // Ada's words would go: refused to whoever does it, in words, the file as it was
    for (const [who, where] of [
      [bo, "the computer that shares this hub"],
      [t.owner, "your settings"],
    ] as const)
      for (const to of ["one", "one by Bo", "", "by one Ada"]) {
        const before = text(),
          r = await put(who, "one by Ada", to);
        assert.equal(r.status, 507, `${to}: ${r.text}`);
        assert.match(r.text, new RegExp(`nothing was written over a\\.md: .*the disk of ${where} is full`));
        assert.equal(text(), before);
      }
    // her own she may change, and what others add to them, or move whole, loses none
    await ada.edit("one by Ada", "one by Ada, really");
    await bo.edit("one by Ada, really", "Look: one by Ada, really. Bo too");
    await ada.edit("Look: one by Ada, really. Bo too", "Look: one by Ada, really. Bo too, and Ada");
    await bo.edit("\nthree\n", '\nthree\n\n"four Bo" is mine\n');
    assert.equal((await put(ada, "Bo too, and", "And")).status, 507);
    // a property is a line too
    await ada("POST", "/api/prop", { path: "a.md", key: "state", value: "open" });
    assert.equal((await bo.raw("POST", "/api/prop", { path: "a.md", key: "state", value: "shut" })).status, 507);
    assert.match(text(), /^state: open$/m);
    disk.room();
    await t.checkpoint();
    assert.equal(t.git("status", "--porcelain"), "");
    const told = await story(t);
    assert.deepEqual(
      told.map(([who, ...lines]) => [who, lines.find((l) => /one/.test(l))]).filter(([, line]) => line),
      [
        ["Ada", "one by Ada, really"],
        ["Bo", "Look: one by Ada, really. Bo too"],
        ["Ada", "Look: one by Ada, really. Bo too, and Ada"],
      ],
      JSON.stringify(told),
    );
    // with room, anything can be written over: the words are in a version first
    assert.equal((await put(bo, "Look: one by Ada, really. Bo too, and Ada", "one")).status, 200);
  } finally {
    await t.close();
    disk.close();
  }
});

test("a shared hub opened with no room for versions: nobody's words are written over either", { skip }, async () => {
  const disk = fullGit(tmp);
  disk.fill();
  const t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo");
    await ada.edit("one", "one by Ada");
    await bo.edit("two", "two by Bo");
    const r = await bo.raw("PUT", "/api/note?path=a.md", { text: NOTE });
    assert.equal(r.status, 507, r.text);
    assert.match(fs.readFileSync(path.join(t.root, "a.md"), "utf8"), /one by Ada\n\ntwo by Bo/);
    assert.equal((await bo.raw("POST", "/api/versions/keep", { path: "a.md" })).status, 507);
  } finally {
    await t.close();
    disk.close();
  }
});

test("a view someone else changed is not written over while no version can be made", { skip }, async () => {
  const disk = fullGit(tmp),
    t = await shared();
  try {
    const ada = await t.person("Ada"),
      bo = await t.person("Bo"),
      url = "/api/view?path=.paperboat/views/pumps.toml",
      file = path.join(t.root, ".paperboat/views/pumps.toml");
    await ada("PUT", url, { text: 'name = "Pumps"\ntype = "table"\n' });
    await t.checkpoint();
    disk.fill();
    await ada("PUT", url, { text: 'name = "Pumps"\ntype = "board"\n' });
    const r = await bo.raw("PUT", url, { text: 'name = "Pumps"\ntype = "list"\n' });
    assert.equal(r.status, 507, r.text);
    assert.match(fs.readFileSync(file, "utf8"), /board/);
    disk.room();
    await bo("PUT", url, { text: 'name = "Pumps"\ntype = "list"\n' });
    await t.checkpoint();
    const who = t.git("log", "--format=%an", "--", ".paperboat/views/pumps.toml").trim().split("\n");
    assert.deepEqual(who, ["Bo", "Ada", "Ada"]);
  } finally {
    await t.close();
    disk.close();
  }
});

test("every open route that isn't a read says how its change is kept, or that it changes no file", () => {
  // what is in the trash isn't in a version; a checkpoint is one; a note's page goes to the browser that asked; a live
  // request changes no file: the note is written by live.ts, each person's part under their own name
  const NONE = new Set([
    "POST /api/trash/delete",
    "POST /api/trash/empty",
    "POST /api/versions/checkpoint",
    "POST /api/versions/keep",
    "POST /api/reader/note-html",
    "POST /api/live/join",
    "POST /api/live/steps",
    "POST /api/live/keep",
    "POST /api/live/here",
    "POST /api/live/leave",
    "POST /api/live/save",
  ]);
  const rest = Object.keys(OPEN).filter((r) => !r.startsWith("GET ") && !LINES.has(r) && !FILES.has(r) && !NONE.has(r));
  assert.deepEqual(rest, []);
  for (const r of [...LINES.keys(), ...FILES]) assert.ok(r in OPEN, r);
});

test("without --share: one version of everything, the hub's author's, as before", { skip }, async () => {
  const t = await shared({ share: false });
  try {
    await t.owner.edit("one", "1");
    await t.owner("POST", "/api/note", { dir: "", title: "Valve" });
    await t.owner.edit("two", "2");
    await t.checkpoint();
    assert.equal(t.git("log", "--format=%an").trim(), "Owner\nOwner");
    assert.ok((await t.log()).every((e) => e.actor === "Owner" && !("guest" in e)));
  } finally {
    await t.close();
  }
});
