// The hub's own packages install on the computer that shares the hub, without asking in a hub its owner trusts. So
// someone on another computer (malachite <hub> --share) changes nothing in them and doesn't bring one back: not by a
// path, nor by what a route writes besides the paths it is given (server/shareRoutes.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { Control } from "../server/control.ts";
import { History } from "../server/history.ts";
import { serve } from "../server/main.ts";
import { cliIdle } from "../server/paperboatCli.ts";
import { readCode } from "../server/shareCode.ts";
import { checkPath } from "../server/shareRoutes.ts";
import { actAs, type Check } from "../server/who.ts";
import { makeHub, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const THERE = "127.0.0.2";
const skip = process.platform !== "linux" && "only Linux has 127.0.0.2 without being asked for it";
const tmp = tempDir("mlc-sharepkg-"),
  home = path.join(tmp, "home");
const was = { ...process.env };
before(() => {
  Object.assign(process.env, {
    PAPERBOAT_HOME: home,
    XDG_CONFIG_HOME: path.join(tmp, "config"),
    PAPERBOAT_BIN: standInCli(tmp, [], home),
  });
});
after(async () => {
  await cliIdle();
  process.env = was;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

type Answer = [status: number, json: any];
type Ask = (method: string, url: string, body?: unknown) => Promise<Answer>;
let n = 0;
/** A shared hub with these files: its owner's requests, and those of someone signed in from another computer. */
async function shared(files: Record<string, string>, links: Record<string, string> = {}) {
  const root = makeHub(path.join(tmp, `hub${++n}`), { id: `h_pkg${n}`, name: "lab" });
  const at = (p: string) => path.join(root, p);
  const write = (p: string, text: string) => {
    fs.mkdirSync(path.dirname(at(p)), { recursive: true });
    fs.writeFileSync(at(p), text);
  };
  const head = fs.readFileSync(at(".malachite/hub.toml"), "utf8");
  /** hub.toml with these folders as the hub's own packages. */
  const packages = (p: Record<string, string>) => {
    const lines = Object.entries(p).map(([k, v]) => `${k} = { path = "${v}" }\n`);
    write(".malachite/hub.toml", `${head}${lines.length ? `\n[packages]\n${lines.join("")}` : ""}`);
  };
  for (const [p, text] of Object.entries(files)) write(p, text);
  for (const [p, to] of Object.entries(links)) fs.symlinkSync(to, at(p));
  const app = serve(root, 0, new Control(path.join(tmp, "none.sock"), false), undefined, {
    historyIdleMs: 3600_000,
    share: { at: [{ ip: THERE, name: THERE }], cells: false },
  });
  await new Promise((r) => app.server.once("listening", r));
  const port = (app.server.address() as { port: number }).port;
  await app.share!.listen(port);
  const asker =
    (origin: string, cookie = ""): Ask =>
    async (method, url, body) => {
      const r = await fetch(origin + url, {
        method,
        headers: { origin, cookie },
        ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
      });
      return [r.status, await r.json()];
    };
  const there = `http://${THERE}:${port}`;
  const signed = await fetch(`${there}/share/sign-in`, {
    method: "POST",
    headers: { origin: there },
    body: new URLSearchParams({ name: "Eve", code: readCode(root)! }),
    redirect: "manual",
  });
  const owner = asker(`http://127.0.0.1:${port}`);
  return {
    hub: () => app.hub!,
    at,
    read: (p: string) => fs.readFileSync(at(p), "utf8"),
    write,
    packages,
    owner,
    eve: asker(there, signed.headers.get("set-cookie")!.split(";")[0]),
    /** A version now, and its id. */
    version: async () => (await owner("POST", "/api/versions/checkpoint"))[1].id as string,
    newest: async () => (await owner("GET", "/api/versions"))[1].versions[0].id as string,
    close: async () => {
      app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    },
  };
}
const refused = (r: Answer, id: string, why?: unknown) =>
  assert.deepEqual([r[0], r[1].id], [403, `malachite.msg.${id}`], JSON.stringify(why));

test("a package its owner took off isn't brought back by restoring the hub as it was", { skip }, async () => {
  const t = await shared({ "a.md": "# A\n", "old-pkg/package.toml": 'name = "old"\n', "old-pkg/deps/build.jl": "1\n" });
  try {
    t.packages({ old: "old-pkg" });
    const named = await t.version();
    t.packages({});
    await t.version();
    // no package any more: a folder as any other, so this is Eve's to write
    const evil = "run(`touch owned`)\n";
    assert.equal((await t.eve("PUT", "/api/note?path=old-pkg/deps/build.jl", { text: evil }))[0], 200);
    for (const p of ["", ".", "./", "/", "old-pkg/..", "x/../", undefined, null]) {
      const body = { id: named, ...(p === undefined ? {} : { path: p }) };
      refused(await t.eve("POST", "/api/versions/restore", body), "share-whole-hub", body);
      refused(await t.eve("POST", "/api/versions/restore?path=a.md", body), "share-whole-hub", body);
    }
    for (const p of [".malachite", ".malachite/hub.toml", "x/../.malachite/hub.toml"])
      refused(await t.eve("POST", "/api/versions/restore", { id: named, path: p }), "share-hidden", p);
    assert.doesNotMatch(t.read(".malachite/hub.toml"), /old-pkg/);
    assert.equal(t.read("old-pkg/deps/build.jl"), evil);
    // nor by a route that would let the path through: the restore itself asks for each file it writes
    const check: Check = (rel, how) => checkPath(t.hub(), rel, how);
    for (const p of ["", ".malachite"])
      assert.throws(
        () => actAs({ name: "Eve", guest: "x" }, check, () => new History(t.hub()).restore(named, p)),
        (e: { id?: string }) => /share-(hidden|whole-hub)|hub-own/.test(e.id ?? ""),
        p,
      );
    assert.doesNotMatch(t.read(".malachite/hub.toml"), /old-pkg/);
    // a note's versions are still everyone's
    assert.equal((await t.eve("POST", "/api/versions/restore", { id: named, path: "a.md" }))[0], 200);
    // and the whole hub its owner's: the case above is one, as it names the package again
    assert.equal((await t.owner("POST", "/api/versions/restore", { id: named, path: "" }))[0], 200);
    assert.match(t.read(".malachite/hub.toml"), /old-pkg/);
  } finally {
    await t.close();
  }
});

test("a folder that holds a package isn't restored, moved, trashed or undone; one beside it is", { skip }, async () => {
  const t = await shared({
    "tools/own/package.toml": 'name = "own"\n',
    "tools/note.md": "# Was\n",
    "notes/b.md": "# Was\n",
  });
  try {
    t.packages({ own: "tools/own" });
    const id = await t.version();
    for (const p of ["tools/own/package.toml", "tools/note.md", "notes/b.md"]) t.write(p, "# Now\n");
    await t.version();
    for (const p of ["tools", "Tools", "tools/own", "tools/own/package.toml"]) {
      refused(await t.eve("POST", "/api/versions/restore", { id, path: p }), "share-packages", p);
      refused(await t.eve("POST", "/api/trash", { path: p }), "share-packages", p);
      refused(await t.eve("POST", "/api/trash", { path: "notes/b.md", prune: [p] }), "share-packages", p);
      refused(await t.eve("POST", "/api/create/undo", { paths: [p], dirs: [] }), "share-packages", p);
      refused(await t.eve("POST", "/api/create/undo", { paths: [], dirs: [p] }), "share-packages", p);
      refused(await t.eve("POST", "/api/move", { from: p, to: "x" }), "share-packages", p);
    }
    for (const body of [{ path: "" }, { path: "notes/b.md", prune: [""] }])
      refused(await t.eve("POST", "/api/trash", body), "share-whole-hub", body);
    refused(await t.eve("POST", "/api/create/undo", { paths: [""], dirs: [] }), "share-whole-hub");
    refused(await t.eve("POST", "/api/move", { from: "", to: "x" }), "share-whole-hub");
    assert.equal(t.read("tools/own/package.toml"), "# Now\n");
    for (const p of ["notes", "tools/note.md"])
      assert.equal((await t.eve("POST", "/api/versions/restore", { id, path: p }))[0], 200, p);
    assert.equal(t.read("notes/b.md"), "# Was\n");
  } finally {
    await t.close();
  }
});

test("a package's folder in the trash comes back only on the computer itself", { skip }, async () => {
  const t = await shared({
    "tools/own/package.toml": 'name = "own"\n',
    "packages/mine/package.toml": 'name = "mine"\n',
    "notes/b.md": "# B\n",
  });
  try {
    t.packages({ own: "tools/own" });
    const trash = async (p: string) => (await t.owner("POST", "/api/trash", { path: p }))[1].id as string;
    for (const p of ["tools/own", "tools", "packages/mine"]) {
      if (p === "tools") t.write("tools/own/package.toml", "x\n");
      const id = await trash(p);
      refused(await t.eve("POST", "/api/trash/restore", { id }), "share-packages", p);
      refused(await t.eve("POST", "/api/trash/restore", { id, to: p }), "share-packages", p);
      assert.equal(fs.existsSync(t.at(p)), false);
      if (p === "tools") assert.equal((await t.owner("POST", "/api/trash/restore", { id }))[0], 200);
    }
    const id = await trash("notes/b.md");
    refused(await t.eve("POST", "/api/trash/restore", { id, to: "" }), "share-whole-hub");
    assert.equal((await t.eve("POST", "/api/trash/restore", { id }))[0], 200);
    assert.equal(t.read("notes/b.md"), "# B\n");
  } finally {
    await t.close();
  }
});

test("a package hub.toml names through a link is guarded where its files are", { skip }, async () => {
  const t = await shared({ "code/v2/package.toml": 'name = "own"\n' }, { current: "code/v2" });
  try {
    t.packages({ own: "current" });
    for (const p of ["code/v2/deps.jl", "current/deps.jl"])
      refused(await t.eve("PUT", `/api/note?path=${p}`, { text: "x" }), "share-packages", p);
    refused(await t.eve("POST", "/api/move", { from: "code", to: "x" }), "share-packages");
    refused(await t.eve("POST", "/api/trash", { path: "current" }), "share-packages");
  } finally {
    await t.close();
  }
});

test("a move rewrites no link in a package, carries no diagram into or out of one, and its undo neither", {
  skip,
}, async () => {
  const readme = "# Mine\n\nSee [[Pump]].\n";
  const t = await shared({
    "Pump.md": "# Pump\n",
    "c.md": "# C\n\n[[Pump]]\n",
    "packages/mine/package.toml": 'name = "mine"\n',
    "packages/mine/README.md": readme,
    "lab/d.md": "# D\n\n![x](diagrams/x.diagram.svg)\n",
    "lab/diagrams/x.diagram.svg": "<svg/>",
  });
  try {
    t.packages({ drawn: "lab/diagrams", there: "away/diagrams" });
    const [status, moved] = await t.eve("POST", "/api/move", { from: "Pump.md", to: "Valve.md" });
    assert.equal(status, 200);
    assert.deepEqual(moved.links, {
      notes: ["c.md"],
      links: 1,
      sealed: ["packages/mine/README.md"],
      sealedLinks: 1,
    });
    assert.equal(t.read("packages/mine/README.md"), readme);
    assert.match(t.read("c.md"), /\[\[Valve\]\]/);
    // links that still name the old place
    const [, again] = await t.eve("POST", "/api/rewrite-links", { from: "Pump.md", to: "Valve.md" });
    assert.deepEqual(again.links.sealed, ["packages/mine/README.md"]);
    assert.equal(t.read("packages/mine/README.md"), readme);
    // the owner's move did write it: Eve's undo of that leaves it as it is now
    const back = await t.eve("POST", "/api/move", { from: "Valve.md", to: "Pump.md" });
    assert.equal(back[0], 200);
    const [, own] = await t.owner("POST", "/api/move", { from: "Pump.md", to: "Valve.md" });
    assert.deepEqual(own.links.notes, ["c.md", "packages/mine/README.md"]);
    const now = t.read("packages/mine/README.md");
    assert.match(now, /\[\[Valve\]\]/);
    assert.equal((await t.eve("POST", "/api/move", { from: "Valve.md", to: "Pump.md", undone: true }))[0], 200);
    assert.equal(t.read("packages/mine/README.md"), now);
    assert.match(t.read("c.md"), /\[\[Pump\]\]/);
    // the diagrams stay: out of a package, then into one
    assert.equal((await t.eve("POST", "/api/move", { from: "lab/d.md", to: "d.md" }))[0], 200);
    assert.ok(fs.existsSync(t.at("lab/diagrams/x.diagram.svg")));
    assert.equal(fs.existsSync(t.at("diagrams")), false);
    t.write("diagrams/x.diagram.svg", "<svg/>");
    assert.equal((await t.eve("POST", "/api/move", { from: "d.md", to: "away/d.md" }))[0], 200);
    assert.equal(fs.existsSync(t.at("away/diagrams")), false);
  } finally {
    await t.close();
  }
});

test("a hidden file in a version of an older hub is neither named nor shown", { skip }, async () => {
  const t = await shared({ "conf/.env": "KEY=hidden-secret\n", "conf/a.md": "# A\n" });
  try {
    const h = new History(t.hub());
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: t.hub().root,
        env: { ...process.env, GIT_DIR: h.gitDir, GIT_WORK_TREE: t.hub().root },
      });
    git("add", "-f", "conf/.env");
    git("-c", "user.name=x", "-c", "user.email=x@x", "commit", "-q", "-m", "older");
    const id = await t.newest();
    fs.rmSync(t.at("conf/.env"));
    const diff = `/api/version-diff?id=${id}&path=`;
    assert.match(JSON.stringify(await t.owner("GET", `${diff}conf`)), /hidden-secret/);
    for (const p of ["conf", ""]) {
      const [status, r] = await t.eve("GET", diff + p);
      assert.equal(status, 200);
      assert.doesNotMatch(JSON.stringify(r), /hidden-secret|\.env/);
    }
    refused(await t.eve("POST", "/api/versions/restore", { id, path: "conf" }), "share-hidden");
    assert.equal(fs.existsSync(t.at("conf/.env")), false);
  } finally {
    await t.close();
  }
});

test("a view that is a package's file isn't written from there", { skip }, async () => {
  const t = await shared({
    ".malachite/views/v.toml": 'name = "v"\n',
    ".malachite/views/package.toml": 'name = "p"\n',
  });
  try {
    const put = (p: string) => t.eve("PUT", `/api/view?path=${encodeURIComponent(p)}`, { text: 'name = "w"\n' });
    assert.equal((await put(".malachite/views/v.toml"))[0], 200);
    t.packages({ odd: ".malachite/views" });
    const p = ".malachite/views/package.toml";
    refused(await put(p), "share-packages");
    refused(await t.eve("POST", "/api/view/trash", { path: p }), "share-packages");
    refused(await t.eve("POST", "/api/view/rename", { from: p, to: p, name: "w" }), "share-packages");
  } finally {
    await t.close();
  }
});
