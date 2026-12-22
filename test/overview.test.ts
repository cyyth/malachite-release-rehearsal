// Hub overview helper (server/overview.ts), CLI seam (`hub show --json`), HTTP seam (`GET /api/hub/overview`),
// `.paperboat/` metadata migration (no `.malachite/` shim), and `commands.toml`: the hub commands that stay Malachite's.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { Control } from "../server/control.ts";
import { History } from "../server/history.ts";
import { Hub, HubError, peek } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { Index } from "../server/noteIndex.ts";
import { AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS, classifyHubFile, overviewOf, summarize } from "../server/overview.ts";
import { tempDir } from "./browser.ts";

const repoRoot = path.join(import.meta.dirname, "..");
const bin = path.join(repoRoot, "bin", "malachite");
const skipPosix = process.platform === "win32" ? "no POSIX links/modes" : false;
const skipPerms =
  process.platform === "win32" ? "no POSIX modes" : process.getuid?.() === 0 ? "root reads every file" : false;

function makePaperboatHub(
  dir: string,
  { id, name, schema = 3, ignore }: { id: string; name: string; schema?: number; ignore?: string },
) {
  fs.mkdirSync(path.join(dir, ".paperboat"), { recursive: true });
  const lines = [`id = ${JSON.stringify(id)}`, `name = ${JSON.stringify(name)}`, `schema = ${schema}`];
  if (ignore !== undefined) lines.push(`ignore = ${JSON.stringify(ignore)}`);
  fs.writeFileSync(path.join(dir, ".paperboat", "hub.toml"), `${lines.join("\n")}\n`);
  return dir;
}

function writeAt(root: string, rel: string, content: string, mtimeMs?: number) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  if (mtimeMs !== undefined) {
    const t = new Date(mtimeMs);
    fs.utimesSync(abs, t, t);
  }
  return abs;
}

function snapshotTree(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(d, e.name);
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (e.isDirectory()) {
        out.push(`D:${rel}`);
        walk(abs);
      } else if (e.isFile()) {
        const st = fs.statSync(abs);
        out.push(`F:${rel}:${st.size}:${st.mtimeMs}`);
      } else {
        out.push(`O:${rel}`);
      }
    }
  };
  walk(root);
  return out;
}

