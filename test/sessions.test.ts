// Sessions against a fake paperboatd and runtime (paperboat/docs/control.md, runtime.md): the hub's Julia
// packages installed before its first session, Run all, why a cell's session ended, and a closed hub that
// starts nothing. The real daemon: e2e.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { parse } from "../server/note.ts";
import { INSTANTIATE, missing, recorded, slug } from "../server/juliaPackages.ts";
import { CARD_MAX, Sessions, type Run } from "../server/sessions.ts";
import { Hub, launched } from "../server/hub.ts";
import { fakeDaemon, fakeRuntime } from "./fakes.ts";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-")));
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const settled = (r: Run) => r.state === "done" || r.state === "failed" || r.state === "skipped";

/** A hub with one note of `cells` ([lang, code]); its fakes; `close` ends them all. */
function rig(
  cells: [string, string][],
  o: {
    volumes?: (hub: string) => object[];
    execLog?: string | string[];
    execError?: string;
    manifest?: string;
    example?: boolean;
    version?: string;
    features?: string[];
    keeps?: boolean;
  } = {},
) {
  const dir = tmp(),
    ipc = path.join(dir, "ipc"),
    calls: { op: string; args: any }[] = [],
    evals: string[] = [],
    dirs: string[] = [],
    events: any[] = [];
  fs.mkdirSync(ipc);
  fs.mkdirSync(path.join(dir, "hub"));
  const fenced = cells.map(([l, c]) => `\`\`\`${l}\n${c}\n\`\`\`\n`).join("\n");
  if (o.example) {
    // an example opened where it is, as `paperboat example open` starts the server: nothing is written in it
    fs.mkdirSync(path.join(dir, "hub", ".malachite"));
    fs.writeFileSync(path.join(dir, "hub", "example.toml"), 'app = "malachite"\nname = "Lab"\n');
    fs.writeFileSync(
      path.join(dir, "hub", ".malachite", "hub.toml"),
      'id = "h_sessionsex"\nname = "lab"\nschema = 3\n',
    );
    fs.writeFileSync(path.join(dir, "hub", "Cells.md"), `# Cells\n\n${fenced}`);
    launched(path.join(dir, "hub"), { PAPERBOAT_EXAMPLE: "malachite/lab" });
  }
  const hub = new Hub(path.join(dir, "hub"));
  launched(null);
  if (o.manifest) {
    fs.writeFileSync(path.join(hub.root, "Project.toml"), '[deps]\nExample = "7876af07-990d-54b4-ab0e-23690620f79a"\n');
    fs.writeFileSync(path.join(hub.root, "Manifest.toml"), o.manifest);
  }
  const rsrv = fakeRuntime(path.join(ipc, "runtime.sock"), evals, dirs);
  const dsrv = fakeDaemon(path.join(dir, "control.sock"), ipc, {
    calls,
    volumes: o.volumes?.(hub.root),
    execLog: o.execLog,
    execError: o.execError,
    version: o.version,
    features: o.features,
    keeps: o.keeps,
  });
  const p = o.example ? "Cells.md" : hub.create("", "Cells");
  if (!o.example) hub.write(p, hub.read(p) + fenced);
  const s = new Sessions(hub, new Control(path.join(dir, "control.sock"), false), (e) =>
    events.push(structuredClone(e)),
  );
  const hashes = parse(hub.read(p)).cells.map((c) => c.hash);
  return {
    dir,
    hub,
    p,
    s,
    calls,
    evals,
    dirs,
    events,
    hashes,
    close: () => {
      s.close();
      rsrv.close();
      dsrv.close();
    },
  };
}

const MANIFEST = `julia_version = "1.11.9"\nmanifest_format = "2.0"\n\n[[deps.Example]]\ngit-tree-sha1 = "e1f0e1a832ccd8e97d6d0348dec33ee139a5aeaf"\nuuid = "7876af07-990d-54b4-ab0e-23690620f79a"\nversion = "0.5.5"\n\n[[deps.LinearAlgebra]]\ndeps = ["Libdl"]\nuuid = "37e2e46d-f89d-539d-b4ee-838fcccc9c8e"\nversion = "1.11.0"\n\n[[deps.Mine]]\npath = "dev/Mine"\nuuid = "11111111-2222-3333-4444-555555555555"\nversion = "0.1.0"\n`;

