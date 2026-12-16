// A note that can't be read (no read permission) is left out as one that is gone, and the server goes on: when it is so
// as the hub opens, and when it changes while the hub is open. Not on Windows, which has no such mode, nor as root, who
// reads every file.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { History } from "../server/history.ts";
import { Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { makeHub, tempDir } from "./browser.ts";

const skip = process.platform === "win32" ? "no modes" : process.getuid?.() === 0 ? "root reads every file" : false;

test("a note that can't be read doesn't stop the hub from opening, nor the server when it changes", {
  skip,
}, async () => {
  const tmp = tempDir("mlc-ur-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_unreadable", name: "Unreadable" }),
    at = (rel: string) => path.join(hub, rel);
  fs.writeFileSync(at("open.md"), "# Open\n");
  fs.writeFileSync(at("closed.md"), "# Closed\n");
  fs.chmodSync(at("closed.md"), 0o000);
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = async (url: string) => (await fetch(`${base}${url}`, { headers: { origin: base } })).json();
  /** The index, once the watcher has told of what changed. */
  const listed = async (want: string[]) => {
    const notes = async () => ((await get("/api/index")) as { path: string }[]).map((i) => i.path).sort();
    for (let i = 0; i < 100 && String(await notes()) !== String(want); i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(await notes(), want);
  };
  try {
    await listed(["open.md"]);
    // it changes, still unreadable
    fs.chmodSync(at("closed.md"), 0o200);
    fs.appendFileSync(at("closed.md"), "More.\n");
    fs.chmodSync(at("closed.md"), 0o000);
    fs.writeFileSync(at("new.md"), "# New\n");
    await listed(["new.md", "open.md"]);
    // readable again, it is back; taken again as it changes, it leaves
    fs.chmodSync(at("closed.md"), 0o644);
    fs.appendFileSync(at("closed.md"), "Again.\n");
    await listed(["closed.md", "new.md", "open.md"]);
    fs.appendFileSync(at("open.md"), "Last words.\n");
    fs.chmodSync(at("open.md"), 0o000);
    await listed(["closed.md", "new.md"]);
    // and versions are still made: of everything that can be read
    fs.writeFileSync(at("last.md"), "# Last\n");
    await fetch(`${base}/api/versions/checkpoint`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: "{}",
    });
    const { versions } = (await get("/api/versions?path=last.md")) as { versions: unknown[] };
    assert.equal(versions.length, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    process.env.PAPERBOAT_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("another machine's past joins with a note that can't be read, and the file stays", { skip }, () => {
  const tmp = tempDir("mlc-ur2-"),
    a = makeHub(path.join(tmp, "a"), { id: "h_unreadable2", name: "Unreadable" }),
    b = path.join(tmp, "b"),
    was = [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] as const;
  const on = (machine: string, fn: () => void) => {
    process.env.PAPERBOAT_HOME = path.join(tmp, `home-${machine}`);
    process.env.MALACHITE_MACHINE = machine;
    fn();
  };
  try {
    fs.cpSync(a, b, { recursive: true }); // synced before either machine had a version
    for (const [machine, dir] of [
      ["desk", a],
      ["laptop", b],
    ])
      on(machine, () => {
        const h = new History(new Hub(dir));
        fs.writeFileSync(path.join(dir, `${machine}.md`), `from the ${machine}\n`);
        h.save();
        h.pack();
      });
    fs.cpSync(path.join(b, ".malachite", "history"), path.join(a, ".malachite", "history"), { recursive: true });
    fs.writeFileSync(path.join(a, "closed.md"), "# Closed\n");
    fs.chmodSync(path.join(a, "closed.md"), 0o000);
    on("desk", () => {
      const h = new History(new Hub(a));
      assert.deepEqual(h.merge(), ["laptop"]);
      assert.ok(h.versions(".").some((v) => v.what === "History from laptop"));
    });
    assert.equal(fs.statSync(path.join(a, "closed.md")).size, 9);
  } finally {
    [process.env.PAPERBOAT_HOME, process.env.MALACHITE_MACHINE] = was as [string, string];
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
