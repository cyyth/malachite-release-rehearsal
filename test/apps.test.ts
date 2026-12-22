import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";

// a stand-in paperboat CLI: julix is installed, `app open` answers a session for the folder it was given
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const home = tmp("apps-home-"),
  bin = path.join(tmp("apps-bin-"), "paperboat");
fs.writeFileSync(
  bin,
  `#!/bin/sh
case "$1 $2" in
  "app list") echo '[{"name":"malachite","label":"Malachite","installed":{},"opens":["md"]},{"name":"julix","label":"Julix","installed":{},"opens":["jl","mx"]},{"name":"articula","label":"Articula","installed":null,"opens":["mo","fmu"]}]' ;;
  "launcher --page") echo "$*" > "$(dirname "$0")/launcher-args"; echo '{}' ;;
  "example list") echo "$*" > "$(dirname "$0")/example-args"; echo '[{"id":"malachite/tank-lab","app":"malachite","kind":"hub","name":"Tank Lab","description":"","path":"/x/malachite/tank-lab"}]' ;;
  "example open") [ "$3" = malachite/tank-lab ] || { echo '{"error":"no such example"}'; exit 2; }; echo "$*" > "$(dirname "$0")/example-args"; echo '{"id":"malachite/tank-lab","path":"/home/x/examples/malachite/tank-lab","session":{}}' ;;
  "example copy") case "$3" in malachite/tank-lab|malachite/old-lab) ;; *) echo '{"error":"no such example"}'; exit 2 ;; esac; echo "$*" > "$(dirname "$0")/example-args"
    name=$(basename "$3"); to="$5/$name"; [ -e "$to" ] && { printf '{"error":"%s is there already; copy it to another folder"}' "$to"; exit 2; }
    if [ "$name" = old-lab ]; then  # an examples package from before the hub's settings moved to .paperboat/: they are in .malachite/
      mkdir -p "$to/.malachite/log/lab" "$to/.malachite/history"; echo '{}' > "$to/.malachite/log/lab/2026-11.jsonl"; : > "$to/.malachite/history/lab.bundle"
      printf 'id = "h_oldlabgolden"\nname = "old-lab-golden"\nschema = 3\nauthor = "lab"\n' > "$to/.malachite/hub.toml"; echo "# Old" > "$to/old.md"
    else
      mkdir -p "$to/.paperboat/log/lab" "$to/.paperboat/history"; echo '{}' > "$to/.paperboat/log/lab/2026-11.jsonl"; : > "$to/.paperboat/history/lab.bundle"
      printf 'id = "h_tanklabgolden"\nname = "tank-lab"\nschema = 3\n' > "$to/.paperboat/hub.toml"; echo "# Tank" > "$to/tank.md"
    fi
    printf '{"id":"%s","app":"malachite","path":"%s","cache":false}' "$3" "$to" ;;
  "session list") echo '[{"id":"julix-1","app":"julix","url":"http://127.0.0.1:30473/","project":"/w","started":5}]' ;;
  "app open") echo "$*" > "$(dirname "$0")/app-args"; printf '{"id":"%s-1","url":"http://127.0.0.1:30473/","project":"%s"}' "$3" "$4" ;;
  *) echo '{"error":"no"}'; exit 2 ;;
esac
`,
  { mode: 0o755 },
);
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("apps-pb-");
process.env.HOME = home;

test("a file another app draws: open it there on the hub, or copy it out of the hub", async () => {
  const dir = tmp("apps-hub-");
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.writeFileSync(path.join(dir, "scripts", "fit.jl"), "1 + 1\n");
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const post = (body: object) =>
    fetch(`http://127.0.0.1:${port}/api/apps/open`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const apps = await fetch(`http://127.0.0.1:${port}/api/apps`).then((r) => r.json());
    // the registry's apps, each with the types it opens (apps.toml opens: who opens a file) and whether it is here
    assert.deepEqual(apps, [
      { name: "malachite", label: "Malachite", opens: ["md"], installed: true },
      { name: "julix", label: "Julix", opens: ["jl", "mx"], installed: true },
      { name: "articula", label: "Articula", opens: ["mo", "fmu"], installed: false },
    ]);
    const open = await post({ app: "julix", path: "scripts/fit.jl", copy: false });
    assert.equal(open.json.url, "http://127.0.0.1:30473/?open=scripts%2Ffit.jl", "the hub's own file");
    const copy = await post({ app: "julix", path: "scripts/fit.jl", copy: true });
    assert.equal(copy.json.file, "fit.jl");
    assert.equal(fs.readFileSync(path.join(home, "Documents", "paperboat", "julix", "fit.jl"), "utf8"), "1 + 1\n");
    assert.equal(
      (await post({ app: "julix", path: "scripts/fit.jl", copy: true })).json.file,
      "fit (2).jl",
      "a taken name gets a number",
    );
    assert.equal((await post({ app: "articula", path: "scripts/fit.jl", copy: false })).status, 409, "not installed");
    assert.equal(
      (await post({ app: "julix", path: "../outside.jl", copy: true })).status,
      400,
      "paths stay in the hub",
    );
  } finally {
    server.close();
  }
});