test("a Manifest's packages: from a registry or a repository, in Pkg's own folder for their version", () => {
  assert.deepEqual(
    recorded(MANIFEST).map((p) => p.name),
    ["Example"],
  ); // not the standard library's, nor a developed path's
  assert.equal(slug("7876af07-990d-54b4-ab0e-23690620f79a", "e1f0e1a832ccd8e97d6d0348dec33ee139a5aeaf"), "SUIr0"); // as Pkg installed it in a real deps volume
  const dir = tmp(),
    deps = path.join(dir, "deps");
  fs.writeFileSync(path.join(dir, "Manifest.toml"), MANIFEST);
  assert.deepEqual(missing(dir, null), ["Example"]);
  fs.mkdirSync(path.join(deps, "packages", "Example", "AAAAA"), { recursive: true }); // another version doesn't count
  assert.deepEqual(missing(dir, deps), ["Example"]);
  fs.mkdirSync(path.join(deps, "packages", "Example", "SUIr0"));
  assert.deepEqual(missing(dir, deps), []);
  assert.deepEqual(missing(tmp(), null), [], "no Manifest: nothing to install");
});

test("a hub's Manifest is installed, read-only, before its first Julia session (as julix#47)", async () => {
  const r = rig([["julia", "using Example"]], { manifest: MANIFEST });
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    assert.equal(run.state, "done", JSON.stringify(run.outputs));
    const acquires = r.calls.filter((c) => c.op === "acquire").map((c) => c.args);
    assert.equal(acquires.length, 2);
    assert.equal(acquires[0].mode, "exec");
    assert.deepEqual(acquires[0].command.at(-1), INSTANTIATE);
    assert.deepEqual(acquires[0].policy, { network: true }, "the network for that step; the project stays read-only");
    assert.equal(acquires[0].project, r.hub.root);
    assert.equal(acquires[1].mode, "session");
    assert.ok(
      r.calls.some((c) => c.op === "release" && c.args.lease === "l-1"),
      "the install's lease is released",
    );
    const details = r.events.filter((e) => e.type === "session" && e.detail).map((e) => e.detail);
    assert.ok(details.includes("Installing Example from the hub's Manifest.toml"), JSON.stringify(details));
    assert.ok(
      details.some((d) => d.endsWith("Installed Example ─ v0.5.5")),
      "Pkg's latest line shows",
    );
  } finally {
    r.close();
  }
});

// The owner, 2026-12-08 ("Yes, like Julix"): a cell writes into the hub the user opened, beside its note; never into
// the hub's own .malachite; an example stays read-only.
test("a cell's session may write the hub the user opened, but not its .malachite; an example's may write nothing", async () => {
  for (const example of [false, true]) {
    const r = rig(
      [
        ["python", "1"],
        ["julia", "2"],
      ],
      { example },
    );
    try {
      assert.equal(!!r.hub.example, example);
      for (const run of r.s.runAll(r.p)) await until(() => settled(run));
      const sessions = r.calls.filter((c) => c.op === "acquire" && c.args.mode === "session").map((c) => c.args);
      assert.deepEqual(
        sessions.map((a) => a.runtime),
        ["python", "julia"],
      );
      for (const a of sessions) {
        assert.equal(a.project, r.hub.root);
        if (example) {
          assert.equal(a.readonly, true, JSON.stringify(a));
          assert.equal(a.policy, undefined, "an example's is never writable");
          assert.equal(a.readonly_paths, undefined);
        } else {
          assert.deepEqual(a.policy, { writable_project: true }, JSON.stringify(a));
          assert.deepEqual(a.readonly_paths, [".malachite"], "the hub's own folder stays read-only");
          assert.equal(a.readonly, undefined);
        }
      }
    } finally {
      r.close();
    }
  }
});

// paperboat before 0.6.0 ignores readonly_paths: a writable hub there would leave .malachite to the cell. So the hub stays
// read-only to cells, as before, and a write it refuses says why, once.
test("with a paperboatd that can't keep .malachite, a cell's hub stays read-only, and a refused write says why once", async () => {
  const r = rig(
    [
      ["python", "write 1"],
      ["python", "write 2"],
    ],
    { version: "0.5.0", features: [] },
  );
  try {
    const runs: Run[] = [];
    for (const h of r.hashes) {
      const run = r.s.run(r.p, h);
      await until(() => settled(run));
      runs.push(run);
    }
    const [a, ...more] = r.calls.filter((c) => c.op === "acquire" && c.args.mode === "session").map((c) => c.args);
    assert.equal(more.length, 0);
    assert.equal(a.policy, undefined, "not writable: nothing would keep .malachite");
    assert.equal(a.readonly_paths, undefined);
    assert.equal(a.readonly, undefined);
    assert.deepEqual(
      runs.map((x) => x.state),
      ["failed", "failed"],
    );
    const said = runs.map((x) =>
      x.outputs
        .filter((o) => o.type === "stream")
        .map((o) => (o as { text: string }).text)
        .join(""),
    );
    assert.match(
      said[0],
      /read-only to cells: paperboatd 0\.5\.0 can't keep the hub's \.malachite folder safe.*Paperboat 0\.6\.0 or later/,
    );
    assert.equal(said[0].trim().split("\n").length, 1, "one line");
    assert.equal(said[1], "", "once a session");
    assert.match((runs[0].outputs.at(-1) as any).error.message, /Read-only file system/);
  } finally {
    r.close();
  }
});

