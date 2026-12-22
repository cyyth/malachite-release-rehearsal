// Paperboat's hub-overview fixture, run through Malachite's overview the two ways Paperboat asks for it: the server's
// `GET /api/hub/overview` (answered from the note index) and `hub show --json` (one walk of the hub).
//
// test/data/hub-overview.json comes from paperboatlab/paperboat, tests/data/hub-overview.json on the branch of its pull
// request 745 (feat/hub-scoped-launcher-ui); last changed there by commit 61460fad, copied at the branch's head 1935fa19.
// The file is written once and copied unchanged between the repositories (paperboat's `hub show`, its client's fallback
// and this overview all keep it): the copies must stay identical, byte for byte, so change one and change the other. Its
// sha256 is written beside it, in test/data/hub-overview.json.sha256 (`sha256sum -c` format), and the first test fails
// when the file is not the one that hash names, so a copy that drifted shows. Its "about" says how the tree is built and
// what is compared; the second test follows it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";

type Row = { path: string; category: string; modifiedAt: string | { fromNowSeconds: number }; size: number };
type Fixture = {
  hub: { toml: string };
  files: Array<{
    path: string;
    size?: number;
    text?: string;
    mtime?: string;
    mtimeFromNowSeconds?: number;
    mtimeSeconds?: number;
    fallbackMtime?: string;
  }>;
  bulk: Array<{ dir: string; count: number; ext: string; size: number; mtime: string; stepSeconds: number }>;
  links: Array<{ path: string; to: string }>;
  folders: string[];
  unreadable: string[];
  limits: Array<{ ask: number | null; rows: number }>;
  expected: {
    files: number;
    bytes: number;
    holds: Record<string, number>;
    fileTypes: Record<string, number>;
    recent: Row[];
  };
};

const FIXTURE = path.join(import.meta.dirname, "data", "hub-overview.json");
const fx: Fixture = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
const ROWS = fx.expected.recent.length; // the rows the fixture lists: the 20 a request without a limit gets
const ID = /id = "([^"]+)"/.exec(fx.hub.toml)![1];

/** The tree the fixture describes, under `dir`. `start`: the clock at the start, in whole seconds. `unreadable`: how its
 *  unreadable folders are made. "lock": made unreadable once their files are in them, and emptied when the user can
 *  read them anyway (as root can). "empty": no file in them, for the server, which cannot open a hub that has a folder
 *  it can't read (the walk of the note index, as the Files tree, throws EACCES) and so never answers for one. */
function build(dir: string, start: number, unreadable: "lock" | "empty") {
  const put = (rel: string, text: string, seconds: number) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    fs.utimesSync(abs, seconds, seconds);
  };
  fs.mkdirSync(path.join(dir, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".paperboat", "hub.toml"), fx.hub.toml);
  for (const f of fx.files) {
    const text = f.text ?? "x".repeat(f.size ?? 0);
    if (f.mtimeSeconds !== undefined) {
      // a time to try first, and the date to use when the file system will not keep it
      const fallback = Date.parse(f.fallbackMtime!) / 1000;
      put(f.path, text, fallback);
      const abs = path.join(dir, f.path);
      try {
        fs.utimesSync(abs, f.mtimeSeconds, f.mtimeSeconds);
        if (fs.statSync(abs).mtimeMs !== f.mtimeSeconds * 1000) throw new Error("not kept");
      } catch {
        fs.utimesSync(abs, fallback, fallback);
      }
    } else {
      put(f.path, text, f.mtime !== undefined ? Date.parse(f.mtime) / 1000 : start + (f.mtimeFromNowSeconds ?? 0));
    }
  }
  for (const b of fx.bulk)
    for (let i = 0; i < b.count; i++)
      put(
        `${b.dir}/f${String(i).padStart(3, "0")}.${b.ext}`,
        "x".repeat(b.size),
        Date.parse(b.mtime) / 1000 + i * b.stepSeconds,
      );
  for (const folder of fx.folders) fs.mkdirSync(path.join(dir, folder), { recursive: true });
  for (const l of fx.links) fs.symlinkSync(l.to, path.join(dir, l.path));
  const empty = (abs: string) => {
    for (const name of fs.readdirSync(abs)) fs.rmSync(path.join(abs, name), { recursive: true, force: true });
  };
  for (const folder of fx.unreadable) {
    const abs = path.join(dir, folder);
    if (unreadable === "empty") {
      empty(abs);
      continue;
    }
    fs.chmodSync(abs, 0o000);
    try {
      fs.readdirSync(abs);
      fs.chmodSync(abs, 0o755); // readable anyway: left out of the tree, as the fixture says
      empty(abs);
    } catch {
      /* really unreadable */
    }
  }
}

const unlock = (dir: string) => {
  for (const folder of fx.unreadable) {
    try {
      fs.chmodSync(path.join(dir, folder), 0o755);
    } catch {
      /* not there */
    }
  }
};

