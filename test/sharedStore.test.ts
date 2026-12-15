// recent.json and settings.json under $PAPERBOAT_HOME are shared with every app: written whole and renamed, and a file
// found cut short (another writer mid-write, a crash) is read again, never saved over (malachite#496).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addRecent, dropRecent, recent, settings } from "../server/knownHubs.ts";

function withHome<T>(fn: (home: string) => Promise<T> | T) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-store-")));
  const was = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = home;
  return Promise.resolve(fn(home)).finally(() => {
    if (was === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = was;
    fs.rmSync(home, { recursive: true, force: true });
  });
}

test("recent.json is read all the time while it is saved many times: never empty, never cut short", async () => {
  await withHome(async (home) => {
    const file = path.join(home, "recent.json");
    addRecent({ kind: "folder", path: "/first" });
    // a reader in its own process, reading as fast as it can until told to stop
    const reader = spawn(
      process.execPath,
      [
        "-e",
        `const fs = require("node:fs"); let reads = 0, bad = 0;
         process.stdin.on("data", () => { console.log(JSON.stringify({ reads, bad })); process.exit(0); });
         console.log("ready");
         (async () => { for (;;) { reads++; try { JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8")); } catch { bad++; }
           if (reads % 200 === 0) await new Promise((r) => setImmediate(r)); } })();`,
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    let out = "";
    reader.stdout.on("data", (d) => {
      out += d;
    });
    while (!out.includes("ready")) await new Promise((r) => setTimeout(r, 10));
    for (let i = 0; i < 300; i++) {
      addRecent({ kind: "folder", path: `/f${i}` });
      if (i % 20 === 0) await new Promise((r) => setImmediate(r));
    }
    reader.stdin.write("stop\n");
    await new Promise((r) => reader.on("close", r));
    const { reads, bad } = JSON.parse(out.trim().split("\n").at(-1)!);
    assert.ok(reads > 100, `the reader read ${reads} times`);
    assert.equal(bad, 0, `${bad} of ${reads} reads found no whole file`);
    assert.equal(recent().length, 40);
    assert.deepEqual(fs.readdirSync(home), ["recent.json"], "no temp file is left");
  });
});

test("a recent.json that is no JSON is kept aside, not saved over", async () => {
  await withHome(async (home) => {
    const cut = '{"version":1,"recent":[{"kind":"folder","path":"/mine","app":"julix","at":1},{"kind":"fol';
    fs.writeFileSync(path.join(home, "recent.json"), cut);
    assert.deepEqual(recent(), []);
    addRecent({ kind: "folder", path: "/new" });
    const names = fs.readdirSync(home);
    const kept = names.find((n) => n.startsWith("recent.json.bad-"));
    assert.ok(kept, `the cut file stays: ${names}`);
    assert.equal(fs.readFileSync(path.join(home, kept), "utf8"), cut);
    assert.deepEqual(
      recent().map((e) => e.path),
      ["/new"],
    );
    dropRecent();
    assert.ok(fs.existsSync(path.join(home, kept)));
  });
});

test("settings.json found cut short while another writer finishes it is read whole", async () => {
  await withHome(async (home) => {
    const file = path.join(home, "settings.json");
    const whole = JSON.stringify({ version: 1, theme: "dark", "malachite.margin": "zen" });
    fs.writeFileSync(file, whole.slice(0, 20));
    // the writer finishes 30 ms after it says it is ready, from another process (this one is busy reading)
    const writer = spawn(
      process.execPath,
      [
        "-e",
        `console.log("ready"); setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(whole)}), 30)`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise((r) => writer.stdout.once("data", r));
    assert.deepEqual(settings(), JSON.parse(whole));
    // a file that stays no JSON is no settings, and stays as it is
    fs.writeFileSync(file, "{ nope");
    assert.deepEqual(settings(), {});
    assert.equal(fs.readFileSync(file, "utf8"), "{ nope");
  });
});
