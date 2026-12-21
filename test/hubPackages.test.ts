// A hub's packages when it opens: `paperboat package check <hub>` says what
// `.paperboat/hub.toml [packages]` wants. The hub's own packages (`packages/<name>/`) install for you: silently in a hub
// you trust, else after one question per new version, a toolkit unticked. A clash (that name from elsewhere) changes
// nothing. Index packages are never installed by opening: the NeedsNotice offers them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { answer, askAgain, broughtBy, needsOf, openHub, removeBrought, type Run } from "../server/hubPackages.ts";
import { trust } from "../server/trust.ts";

process.env.PAPERBOAT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hubpk-home-"));

/** A hub folder with its id (a new one, or `at`), and a stand-in CLI that answers check, a dry-run plan and install,
 *  and keeps what it was asked. Its check says a hub's own folder as the CLI does: absolute. */
function setup(given: object[], fails: string[] = [], at?: string) {
  const root = at ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hubpk-")));
  fs.mkdirSync(path.join(root, ".paperboat"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".paperboat", "hub.toml"),
    'id = "h_pump"\nname = "Pump study"\nauthor = "Mara Lind"\n',
  );
  const rows = given.map((r: any) =>
    r.install?.path ? { ...r, install: { ...r.install, path: path.join(root, r.install.path) } } : r,
  );
  const asked: string[][] = [],
    done = new Set<string>();
  const run: Run = async (args) => {
    asked.push(args);
    // what an install put in is installed at the next check, as the CLI says it: ok, its folder in `path`
    if (args[0] === "package" && args[1] === "check")
      return rows.map((r: any) =>
        done.has(r.name) ? { ...r, state: "ok", have: r.install.version, install: null, path: r.install.path } : r,
      );
    if (args.includes("--dry-run")) {
      const name = path.basename(args[args.indexOf("--from") + 1]);
      const addons =
        name === "pumpkit"
          ? [{ kind: "toolkit", name: "pumpkit", handler: { label: "Simplicial toolkits" } }]
          : [
              { kind: "subsystem-library", name, handler: { label: "Subsystems" } },
              { kind: "julia-package", name: "Mytools", handler: { label: "julia 1.11 runtime" } },
            ];
      return { ok: true, addons };
    }
    if (args[1] === "install") {
      const name = path.basename(args[args.indexOf("--from") + 1] ?? args[2]);
      if (fails.includes(name)) throw new Error(`${name} can't be installed: it needs Polynomials 4`);
      done.add(name);
      return { name, version: "x", installed: [{}, {}], pending: [], skipped: [{}] }; // as the CLI answers (QA B3)
    }
    if (args[1] === "update") {
      // a newer version of one installed from the hub (QA B2)
      if (fails.includes(args[2])) throw new Error(`${args[2]} can't update: it needs Polynomials 4`);
      done.add(args[2]);
      return [{ name: args[2], from: "0.2.0", to: "0.3.0" }];
    }
    if (args[1] === "list") return [...done].map((name) => ({ name, version: "x", addons: 3, pending: 0 }));
    throw new Error(`not asked for: ${args.join(" ")}`);
  };
  return { root, asked, run };
}
const own = (name: string, version: string, more: object = {}) => ({
  kind: "package",
  name,
  range: version,
  state: "missing",
  have: null,
  from: null,
  install: { package: name, version, update: false, path: `packages/${name}` },
  ...more,
});
const index = (name: string) => ({
  kind: "package",
  name,
  range: "^0.2",
  state: "missing",
  have: null,
  from: null,
  install: { package: name, version: "0.2.0", update: false },
});

test("your hub: its own packages install as it opens, nothing is asked; an index package is only offered", async () => {
  const { root, asked, run } = setup([
    own("mytools", "0.2.0"),
    index("optimization"),
    own("done", "1.0.0", { state: "ok", have: "1.0.0" }),
  ]);
  trust("h_pump", root);
  const r = await openHub(root, run);
  assert.equal(r.trusted, true);
  assert.deepEqual(r.installed, [{ name: "mytools", version: "0.2.0", update: false, addons: 2 }]);
  assert.deepEqual(r.ask, []);
  assert.deepEqual(
    r.notice.map((x) => [x.name, x.state]),
    [
      ["mytools", "ok"],
      ["optimization", "missing"],
      ["done", "ok"],
    ],
    "the notice: every need, after the install",
  );
  assert.deepEqual(
    asked.filter((a) => a[1] === "install"),
    [["package", "install", "--from", path.join(root, "packages", "mytools"), "--hub", root]],
  );
});

