// Two servers opening one hub at the same instant (malachite#488): History's `git init` and index.lock no longer
// race, and a hub in a Git repository gets the views line in its .gitignore once.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { VIEWS_LINE } from "../server/gitIgnore.ts";

const repo = path.resolve(import.meta.dirname, "..");
// what a server does with a hub when it starts, from a given instant
const child = `
const { Hub } = await import(${JSON.stringify(path.join(repo, "server/hub.ts"))});
const { History } = await import(${JSON.stringify(path.join(repo, "server/history.ts"))});
const [root, at] = process.argv.slice(1);
while (Date.now() < Number(at)) {}
try {
  const hub = new Hub(root);
  const history = new History(hub);
  history.save("first");
  console.log(JSON.stringify({ ok: true, notices: hub.notices.length }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, why: String(e.stderr || e.message).trim().split("\\n")[0] }));
}
`;

test("two servers start one hub at the same instant, many times: no crash, one views line", {
  skip: process.platform === "win32",
  timeout: 120_000,
}, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-two-")));
  try {
    for (let i = 0; i < 12; i++) {
      const dir = path.join(tmp, `run${i}`),
        home = path.join(dir, "home"),
        top = path.join(dir, "repo"),
        root = path.join(top, "hub");
      fs.mkdirSync(home, { recursive: true });
      fs.mkdirSync(path.join(root, ".malachite"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: top });
      fs.writeFileSync(path.join(root, ".gitignore"), "**/.malachite/*\n"); // the hub's own, as the examples ship
      fs.writeFileSync(path.join(root, "a.md"), "# a\n");
      fs.writeFileSync(path.join(root, ".malachite", "hub.toml"), `id = "h_two${i}"\nname = "Two"\nschema = 3\n`);
      const at = Date.now() + 700;
      const start = () =>
        new Promise<{ ok: boolean; why?: string; notices?: number }>((resolve) => {
          let out = "";
          const c = spawn(process.execPath, ["--input-type=module", "-e", child, root, String(at)], {
            env: { ...process.env, PAPERBOAT_HOME: home },
            stdio: ["ignore", "pipe", "pipe"],
          });
          c.stdout.on("data", (d) => {
            out += d;
          });
          c.stderr.on("data", (d) => {
            out += d;
          });
          c.on("close", () => {
            try {
              resolve(JSON.parse(out.trim().split("\n").at(-1) ?? ""));
            } catch {
              resolve({ ok: false, why: out.trim().slice(0, 300) });
            }
          });
        });
      const got = await Promise.all([start(), start()]);
      assert.deepEqual(
        got.map((g) => g.ok),
        [true, true],
        `run ${i}: ${JSON.stringify(got)}`,
      );
      const lines = fs
        .readFileSync(path.join(root, ".gitignore"), "utf8")
        .split("\n")
        .filter((l) => l === VIEWS_LINE);
      assert.equal(lines.length, 1, `run ${i}: the views line is in .gitignore ${lines.length} times`);
      assert.equal(
        got.reduce((n, g) => n + (g.notices ?? 0), 0),
        1,
        `run ${i}: one server says it added the line`,
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
