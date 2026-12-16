// A folder of the open hub that becomes a link to a place outside it is left out, as when the hub opens with it, and
// the server goes on (malachite#544): by the hand of another program, or by restoring a version in which the folder
// was such a link. Not on Windows, where a plain link takes a right of its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { makeHub, tempDir } from "./browser.ts";

const skip = process.platform === "win32" ? "no plain links" : false;

async function rig() {
  const tmp = tempDir("mlc-fl-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_folderlink", name: "Folder link" }),
    outside = path.join(tmp, "outside"),
    at = (rel: string) => path.join(hub, rel);
  fs.writeFileSync(at("top.md"), "# Top\n");
  fs.mkdirSync(at("data/sub"), { recursive: true });
  fs.writeFileSync(at("data/a.md"), "# A\n");
  fs.writeFileSync(at("data/sub/b.md"), "# B\n");
  fs.mkdirSync(path.join(outside, "deeper"), { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.md"), "# Elsewhere\n");
  const home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = async (url: string) => (await fetch(`${base}${url}`, { headers: { origin: base } })).json();
  const post = async (url: string, body: object) =>
    (
      await fetch(`${base}${url}`, {
        method: "POST",
        headers: { origin: base, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json();
  const notes = async () => ((await get("/api/index")) as { path: string }[]).map((i) => i.path).sort();
  /** The index, once the watcher has told of what changed. */
  const listed = async (want: string[]) => {
    for (let i = 0; i < 100 && String(await notes()) !== String(want); i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(await notes(), want);
  };
  return {
    at,
    outside,
    get,
    post,
    listed,
    close() {
      server.closeAllConnections();
      server.close();
      process.env.PAPERBOAT_HOME = home;
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

const paths = (es: { path: string; children?: unknown }[]): string[] =>
  es.flatMap((e) => [e.path, ...paths((e.children ?? []) as { path: string }[])]);

test("a folder replaced by a link out of the hub leaves the lists, and the server goes on", { skip }, async () => {
  const { at, outside, get, listed, close } = await rig();
  try {
    await listed(["data/a.md", "data/sub/b.md", "top.md"]);
    fs.rmSync(at("data"), { recursive: true });
    fs.symlinkSync(outside, at("data"));
    await listed(["top.md"]);
    assert.deepEqual(
      paths((await get("/api/tree")) as { path: string }[]).filter((p) => !p.startsWith(".")),
      ["top.md"],
    );
    // nothing is read from where it leads, also what changes there later
    fs.writeFileSync(path.join(outside, "later.md"), "# Later\n");
    fs.writeFileSync(at("new.md"), "# New\n");
    await listed(["new.md", "top.md"]);
  } finally {
    close();
  }
});

test("restoring a version in which a folder was a link out of the hub keeps the server up", { skip }, async () => {
  const { at, outside, post, listed, close } = await rig();
  try {
    fs.rmSync(at("data"), { recursive: true });
    fs.symlinkSync(outside, at("data"));
    await listed(["top.md"]);
    const { id } = (await post("/api/versions/checkpoint", {})) as { id: string };
    assert.ok(id);
    fs.unlinkSync(at("data"));
    fs.mkdirSync(at("data"));
    fs.writeFileSync(at("data/a.md"), "# A again\n");
    await listed(["data/a.md", "top.md"]);
    await post("/api/versions/restore", { id, path: "" });
    assert.ok(fs.lstatSync(at("data")).isSymbolicLink());
    await listed(["top.md"]);
  } finally {
    close();
  }
});
