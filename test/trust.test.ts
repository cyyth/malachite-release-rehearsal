// Hubs you trust: a hub made on this computer, or one you marked trusted, is
// yours: its own packages install silently when it opens. Trust is kept in your settings ($PAPERBOAT_HOME/
// trusted-hubs.json), never in the hub, keyed on the hub's canonical folder together with its id: a hub.toml can claim
// any id, and a copy of a trusted hub elsewhere is not trusted.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// the commands run as `bin/malachite hub …` does, against a home of their own
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pbtrust-")));
const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "malachite");
const hub = (...a: string[]) => {
  const r = spawnSync(bin, ["hub", ...a], {
    env: { ...process.env, PAPERBOAT_HOME: home, HOME: home },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};
const trusted = () =>
  (hub("list", "--json").json() as { name: string; trusted: boolean }[]).map((h) => [h.name, h.trusted]);

test("a hub made here is trusted; one added isn't until you trust it; untrust takes it back", () => {
  const made = hub("new", "lab", "--json");
  assert.equal(made.code, 0, made.err);
  // a hub made elsewhere (its own hub.toml), added here
  const theirs = path.join(home, "shared", "theirs");
  fs.mkdirSync(path.join(theirs, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(theirs, ".paperboat", "hub.toml"), 'id = "their-hub-id"\nname = "theirs"\n');
  assert.equal(hub("add", theirs).code, 0);
  assert.deepEqual(trusted(), [
    ["lab", true],
    ["theirs", false],
  ]);
  assert.match(
    hub("show", "theirs").out,
    /trust\s+not yet: its own packages ask before they install · paperboat hub trust theirs/,
  );

  const t = hub("trust", "theirs");
  assert.equal(t.code, 0, t.err);
  assert.equal(t.out.trim(), "trusted theirs: its own packages install when it opens, without asking");
  assert.deepEqual(trusted(), [
    ["lab", true],
    ["theirs", true],
  ]);
  assert.match(hub("show", "theirs").out, /trust\s+yours: its own packages install when it opens/);
  const kept = JSON.parse(fs.readFileSync(path.join(home, "trusted-hubs.json"), "utf8"));
  assert.deepEqual(
    kept.hubs.map((h: { id: string; path: string }) => [h.id, h.path]).sort(),
    [
      [made.json().id, made.json().path],
      ["their-hub-id", theirs],
    ].sort(),
  );

  assert.equal(
    hub("untrust", "theirs").out.trim(),
    "theirs isn't trusted now: its own packages ask before they install",
  );
  assert.deepEqual(trusted(), [
    ["lab", true],
    ["theirs", false],
  ]);
  assert.equal(hub("trust").code, 2, "which hub?");
});

test("trust is the folder and the id together: a copy elsewhere, or another hub claiming the id, isn't trusted", () => {
  const made = hub("new", "rig", "--json").json();
  // the same id, claimed by a hub in another folder (a copy, or a hub.toml written to claim it)
  const copy = path.join(home, "copy-of-rig");
  fs.cpSync(made.path, copy, { recursive: true });
  assert.equal(hub("add", copy).code, 0); // the list follows the id: the copy takes the original's place in it
  assert.deepEqual(
    trusted().filter(([n]) => n === "rig"),
    [["rig", false]],
  );
  // a folder reached through a link is the folder itself
  const link = path.join(home, "rig-link");
  fs.symlinkSync(made.path, link);
  assert.equal(hub("add", link).code, 0);
  assert.deepEqual(
    trusted().filter(([n]) => n === "rig"),
    [["rig", true]],
  );
});

test("moving a hub with Malachite keeps its trust; removing it from the list forgets it", () => {
  const made = hub("new", "bench", "--json").json();
  const to = path.join(home, "moved", "bench");
  assert.equal(hub("move", "bench", to).code, 0);
  assert.deepEqual(
    trusted().filter(([n]) => n === "bench"),
    [["bench", true]],
  );
  assert.equal(hub("remove", "bench").code, 0);
  assert.ok(
    !JSON.parse(fs.readFileSync(path.join(home, "trusted-hubs.json"), "utf8")).hubs.some(
      (h: { id: string }) => h.id === made.id,
    ),
  );
});