// A paperboatd that has readonly_paths but didn't keep .malachite (a container started before it was there): the
// writable lease is let go and the hub is read-only to that session.
test("a lease that doesn't keep .malachite is let go for a read-only one", async () => {
  const r = rig([["python", "write"]], { keeps: false });
  try {
    for (const run of r.s.runAll(r.p)) await until(() => settled(run));
    const acq = r.calls.filter((c) => c.op === "acquire" && c.args.mode === "session").map((c) => c.args);
    assert.equal(acq.length, 2);
    assert.deepEqual(acq[0].policy, { writable_project: true });
    assert.equal(acq[1].policy, undefined);
    assert.ok(
      r.calls.some((c) => c.op === "release" && c.args.lease === "l-1"),
      "the writable lease is released",
    );
  } finally {
    r.close();
  }
});

test("a deps volume that has the Manifest's packages starts the session at once; Python never installs", async () => {
  const r = rig(
    [
      ["julia", "1"],
      ["python", "2"],
    ],
    {
      manifest: MANIFEST,
      volumes: (hub) => {
        const deps = path.join(tmp(), "deps");
        fs.mkdirSync(path.join(deps, "packages", "Example", "SUIr0"), { recursive: true });
        return [{ runtime: "julia-1-11", project: hub, path: deps, exists: true }];
      },
    },
  );
  try {
    const runs = r.s.runAll(r.p);
    await until(() => runs.every(settled));
    assert.deepEqual(
      runs.map((x) => x.state),
      ["done", "done"],
    );
    assert.deepEqual(
      r.calls.filter((c) => c.op === "acquire").map((c) => c.args.mode),
      ["session", "session"],
    );
  } finally {
    r.close();
  }
});

test("a failed install doesn't keep the session from starting: its first cell says why", async () => {
  const r = rig([["julia", "1"]], {
    manifest: MANIFEST,
    execLog: "ERROR: could not download https://pkg.julialang.org\n",
  });
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    assert.equal(run.state, "done");
    assert.equal(run.outputs[0].type, "stream");
    assert.match((run.outputs[0] as any).text, /packages couldn't be installed.*could not download/s);
    assert.deepEqual(run.outputs[1], { type: "stream", name: "stdout", text: "1\n" });
  } finally {
    r.close();
  }
});

test("an install the network stopped is tried again, and Pkg picks up where it left off", async () => {
  const r = rig([["julia", "1"]], {
    manifest: MANIFEST,
    execLog: [
      "ERROR: could not download https://pkg.julialang.org/registry\n",
      "  Installed Example ─ v0.5.5\nMALACHITE-DONE\n",
    ],
  });
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    assert.deepEqual(
      run.outputs,
      [{ type: "stream", name: "stdout", text: "1\n" }],
      "no notice: the second try installed it",
    );
    assert.deepEqual(
      r.calls.filter((c) => c.op === "acquire").map((c) => c.args.mode),
      ["exec", "exec", "session"],
    );
  } finally {
    r.close();
  }
});

test("an install that ends before writing anything says so, after its tries (#93)", async () => {
  const r = rig([["julia", "1"]], { manifest: MANIFEST, execLog: "" });
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    assert.match(
      (run.outputs[0] as any).text,
      /packages couldn't be installed.*3 tries.*ended \(exited\) before writing anything/s,
    );
    assert.equal(r.calls.filter((c) => c.op === "acquire" && c.args.mode === "exec").length, 3);
  } finally {
    r.close();
  }
});

