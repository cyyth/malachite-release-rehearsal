// Settings › Hub › Packages, Add to this hub… and ×: the packages
// you have, to add; one added goes in hub.toml [packages] at ^ the version you have; × takes an entry off and never
// uninstalls (the CLI is never asked to remove). An example is read as it is.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { packagesIn } from "../server/hubToml.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const bin = path.join(tmp("hubadd-bin-"), "paperboat"),
  said = path.join(path.dirname(bin), "said");
fs.writeFileSync(
  bin,
  `#!/bin/sh
printf '%s\\n' "$*" >> "${said}"
case "$1 $2" in
  "package list") echo '[{"name":"control","version":"0.3.1","source":"index:paperboat-index"},{"name":"controlviz","version":"0.1.0","source":"/x"}]' ;;
  *) echo '[]' ;;
esac
`,
  { mode: 0o755 },
);
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("hubadd-pb-");
process.env.HOME = tmp("hubadd-home-");
process.env.XDG_CONFIG_HOME = tmp("hubadd-cfg-");

test("Add to this hub writes ^ the version you have; × takes it off and uninstalls nothing", async () => {
  const dir = tmp("hubadd-hub-"),
    file = path.join(dir, ".paperboat", "hub.toml");
  fs.mkdirSync(path.join(dir, ".paperboat"));
  fs.writeFileSync(
    file,
    'id = "h_add"\nname = "Pump study"\nschema = 3\n\n[packages]\nmytools = { path = "packages/mytools" }\n',
  );
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const ask = (method: string, url: string, body?: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const have = await ask("GET", "/api/packages/installed");
    assert.equal(have.status, 200, JSON.stringify(have.json));
    assert.deepEqual(have.json, [
      { name: "control", version: "0.3.1" },
      { name: "controlviz", version: "0.1.0" },
    ]);

    const added = await ask("POST", "/api/hub/packages/add", { package: "control" });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    assert.deepEqual(packagesIn(fs.readFileSync(file, "utf8")), {
      mytools: '{ path = "packages/mytools" }',
      control: '"^0.3.1"',
    });
    assert.ok(Array.isArray(added.json.notice), "the table's rows again");
    assert.equal(
      (await ask("POST", "/api/hub/packages/add", { package: "control" })).status,
      409,
      "in the hub already",
    );
    assert.equal(
      (await ask("POST", "/api/hub/packages/add", { package: "nothere" })).status,
      404,
      "one you don't have",
    );
    assert.equal((await ask("POST", "/api/hub/packages/add", { package: "--from" })).status, 400);

    const off = await ask("POST", "/api/hub/packages/takeoff", { package: "control" });
    assert.equal(off.status, 200, JSON.stringify(off.json));
    assert.deepEqual(packagesIn(fs.readFileSync(file, "utf8")), { mytools: '{ path = "packages/mytools" }' });
    assert.equal(
      (await ask("POST", "/api/hub/packages/takeoff", { package: "control" })).status,
      404,
      "not in the hub",
    );
    // the hub's own taken off: its entry only; its folder and what you installed stay
    assert.equal((await ask("POST", "/api/hub/packages/takeoff", { package: "mytools" })).status, 200);
    assert.deepEqual(packagesIn(fs.readFileSync(file, "utf8")), {});
    assert.ok(!fs.readFileSync(said, "utf8").includes("package remove"), "never uninstalled");
    assert.match(fs.readFileSync(file, "utf8"), /^name = "Pump study"$/m, "the rest as it was");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
