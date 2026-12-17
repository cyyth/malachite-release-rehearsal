// A full disk where your settings are stops no hub from opening (malachite#535): the hub opens, its files are read and
// saved, and Malachite says what it can't keep. The full disk is a stand-in: writes under $PAPERBOAT_HOME fail as the
// system's would, and a `git` before the real one in PATH fails as Git does. Not on Windows, where the stand-in can't
// be run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { withLock } from "../server/fileLock.ts";
import { History } from "../server/history.ts";
import { Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { makeHub, tempDir } from "./browser.ts";

const skip = process.platform === "win32" ? "a shell script stands in for Git" : false;
const full = () =>
  Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });

async function rig() {
  const tmp = tempDir("mlc-settings-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_settings", name: "Settings full" }),
    home = path.join(tmp, "home"),
    flag = path.join(tmp, "full"),
    bin = path.join(tmp, "bin");
  fs.writeFileSync(path.join(hub, "a.md"), "# A\n");
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  const git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  // `add` says of a file that can't be read too, as Git does with --ignore-errors: the disk is still what is told
  const unread = `echo "error: open(\\"locked.md\\"): Permission denied" >&2; echo "error: unable to index file 'locked.md'" >&2`;
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\nif [ -e '${flag}' ]; then case "$1" in init|add|commit|bundle)\n  if [ "$1" = add ]; then ${unread}; fi\n  echo "fatal: unable to write loose object file: No space left on device" >&2; exit 128;; esac; fi\nexec '${git}' "$@"\n`,
    { mode: 0o755 },
  );
  const was = { home: process.env.PAPERBOAT_HOME, path: process.env.PATH };
  process.env.PAPERBOAT_HOME = home;
  process.env.PATH = `${bin}${path.delimiter}${was.path}`;
  const real = { write: fs.writeFileSync, open: fs.openSync, mkdir: fs.mkdirSync };
  /** The disk of the settings has no room from here: no file is written there, no folder made. */
  const fill = () => {
    real.write(flag, "");
    const there = (p: unknown) => String(p).startsWith(home + path.sep);
    fs.writeFileSync = ((file: fs.PathOrFileDescriptor, data: string, o?: fs.WriteFileOptions) => {
      if (there(file)) throw full();
      return real.write(file, data, o);
    }) as typeof fs.writeFileSync;
    fs.openSync = ((file: string, flags?: fs.OpenMode, mode?: fs.Mode) => {
      if (there(file) && flags !== "r") throw full();
      return real.open(file, flags ?? "r", mode);
    }) as typeof fs.openSync;
    fs.mkdirSync = ((dir: string, o?: fs.MakeDirectoryOptions) => {
      if (there(dir) && !fs.existsSync(dir)) throw full();
      return real.mkdir(dir, o);
    }) as typeof fs.mkdirSync;
  };
  let server: ReturnType<typeof serve>["server"] | undefined;
  const stop = new AbortController();
  return {
    hub,
    home,
    fill,
    async open() {
      server = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false)).server;
      await new Promise((r) => server?.once("listening", r));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const ask = async (method: string, url: string, body?: object) => {
        const r = await fetch(`${base}${url}`, {
          method,
          headers: { origin: base, "content-type": "application/json" },
          body: body && JSON.stringify(body),
        });
        return { ...((await r.json()) as Record<string, unknown> & { error: string }), status: r.status };
      };
      const call = async (method: string, url: string, body?: object) => {
        const { status, ...r } = await ask(method, url, body);
        assert.equal(status, 200, `${method} ${url}`);
        return r as Record<string, unknown>;
      };
      /** What the server has sent on /events so far: its notices' titles. */
      const events = await fetch(`${base}/events`, { signal: stop.signal });
      const said: string[] = [];
      void (async () => {
        let text = "";
        for await (const chunk of events.body as unknown as AsyncIterable<Uint8Array>) {
          text += Buffer.from(chunk).toString("utf8");
          const parts = text.split("\n\n");
          text = parts.pop() as string;
          for (const p of parts) {
            if (!p.startsWith("data: ")) continue;
            const e = JSON.parse(p.slice(6)) as { type: string; notices?: { title: string }[] };
            if (e.type === "notices") said.push(...(e.notices ?? []).map((n) => n.title));
          }
        }
      })().catch(() => {});
      return { call, ask, said };
    },
    close() {
      Object.assign(fs, { writeFileSync: real.write, openSync: real.open, mkdirSync: real.mkdir });
      stop.abort();
      server?.closeAllConnections();
      server?.close();
      process.env.PAPERBOAT_HOME = was.home;
      process.env.PATH = was.path;
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

const kept = (what: string) => `The disk of your settings is full: Malachite can't keep ${what}`;

test("a hub opens with the settings disk full, saves its notes and says what isn't kept", { skip }, async () => {
  const r = await rig();
  try {
    r.fill();
    const { call } = await r.open();
    const ws = (await call("GET", "/api/workspace")) as {
      workspace: { name: string };
      notices: { title: string }[];
    };
    assert.equal(ws.workspace.name, "Settings full");
    assert.deepEqual(
      ws.notices.map((n) => n.title),
      [kept("this hub in your list of hubs"), kept("versions of this hub"), kept("this hub in your recent files")],
    );
    await call("PUT", "/api/note?path=a.md", { text: "# B\n" });
    assert.equal(fs.readFileSync(path.join(r.hub, "a.md"), "utf8"), "# B\n");
    const versions = await call("GET", "/api/versions");
    assert.deepEqual([versions.ok, versions.full], [false, true]);
    assert.ok(!fs.existsSync(path.join(r.home, "hubs", "h_settings", "git")), "no half made history stays");
  } finally {
    r.close();
  }
});