test("an install that can't succeed (the resolver says so) isn't tried again: its own error shows", async () => {
  const r = rig([["julia", "1"]], {
    manifest: MANIFEST,
    execLog: "ERROR: Unsatisfiable requirements detected for package Example [7876af07]:\n",
  });
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    assert.match((run.outputs[0] as any).text, /stopped \(1 try\):\nERROR: Unsatisfiable requirements/);
    assert.equal(r.calls.filter((c) => c.op === "acquire" && c.args.mode === "exec").length, 1);
  } finally {
    r.close();
  }
});

test("an install paperboatd says was killed shows that and the end of Pkg's log", async () => {
  const oom = "julia@1.11.9 exited with code 137 (killed: out of memory or SIGKILL)";
  const r = rig([["julia", "1"]], {
    manifest: MANIFEST,
    execLog: "Precompiling project...\n  ◐ Cairo\n",
    execError: oom,
  });
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    const text = (run.outputs[0] as any).text;
    assert.ok(text.includes(`${oom}\nPrecompiling project...`), text);
  } finally {
    r.close();
  }
});

test("Run all: every cell in order, across languages; after a failure the rest are skipped and keep their outputs", async () => {
  const r = rig([
    ["python", "a"],
    ["julia", "slow"],
    ["python", "b"],
    ["python", "fail"],
    ["julia", "c"],
  ]);
  try {
    const first = r.s.run(r.p, r.hashes[4]); // the last cell has an output from before
    await until(() => settled(first));
    r.evals.length = 0;
    const runs = r.s.runAll(r.p);
    assert.deepEqual(
      runs.map((x) => x.state),
      ["queued", "queued", "queued", "queued", "queued"],
    );
    await until(() => runs.every(settled));
    assert.deepEqual(r.evals, ["a", "slow", "b", "fail"], "b waits for the Julia cell before it");
    assert.deepEqual(
      runs.map((x) => x.state),
      ["done", "done", "done", "failed", "skipped"],
    );
    assert.deepEqual(
      runs[4].outputs,
      [{ type: "stream", name: "stdout", text: "c\n" }],
      "the skipped cell keeps the output it had",
    );
    const id = (await import("../server/note.ts")).split(r.hub.read(r.p)).props.id as string;
    assert.equal(r.s.outputs(id)[r.hashes[4]].state, "done", "a skip is never saved");
    assert.ok(r.events.some((e) => e.type === "cell" && e.run.state === "skipped"));
  } finally {
    r.close();
  }
});

test("a closed hub's queued cells never run, and start no session (a hub switched away from)", async () => {
  const r = rig([
    ["python", "hang"],
    ["python", "a"],
  ]);
  try {
    const busy = r.s.run(r.p, r.hashes[0]),
      queued = r.s.run(r.p, r.hashes[1]);
    await until(() => r.evals.includes("hang"));
    const said = r.events.length;
    r.s.stop();
    await until(() => settled(busy) && settled(queued));
    await new Promise((z) => setTimeout(z, 200));
    assert.equal(busy.state, "failed");
    assert.equal((busy.outputs[0] as any).error.message, "The hub closed while the cell ran.");
    assert.equal(queued.state, "skipped");
    assert.deepEqual(r.evals, ["hang"]);
    assert.equal(r.calls.filter((c) => c.op === "acquire").length, 1, "no session started for the closed hub");
    assert.ok(
      !r.events.slice(said).some((e) => e.type === "cell"),
      "the page, now on another hub, hears nothing of these cells",
    );
  } finally {
    r.close();
  }
});

test("a cell says why its session ended: a restart, or the runtime ending with the end of its log", async () => {
  const r = rig([
    ["python", "hang"],
    ["python", "die"],
  ]);
  try {
    const a = r.s.run(r.p, r.hashes[0]);
    await until(() => r.evals.includes("hang"));
    r.s.restart("python");
    await until(() => settled(a));
    assert.deepEqual((a.outputs[0] as any).error, { message: "The Python session restarted while the cell ran." });
    const b = r.s.run(r.p, r.hashes[1]);
    await until(() => settled(b));
    const e = (b.outputs[0] as any).error;
    assert.match(e.message, /^The Python session ended while the cell ran/);
    assert.equal(e.traceback, "Segmentation fault", "the runtime's last words, from paperboatd's logs");
  } finally {
    r.close();
  }
});

test("an interrupt the cell doesn't heed restarts the session, and the cell says so", { timeout: 10_000 }, async () => {
  const r = rig([["julia", "hang"]]);
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => r.evals.includes("hang"));
    assert.deepEqual(r.s.interrupt("julia"), { interrupted: true });
    await until(() => settled(run), 6000);
    assert.match((run.outputs[0] as any).error.message, /didn't stop within 3 s, so the Julia session restarted/);
    assert.ok(r.calls.some((c) => c.op === "interrupt"));
  } finally {
    r.close();
  }
});

