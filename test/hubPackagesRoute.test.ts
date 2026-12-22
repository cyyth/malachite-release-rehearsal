// The page server's routes for a hub's packages: opening asks `paperboat package check <hub>`; a hub
// you trust installs its own from its folder; the NeedsNotice's install takes a package from the hub or an index, and
// refuses a name or a path that isn't one.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { trust } from "../server/trust.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const bin = path.join(tmp("hubpk-bin-"), "paperboat"),
  said = path.join(path.dirname(bin), "said");
fs.writeFileSync(
  bin,
  `#!/bin/sh
printf '%s\\n' "$*" >> "${said}"
case "$1 $2" in
  "package check") printf '[{"kind":"package","name":"mytools","range":"0.2.0","state":"missing","have":null,"from":null,"install":{"package":"mytools","version":"0.2.0","update":false,"path":"%s/packages/mytools"}},{"kind":"package","name":"optimization","range":"^0.2","state":"missing","have":null,"from":null,"install":{"package":"optimization","version":"0.2.0","update":false}}]' "$3" ;;
  "package install") echo '{"name":"x","installed":[{}],"pending":[],"skipped":[]}' ;;
  *) echo '{"error":"no"}'; exit 2 ;;
esac
`,
  { mode: 0o755 },
);
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("hubpk-pb-");
process.env.HOME = tmp("hubpk-home-");

test("opening a hub you trust installs its own packages; the notice's install takes the hub's or an index's", async () => {
  const dir = tmp("hubpk-hub-");
  fs.mkdirSync(path.join(dir, ".paperboat"));
  fs.writeFileSync(path.join(dir, ".paperboat", "hub.toml"), 'id = "h_route"\nname = "Pump study"\nschema = 3\n');
  trust("h_route", dir);
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const post = (url: string, body: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const o = await post("/api/hub/packages/open", {});
    assert.equal(o.status, 200, JSON.stringify(o.json));
    assert.deepEqual(o.json.installed, [{ name: "mytools", version: "0.2.0", update: false, addons: 1 }]);
    // the notice: the hub's needs as they are after opening installed, checked again (this stand-in's check says the same)
    assert.deepEqual(
      o.json.notice.map((r: { name: string }) => r.name),
      ["mytools", "optimization"],
    );
    const c = await post("/api/hub/packages/check", {});
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.equal(c.json.trusted, true);
    // Settings › Hub › Packages: Trust this hub, off and on again (kept in your settings, never in the hub)
    assert.equal((await post("/api/hub/trust", { trusted: false })).status, 200);
    assert.equal((await post("/api/hub/packages/check", {})).json.trusted, false);
    assert.equal((await post("/api/hub/trust", { trusted: true })).status, 200);
    assert.equal((await post("/api/hub/packages/check", {})).json.trusted, true);
    assert.deepEqual(
      c.json.notice.map((r: { name: string; folder?: string }) => [r.name, r.folder ?? null]),
      [
        ["mytools", "packages/mytools"],
        ["optimization", null],
      ],
    );
    assert.equal((await post("/api/hub/packages/install", { package: "optimization", version: "0.2.0" })).status, 200);
    // the row's path as the CLI says it, absolute; one outside the hub is refused
    assert.equal(
      (
        await post("/api/hub/packages/install", {
          package: "mytools",
          version: "0.2.0",
          path: path.join(dir, "packages", "mytools"),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await post("/api/hub/packages/install", {
          package: "mytools",
          version: "1",
          path: path.join(path.dirname(dir), "elsewhere"),
        })
      ).status,
      400,
    );
    // a folder in the hub that is a link leading out is outside too
    fs.mkdirSync(path.join(dir, "packages"), { recursive: true });
    fs.symlinkSync(tmp("hubpk-out-"), path.join(dir, "packages", "linked"));
    assert.equal(
      (await post("/api/hub/packages/install", { package: "linked", version: "1", path: "packages/linked" })).status,
      400,
    );
    assert.equal(
      (
        await post("/api/hub/packages/install", {
          package: "linked",
          version: "1",
          path: path.join(dir, "packages", "linked"),
        })
      ).status,
      400,
    );
    assert.equal((await post("/api/hub/packages/install", { package: "--from", version: "1" })).status, 400);
    assert.equal(
      (await post("/api/hub/packages/install", { package: "mytools", version: "1", path: "../elsewhere" })).status,
      400,
    );
    const lines = fs
      .readFileSync(said, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("package "));
    assert.deepEqual(lines, [
      `package check ${dir} --json`,
      `package install --from ${path.join(dir, "packages", "mytools")} --hub ${dir} --json`,
      `package check ${dir} --json`,
      `package check ${dir} --json`,
      `package check ${dir} --json`,
      `package check ${dir} --json`,
      "package install optimization@0.2.0 --json",
      `package install --from ${path.join(dir, "packages", "mytools")} --hub ${dir} --json`,
    ]);
  } finally {
    server.close();
  }
});

test("in a hub you don't trust, the notice's install of its own package asks the question again instead", async () => {
  const dir = tmp("hubpk-hub-");
  fs.mkdirSync(path.join(dir, ".paperboat"));
  fs.mkdirSync(path.join(dir, "packages", "mytools"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".paperboat", "hub.toml"),
    'id = "h_other"\nname = "Pump study"\nauthor = "Mara Lind"\nschema = 3\n',
  );
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const post = (url: string, body: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    fs.writeFileSync(said, "");
    const i = await post("/api/hub/packages/install", {
      package: "mytools",
      version: "0.2.0",
      path: path.join(dir, "packages", "mytools"),
    });
    assert.equal(i.status, 200, JSON.stringify(i.json));
    assert.deepEqual(
      i.json.ask?.ask?.map((a: { name: string }) => a.name),
      ["mytools"],
      "the question, not an install",
    );
    const a = await post("/api/hub/packages/ask", { packages: ["mytools", "optimization"] });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.deepEqual(
      a.json.ask.map((x: { name: string }) => x.name),
      ["mytools"],
    );
    const installs = fs
      .readFileSync(said, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("package install") && !l.includes("--dry-run"));
    assert.deepEqual(installs, [], "nothing installed");
    // an index package is still your click: it installs
    assert.equal((await post("/api/hub/packages/install", { package: "optimization", version: "0.2.0" })).status, 200);
  } finally {
    server.close();
  }
});