test("media extensions stay in exact parity with @paperboatlab/ui src/icons/fileTypes.ts", () => {
  const src = fs.readFileSync(path.join(repoRoot, "node_modules/@paperboatlab/ui/src/icons/fileTypes.ts"), "utf8");
  const parseSet = (name: string) => {
    const m = new RegExp(`export const ${name}:[^=]+= new Set\\(\\[([^\\]]+)\\]\\)`).exec(src);
    assert.ok(m, `${name} not found in fileTypes.ts`);
    return new Set([...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
  };
  assert.deepEqual(IMAGE_EXTS, parseSet("IMAGE_EXTS"));
  assert.deepEqual(VIDEO_EXTS, parseSet("VIDEO_EXTS"));
  assert.deepEqual(AUDIO_EXTS, parseSet("AUDIO_EXTS"));
});

test("classifyHubFile enforces priority order: runs > notes > models > media > others", () => {
  // Runs always wins over note/media/data extensions
  assert.equal(classifyHubFile("runs/r1/summary.md"), "runs");
  assert.equal(classifyHubFile("runs/r1/plot.png"), "runs");
  assert.equal(classifyHubFile("projects/tank-level/runs/2026-11-17/level.csv"), "runs");
  assert.equal(classifyHubFile("RUNS/r2/OUTPUT.MD"), "runs");
  assert.equal(classifyHubFile("result.pbr"), "runs");
  assert.equal(classifyHubFile("nested/RESULT.PBR"), "runs");

  // Notes
  assert.equal(classifyHubFile("notes/a.md"), "notes");
  assert.equal(classifyHubFile("README.MD"), "notes");
  assert.equal(classifyHubFile("my-runs/notes.md"), "notes");

  // Models
  assert.equal(classifyHubFile("models/pump.mo"), "models");
  assert.equal(classifyHubFile("flows/tank.psf"), "models");
  assert.equal(classifyHubFile("stations/s.pst"), "models");
  assert.equal(classifyHubFile("sub/part.PSS"), "models");

  // Media (including .diagram.svg)
  for (const ext of [...IMAGE_EXTS, ...VIDEO_EXTS, ...AUDIO_EXTS]) {
    assert.equal(classifyHubFile(`assets/file.${ext}`), "media", ext);
  }
  assert.equal(classifyHubFile("diagrams/arch.diagram.svg"), "media");
  assert.equal(classifyHubFile("assets/PHOTO.PNG"), "media");

  // Others
  for (const p of [
    "src/sim.jl",
    "src/run.py",
    "data/t.csv",
    "data/t.tsv",
    "cfg.json",
    "cfg.toml",
    "notes.txt",
    "paper.pdf",
    "LICENSE",
    "runs",
    "archive.zip",
  ]) {
    assert.equal(classifyHubFile(p), "others", p);
  }
});

test("empty hub returns zeros, empty recent, and readOnly overview performs zero disk writes", () => {
  const tmp = tempDir("mlc-ov-empty-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "empty"), { id: "h_empty", name: "Empty" });
    const before = snapshotTree(dir);
    const hub = new Hub(dir, { readOnly: true });
    const ov = overviewOf(hub);
    assert.deepEqual(ov, {
      hubId: "h_empty",
      files: 0,
      bytes: 0,
      fileTypes: { notes: 0, models: 0, runs: 0, media: 0, others: 0 },
      recent: [],
    });
    assert.deepEqual(snapshotTree(dir), before, "no file created or touched");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mixed hub, Runs precedence, models, repeated edit, duplicate basenames, and metadata exclusions", () => {
  const tmp = tempDir("mlc-ov-mixed-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), {
      id: "h_mixed",
      name: "Mixed",
      ignore: ".paperboat/out/ out/ *.tmp ignored-dir/ secret.txt",
    });
    const base = Date.UTC(2026, 10, 17, 12, 0, 0);
    // 1 of each category first
    writeAt(dir, "a/notes.md", "note-a", base + 1000);
    writeAt(dir, "models/pump.mo", "model-mo", base + 2000);
    writeAt(dir, "runs/r1/summary.md", "run-md", base + 3000);
    writeAt(dir, "assets/fig.diagram.svg", "<svg/>", base + 4000);
    writeAt(dir, "data/table.csv", "a,b\n", base + 5000);

    let ov = overviewOf(new Hub(dir, { readOnly: true }));
    assert.deepEqual(ov.fileTypes, { notes: 1, models: 1, runs: 1, media: 1, others: 1 });
    assert.equal(ov.files, 5);
    assert.equal(
      ov.fileTypes.notes + ov.fileTypes.models + ov.fileTypes.runs + ov.fileTypes.media + ov.fileTypes.others,
      ov.files,
    );

    // Extra runs precedence + models + duplicate basename + tie-breaking
    writeAt(dir, "runs/r1/plot.png", "png", base + 6000);
    writeAt(dir, "projects/tank-level/runs/2026-11-17/level.csv", "csv", base + 6000);
    writeAt(dir, "result.pbr", "pbr", base + 7000);
    writeAt(dir, "m/a.psf", "psf", base + 8000);
    writeAt(dir, "m/b.pst", "pst", base + 8000);
    writeAt(dir, "m/c.pss", "pss", base + 8000);
    writeAt(dir, "b/notes.md", "note-b", base + 9000);

    // Internal / excluded entries that must never appear
    writeAt(dir, ".paperboat/history/desk.bundle", "bundle", base + 99_000);
    writeAt(dir, ".paperboat/out/cache.json", "cache", base + 99_000);
    writeAt(dir, ".malachite/legacy.md", "legacy", base + 99_000);
    writeAt(dir, ".git/HEAD", "ref", base + 99_000);
    writeAt(dir, "node_modules/pkg/index.js", "js", base + 99_000);
    writeAt(dir, ".hidden.md", "hidden", base + 99_000);
    writeAt(dir, "draft.tmp", "tmp", base + 99_000);
    writeAt(dir, "ignored-dir/file.md", "ignored", base + 99_000);
    writeAt(dir, "secret.txt", "secret", base + 99_000);
    writeAt(dir, "out/export.pdf", "export", base + 99_000);
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(dir, "a/notes.md"), path.join(dir, "linked.md"));
    }

    // Repeated edit moves a/notes.md to newest with single row
    writeAt(dir, "a/notes.md", "note-a-edited-longer", base + 50_000);

    ov = overviewOf(new Hub(dir, { readOnly: true }));
    assert.deepEqual(ov.fileTypes, { notes: 2, models: 4, runs: 4, media: 1, others: 1 });
    assert.equal(ov.files, 12);
    assert.equal(ov.recent[0].path, "a/notes.md");
    assert.equal(ov.recent[0].category, "notes");
    assert.equal(ov.recent[0].size, Buffer.byteLength("note-a-edited-longer"));
    assert.equal(ov.recent[0].modifiedAt, new Date(base + 50_000).toISOString());
    assert.equal(ov.recent.filter((r) => r.path === "a/notes.md").length, 1);
    assert.ok(ov.recent.some((r) => r.path === "b/notes.md"));

    // Deterministic POSIX path ascending tie-breaker for identical mtime
    const modelsAtTie = ov.recent
      .filter((r) => r.modifiedAt === new Date(base + 8000).toISOString())
      .map((r) => r.path);
    assert.deepEqual(modelsAtTie, ["m/a.psf", "m/b.pst", "m/c.pss"]);

    const runsAtTie = ov.recent.filter((r) => r.modifiedAt === new Date(base + 6000).toISOString()).map((r) => r.path);
    assert.deepEqual(runsAtTie, ["projects/tank-level/runs/2026-11-17/level.csv", "runs/r1/plot.png"]);

    // Limit clamping
    const manyDir = makePaperboatHub(path.join(tmp, "many"), { id: "h_many", name: "Many" });
    for (let i = 0; i < 120; i++) {
      writeAt(manyDir, `n${String(i).padStart(3, "0")}.md`, "x", base + i * 1000);
    }
    const many = new Hub(manyDir, { readOnly: true });
    assert.equal(overviewOf(many).recent.length, 20);
    assert.equal(overviewOf(many, { limit: 0 }).recent.length, 1);
    assert.equal(overviewOf(many, { limit: -5 }).recent.length, 1);
    assert.equal(overviewOf(many, { limit: 5 }).recent.length, 5);
    assert.equal(overviewOf(many, { limit: 500 }).recent.length, 100);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Hub.files() skips transient per-entry ENOENT races while propagating hub-root errors", () => {
  const tmp = tempDir("mlc-ov-race-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), { id: "h_race", name: "Race" });
    writeAt(dir, "keep.md", "# Keep\n");
    const vanished = writeAt(dir, "gone.md", "# Gone\n");
    const realStat = fs.statSync;
    const stub = mock.method(fs, "statSync", (p: fs.PathLike, opts?: fs.StatSyncOptions) => {
      if (String(p) === vanished) {
        const err = new Error(`ENOENT: no such file or directory, stat '${String(p)}'`) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return realStat(p, opts);
    });
    try {
      const ov = overviewOf(new Hub(dir, { readOnly: true }));
      assert.equal(ov.files, 1);
      assert.deepEqual(
        ov.recent.map((r) => r.path),
        ["keep.md"],
      );
    } finally {
      stub.mock.restore();
    }

    // Hub root missing still propagates cleanly
    const missing = path.join(tmp, "does-not-exist");
    assert.throws(
      () => new Hub(missing, { readOnly: true }),
      (e: NodeJS.ErrnoException) => e.code === "ENOENT",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("no legacy .malachite/ shim: peek returns null for a .malachite-only folder; commands.toml keeps only hub site, trust and untrust", () => {
  const tmp = tempDir("mlc-no-shim-");
  try {
    const legacy = path.join(tmp, "legacy");
    fs.mkdirSync(path.join(legacy, ".malachite"), { recursive: true });
    fs.writeFileSync(path.join(legacy, ".malachite", "hub.toml"), 'id = "h_old"\nname = "Old"\nschema = 3\n');
    assert.equal(peek(legacy), null, ".malachite/hub.toml is no longer recognized");

    // paperboat ships ten hub commands natively; site, trust and untrust stay Malachite's, registered here
    const cmds = fs.readFileSync(path.join(repoRoot, "commands.toml"), "utf8");
    assert.match(cmds, /^cli\s*=\s*"bin\/malachite"/m);
    assert.deepEqual(
      [...cmds.matchAll(/^name = "([^"]+)"/gm)].map((m) => m[1]),
      ["hub site", "hub trust", "hub untrust"],
    );
    assert.deepEqual(
      [...cmds.matchAll(/^id = "([^"]+)"/gm)].map((m) => m[1]),
      ["hub.site", "hub.trust", "hub.untrust"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI hub show --json distinguishes empty hub from unavailable hubs and performs zero writes", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-cli-ov-")));
  const runCli = (...a: string[]) =>
    spawnSync(bin, ["hub", ...a], {
      env: { ...process.env, PAPERBOAT_HOME: home, HOME: home },
      encoding: "utf8",
    });
  try {
    const made = runCli("new", "empty-hub", "--json");
    assert.equal(made.status, 0, made.stderr);
    const { id, path: emptyDir } = JSON.parse(made.stdout);
    const before = snapshotTree(emptyDir);
    const show = runCli("show", id, "--json");
    assert.equal(show.status, 0, show.stderr);
    const data = JSON.parse(show.stdout);
    assert.deepEqual(data.fileTypes, { notes: 0, models: 0, runs: 0, media: 0, others: 0 });
    assert.deepEqual(data.holds, { notes: 0, runs: 0, models: 0, files: 0, bytes: 0 }, "holds: the totals line's own");
    assert.deepEqual(data.recent, []);
    assert.deepEqual(snapshotTree(emptyDir), before, "hub show --json must not write to the hub");

    // --recent-limit flag works
    writeAt(emptyDir, "one.md", "1");
    writeAt(emptyDir, "two.md", "22");
    const limited = runCli("show", id, "--recent-limit", "1", "--json");
    assert.equal(limited.status, 0, limited.stderr);
    assert.equal(JSON.parse(limited.stdout).recent.length, 1);
    const equals = runCli("show", id, "--recent-limit=1", "--json");
    assert.equal(equals.status, 0, equals.stderr);
    assert.equal(JSON.parse(equals.stdout).recent.length, 1, "--recent-limit=1 is honoured, not ignored");
    assert.equal(JSON.parse(runCli("show", id, "--json").stdout).recent.length, 2, "and without it, the default");
    const bad = runCli("show", id, "--recent-limit=", "--json");
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(bad.stdout).error.code, "invalid");

    // Unknown hub -> not_found
    const nf = runCli("show", "no-such-hub", "--json");
    assert.equal(nf.status, 2);
    assert.equal(JSON.parse(nf.stdout).error.code, "not_found");

    // Ambiguous hub name -> ambiguous
    const d1 = makePaperboatHub(path.join(home, "dup1"), { id: "h_dup1", name: "Dup" });
    const d2 = makePaperboatHub(path.join(home, "dup2"), { id: "h_dup2", name: "Dup" });
    assert.equal(runCli("add", d1).status, 0);
    assert.equal(runCli("add", d2).status, 0);
    const amb = runCli("show", "Dup", "--json");
    assert.equal(amb.status, 2);
    assert.equal(JSON.parse(amb.stdout).error.code, "ambiguous");

    // Missing hub folder -> missing
    const gone = makePaperboatHub(path.join(home, "gone"), { id: "h_gone", name: "Gone" });
    assert.equal(runCli("add", gone).status, 0);
    fs.rmSync(gone, { recursive: true, force: true });
    const miss = runCli("show", "h_gone", "--json");
    assert.equal(miss.status, 2);
    assert.equal(JSON.parse(miss.stdout).error.code, "missing");

    // Newer schema -> schema_newer (registered in hubs.toml directly since `add` refuses newer schemas)
    const newer = makePaperboatHub(path.join(home, "newer"), { id: "h_newer", name: "Newer", schema: 99 });
    fs.appendFileSync(
      path.join(home, "hubs.toml"),
      `\n[[hub]]\nid = "h_newer"\npath = ${JSON.stringify(newer)}\nplace = "local"\n`,
    );
    const sn = runCli("show", "h_newer", "--json");
    assert.equal(sn.status, 2);
    assert.equal(JSON.parse(sn.stdout).error.code, "schema_newer");

    // Symlinked .paperboat -> invalid
    if (!skipPosix) {
      const linked = makePaperboatHub(path.join(home, "linked"), { id: "h_linked", name: "Linked" });
      assert.equal(runCli("add", linked).status, 0);
      fs.renameSync(path.join(linked, ".paperboat"), path.join(home, "linked-meta"));
      fs.symlinkSync(path.join(home, "linked-meta"), path.join(linked, ".paperboat"));
      assert.throws(
        () => new Hub(linked, { readOnly: true }),
        (e: unknown) => e instanceof HubError && e.id === "malachite.msg.hub-folder-link",
      );
      const inv = runCli("show", "h_linked", "--json");
      assert.equal(inv.status, 2);
      assert.equal(JSON.parse(inv.stdout).error.code, "invalid");
    }

    // Unreadable folder -> unreadable
    if (!skipPerms) {
      const locked = makePaperboatHub(path.join(home, "locked"), { id: "h_locked", name: "Locked" });
      assert.equal(runCli("add", locked).status, 0);
      fs.chmodSync(locked, 0o000);
      try {
        const un = runCli("show", "h_locked", "--json");
        assert.equal(un.status, 2);
        assert.equal(JSON.parse(un.stdout).error.code, "unreadable");
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("GET /api/hub/overview returns hubId, no host paths, respects ?limit, and isolates switched hubs", async () => {
  const tmp = tempDir("mlc-ov-http-");
  const hubA = makePaperboatHub(path.join(tmp, "hubA"), { id: "h_alpha", name: "Alpha" });
  const hubB = makePaperboatHub(path.join(tmp, "hubB"), { id: "h_beta", name: "Beta" });
  writeAt(hubA, "a.md", "alpha");
  writeAt(hubA, "runs/r1/out.csv", "1,2");
  writeAt(hubB, "b.mo", "model B end B;");

  const oldHome = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(hubA, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const rA = await fetch(`${base}/api/hub/overview?limit=1`);
    assert.equal(rA.status, 200);
    const textA = await rA.text();
    assert.ok(!textA.includes(tmp), "must not leak host filesystem paths");
    const ovA = JSON.parse(textA);
    assert.equal(ovA.hubId, "h_alpha");
    assert.equal(ovA.files, 2);
    assert.deepEqual(ovA.fileTypes, { notes: 1, models: 0, runs: 1, media: 0, others: 0 });
    assert.equal(ovA.recent.length, 1);

    // Switch to hub B
    const sw = await fetch(`${base}/api/workspace`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ path: hubB }),
    });
    assert.equal(sw.status, 200);

    const rB = await fetch(`${base}/api/hub/overview`);
    assert.equal(rB.status, 200);
    const textB = await rB.text();
    assert.ok(!textB.includes(tmp), "must not leak host filesystem paths");
    const ovB = JSON.parse(textB);
    assert.equal(ovB.hubId, "h_beta");
    assert.equal(ovB.files, 1);
    assert.deepEqual(ovB.fileTypes, { notes: 0, models: 1, runs: 0, media: 0, others: 0 });
    assert.deepEqual(
      ovB.recent.map((r: { path: string }) => r.path),
      ["b.mo"],
    );
  } finally {
    server.closeAllConnections();
    server.close();
    process.env.PAPERBOAT_HOME = oldHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** The server on a hub (no Control socket), with a private Paperboat home; `close` puts everything back. */
async function startHub(dir: string, tmp: string) {
  const oldHome = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  const { server } = serve(dir, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    base,
    overview: async (query = "") => {
      const r = await fetch(`${base}/api/hub/overview${query}`);
      return { status: r.status, body: await r.json() };
    },
    close: () => {
      server.closeAllConnections();
      server.close();
      process.env.PAPERBOAT_HOME = oldHome;
    },
  };
}

const paths = (ov: { recent: Array<{ path: string }> }) => ov.recent.map((r) => r.path);

test("only the person's own files: what Malachite marks minor stays out of the totals and the recent list", async () => {
  const tmp = tempDir("mlc-ov-minor-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), {
      id: "h_minor",
      name: "Minor",
      ignore: ".paperboat/out/ *.tmp",
    });
    const base = Date.UTC(2026, 10, 17, 12, 0, 0);
    writeAt(dir, "notes/own.md", "own", base + 1000);
    writeAt(dir, "models/pump.mo", "model", base + 2000);
    writeAt(dir, "runs/r1/out.csv", "1,2", base + 3000);
    // newer than all of them, and none the person's own: they would fill the top of Recent and the pie's Others
    for (const rel of [
      "Project.toml",
      "Manifest.toml",
      "JuliaProject.toml",
      "JuliaManifest.toml",
      "station.toml",
      "stations/descriptor.toml",
      "example.toml",
      "package-lock.json",
      "deps.lock",
      "build/obj/a.o",
      "sub/build/b.o",
      "__pycache__/x.cpython-312.pyc",
      "src/y.pyc",
      "out/export.pdf",
      "views/board.toml", // a view from before views moved to .paperboat/views/
    ])
      writeAt(dir, rel, "minor", base + 90_000);
    // a dependency folder is not the person's own either (the index leaves it out too)
    writeAt(dir, "pkg/deps/vendored.jl", "x", base + 91_000);

    const expected = { notes: 1, models: 1, runs: 1, media: 0, others: 0 };
    const walked = overviewOf(new Hub(dir, { readOnly: true }), { now: base + 100_000 });
    assert.deepEqual(walked.fileTypes, expected);
    assert.equal(walked.files, 3);
    assert.equal(walked.bytes, Buffer.byteLength("own") + Buffer.byteLength("model") + Buffer.byteLength("1,2"));
    assert.deepEqual(paths(walked), ["runs/r1/out.csv", "models/pump.mo", "notes/own.md"]);

    // the server (from its index) says the same
    const app = await startHub(dir, tmp);
    try {
      const { status, body } = await app.overview();
      assert.equal(status, 200);
      assert.deepEqual(body, walked);
    } finally {
      app.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the overview route reads the note index, not the hub: no walk per request, and the answer follows the files", async () => {
  const tmp = tempDir("mlc-ov-index-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), { id: "h_index", name: "Index" });
    writeAt(dir, "a.md", "# A\n", Date.now() - 60_000);
    writeAt(dir, "models/m.mo", "model", Date.now() - 50_000);
    const app = await startHub(dir, tmp);
    const walks = [mock.method(Hub.prototype, "files"), mock.method(Hub.prototype, "tree")];
    const readdir = mock.method(fs, "readdirSync");
    try {
      for (let i = 0; i < 3; i++) {
        const { status, body } = await app.overview();
        assert.equal(status, 200);
        assert.equal(body.files, 2);
      }
      assert.deepEqual(
        walks.map((w) => w.mock.callCount()),
        [0, 0],
        "Hub.files() and Hub.tree() were not called",
      );
      assert.equal(readdir.mock.callCount(), 0, "no folder was read");

      // a save through the API is in the next answer
      const put = await fetch(`${app.base}/api/note?path=b.md`, {
        method: "PUT",
        headers: { origin: app.base, "content-type": "application/json" },
        body: JSON.stringify({ text: "# B\n" }),
      });
      assert.equal(put.status, 200);
      let ov = (await app.overview()).body;
      assert.equal(ov.files, 3);
      assert.equal(ov.recent[0].path, "b.md");

      // so is a file another program writes and one it removes (the files' watcher feeds the index)
      writeAt(dir, "runs/r9/new.csv", "1");
      fs.rmSync(path.join(dir, "models/m.mo"));
      const until = Date.now() + 10_000;
      for (;;) {
        ov = (await app.overview()).body;
        if (ov.files === 3 && paths(ov).includes("runs/r9/new.csv") && !paths(ov).includes("models/m.mo")) break;
        assert.ok(Date.now() < until, `the overview never followed the files: ${JSON.stringify(ov)}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.deepEqual(ov.fileTypes, { notes: 2, models: 0, runs: 1, media: 0, others: 0 });
    } finally {
      for (const m of [...walks, readdir]) m.mock.restore();
      app.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a date that is no date, or is in the future, never fails the overview and never sits first in Recent", () => {
  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  const hour = 60 * 60 * 1000;
  const files = [
    { path: "ok-old.md", mtime: now - 86_400_000, size: 1 },
    { path: "ok-new.md", mtime: now - 1000, size: 1 },
    { path: "skew.md", mtime: now + hour / 2, size: 1 }, // another computer's clock, a little ahead: listed as it is
    { path: "future.md", mtime: now + 2 * hour, size: 1 },
    { path: "year-3000.md", mtime: Date.UTC(3000, 0, 1), size: 1 },
    { path: "past-the-date-range.md", mtime: 1e16, size: 1 }, // a Date holds up to 8.64e15
    { path: "nan.md", mtime: Number.NaN, size: 1 },
    { path: "infinite.md", mtime: Number.POSITIVE_INFINITY, size: 1 },
    { path: "none.md", size: 1 },
  ];
  const { overview, holds } = summarize("h_dates", files, { now });
  assert.equal(overview.files, 9, "every one is still one of the hub's files");
  assert.equal(holds.files, 9);
  assert.deepEqual(paths(overview), ["skew.md", "ok-new.md", "ok-old.md"]);
  assert.deepEqual(
    overview.recent.map((r) => r.modifiedAt),
    [
      new Date(now + hour / 2).toISOString(),
      new Date(now - 1000).toISOString(),
      new Date(now - 86_400_000).toISOString(),
    ],
  );
  // once the clock gets there, the one that was ahead is just the newest
  assert.deepEqual(paths(summarize("h", files, { now: now + hour }).overview).slice(0, 2), ["future.md", "skew.md"]);
});

test("a file with an impossible date, a date in the year 3000 and an unreadable folder: overview, route and hub show go on", {
  skip: skipPerms,
}, async () => {
  const tmp = tempDir("mlc-ov-odd-");
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-cli-odd-")));
  const locked = path.join(tmp, "hub", "locked");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), { id: "h_odd", name: "Odd" });
    writeAt(dir, "fine.md", "# fine\n", Date.now() - 5000);
    writeAt(dir, "year3000.md", "# later\n");
    fs.utimesSync(path.join(dir, "year3000.md"), Date.UTC(3000, 0, 1) / 1000, Date.UTC(3000, 0, 1) / 1000);
    writeAt(dir, "no-date.md", "# no date\n");
    try {
      fs.utimesSync(path.join(dir, "no-date.md"), 1e13, 1e13); // 1e16 ms: past what a Date holds
    } catch {
      /* a file system that refuses such a time has no such file to meet */
    }
    writeAt(dir, "locked/inside.md", "# not readable\n");

    // the walk (hub show): the unreadable folder is left out, the others are counted
    fs.chmodSync(locked, 0o000);
    try {
      const ov = overviewOf(new Hub(dir, { readOnly: true }));
      assert.equal(ov.files, 3, "fine.md, year3000.md and no-date.md");
      assert.deepEqual(paths(ov), ["fine.md"], "only the one with a date that can be shown");

      // the CLI: a hub known to Paperboat, shown as JSON
      const run = (...a: string[]) =>
        spawnSync(bin, ["hub", ...a], { env: { ...process.env, PAPERBOAT_HOME: home, HOME: home }, encoding: "utf8" });
      assert.equal(run("add", dir).status, 0);
      const shown = run("show", "h_odd", "--json");
      assert.equal(shown.status, 0, shown.stderr);
      const data = JSON.parse(shown.stdout);
      assert.equal(data.holds.files, 3);
      assert.deepEqual(
        data.recent.map((r: { path: string }) => r.path),
        ["fine.md"],
      );
    } finally {
      fs.chmodSync(locked, 0o755);
    }

    // the server, up on the hub: a folder that is no longer readable later doesn't fail the route (it reads the index)
    const app = await startHub(dir, tmp);
    try {
      fs.chmodSync(locked, 0o000);
      const { status, body } = await app.overview();
      assert.equal(status, 200);
      assert.equal(body.files, 4, "the index still has what it read when the hub opened");
      assert.deepEqual(paths(body), ["locked/inside.md", "fine.md"]);
    } finally {
      fs.chmodSync(locked, 0o755);
      app.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("holds keeps the totals line it always had: one run folder is one run, whatever it holds; fileTypes is not repeated in it", () => {
  const files = [
    ...Array.from({ length: 30 }, (_, i) => ({ path: `runs/2026-12-01/out${i}.csv`, size: 10, mtime: 1000 + i })),
    { path: "runs/2026-12-02/summary.md", size: 5, mtime: 2000 },
    { path: "notes/a.md", size: 1, mtime: 3000 },
    { path: "notes/runs/diary.md", size: 1, mtime: 4000 }, // a Runs file by the pie's rule, still a .md of the hub
    { path: "models/p.mo", size: 1, mtime: 5000 },
    { path: "runs/m.mo", size: 1, mtime: 6000 }, // a .mo is a model in holds, wherever it is
    { path: "result.pbr", size: 1, mtime: 7000 },
  ];
  const { overview, holds } = summarize("h_holds", files, { now: 10_000 });
  assert.deepEqual(holds, { notes: 3, runs: 3, models: 2, files: 36, bytes: 310 });
  assert.deepEqual(Object.keys(holds).sort(), ["bytes", "files", "models", "notes", "runs"]);
  // the five categories are another count, of every file once
  assert.deepEqual(overview.fileTypes, { notes: 1, models: 1, runs: 34, media: 0, others: 0 });
  assert.equal(overview.files, 36);
  assert.equal(overview.bytes, holds.bytes);
});

test("a migrated hub's stale .malachite/out/ ignore entry is data: opening the hub leaves hub.toml as it is", () => {
  const tmp = tempDir("mlc-ov-stale-");
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-cli-stale-")));
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), {
      id: "h_stale",
      name: "Stale",
      ignore: ".malachite/out/ out/ *.tmp",
    });
    writeAt(dir, "a.md", "# a\n");
    const toml = path.join(dir, ".paperboat", "hub.toml");
    const before = fs.readFileSync(toml);
    const hub = new Hub(dir);
    assert.equal(hub.conf.ignore, ".malachite/out/ out/ *.tmp");
    new History(hub).save();
    assert.ok(fs.readFileSync(toml).equals(before), "hub.toml is not rewritten by an open");
    const run = (...a: string[]) =>
      spawnSync(bin, ["hub", ...a], { env: { ...process.env, PAPERBOAT_HOME: home, HOME: home }, encoding: "utf8" });
    assert.equal(run("add", dir).status, 0);
    assert.equal(run("show", "h_stale", "--json").status, 0);
    assert.ok(fs.readFileSync(toml).equals(before), "nor by hub add and hub show");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the index lists what the walk lists: no link, no file of a dot folder, however its path comes to update()", {
  skip: skipPosix,
}, () => {
  const tmp = tempDir("mlc-ov-links-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), { id: "h_links", name: "Links" });
    writeAt(dir, "a.md", "# a\n");
    writeAt(dir, "real/z.md", "# z\n");
    const hub = new Hub(dir, { readOnly: true });
    const index = new Index(hub);
    index.build();
    const walk = () =>
      hub
        .files("")
        .map((f) => f.path)
        .sort();
    assert.deepEqual([...index.items.keys()].sort(), ["a.md", "real/z.md"]);

    // made after the index was built: a link to a file, a link to a folder, and what a dot folder or a name holds
    fs.symlinkSync("a.md", path.join(dir, "link.md"));
    fs.symlinkSync("real", path.join(dir, "linkdir"));
    writeAt(dir, ".hidden/x.md", "# hidden\n");
    writeAt(dir, "real/.dot.md", "# dot\n");
    writeAt(dir, "pending.tmp/x.md", "# tmp\n");
    const odd = ["link.md", "linkdir", "linkdir/z.md", ".hidden/x.md", "real/.dot.md", "pending.tmp/x.md"];
    assert.deepEqual(walk(), ["a.md", "real/z.md"], "the walk lists none of them");
    for (const p of odd) assert.equal(index.update(p), null, `update(${p})`);
    assert.deepEqual([...index.items.keys()].sort(), walk(), "update admitted none");
    // and as the watcher and the routes hand them over, a folder or a file
    index.apply(odd);
    assert.deepEqual([...index.items.keys()].sort(), walk(), "apply admitted none");

    // one that was a file and becomes a link leaves the index
    fs.rmSync(path.join(dir, "real", "z.md"));
    fs.symlinkSync("../a.md", path.join(dir, "real", "z.md"));
    index.apply(["real/z.md"]);
    assert.deepEqual([...index.items.keys()].sort(), ["a.md"]);
    assert.deepEqual(walk(), ["a.md"]);

    // and what is listed still comes in
    writeAt(dir, "real/new.md", "# new\n");
    assert.equal(index.update("real/new.md")?.path, "real/new.md");
    index.apply(["real"]);
    assert.deepEqual([...index.items.keys()].sort(), walk());

    // a folder that is moved, and a link left in its place: its files are the moved folder's now, not the link's
    writeAt(dir, "moved/m.md", "# m\n");
    index.apply(["moved"]);
    assert.ok(index.items.has("moved/m.md"));
    fs.renameSync(path.join(dir, "moved"), path.join(dir, "moved2"));
    fs.symlinkSync("moved2", path.join(dir, "moved"));
    index.apply(["moved", "moved2"]);
    assert.ok(!index.items.has("moved/m.md"), "nothing under the link");
    assert.ok(index.items.has("moved2/m.md"));
    assert.deepEqual([...index.items.keys()].sort(), walk());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a link and a dot file made while the server runs are not in the overview: the route still says what the walk says", {
  skip: skipPosix,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("mlc-ov-live-");
  try {
    const dir = makePaperboatHub(path.join(tmp, "hub"), { id: "h_live", name: "Live" });
    writeAt(dir, "a.md", "# a\n");
    writeAt(dir, "notes/b.md", "# b\n");
    writeAt(dir, "real/z.md", "# z\n");
    const app = await startHub(dir, tmp);
    try {
      assert.equal((await app.overview()).body.files, 3);
      fs.symlinkSync("a.md", path.join(dir, "link.md"));
      fs.symlinkSync("real", path.join(dir, "linkdir"));
      fs.symlinkSync("../a.md", path.join(dir, "notes", "alias.md"));
      writeAt(dir, ".hidden/x.md", "# hidden\n");
      writeAt(dir, "notes/.dot.md", "# dot\n");
      // an API write at a dot folder's path, or through the link, reaches index.update with that path
      const put = (p: string) =>
        fetch(`${app.base}/api/note?path=${encodeURIComponent(p)}`, {
          method: "PUT",
          headers: { origin: app.base, "content-type": "application/json" },
          body: JSON.stringify({ text: "# api\n" }),
        });
      await put(".hidden/y.md");
      await put("linkdir/w.md");
      // a listed file made after them: once the route counts it, the watcher has handled the rest of the batch too
      writeAt(dir, "notes/after.md", "# after\n");
      const until = Date.now() + 10_000;
      let ov = (await app.overview()).body;
      while (!paths(ov).includes("notes/after.md")) {
        assert.ok(Date.now() < until, `the overview never followed the files: ${JSON.stringify(ov)}`);
        await new Promise((r) => setTimeout(r, 100));
        ov = (await app.overview()).body;
      }
      await new Promise((r) => setTimeout(r, 600)); // and the watcher's own delay, for the events behind it
      const walked = overviewOf(new Hub(dir, { readOnly: true }));
      const served = (await app.overview("?limit=100")).body;
      assert.deepEqual(
        served,
        overviewOf(new Hub(dir, { readOnly: true }), { limit: 100 }),
        "the route and the walk agree",
      );
      // the write through the link made a file of real/ (real/w.md), which is listed once, under the folder's own name
      assert.equal(served.files, 5, "a.md, notes/b.md, real/z.md, real/w.md and notes/after.md");
      assert.ok(paths(served).includes("real/w.md"));
      assert.deepEqual(served.fileTypes, walked.fileTypes);
      for (const p of [
        "link.md",
        "linkdir/z.md",
        "linkdir/w.md",
        "notes/alias.md",
        ".hidden/x.md",
        ".hidden/y.md",
        "notes/.dot.md",
      ])
        assert.ok(!paths(served).includes(p), `${p} is not listed`);
    } finally {
      app.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