/** The fixture's rows with their `fromNowSeconds` times as the clock at the start gives them. */
const resolve = (rows: Row[], start: number) =>
  rows.map((r) => ({
    ...r,
    modifiedAt:
      typeof r.modifiedAt === "string"
        ? r.modifiedAt
        : new Date((start + r.modifiedAt.fromNowSeconds) * 1000).toISOString(),
  }));

/** What one answer must be for one limit case: its rows (the fixture lists the first 20; a longer list goes on in the
 *  same order, newest first and then by path). */
function checkRecent(got: Array<{ path: string; modifiedAt: string }>, rows: number, start: number, why: string) {
  assert.equal(got.length, rows, `${why}: ${rows} rows`);
  assert.deepEqual(got.slice(0, ROWS), resolve(fx.expected.recent, start).slice(0, rows), `${why}: the listed rows`);
  for (let i = 1; i < got.length; i++) {
    const a = got[i - 1];
    const b = got[i];
    const [ta, tb] = [Date.parse(a.modifiedAt), Date.parse(b.modifiedAt)];
    assert.ok(ta > tb || (ta === tb && a.path < b.path), `${why}: row ${i} (${b.path}) follows ${a.path}`);
  }
}

test("the fixture is the file Paperboat wrote: its sha256 is the one written beside it", () => {
  const written = /^([0-9a-f]{64}) +hub-overview\.json\s*$/.exec(fs.readFileSync(`${FIXTURE}.sha256`, "utf8"))?.[1];
  assert.ok(written, "test/data/hub-overview.json.sha256 holds a sha256 and the file's name, as sha256sum writes them");
  assert.equal(
    createHash("sha256").update(fs.readFileSync(FIXTURE)).digest("hex"),
    written,
    "test/data/hub-overview.json is not the file its .sha256 names: copy paperboat's tests/data/hub-overview.json again, byte for byte, and write its sha256 in test/data/hub-overview.json.sha256 in the same change",
  );
});

test("Paperboat's hub-overview fixture: the route (from the note index) and hub show --json (a walk) say what it expects", {
  skip: process.platform === "win32" ? "no POSIX links or modes" : false,
  timeout: 120_000,
}, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-fixture-")));
  const walked = path.join(tmp, "walk", "Furuta Lab");
  const served = path.join(tmp, "route", "Furuta Lab");
  const oldHome = process.env.PAPERBOAT_HOME;
  try {
    // 1. hub show --json: the hub known to a private Paperboat home, its unreadable folders really so
    const start = Math.floor(Date.now() / 1000);
    build(walked, start, "lock");
    const env = { ...process.env, PAPERBOAT_HOME: path.join(tmp, "walk-home"), HOME: path.join(tmp, "walk-home") };
    const cli = (...a: string[]) => spawnSync(bin, ["hub", ...a], { env, encoding: "utf8" });
    const added = cli("add", walked);
    assert.equal(added.status, 0, added.stderr);
    for (const { ask, rows } of fx.limits) {
      const why = `hub show ${ask === null ? "without a limit" : `--recent-limit ${ask}`}`;
      const shown = cli("show", ID, ...(ask === null ? [] : ["--recent-limit", String(ask)]), "--json");
      assert.equal(shown.status, 0, `${why}: ${shown.stderr}`);
      const data = JSON.parse(shown.stdout);
      assert.equal(data.holds.files, fx.expected.files, `${why}: files`);
      assert.equal(data.holds.bytes, fx.expected.bytes, `${why}: bytes`);
      assert.deepEqual(data.holds, fx.expected.holds, `${why}: holds`);
      assert.deepEqual(data.fileTypes, fx.expected.fileTypes, `${why}: fileTypes`);
      checkRecent(data.recent, rows, start, why);
    }
    unlock(walked);

    // 2. the route: the server on the same tree, its unreadable folders empty, the files from its index
    const routeStart = Math.floor(Date.now() / 1000);
    build(served, routeStart, "empty");
    process.env.PAPERBOAT_HOME = path.join(tmp, "route-home");
    const { server } = serve(served, 0, new Control(path.join(tmp, "none.sock"), false));
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      for (const { ask, rows } of fx.limits) {
        const why = `GET /api/hub/overview${ask === null ? "" : `?limit=${ask}`}`;
        const r = await fetch(`${base}/api/hub/overview${ask === null ? "" : `?limit=${ask}`}`);
        assert.equal(r.status, 200, why);
        const body = await r.json();
        assert.deepEqual(
          Object.keys(body).sort(),
          ["bytes", "fileTypes", "files", "hubId", "recent"],
          `${why}: its keys`,
        );
        assert.equal(body.hubId, ID, why);
        assert.equal(body.files, fx.expected.files, `${why}: files`);
        assert.equal(body.bytes, fx.expected.bytes, `${why}: bytes`);
        assert.deepEqual(body.fileTypes, fx.expected.fileTypes, `${why}: fileTypes`);
        checkRecent(body.recent, rows, routeStart, why);
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
  } finally {
    if (oldHome === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = oldHome;
    unlock(walked);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
