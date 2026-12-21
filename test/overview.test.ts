// Hub overview helper (server/overview.ts), CLI seam (`hub show --json`), HTTP seam (`GET /api/hub/overview`),
// `.paperboat/` metadata migration (no `.malachite/` shim), and `commands.toml` ownership removal.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { Control } from "../server/control.ts";
import { Hub, HubError, peek } from "../server/hub.ts";
import { serve } from "../server/main.ts";
import { AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS, classifyHubFile, overviewOf } from "../server/overview.ts";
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

test("no legacy .malachite/ shim: peek returns null for .malachite-only folder and commands.toml has no hub commands", () => {
  const tmp = tempDir("mlc-no-shim-");
  try {
    const legacy = path.join(tmp, "legacy");
    fs.mkdirSync(path.join(legacy, ".malachite"), { recursive: true });
    fs.writeFileSync(path.join(legacy, ".malachite", "hub.toml"), 'id = "h_old"\nname = "Old"\nschema = 3\n');
    assert.equal(peek(legacy), null, ".malachite/hub.toml is no longer recognized");

    const cmds = fs.readFileSync(path.join(repoRoot, "commands.toml"), "utf8");
    assert.match(cmds, /^cli\s*=\s*"bin\/malachite"/m);
    assert.doesNotMatch(cmds, /\[\[command\]\]/, "commands.toml must not register hub commands");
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
    assert.deepEqual(data.holds, { notes: 0, models: 0, runs: 0, media: 0, others: 0, files: 0, bytes: 0 });
    assert.deepEqual(data.recent, []);
    assert.deepEqual(snapshotTree(emptyDir), before, "hub show --json must not write to the hub");

    // --recent-limit flag works
    writeAt(emptyDir, "one.md", "1");
    writeAt(emptyDir, "two.md", "22");
    const limited = runCli("show", id, "--recent-limit", "1", "--json");
    assert.equal(limited.status, 0, limited.stderr);
    assert.equal(JSON.parse(limited.stdout).recent.length, 1);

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
