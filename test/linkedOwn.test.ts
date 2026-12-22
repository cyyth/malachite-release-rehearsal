// A hub whose .paperboat is a link is not opened (malachite#545): it says why in plain words, and nothing is written
// in the hub or where the link leads. Not on Windows, where a plain link takes a right of its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { makeHub, tempDir } from "./browser.ts";

const skip = process.platform === "win32" ? "no plain links" : false;

test("a hub whose .paperboat is a link is not opened, and nothing is written", { skip }, async () => {
  const tmp = tempDir("mlc-own-"),
    first = makeHub(path.join(tmp, "first"), { id: "h_first", name: "First" }),
    linked = makeHub(path.join(tmp, "linked"), { id: "h_linked", name: "Linked" });
  fs.writeFileSync(path.join(linked, "a.md"), "# A\n");
  fs.renameSync(path.join(linked, ".paperboat"), path.join(tmp, "elsewhere"));
  fs.symlinkSync("../elsewhere", path.join(linked, ".paperboat"));
  const all = () =>
    [linked, path.join(tmp, "elsewhere")].flatMap((dir) =>
      fs
        .readdirSync(dir, { recursive: true })
        .map((f) => `${dir}/${f}`)
        .sort(),
    );
  const before = all(),
    refusal = `${path.join(fs.realpathSync(linked), ".paperboat")} is a link, not a folder: Malachite didn't open the hub and wrote nothing`;
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(first, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const r = await fetch(`${base}/api/workspace`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ path: linked }),
    });
    assert.equal(r.status, 400);
    assert.deepEqual(await r.json(), { error: refusal, id: "malachite.msg.hub-folder-link" });
    // and started on it from a terminal: the same words, no stack
    const started = spawnSync(process.execPath, ["server/main.ts", linked, "--port", "0"], {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env },
    });
    assert.equal(started.status, 1);
    assert.equal(started.stderr.trim(), `malachite: ${refusal}`);
    assert.deepEqual(all(), before, "nothing written");
  } finally {
    server.closeAllConnections();
    server.close();
    process.env.PAPERBOAT_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