test("someone else's hub asks once per version: what each adds, a toolkit unticked, the author; the answer installs what was ticked", async () => {
  const { root, asked, run } = setup([own("mytools", "0.2.0"), own("pumpkit", "0.1.0")]);
  const r = await openHub(root, run);
  assert.equal(r.trusted, false);
  assert.equal(r.author, "Mara Lind");
  assert.equal(r.hub, "Pump study");
  assert.deepEqual(r.installed, []);
  assert.deepEqual(
    r.ask.map((x) => [x.name, x.version, x.adds, x.native, x.ticked]),
    [
      ["mytools", "0.2.0", "subsystems for Simplicial, a Julia package", false, true],
      ["pumpkit", "0.1.0", "a toolkit for Simplicial", true, false],
    ],
  );
  assert.deepEqual(
    r.ask.map((x) => x.folder),
    ["packages/mytools", "packages/pumpkit"],
    "where in the hub, as the question says it",
  );
  assert.ok(!asked.some((a) => a[1] === "install" && !a.includes("--dry-run")), "nothing installed before the answer");

  const done = await answer(root, run, {
    install: ["mytools"],
    trust: false,
    asked: r.ask.map((x) => ({ name: x.name, version: x.version })),
  });
  assert.deepEqual(
    done.installed.map((x) => x.name),
    ["mytools"],
  );
  // asked once: opening again asks nothing, and offers what wasn't installed in the notice
  const again = await openHub(
    root,
    setup([own("mytools", "0.2.0", { state: "ok", have: "0.2.0" }), own("pumpkit", "0.1.0")], [], root).run,
  );
  assert.deepEqual(again.ask, []);
  assert.deepEqual(
    again.notice.map((x) => [x.name, x.state]),
    [
      ["mytools", "ok"],
      ["pumpkit", "missing"],
    ],
    "not installed: offered in the notice",
  );
  // a new version asks again
  const newer = await openHub(
    root,
    setup(
      [
        own("mytools", "0.3.0", {
          state: "old",
          have: "0.2.0",
          install: { package: "mytools", version: "0.3.0", update: true, path: "packages/mytools" },
        }),
      ],
      [],
      root,
    ).run,
  );
  assert.deepEqual(
    newer.ask.map((x) => [x.name, x.version, x.update]),
    [["mytools", "0.3.0", true]],
  );
});

test("Trust this hub in the answer: trusted from then on, and the next opening asks nothing", async () => {
  const { root, run } = setup([own("mytools", "0.2.0")]);
  const r = await openHub(root, run);
  await answer(root, run, {
    install: ["mytools"],
    trust: true,
    asked: r.ask.map((x) => ({ name: x.name, version: x.version })),
  });
  const next = await openHub(
    root,
    setup(
      [
        own("mytools", "0.3.0", {
          state: "old",
          have: "0.2.0",
          install: { package: "mytools", version: "0.3.0", update: true, path: "packages/mytools" },
        }),
      ],
      [],
      root,
    ).run,
  );
  assert.equal(next.trusted, true);
  assert.deepEqual(
    next.installed.map((x) => [x.name, x.version, x.update]),
    [["mytools", "0.3.0", true]],
    "updated silently: the hub changed it",
  );
});

test("a clash changes nothing and is said; an install that fails says the CLI's words", async () => {
  const { root, run } = setup(
    [
      own("mytools", "0.2.0", { clash: true, have: "0.4.0", from: "git:https://github.com/ana/mytools" }),
      own("broken", "1.0.0"),
    ],
    ["broken"],
  );
  trust("h_pump", root);
  const r = await openHub(root, run);
  assert.deepEqual(
    r.clash.map((x) => [x.name, x.have, x.from]),
    [["mytools", "0.4.0", "git:https://github.com/ana/mytools"]],
  );
  assert.deepEqual(r.installed, []);
  assert.deepEqual(r.failed, [
    { name: "broken", version: "1.0.0", why: "broken can't be installed: it needs Polynomials 4" },
  ]);
});

