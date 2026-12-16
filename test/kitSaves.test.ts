// Every save of the server goes through the kit's write-server (malachite#536). A read-only file is never replaced: it
// is refused, in words, and left as it was, its mode too; a file that is replaced keeps its mode. A note or a view that
// is a link stays one, and the file it points to is saved. Not on Windows, where a mode says little and a link takes a
// right of its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { makeHub, tempDir } from "./browser.ts";
import { png } from "./png.ts";

const skip = process.platform === "win32" ? "no file modes, no plain links" : false;
const VIEW = 'name = "Open"\n';

async function rig() {
  const tmp = tempDir("mlc-ro-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_readonly", name: "Read-only hub" }),
    at = (rel: string) => path.join(hub, rel);
  fs.writeFileSync(at("a.md"), "---\nid: n_1\nstatus: open\n---\n# One\n\nwords\n");
  fs.writeFileSync(at("rig.png"), png(8, 8, [204, 51, 51]));
  fs.mkdirSync(at("data"));
  fs.mkdirSync(at(".malachite/views"), { recursive: true });
  fs.writeFileSync(at(".malachite/views/open.toml"), VIEW);
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const send = async (method: string, url: string, body?: object | Buffer) => {
    const raw = Buffer.isBuffer(body);
    const r = await fetch(`${base}${url}`, {
      method,
      headers: { origin: base, ...(raw ? {} : { "content-type": "application/json" }) },
      body: raw ? new Uint8Array(body) : JSON.stringify(body), // none for a GET
    });
    return { status: r.status, ...((await r.json()) as { error?: string; id?: string }) };
  };
  /** Every file under the hub but Git's and the log: what a refused save may not add to or take from. */
  const files = () =>
    fs
      .readdirSync(hub, { recursive: true })
      .map(String)
      .filter((f) => !/^(\.git|\.malachite\/(log|history))/.test(f))
      .sort();
  return {
    hub,
    at,
    send,
    files,
    close() {
      server.closeAllConnections();
      server.close();
      process.env.PAPERBOAT_HOME = home;
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

test("a read-only file is refused by every save, and stays as it was", { skip }, async () => {
  const { at, send, files, close } = await rig();
  try {
    // the files the hub makes for itself, made once
    assert.equal((await send("POST", "/api/hub/reader", { key: "title", value: "Mine" })).status, 200);
    assert.equal((await send("POST", "/api/icon", { path: "data", icon: "🧪" })).status, 200);
    for (const [what, rel, method, url, body] of [
      ["a note", "a.md", "PUT", "/api/note?path=a.md", { text: "# Other\n" }],
      ["a property", "a.md", "POST", "/api/prop", { path: "a.md", key: "status", value: "done" }],
      ["Seal", "a.md", "POST", "/api/seal", { path: "a.md" }],
      ["a view", ".malachite/views/open.toml", "PUT", "/api/view?path=.malachite/views/open.toml", { text: "x = 1\n" }],
      [
        "a view's rename",
        ".malachite/views/open.toml",
        "POST",
        "/api/view/rename",
        { from: ".malachite/views/open.toml", to: ".malachite/views/shut.toml", name: "Shut" },
      ],
      ["hub.toml", ".malachite/hub.toml", "POST", "/api/hub/config", { key: "name", value: "Other" }],
      ["reader.toml", ".malachite/reader.toml", "POST", "/api/hub/reader", { key: "title", value: "Other" }],
      ["reader.toml emptied", ".malachite/reader.toml", "POST", "/api/hub/reader", { key: "title", value: "" }],
      ["icons.toml", ".malachite/icons.toml", "POST", "/api/icon", { path: "data", icon: "🌊" }],
      ["icons.toml emptied", ".malachite/icons.toml", "POST", "/api/icon", { path: "data" }],
      ["a picture or a screenshot", "rig.png", "POST", "/api/upload?path=rig.png&replace=1", png(9, 9, [1, 2, 3])],
    ] as const) {
      fs.chmodSync(at(rel), 0o444);
      const before = [fs.readFileSync(at(rel)), files()];
      const r = await send(method, url, body);
      assert.equal(r.status, 403, what);
      assert.equal(r.error, `${path.basename(rel)} is read-only`, what);
      assert.equal(r.id, "malachite.msg.write-refused", what);
      assert.deepEqual([fs.readFileSync(at(rel)), files()], before, what);
      assert.equal(fs.statSync(at(rel)).mode & 0o777, 0o444, what);
      fs.chmodSync(at(rel), 0o644);
    }
  } finally {
    close();
  }
});

test("a file saved keeps its mode; a restore with a read-only file among its files writes none", { skip }, async () => {
  const { at, send, close } = await rig();
  try {
    fs.writeFileSync(at("data/run.sh"), "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(at("b.md"), "# Two\n");
    const { id } = await send("POST", "/api/versions/checkpoint", {});
    assert.ok(id);
    for (const rel of ["a.md", "rig.png"]) fs.chmodSync(at(rel), 0o600);
    assert.equal((await send("PUT", "/api/note?path=a.md", { text: "# Later\n" })).status, 200);
    const later = png(9, 9, [1, 2, 3]);
    assert.equal((await send("POST", "/api/upload?path=rig.png&replace=1", later)).status, 200);
    for (const rel of ["a.md", "rig.png"]) assert.equal(fs.statSync(at(rel)).mode & 0o777, 0o600, rel);

    fs.writeFileSync(at("data/run.sh"), "changed\n");
    fs.writeFileSync(at("b.md"), "# Changed\n");
    fs.chmodSync(at("b.md"), 0o444);
    const r = await send("POST", "/api/versions/restore", { id, path: "" });
    assert.equal(r.status, 403);
    assert.equal(r.error, "b.md is read-only");
    assert.equal(fs.readFileSync(at("a.md"), "utf8"), "# Later\n", "none is written");
    assert.equal(fs.readFileSync(at("data/run.sh"), "utf8"), "changed\n");
    assert.ok(fs.readFileSync(at("rig.png")).equals(later));

    fs.chmodSync(at("b.md"), 0o644);
    assert.equal((await send("POST", "/api/versions/restore", { id, path: "" })).status, 200);
    assert.equal(fs.readFileSync(at("b.md"), "utf8"), "# Two\n");
    assert.equal(fs.statSync(at("a.md")).mode & 0o777, 0o600, "restored, its mode kept");
    assert.ok(fs.statSync(at("data/run.sh")).mode & 0o100, "still runnable");
  } finally {
    close();
  }
});

test("a note or a view that is a link stays one, and its file is saved", { skip }, async () => {
  const { at, send, close } = await rig();
  try {
    fs.mkdirSync(at("shared"));
    fs.writeFileSync(at("shared/real.md"), "---\nid: n_2\nstatus: open\n---\n# Real\n", { mode: 0o600 });
    fs.symlinkSync("../shared/real.md", at("data/note.md"));
    fs.writeFileSync(at(".malachite/views/real.toml"), VIEW);
    fs.symlinkSync("real.toml", at(".malachite/views/link.toml"));
    const kept = (rel: string) => assert.ok(fs.lstatSync(at(rel)).isSymbolicLink(), `${rel} is still a link`);
    const real = () => fs.readFileSync(at("shared/real.md"), "utf8");

    const note = "---\nid: n_2\nstatus: open\n---\n# Real\n\ntyped\n";
    assert.equal((await send("PUT", "/api/note?path=data/note.md", { text: note })).status, 200);
    kept("data/note.md");
    assert.equal(real(), note);
    assert.equal(fs.statSync(at("shared/real.md")).mode & 0o777, 0o600);
    assert.equal((await send("POST", "/api/prop", { path: "data/note.md", key: "status", value: "done" })).status, 200);
    kept("data/note.md");
    assert.match(real(), /^status: done$/m);
    assert.equal((await send("POST", "/api/seal", { path: "data/note.md" })).status, 200);
    kept("data/note.md");
    assert.match(real(), /^status: sealed$/m);
    const view = await send("PUT", "/api/view?path=.malachite/views/link.toml", { text: "x = 1\n" });
    assert.equal(view.status, 200);
    kept(".malachite/views/link.toml");
    assert.equal(fs.readFileSync(at(".malachite/views/real.toml"), "utf8"), "x = 1\n");

    // a link to no file is refused, and nothing is made where it points
    fs.symlinkSync("gone.md", at("data/dangling.md"));
    const r = await send("PUT", "/api/note?path=data/dangling.md", { text: "# x\n" });
    assert.equal(r.status, 403);
    assert.equal(r.error, "dangling.md is a link to a file that isn't there");
    kept("data/dangling.md");
    assert.ok(!fs.existsSync(at("data/gone.md")));
  } finally {
    close();
  }
});

test("the trash: an empty id is refused, not the whole trash; an entry without a time is listed", async () => {
  const { at, send, close } = await rig();
  try {
    for (const name of ["x.md", "y.md"]) fs.writeFileSync(at(name), `# ${name}\n`);
    for (const name of ["x.md", "y.md"]) assert.equal((await send("POST", "/api/trash", { path: name })).status, 200);
    const entries = () => fs.readdirSync(at(".malachite/trash")).sort();
    const before = entries();
    assert.equal(before.length, 2);
    assert.notEqual((await send("POST", "/api/trash/delete", { id: "" })).status, 200);
    assert.deepEqual(entries(), before);

    const meta = at(`.malachite/trash/${before[0]}/trashed.json`);
    const { time, ...rest } = JSON.parse(fs.readFileSync(meta, "utf8")) as Record<string, unknown>;
    assert.ok(time);
    fs.writeFileSync(meta, JSON.stringify(rest));
    const listed = await send("GET", "/api/trash");
    assert.equal(listed.status, 200);
    assert.match(JSON.stringify(listed), /x\.md.*y\.md|y\.md.*x\.md/);
  } finally {
    close();
  }
});