test("Manage runtimes…: the Launcher on its Runtimes page", async () => {
  const { server } = serve(null, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/launcher`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: "{}",
    });
    assert.equal(r.status, 200);
    assert.equal(
      fs.readFileSync(path.join(path.dirname(bin), "launcher-args"), "utf8").trim(),
      "launcher --page runtimes --json",
    );
  } finally {
    server.close();
  }
});

test("Open example: <name>: the CLI's list, and open asks it to open the example where it is", async () => {
  const dir = tmp("apps-hubs-"),
    hub = path.join(dir, "mine");
  fs.mkdirSync(hub);
  const { server } = serve(hub, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const args = () => fs.readFileSync(path.join(path.dirname(bin), "example-args"), "utf8").trim();
  const open = (body: object) =>
    fetch(`http://127.0.0.1:${port}/api/examples/open`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    });
  try {
    const list = await fetch(`http://127.0.0.1:${port}/api/examples`).then((r) => r.json());
    assert.deepEqual(
      list.map((e: { id: string }) => e.id),
      ["malachite/tank-lab"],
    );
    assert.equal(args(), "example list --app malachite --index --json", "with the examples of packages you don't have");
    const r = await open({ id: "malachite/tank-lab" });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).path, "/home/x/examples/malachite/tank-lab");
    assert.equal(
      args(),
      `example open malachite/tank-lab --to ${fs.realpathSync(dir)} --json`,
      "its Copy goes beside the open hub, not into it",
    );
    assert.equal((await open({ id: "malachite/tank-lab", to: "~/work" })).status, 200);
    assert.equal(
      args(),
      `example open malachite/tank-lab --to ${path.join(home, "work")} --json`,
      "an example's window passes its folder on",
    );
    assert.equal((await open({ id: "malachite/tank-lab", to: null })).status, 200);
    assert.equal(args(), "example open malachite/tank-lab --json", "null: no folder, the banner asks");
    const bad = await open({ id: "malachite/none" });
    assert.equal(bad.status, 502);
    assert.match((await bad.json()).error, /no such example/, "the CLI's words reach the page");
    assert.equal((await open({ id: "--help" })).status, 400, "an id is never an option");
    assert.equal((await open({ id: "malachite/tank-lab", to: "work" })).status, 400, "a folder is a whole path");
  } finally {
    server.close();
  }
});