test("a JulixPlot figure comes with its SVG, asked of the session: Malachite draws pictures, not scenes", async () => {
  const r = rig([
    ["julia", "figure"],
    ["julia", "1"],
  ]);
  try {
    const runs = r.s.runAll(r.p);
    await until(() => runs.every(settled));
    assert.deepEqual(runs[0].outputs, [
      {
        type: "result",
        data: {
          "text/plain": "Figure(600×450)",
          "application/vnd.paperboat.figure+json": '{"scene":{}}',
          "image/svg+xml": "<svg/>",
        },
      },
    ]);
    assert.equal(r.evals.length, 3, "one question after the figure, none after a plain value");
  } finally {
    r.close();
  }
});

test("a run card runs its file's text in its folder, is in Run all, keeps its last run only (a changed file's is stale) and clears (#91)", async () => {
  const r = rig([["python", "a"]]);
  try {
    fs.mkdirSync(path.join(r.hub.root, "models"));
    fs.writeFileSync(path.join(r.hub.root, "models", "fit.py"), "one");
    r.hub.write(r.p, r.hub.read(r.p) + "\n![[models/fit.py]]\n");
    const n = parse(r.hub.read(r.p)),
      id = n.props.id as string;
    const [cell, card] = r.s.cells(r.p, n);
    assert.equal(card.file, "models/fit.py");
    const runs = r.s.runAll(r.p);
    await until(() => runs.every(settled));
    assert.deepEqual(r.evals, ["a", "one"], "the card after the cell, in the note's order");
    assert.deepEqual(r.dirs, ["", "models"], "a cell in its note's folder, a card in its file's (as Julix runs it)");
    assert.equal(runs[1].file, "models/fit.py");
    assert.equal(r.s.outputs(id)[card.hash].state, "done");
    // the file changes: the card is a new hash; the last run stays (the page shows it as stale) until the next
    fs.writeFileSync(path.join(r.hub.root, "models", "fit.py"), "two");
    const card2 = r.s.cells(r.p, n)[1];
    assert.notEqual(card2.hash, card.hash);
    assert.ok(r.s.outputs(id)[card.hash], "the older run is kept: stale");
    const again = r.s.run(r.p, card2.hash);
    await until(() => settled(again));
    assert.deepEqual(
      Object.keys(r.s.outputs(id)).sort(),
      [cell.hash, card2.hash].sort(),
      "one run per card: the stale one goes",
    );
    // a run that fails keeps the last good one beside it (the page shows it under the error); the next good run is the only one
    fs.writeFileSync(path.join(r.hub.root, "models", "fit.py"), "fail");
    const bad = r.s.cells(r.p, n)[1],
      failed = r.s.run(r.p, bad.hash);
    await until(() => settled(failed));
    assert.equal(failed.state, "failed");
    const kept = r.s.outputs(id);
    assert.deepEqual(Object.keys(kept).sort(), [cell.hash, bad.hash, `${card2.hash}.good`].sort());
    assert.equal(kept[`${card2.hash}.good`].state, "done");
    assert.deepEqual(kept[`${card2.hash}.good`].outputs, [{ type: "stream", name: "stdout", text: "two\n" }]);
    fs.writeFileSync(path.join(r.hub.root, "models", "fit.py"), "two");
    const back = r.s.run(r.p, card2.hash);
    await until(() => settled(back));
    assert.deepEqual(Object.keys(r.s.outputs(id)).sort(), [cell.hash, card2.hash].sort());
    r.s.clear(id, "models/fit.py");
    assert.deepEqual(Object.keys(r.s.outputs(id)), [cell.hash], "Clear takes the card's runs only");
  } finally {
    r.close();
  }
});