test("the disk fills while a hub is open: the first version that can't be made is said, once", { skip }, async () => {
  const r = await rig();
  try {
    const { call, said } = await r.open();
    r.fill();
    for (const text of ["# B\n", "# C\n"]) {
      await call("PUT", "/api/note?path=a.md", { text });
      assert.equal((await call("POST", "/api/versions/checkpoint", {})).id, null);
    }
    for (let i = 0; i < 100 && !said.length; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(said, [kept("versions of this hub")]);
    assert.equal(fs.readFileSync(path.join(r.hub, "a.md"), "utf8"), "# C\n");
  } finally {
    r.close();
  }
});

test("Keep mine's version: refused, and why, while the file as it is can't be in one", { skip }, async () => {
  const r = await rig();
  try {
    fs.mkdirSync(path.join(r.hub, "build"));
    fs.writeFileSync(path.join(r.hub, "build/out.md"), "made\n");
    fs.appendFileSync(path.join(r.hub, ".malachite/hub.toml"), 'ignore = "build/"\n');
    const { call, ask } = await r.open(),
      keep = (p: string) => ask("POST", "/api/versions/keep", { path: p });
    assert.equal((await keep("a.md")).status, 200);
    const out = await keep("build/out.md");
    assert.equal(out.status, 409, out.error);
    assert.match(out.error, /nothing was written over build\/out\.md: .*its versions leave this file out/);
    await call("PUT", "/api/note?path=a.md", { text: "# B\n" });
    assert.equal((await keep("a.md")).status, 200);
    r.fill();
    assert.equal((await keep("a.md")).status, 200, "it is in one, though there is no room for another");
    await call("PUT", "/api/note?path=a.md", { text: "# C\n" });
    const no = await keep("a.md");
    assert.equal(no.status, 507);
    assert.match(no.error, /nothing was written over a\.md: .*the disk of your settings is full/);
  } finally {
    r.close();
  }
});

test("Restore over a file the versions leave out now, or a folder that holds one: refused, and it stays", {
  skip,
}, async () => {
  const r = await rig();
  try {
    const at = (p: string) => path.join(r.hub, p),
      conf = at(".malachite/hub.toml");
    fs.mkdirSync(at("build"));
    fs.writeFileSync(at("build/out.md"), "first\n");
    fs.writeFileSync(at("plan"), "a file\n");
    const one = await r.open();
    const { versions } = (await one.call("GET", "/api/versions")) as { versions: { id: string }[] };
    const id = versions[0].id;
    await one.ask("POST", "/api/hub/config", { key: "ignore", value: "build/ *.log" });
    fs.writeFileSync(at("build/out.md"), "somebody's since\n");
    fs.rmSync(at("plan"));
    fs.mkdirSync(at("plan"));
    fs.writeFileSync(at("plan/run.log"), "a long run\n");
    assert.match(fs.readFileSync(conf, "utf8"), /build/);
    for (const [p, lost] of [
      ["build/out.md", "build/out.md"],
      ["build", "build/out.md"],
      ["plan", "plan/run.log"],
    ]) {
      const no = await one.ask("POST", "/api/versions/restore", { id, path: p });
      assert.equal(no.status, 409, `${p}: ${no.error}`);
      assert.ok(no.error.includes(`nothing was written over ${lost}:`), no.error);
    }
    assert.equal(fs.readFileSync(at("build/out.md"), "utf8"), "somebody's since\n");
    assert.equal(fs.readFileSync(at("plan/run.log"), "utf8"), "a long run\n");
    // as the version has it, nothing is lost
    fs.writeFileSync(at("build/out.md"), "first\n");
    assert.equal((await one.ask("POST", "/api/versions/restore", { id, path: "build" })).status, 200);
  } finally {
    r.close();
  }
});

test("a history that lost its HEAD stays when there is no room to mend it", { skip }, async () => {
  const r = await rig();
  try {
    const git = path.join(r.home, "hubs", "h_settings", "git");
    fs.mkdirSync(path.join(git, "objects"), { recursive: true });
    fs.writeFileSync(path.join(git, "objects", "kept"), "somebody's versions");
    r.fill();
    const { call } = await r.open();
    assert.equal((await call("GET", "/api/versions")).full, true);
    assert.equal(fs.readFileSync(path.join(git, "objects", "kept"), "utf8"), "somebody's versions");
  } finally {
    r.close();
  }
});

test("a lock whose parent is a file fails, and is not waited for", () => {
  const tmp = tempDir("mlc-lock-"),
    file = path.join(tmp, "file");
  fs.writeFileSync(file, "");
  try {
    assert.throws(() => withLock(path.join(file, "git.lock"), () => 0), { code: "EEXIST" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a history that is there stays in use when its list of what it leaves out can't be written", {
  skip,
}, async () => {
  const r = await rig();
  try {
    const hub = new Hub(r.hub);
    new History(hub).save();
    r.fill();
    const list = path.join(new History(hub).gitDir, "info", "exclude");
    const was = fs.readFileSync(list, "utf8");
    hub.conf.ignore = "more/";
    const h = new History(hub); // the kit's write fails, and says so with the system's code
    assert.deepEqual([h.ok, h.full, fs.readFileSync(list, "utf8")], [true, false, was]);
  } finally {
    r.close();
  }
});
