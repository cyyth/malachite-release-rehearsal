// The docs export and the help ids (paperboat-ui docs/export.md): every id the page or the server uses is exported and
// every exported id is used; the page's toasts and the server's refusals take their words from the catalogue
// (shared/messages.ts), never inline; docs/export/ is as the code makes it, and --check says when it isn't. The F1 key
// itself, in the page: f1.test.ts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MESSAGES, say } from "../shared/messages.ts";

const root = path.join(import.meta.dirname, "..");
const read = (dir: string) =>
  fs
    .readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => ({ file: `${dir}/${f}`, text: fs.readFileSync(path.join(root, dir, f), "utf8") }));
const client = read("client"),
  server = read("server");
const helpTs = client.find((f) => f.file === "client/help.ts")!.text;
/** INTERFACE's ids, read from client/help.ts (it imports the kit, which node doesn't load as it is). */
const iface = [
  ...helpTs.matchAll(/\{ id: "(malachite\.(?:panel|page|dialog)\.[a-z0-9-]+)", kind: "(\w+)", title: "([^"]+)"/g),
].map((m) => ({ id: m[1], kind: m[2], title: m[3] }));

test("every panel, page and dialog id is used by the page, and every one the page uses is exported", () => {
  assert.ok(iface.length >= 30, "INTERFACE read from client/help.ts");
  const used = new Set<string>();
  for (const { file, text } of client) {
    if (file === "client/help.ts") continue;
    for (const m of text.matchAll(/HELP(?:\.([a-z]+)|\["([a-z-]+)"\])/g)) used.add(m[1] ?? m[2]);
    // an id is always HELP.<name>, never typed out
    assert.doesNotMatch(text, /"malachite\.(panel|page|dialog)\./, `${file} types an id out: use HELP`);
  }
  const names = new Set(iface.map((e) => e.id.split(".")[2]));
  assert.deepEqual(
    [...used].filter((n) => !names.has(n)),
    [],
    "used, not in INTERFACE",
  );
  assert.deepEqual(
    [...names].filter((n) => !used.has(n)),
    [],
    "in INTERFACE, used nowhere",
  );
});

test("every message id the page or the server uses is in the catalogue, and every one in it is used", () => {
  const ids = new Set<string>(MESSAGES.map((m) => m.id));
  const used = new Set<string>();
  for (const { file, text } of [...client, ...server]) {
    for (const m of text.matchAll(/"(malachite\.msg\.[a-z0-9-]+)"/g)) {
      assert.ok(ids.has(m[1]), `${file}: ${m[1]} isn't in shared/messages.ts`);
      used.add(m[1]);
    }
  }
  assert.deepEqual(
    [...ids].filter((id) => !used.has(id)),
    [],
    "in the catalogue, used nowhere",
  );
});

test("the catalogue: ids of the form, said once, meaning and fix, every {value} declared and used", () => {
  const seen = new Set<string>();
  for (const m of MESSAGES) {
    assert.match(m.id, /^malachite\.msg\.[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(!seen.has(m.id), `${m.id} twice`);
    seen.add(m.id);
    assert.ok(m.meaning.length > 10 && m.fix.length > 5, `${m.id}: meaning and fix`);
    const holes = new Set([...`${m.title} ${"detail" in m ? m.detail : ""}`.matchAll(/\{(\w+)\}/g)].map((x) => x[1]));
    const params = new Set(Object.keys(("params" in m ? m.params : undefined) ?? {}));
    assert.deepEqual([...holes].sort(), [...params].sort(), `${m.id}: its {values} and params`);
  }
  assert.deepEqual(say("malachite.msg.file-not-found", { path: "a.md" }).id, "malachite.msg.file-not-found");
  assert.match(say("malachite.msg.file-not-found", { path: "a.md" }).title, /a\.md/);
});

test("no inline words left where the messages come from: toasts, refusals, the server's news", () => {
  for (const { file, text } of client) {
    // a toast is a catalogue message (toast(id, …)), or a server's said one (news(said))
    assert.doesNotMatch(text, /show\(\{[^)]*\btitle:\s*[`"']/, `${file}: a toast with its own words`);
  }
  for (const { file, text } of server) {
    assert.doesNotMatch(text, /new (Hub|Control)Error\(\s*[`"']/, `${file}: an error with its own words`);
    assert.doesNotMatch(text, /new NoSession\(\s*[`"']/, `${file}: an error with its own words`);
    assert.doesNotMatch(text, /send\(res, \d+, \{ error: [`"']/, `${file}: a refusal with its own words`);
  }
});

test("docs/export is as the code makes it, holds every id, and --check fails when it is stale", () => {
  const run = (...a: string[]) =>
    execFileSync(process.execPath, [path.join(root, "scripts/docs-export.ts"), ...a], { cwd: root, stdio: "pipe" });
  run("--check");
  const dir = path.join(root, "docs/export");
  const help = JSON.parse(fs.readFileSync(path.join(dir, "help-ids.json"), "utf8"));
  assert.equal(help.schema, "paperboat-help-ids/1");
  assert.equal(help.app, "malachite");
  const ids = help.ids.map((e: { id: string }) => e.id);
  assert.deepEqual(
    ids.slice(0, iface.length),
    iface.map((e) => e.id),
    "the interface first, in window order",
  );
  for (const m of MESSAGES) assert.ok(ids.includes(m.id), m.id);
  for (const k of ["kit.msg.failed", "kit.msg.copied"]) assert.ok(ids.includes(k), k);
  const keys = JSON.parse(fs.readFileSync(path.join(dir, "keys.json"), "utf8")).keys as {
    keys: string;
    command: string;
    where: string;
    from?: string;
    does?: string;
  }[];
  assert.ok(keys.some((k) => k.keys === "Ctrl Enter" && k.command === "note.runCell" && k.where === "editor"));
  assert.ok(keys.some((k) => k.keys === "Ctrl ," && k.from === "kit"));
  const f1 = keys.find((k) => k.keys === "F1");
  assert.match(f1?.does ?? "", /its page in the Interface reference/);
  const commands = JSON.parse(fs.readFileSync(path.join(dir, "commands.json"), "utf8")).commands as {
    id: string;
    when?: string;
  }[];
  assert.ok(commands.length > 30 && commands.some((c) => c.when));
  const settings = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).settings as {
    key: string;
    values?: unknown[];
  }[];
  assert.deepEqual(settings.find((s) => s.key === "editor.fontSize")?.values, [11, 12, 12.5, 13, 14, 15, 16]);
  assert.ok(settings.some((s) => s.key.startsWith("malachite.")));
  const messages = JSON.parse(fs.readFileSync(path.join(dir, "messages.json"), "utf8")).messages as {
    id: string;
    from: string;
  }[];
  assert.ok(
    messages.some((m) => m.from === "server") &&
      messages.some((m) => m.from === "page") &&
      messages.some((m) => m.from === "kit"),
  );

  // stale: a changed file, a missing one and a leftover each fail --check, and the export puts them right
  const file = path.join(dir, "keys.json"),
    was = fs.readFileSync(file, "utf8"),
    extra = path.join(dir, "old.json");
  try {
    fs.writeFileSync(file, was.replace("note.runCell", "note.runcell"));
    assert.throws(() => run("--check"));
    fs.rmSync(file);
    assert.throws(() => run("--check"));
    run();
    assert.equal(fs.readFileSync(file, "utf8"), was);
    fs.writeFileSync(extra, "{}");
    assert.throws(() => run("--check"));
  } finally {
    fs.writeFileSync(file, was);
    fs.rmSync(extra, { force: true });
  }
  run("--check");
});

test("the server's refusal names its message", async () => {
  const { serve } = await import("../server/main.ts");
  const { Control } = await import("../server/control.ts");
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-docs-")));
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_docstest"\nname = "docs"\nschema = 3\n');
  const env = { PAPERBOAT_HOME: process.env.PAPERBOAT_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  process.env.XDG_CONFIG_HOME = path.join(tmp, "config");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  try {
    const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const r = await fetch(`${at}/api/station?path=${encodeURIComponent("gone.pst")}`);
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), {
      error: say("malachite.msg.file-not-found", { path: "gone.pst" }).title,
      id: "malachite.msg.file-not-found",
    });
  } finally {
    await new Promise((r) => server.close(r));
    for (const [k, v] of Object.entries(env))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