test("a run's output is saved and cleared in the hub", { skip: process.platform === "win32" }, async () => {
  const r = rig([["python", "a"]]);
  try {
    fs.mkdirSync(path.join(r.hub.root, "models"));
    fs.writeFileSync(path.join(r.hub.root, "models", "fit.py"), "one");
    r.hub.write(r.p, r.hub.read(r.p) + "\n![[models/fit.py]]\n");
    const n = parse(r.hub.read(r.p)),
      id = n.props.id as string;
    const [cell, card] = r.s.cells(r.p, n);
    const runs = r.s.runAll(r.p);
    await until(() => runs.every(settled));
    // the outputs' folder moved beside the hub while it is open, a link left in its place
    const at = path.join(r.hub.root, ".malachite", "out"),
      out = path.join(r.dir, "beside");
    fs.renameSync(at, out);
    fs.symlinkSync(out, at);
    const beside = () =>
      (fs.readdirSync(out, { recursive: true }) as string[]).sort().map((f) => {
        const p = path.join(out, f);
        return [f, fs.statSync(p).isFile() ? fs.readFileSync(p, "utf8") : null];
      });
    const before = beside();
    assert.throws(() => r.s.clear(id, "models/fit.py"), /is outside the folder/);
    for (const hash of [cell.hash, card.hash]) {
      const again = r.s.run(r.p, hash);
      await until(() => settled(again));
      assert.equal(again.state, "done", "the run shows");
      assert.match(
        again.outputs.map((o) => (o.type === "stream" ? o.text : "")).join(""),
        /This output isn't saved: .* is outside the folder/,
      );
    }
    assert.deepEqual(beside(), before);
  } finally {
    r.close();
  }
});

test("a run card's file over the limit is never read: its card says so, Run refuses it, Run all leaves it out", async () => {
  const r = rig([["python", "a"]]);
  try {
    fs.writeFileSync(path.join(r.hub.root, "dump.py"), "x".repeat(CARD_MAX + 1));
    r.hub.write(r.p, r.hub.read(r.p) + "\n![[dump.py]]\n");
    const card = r.s.cells(r.p, parse(r.hub.read(r.p)))[1];
    assert.equal(card.big, CARD_MAX + 1);
    assert.equal(card.code, "");
    assert.throws(() => r.s.run(r.p, card.hash), /too big to run in a note/);
    const runs = r.s.runAll(r.p);
    await until(() => runs.every(settled));
    assert.deepEqual(r.evals, ["a"]);
  } finally {
    r.close();
  }
});

// a Python package installed anywhere imports in the running session: its import caches are cleared
// (a site-packages that didn't exist when the session started is otherwise never looked in again)
test("a Python package installed while the Python session runs: its import caches are cleared, behind the cells", async () => {
  const r = rig([["python", "1"]]);
  try {
    const run = r.s.run(r.p, r.hashes[0]);
    await until(() => settled(run));
    const event = (kind: string, name: string) => ({
      event: "packages.changed",
      kinds: [kind],
      from: "launcher",
      removed: [],
      added: [{ kind, name, version: "1.0.0", owners: [name] }],
      packages: [{ name, version: "1.0.0", was: "" }],
    });
    const control = (r.s as unknown as { control: Control }).control;
    control.onEvent(event("julia-package", "Example")); // Julia finds it through @paperboat: nothing to clear
    control.onEvent(event("python-package", "pblive"));
    await until(() => r.evals.some((e) => e.includes("invalidate_caches")));
    assert.equal(r.evals.filter((e) => e.includes("invalidate_caches")).length, 1);
    assert.equal(r.evals.at(-1), "import importlib; importlib.invalidate_caches()");
  } finally {
    r.close();
  }
});

test("Podman's machine starting shows under the starting session; making the machine is paperboatd's machine.init", async () => {
  const r = rig([["julia", "1 + 1"]]);
  try {
    const control = (r.s as unknown as { control: Control }).control;
    // the engine's events come while the session is starting: right after its first "starting"
    const push = r.events.push.bind(r.events);
    let fired = false;
    r.events.push = (...e) => {
      if (!fired && e[0].type === "session" && e[0].state === "starting") {
        fired = true;
        queueMicrotask(() => {
          control.onEvent({ event: "engine.starting", engine: "podman", machine: "podman-machine-default" });
          control.onEvent({ event: "engine.started", engine: "podman", machine: "podman-machine-default" });
        });
      }
      return push(...e);
    };
    r.s.run(r.p, r.hashes[0]);
    await until(() => r.events.some((e) => e.type === "session" && e.state === "running"));
    const starting = r.events.filter((e) => e.type === "session" && e.state === "starting").map((e) => e.detail);
    assert.ok(starting.includes("Starting Podman's virtual machine"), JSON.stringify(starting));
    assert.equal(starting.at(-1), "Starting Julia");
    // paperboatd's events reach the page as they are: the kit's toasts are made from them
    assert.ok(r.events.some((e) => e.type === "runtime" && e.event?.event === "engine.starting"));
    await r.s.makeMachine();
    assert.ok(r.calls.some((c) => c.op === "machine.init"));
  } finally {
    r.close();
  }
});
