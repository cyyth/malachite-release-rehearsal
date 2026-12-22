// Removing a hub from your list: the page asks what only that hub
// brought, and the removal forgets the hub, takes back its trust, and removes the packages ticked.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { known } from "../server/knownHubs.ts";
import { serve } from "../server/main.ts";
import { isTrusted, trust } from "../server/trust.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const bin = path.join(tmp("hubrm-bin-"), "paperboat"),
  said = path.join(path.dirname(bin), "said");
fs.writeFileSync(
  bin,
  `#!/bin/sh
printf '%s\\n' "$*" >> "${said}"
case "$1 $2" in
  "package status") printf '{"packages":[{"name":"mytools","version":"0.3.0","hub":{"id":"h_rm","name":"Pump study","path":"x"},"dependencies":{},"pinned_by":null}]}' ;;
  "package check") echo '[]' ;;
  "package remove") echo '{"removed":true}' ;;
  *) echo '[]' ;;
esac
`,
  { mode: 0o755 },
);
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("hubrm-pb-");
process.env.HOME = tmp("hubrm-home-");
process.env.XDG_CONFIG_HOME = tmp("hubrm-cfg-");

test("remove a hub: what only it brought is offered; the removal forgets it, untrusts it, removes what was ticked", async () => {
  const dir = tmp("hubrm-hub-");
  fs.mkdirSync(path.join(dir, ".paperboat"));
  fs.writeFileSync(path.join(dir, ".paperboat", "hub.toml"), 'id = "h_rm"\nname = "Pump study"\nschema = 3\n');
  // recorded from this hub's folder, and one from a copy of it elsewhere that claims the same id: never offered
  fs.writeFileSync(
    bin,
    fs
      .readFileSync(bin, "utf8")
      .replace('"path":"x"}', `"path":"${dir}"}`)
      .replace(
        '"pinned_by":null}]}',
        `"pinned_by":null},{"name":"copied","version":"1.0.0","hub":{"id":"h_rm","name":"Pump study","path":"${dir}-copy"},"dependencies":{},"pinned_by":null}]}`,
      ),
  );
  trust("h_rm", dir);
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
    await post("/api/hub/packages/open", {}); // the hub is open, so it is in the list
    assert.ok(known().some((k) => k.id === "h_rm"));
    const b = await post("/api/hubs/brought", { id: "h_rm" });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.deepEqual(b.json.remove, [{ name: "mytools", version: "0.3.0" }]);
    const r = await post("/api/hubs/remove", { id: "h_rm", packages: ["mytools", "copied"] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.removed, ["mytools"]);
    assert.ok(!known().some((k) => k.id === "h_rm"), "forgotten");
    assert.equal(isTrusted("h_rm", dir), false, "its trust goes with it, as `malachite hub remove`");
    assert.ok(fs.readFileSync(said, "utf8").includes("package remove mytools"));
    assert.ok(!fs.readFileSync(said, "utf8").includes("package remove copied"), "the copy's package stays");
  } finally {
    server.close();
  }
});