test("the example banner's Copy: the CLI copies, the copy becomes a hub of its own, then opens", async () => {
  const { server } = serve(null, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const exArgs = path.join(path.dirname(bin), "example-args");
  const copy = (body: object) =>
    fetch(`http://127.0.0.1:${port}/api/examples/copy`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  const to = tmp("apps-to-"),
    into = path.join(to, "tank-lab");
  try {
    const r = await copy({ id: "malachite/tank-lab", to });
    assert.equal(r.status, 200);
    assert.equal(r.json.path, into);
    assert.equal(
      fs.readFileSync(exArgs, "utf8").trim(),
      `example copy malachite/tank-lab --to ${to} --json`,
      "copied without --open",
    );
    assert.equal(
      fs.readFileSync(path.join(path.dirname(bin), "app-args"), "utf8").trim(),
      `app open malachite ${into} --json`,
      "opened once it is its own hub",
    );
    assert.equal(r.json.session.project, into);
    const conf = fs.readFileSync(path.join(into, ".paperboat", "hub.toml"), "utf8");
    assert.match(conf, /^id = "h_\w+"$/m);
    assert.doesNotMatch(conf, /h_tanklabgolden/, "a new id: not a second root of the example's");
    assert.match(conf, /^name = "tank-lab"$/m, "its other settings stay");
    assert.deepEqual(
      fs.readdirSync(path.join(into, ".paperboat")),
      ["hub.toml"],
      "none of the example's log or history",
    );
    assert.equal(fs.readFileSync(path.join(into, "tank.md"), "utf8"), "# Tank\n", "the files stay");

    const again = await copy({ id: "malachite/tank-lab", to });
    assert.equal(again.status, 502);
    assert.match(again.json.error, /is there already/, "the CLI's words reach the page");
    fs.rmSync(exArgs);
    for (const bad of [
      { id: "malachite/tank-lab", to: "-rf" },
      { id: "malachite/tank-lab", to: "work" },
      { id: "malachite/tank-lab" },
      { id: "-x", to },
      { to },
    ]) {
      assert.equal((await copy(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal(fs.existsSync(exArgs), false, "a bad id or folder never reaches the CLI");
  } finally {
    server.close();
  }
});

/** Every file and folder under `dir` with its text (a folder: null): what "left as it was" is compared on. */
function tree(dir: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const rel of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    const p = path.join(dir, rel);
    out[rel] = fs.lstatSync(p).isDirectory() ? null : fs.readFileSync(p, "utf8");
  }
  return out;
}

test("Copy of an example in the old layout (.malachite/): the copy is made, left as it is, and opens as a plain folder", async () => {
  const { server } = serve(null, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const post = (url: string, body: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  const to = tmp("apps-old-to-"),
    into = path.join(to, "old-lab");
  // what the stand-in CLI copies: an examples package from before the hub's settings moved to .paperboat/
  const copied = {
    ".malachite": null,
    ".malachite/hub.toml": 'id = "h_oldlabgolden"\nname = "old-lab-golden"\nschema = 3\nauthor = "lab"\n',
    ".malachite/log": null,
    ".malachite/log/lab": null,
    ".malachite/log/lab/2026-11.jsonl": "{}\n",
    ".malachite/history": null,
    ".malachite/history/lab.bundle": "",
    "old.md": "# Old\n",
  };
  try {
    // it was a 500 (the copy made, then `detach` read .paperboat/, which isn't there) and no window opened
    const r = await post("/api/examples/copy", { id: "malachite/old-lab", to });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.path, into);
    assert.equal(
      fs.readFileSync(path.join(path.dirname(bin), "app-args"), "utf8").trim(),
      `app open malachite ${into} --json`,
      "opened, as any copy",
    );
    assert.equal(r.json.session.project, into);
    // nothing of the old folder is read or rewritten: .malachite/ is as the CLI copied it (its id and its machines'
    // log and history too, not deleted and not turned into settings), and no .paperboat/ is made
    assert.deepEqual(tree(into), copied);

    // opened, it is a plain folder: it asks to become a hub, and asking makes nothing
    const asked = await post("/api/workspace", { path: into });
    assert.deepEqual([asked.status, asked.json.notHub], [409, { name: "old-lab", path: into }]);
    assert.deepEqual(tree(into), copied);
    // answered, it is a hub of its own with settings of its own: .malachite/ is no source of them, and is still as it was
    const made = await post("/api/workspace", { path: into, make: true });
    assert.equal(made.json.workspace.root, into);
    const conf = fs.readFileSync(path.join(into, ".paperboat", "hub.toml"), "utf8");
    assert.match(conf, /^id = "h_\w+"$/m);
    assert.doesNotMatch(conf, /h_oldlabgolden|old-lab-golden|author = "lab"/, "none of the old folder's settings");
    const left = Object.fromEntries(
      Object.entries(tree(into)).filter(([f]) => f === "old.md" || f.startsWith(".malachite")),
    );
    assert.deepEqual(left, copied, "the files and the leftover .malachite/ stay");
  } finally {
    server.close();
  }
});

test("no paperboat CLI: no examples, and the page still works", async () => {
  const was = process.env.PAPERBOAT_BIN;
  process.env.PAPERBOAT_BIN = path.join(home, "no-such-paperboat");
  const { server } = serve(null, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    assert.deepEqual(await fetch(`http://127.0.0.1:${port}/api/examples`).then((r) => r.json()), []);
  } finally {
    server.close();
    process.env.PAPERBOAT_BIN = was;
  }
});

test("what runs now, for Switch app…: the CLI's sessions as it lists them", async () => {
  const dir = tmp("apps-sessions-");
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    assert.deepEqual(await fetch(`http://127.0.0.1:${port}/api/sessions`).then((r) => r.json()), [
      { id: "julix-1", app: "julix", url: "http://127.0.0.1:30473/", project: "/w", started: 5 },
    ]);
  } finally {
    server.close();
  }
});

test("an example of a package you don't have: listed, open says the install, the plan and the install", async () => {
  // a paperboat with no --index first: the list without it; then one with it
  const dir = tmp("apps-idx-"),
    fake = path.join(dir, "paperboat"),
    said = path.join(dir, "args");
  fs.writeFileSync(
    fake,
    `#!/bin/sh
echo "$*" >> "${said}"
case "$*" in
  "example list --app malachite --index --json") [ -e "${dir}/new" ] || { echo '{"error":"no option --index"}'; exit 2; }
    echo '[{"id":"tanks/tank-lab","app":"malachite","name":"Tank Lab","source":"index","package":"tanks","version":"1.0.0","index":"paperboatlab","path":null}]' ;;
  "example list --app malachite --json") [ -e "${dir}/installed" ] && echo '[{"id":"tanks/tank-lab","app":"malachite","name":"Tank Lab","package":"tanks","path":"/x"}]' || echo '[]' ;;
  "example open tanks/tank-lab --json") [ -e "${dir}/installed" ] && { echo '{"id":"tanks/tank-lab","path":"/x"}'; exit 0; }
    echo '{"error":"tanks/tank-lab is in tanks, which you do not have","install":{"package":"tanks","version":"1.0.0","command":"paperboat package install tanks"}}'; exit 2 ;;
  "package install tanks --dry-run --json") echo '{"dry_run":true,"ok":true,"package":"tanks","addons":[{"kind":"example","name":"tank-lab","state":"install"}]}' ;;
  "package install tanks@1.0.0 --json") : > "${dir}/installed"; echo '{"installed":[]}' ;;
  *) echo '{"error":"no"}'; exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  const was = process.env.PAPERBOAT_BIN;
  process.env.PAPERBOAT_BIN = fake;
  const { server } = serve(null, 0, new Control(path.join(home, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const post = (url: string, body: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    assert.deepEqual(
      await fetch(`http://127.0.0.1:${port}/api/examples`).then((r) => r.json()),
      [],
      "an older paperboat: its list without them",
    );
    fs.writeFileSync(path.join(dir, "new"), "");
    const list = await fetch(`http://127.0.0.1:${port}/api/examples`).then((r) => r.json());
    assert.deepEqual(
      list.map((e: { id: string; source: string }) => [e.id, e.source]),
      [["tanks/tank-lab", "index"]],
    );
    const open = await post("/api/examples/open", { id: "tanks/tank-lab", to: null });
    assert.equal(open.status, 409);
    assert.deepEqual(open.json.install, {
      package: "tanks",
      version: "1.0.0",
      command: "paperboat package install tanks",
    });
    const plan = await post("/api/examples/plan", { package: "tanks" });
    assert.equal(plan.status, 200);
    assert.equal(plan.json.addons[0].kind, "example");
    fs.rmSync(path.join(dir, "new")); // the list after the install: as the older one answers, its own now
    const after = await post("/api/examples/install", { package: "tanks", version: "1.0.0" });
    assert.equal(after.status, 200);
    assert.deepEqual(
      after.json.map((e: { id: string; package: string }) => [e.id, e.package]),
      [["tanks/tank-lab", "tanks"]],
    );
    assert.equal((await post("/api/examples/open", { id: "tanks/tank-lab", to: null })).status, 200);
    fs.rmSync(said);
    for (const bad of [{ package: "-x" }, { package: "Tanks" }, { package: "tanks", version: "1 --pre" }, {}]) {
      assert.equal(
        (await post(bad.version ? "/api/examples/install" : "/api/examples/plan", bad)).status,
        400,
        JSON.stringify(bad),
      );
    }
    assert.equal(fs.existsSync(said), false, "a bad name or version never reaches the CLI");
  } finally {
    server.close();
    process.env.PAPERBOAT_BIN = was;
  }
});
