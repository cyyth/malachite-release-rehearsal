// cliIdle: what a test waits for before it deletes the folder a CLI call is writing in. A call nobody awaits (the
// page asked, then the test ended) is still a child process, and a real paperboat writes its cache until it exits.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { cliIdle, paperboat } from "../server/paperboatCli.ts";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cliidle-")));
const was = process.env.PAPERBOAT_BIN;
after(() => {
  if (was === undefined) delete process.env.PAPERBOAT_BIN;
  else process.env.PAPERBOAT_BIN = was;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("cliIdle: waits for a CLI call nobody awaited, and for none when none runs", { timeout: 20_000 }, async () => {
  const bin = path.join(tmp, "slow");
  const late = path.join(tmp, "late");
  // a CLI that writes after a moment, as paperboat's cache refresh does
  fs.writeFileSync(bin, `#!/bin/sh\nsleep 0.5\necho written > "${late}"\necho '[]'\n`, { mode: 0o755 });
  process.env.PAPERBOAT_BIN = bin;
  await cliIdle(); // nothing running: at once
  const call = paperboat(["app", "list"]);
  assert.equal(fs.existsSync(late), false, "the CLI is still running");
  await cliIdle();
  assert.equal(fs.readFileSync(late, "utf8"), "written\n", "cliIdle returned before the CLI had ended");
  assert.deepEqual(await call, []);
});

test("cliIdle: a CLI that can't start is not waited for", { timeout: 20_000 }, async () => {
  process.env.PAPERBOAT_BIN = path.join(tmp, "no-such-paperboat");
  await assert.rejects(paperboat(["app", "list"]), { status: 501 });
  await cliIdle();
});