test("a hub's own package is installed only from inside the hub: not through .., nor through a link that leads out", async () => {
  const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hubpk-out-")));
  const { root, asked, run } = setup([
    own("up", "1.0.0", { install: { package: "up", version: "1.0.0", update: false, path: "../elsewhere" } }),
    own("linked", "1.0.0"),
    own("mytools", "0.2.0"),
  ]);
  fs.mkdirSync(path.join(root, "packages"));
  fs.symlinkSync(out, path.join(root, "packages", "linked"));
  trust("h_pump", root);
  const r = await openHub(root, run);
  assert.deepEqual(
    r.installed.map((x) => x.name),
    ["mytools"],
  );
  assert.deepEqual(
    r.failed.map((x) => [x.name, x.why]),
    [
      ["up", "its folder isn't in the hub"],
      ["linked", "its folder isn't in the hub"],
    ],
  );
  assert.deepEqual(
    asked.filter((a) => a[1] === "install").map((a) => a[3]),
    [path.join(root, "packages", "mytools")],
    "nothing from outside, not even a dry run",
  );
});

test("the answer installs only the version that was asked: a newer one the hub got meanwhile asks again", async () => {
  const { root, run } = setup([own("mytools", "0.2.0")]);
  const r = await openHub(root, run);
  const changed = setup([own("mytools", "0.3.0")], [], root);
  const done = await answer(root, changed.run, {
    install: ["mytools"],
    trust: false,
    asked: r.ask.map((x) => ({ name: x.name, version: x.version })),
  });
  assert.deepEqual(done.installed, []);
  assert.ok(!changed.asked.some((a) => a[1] === "install"), "0.3.0 wasn't asked about");
  assert.deepEqual(
    (await openHub(root, changed.run)).ask.map((x) => [x.name, x.version]),
    [["mytools", "0.3.0"]],
  );
});

// The NeedsNotice: every need of the hub, checked after what opening installed,
// a met one beside the rest (the kit shows none while all are met); never a clash (its toast asks) nor one being asked.
test("the notice: the hub's needs as they are after opening, the hub's own with its folder; no clash, none being asked", async () => {
  const { root, run } = setup([
    index("optimization"),
    own("mytools", "0.2.0"),
    own("theirs", "1.0.0", { clash: true, have: "2.0.0", from: "git:x" }),
  ]);
  trust("h_pump", root);
  const r = await openHub(root, run);
  assert.deepEqual(
    r.notice.map((x) => [x.name, x.state, x.folder ?? null]),
    [
      ["optimization", "missing", null],
      ["mytools", "ok", "packages/mytools"],
    ],
  );
  assert.deepEqual(
    (await needsOf(root, run)).map((x) => [x.name, x.state]),
    [
      ["optimization", "missing"],
      ["mytools", "ok"],
    ],
    "checked again after an install",
  );

  const other = setup([index("optimization"), own("pumpkit", "0.1.0")]);
  const asking = await openHub(other.root, other.run);
  assert.deepEqual(
    asking.notice.map((x) => x.name),
    ["optimization"],
    "pumpkit is being asked about",
  );
  const after = await answer(other.root, other.run, {
    install: [],
    trust: false,
    asked: asking.ask.map((x) => ({ name: x.name, version: x.version })),
  });
  assert.deepEqual(
    after.notice.map((x) => [x.name, x.folder ?? null]),
    [
      ["optimization", null],
      ["pumpkit", "packages/pumpkit"],
    ],
    "declined: offered in the notice",
  );
});

// "A toolkit from a hub that isn't yours always asks": the notice's Install, its Install all and Settings' Install of
// the hub's own package, in a hub you don't trust, ask the question again; never a straight install.
test("installing a declined package of someone else's hub asks again, a toolkit unticked; in your hub nothing is asked", async () => {
  const { root, asked, run } = setup([index("optimization"), own("mytools", "0.2.0"), own("pumpkit", "0.1.0")]);
  const r = await openHub(root, run);
  await answer(root, run, {
    install: [],
    trust: false,
    asked: r.ask.map((x) => ({ name: x.name, version: x.version })),
  });
  const again = await askAgain(root, run, ["mytools", "pumpkit", "optimization"]);
  assert.equal(again.trusted, false);
  assert.equal(again.author, "Mara Lind");
  assert.deepEqual(
    again.ask.map((x) => [x.name, x.native, x.ticked]),
    [
      ["mytools", false, true],
      ["pumpkit", true, false],
    ],
    "asked again though asked before; an index package isn't the question's",
  );
  assert.ok(!asked.some((a) => a[1] === "install" && !a.includes("--dry-run")), "nothing installed");

  trust("h_pump", root);
  assert.deepEqual((await askAgain(root, run, ["mytools"])).ask, [], "your hub: no question");
});

