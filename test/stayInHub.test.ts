// What Malachite keeps of a hub is written and removed in the hub, also when one of its folders changes while the hub
// is open. Not on Windows, where a plain link takes a right of its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { Control } from "../server/control.ts";
import { moveIcons, setIcon } from "../server/folderIcons.ts";
import { History } from "../server/history.ts";
import { detach, Hub } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { setReader } from "../server/readerConf.ts";
import { makeHub, tempDir } from "./browser.ts";

const skip = process.platform === "win32" ? "no plain links" : false;
const tmp = fs.realpathSync(tempDir("mlc-in-"));
const said = path.join(tmp, "said"),
  cli = path.join(tmp, "paperboat");
fs.writeFileSync(cli, `#!/bin/sh\necho "$*" >> '${said}'\necho '[]'\n`, { mode: 0o755 });
const was = { ...process.env };
Object.assign(process.env, {
  PAPERBOAT_BIN: cli,
  PAPERBOAT_HOME: path.join(tmp, "home"),
  XDG_CONFIG_HOME: path.join(tmp, "config"),
});
after(() => {
  process.env = was;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

let n = 0;
/** A hub, and a folder beside it: `away(rel)` moves the hub's folder `rel` there and leaves a link in its place,
 *  `beside()` is all that is there. */
function rig(schema = 3) {
  const dir = path.join(tmp, `${++n}`),
    root = makeHub(path.join(dir, "hub"), { id: `h_in${n}`, name: "Lab" }),
    out = path.join(dir, "out");
  fs.mkdirSync(out);
  if (schema !== 3)
    fs.writeFileSync(path.join(root, ".malachite", "hub.toml"), `id = "h_in${n}"\nname = "Lab"\nschema = ${schema}\n`);
  const away = (rel: string) => {
    const at = path.join(root, rel),
      to = path.join(out, path.basename(rel));
    fs.mkdirSync(at, { recursive: true });
    fs.renameSync(at, to);
    fs.symlinkSync(to, at);
  };
  const beside = () =>
    (fs.readdirSync(out, { recursive: true }) as string[]).sort().map((f) => {
      const p = path.join(out, f);
      return [f, fs.statSync(p).isFile() ? fs.readFileSync(p, "utf8") : null];
    });
  return { dir, root, out, away, beside };
}
const refused = /is outside the folder/;

test("the hub's settings are saved in the hub", { skip }, () => {
  const r = rig(),
    hub = new Hub(r.root);
  r.away(".malachite");
  const before = r.beside();
  assert.throws(() => hub.set("name", "Other"), refused);
  assert.equal(hub.name, "Lab", "not saved: as it was");
  assert.throws(() => hub.setPackage("control", '"^0.3"'), refused);
  assert.deepEqual(r.beside(), before);
});

test("the activity log is written in the hub", { skip }, () => {
  const r = rig(),
    hub = new Hub(r.root);
  r.away(".malachite/log");
  const before = r.beside();
  hub.mkdir("notes");
  assert.ok(fs.statSync(path.join(r.root, "notes")).isDirectory(), "the step itself is done");
  assert.deepEqual(r.beside(), before);

  const two = rig(),
    other = new Hub(two.root);
  other.mkdir("a");
  const log = path.join(two.root, ".malachite", "log"),
    machine = path.join(log, fs.readdirSync(log)[0]),
    month = path.join(machine, fs.readdirSync(machine)[0]),
    kept = path.join(two.out, "kept.txt");
  fs.writeFileSync(kept, "mine\n");
  fs.rmSync(month);
  fs.symlinkSync(kept, month);
  other.mkdir("b");
  assert.equal(fs.readFileSync(kept, "utf8"), "mine\n");
});

test("folder icons are saved and removed in the hub", { skip }, () => {
  const r = rig(),
    hub = new Hub(r.root);
  fs.mkdirSync(path.join(r.root, "notes"));
  setIcon(hub, "notes", "📌");
  r.away(".malachite");
  const before = r.beside();
  assert.throws(() => setIcon(hub, "notes", "🔬"), refused);
  assert.throws(() => setIcon(hub, "notes", ""), refused);
  // a folder renamed is renamed: its icon that can't be saved now doesn't fail the step
  fs.renameSync(path.join(r.root, "notes"), path.join(r.root, "work"));
  moveIcons(r.root, "notes", "work");
  assert.deepEqual(r.beside(), before);
});

test("the reader's settings are saved and removed in the hub", { skip }, () => {
  const r = rig(),
    hub = new Hub(r.root);
  setReader(hub, "title", "Book");
  r.away(".malachite");
  const before = r.beside();
  assert.throws(() => setReader(hub, "title", ""), refused);
  assert.throws(() => setReader(hub, "title", "Other"), refused);
  assert.deepEqual(r.beside(), before);
});

test("this machine's history bundle is written in the hub", { skip }, () => {
  const r = rig(),
    hub = new Hub(r.root);
  fs.writeFileSync(path.join(r.root, "a.md"), "# A\n");
  const history = new History(hub);
  history.save();
  r.away(".malachite/history");
  const before = r.beside();
  assert.throws(() => history.pack(), refused);
  assert.deepEqual(r.beside(), before);
});

test("an older hub's log moves within the hub", { skip }, () => {
  for (const rel of ["log", ".malachite/log"]) {
    const r = rig(2);
    fs.mkdirSync(path.join(r.root, "log"));
    fs.writeFileSync(path.join(r.root, "log", "2024-01.jsonl"), "{}\n");
    r.away(rel);
    const before = r.beside();
    new Hub(r.root);
    assert.deepEqual(r.beside(), before, rel);
  }
});

test("a copy made its own hub removes only what is in it", { skip }, () => {
  const r = rig();
  fs.writeFileSync(path.join(r.root, ".malachite", "serving.pid"), "1");
  r.away(".malachite");
  const before = r.beside();
  assert.throws(() => detach(r.root), refused);
  assert.deepEqual(r.beside(), before);
});

/** Malachite served on the hub `root`, and a POST to it. */
async function served(root: string) {
  const { server } = serve(root, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    post: async (url: string, body: object) => {
      const r = await fetch(base + url, {
        method: "POST",
        headers: { origin: base, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: (await r.json()) as { error?: string } };
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

test("the serving note is written in the hub", { skip }, async () => {
  const r = rig(),
    kept = path.join(r.out, "kept.txt");
  fs.writeFileSync(kept, "mine\n");
  fs.symlinkSync(kept, path.join(r.root, ".malachite", "serving.pid"));
  const app = await served(r.root);
  try {
    assert.equal(fs.readFileSync(kept, "utf8"), "mine\n");
    assert.equal(fs.readFileSync(path.join(r.root, ".malachite", "serving.pid"), "utf8"), String(process.pid));
  } finally {
    app.close();
  }
});

test("Make a package in the hub asks for nothing to be written outside it", { skip }, async () => {
  for (const rel of ["packages", ".malachite"]) {
    const r = rig();
    fs.writeFileSync(path.join(r.root, "a.md"), "# A\n");
    const app = await served(r.root);
    try {
      r.away(rel);
      const made = await app.post("/api/make", { name: "tools", files: ["a.md"], licence: "MIT", where: "hub" });
      assert.equal(made.status, 403, `${rel}: ${JSON.stringify(made.json)}`);
      assert.match(made.json.error ?? "", refused);
      assert.ok(!fs.existsSync(said) || !fs.readFileSync(said, "utf8").includes("package make"), rel);
    } finally {
      app.close();
    }
  }
});