// Removing a hub from your list offers what only it brought: a package recorded
// from this hub that nothing else you have needs, ticked; what stays says why.
test("removing a hub: what only it brought, ticked; what stays and why", async () => {
  const { root } = setup([]);
  const status = {
    packages: [
      {
        name: "mytools",
        version: "0.3.0",
        hub: { id: "h_pump", name: "Pump study", path: root },
        dependencies: {},
        pinned_by: null,
      },
      {
        name: "pumpkit",
        version: "0.1.0",
        hub: { id: "h_pump", name: "Pump study", path: root },
        dependencies: {},
        pinned_by: null,
      },
      { name: "rig", version: "1.0.0", hub: null, dependencies: { pumpkit: "^0.1" }, pinned_by: null },
      {
        name: "other",
        version: "2.0.0",
        hub: { id: "h_else", name: "Else", path: "/x" },
        dependencies: {},
        pinned_by: null,
      },
      // a copy of the hub in another folder claims the same id: what it brought isn't this hub's (trust is keyed the same way)
      {
        name: "copied",
        version: "1.0.0",
        hub: { id: "h_pump", name: "Pump study", path: "/elsewhere/pump-copy" },
        dependencies: {},
        pinned_by: null,
      },
      { name: "optimization", version: "0.2.0", hub: null, dependencies: {}, pinned_by: null },
    ],
  };
  const rows = [index("optimization"), own("mytools", "0.3.0")].map((r: any) =>
    r.name === "optimization" ? { ...r, state: "ok", have: "0.2.0", install: null } : r,
  );
  const asked: string[][] = [];
  const run: Run = async (args) => {
    asked.push(args);
    if (args[1] === "status") return status;
    if (args[1] === "check") return rows;
    if (args[1] === "remove") {
      if (args[2] === "pumpkit") throw new Error("pumpkit is needed by rig");
      return { name: args[2], removed: true };
    }
    throw new Error(`not asked for: ${args.join(" ")}`);
  };
  const b = await broughtBy("h_pump", root, run);
  assert.deepEqual(b.remove, [{ name: "mytools", version: "0.3.0" }]);
  assert.deepEqual(b.stays, [
    { name: "pumpkit", why: "rig needs it" },
    { name: "optimization", why: "you installed it yourself" },
  ]);
  // the removal takes only what was offered: a name it didn't offer is left
  const r = await removeBrought("h_pump", root, run, ["mytools", "pumpkit", "other", "copied"]);
  assert.deepEqual(r, { removed: ["mytools"], failed: [] });
  assert.deepEqual(
    asked.filter((a) => a[1] === "remove"),
    [["package", "remove", "mytools"]],
  );
  // a hub whose folder is gone: its packages still (by the folder it had), no check
  fs.rmSync(root, { recursive: true });
  const before = asked.length,
    gone = await broughtBy("h_pump", root, run);
  assert.deepEqual(gone.remove, [{ name: "mytools", version: "0.3.0" }]);
  assert.deepEqual(gone.stays, [{ name: "pumpkit", why: "rig needs it" }]);
  assert.ok(!asked.slice(before).some((a) => a[1] === "check"), "no check of a folder that's gone");
});

test("a newer version in the hub of one installed from it: package update, never install --hub, which refuses it (QA B2)", async () => {
  const { root, asked, run } = setup([
    own("mytools", "0.3.0", {
      state: "old",
      have: "0.2.0",
      install: { package: "mytools", version: "0.3.0", update: true, path: "packages/mytools" },
    }),
  ]);
  trust("h_pump", root);
  const r = await openHub(root, run);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(
    r.installed,
    [{ name: "mytools", version: "0.3.0", update: true, addons: 3 }],
    "its add-ons as package list says them after",
  );
  assert.deepEqual(
    asked.filter((a) => a[1] === "install" || a[1] === "update"),
    [["package", "update", "mytools"]],
  );
});
