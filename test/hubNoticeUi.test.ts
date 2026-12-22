// A hub's NeedsNotice in the page: opening a hub shows what it
// needs, each with its install; Install turns the row into the work, and once every need is met the notice goes.
// Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shoot } from "./shots.ts";
import { skip, startApp, tempDir } from "./browser.ts";

/** A stand-in CLI: `package check` says the hub's two needs (optimization from an index, mytools the hub's own, installed);
 *  `package install optimization@0.2.0` installs it, so the next check has it. Anything else answers []. */
function cli(tmp: string, hub: string): string {
  const bin = path.join(tmp, "paperboat-standin"),
    done = path.join(tmp, "installed");
  const own = path.join(hub, "packages", "mytools");
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs"), [a, b, c] = process.argv.slice(2), has = fs.existsSync(${JSON.stringify(done)});
if (a === "package" && b === "check") {
  console.log(JSON.stringify([
    has ? { kind: "package", name: "optimization", range: "^0.2", state: "ok", have: "0.2.0", from: "index:paperboat-index optimization@0.2.0", install: null }
        : { kind: "package", name: "optimization", range: "^0.2", state: "missing", have: null, from: null, install: { package: "optimization", version: "0.2.0", update: false, index: "paperboat-index" } },
    { kind: "package", name: "mytools", range: "0.2.0", state: "ok", have: "0.2.0", from: ${JSON.stringify(own)}, install: null, path: ${JSON.stringify(own)} },
  ]));
} else if (a === "package" && b === "install" && c === "optimization@0.2.0") {
  fs.writeFileSync(${JSON.stringify(done)}, ""); console.log(JSON.stringify({ name: "optimization", version: "0.2.0", addons: [{}] }));
} else console.log("[]");
`,
    { mode: 0o755 },
  );
  return bin;
}

test("a hub's NeedsNotice: its needs as it opens, an install from it, and gone once all are met", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-needs-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.mkdirSync(path.join(hub, "packages", "mytools"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_needs"\nname = "Pump study"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "sizing.md"), "# Sizing the pumps\n");

  const { browser, url, close } = await startApp(hub, { tmp, bin: cli(tmp, hub) });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    const notice = page.getByRole("note", { name: "Pump study needs 2 packages." });
    await notice.waitFor({ timeout: 10_000 });
    const row = (name: string) => notice.locator(`[data-need="${name}"]`);
    assert.match(
      await row("optimization").innerText(),
      /optimization \^0\.2[\s\S]*from paperboat-index[\s\S]*isn't installed: 0\.2\.0 fits/,
    );
    assert.match(
      await row("mytools").innerText(),
      /from this hub · packages\/mytools[\s\S]*installed for you, from this hub/,
    );
    await notice.getByRole("button", { name: "Install all (1)" }).waitFor();
    await shoot(page, "needs-notice");
    await row("optimization").getByRole("button", { name: "Install optimization 0.2.0" }).click();
    await row("optimization").getByText("installed 0.2.0").waitFor({ timeout: 10_000 });
    await notice.waitFor({ state: "detached", timeout: 10_000 }); // checked again: every need met
  } finally {
    await close();
  }
});

// "A toolkit from a hub that isn't yours always asks": after Open without them, the notice offers the hub's own again,
// but its Install and Install all bring back the question (pumpkit unticked); only the index package installs.
test("a hub you don't trust: the notice's Install all installs the index's and asks about the hub's own", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-needs-");
  const hub = path.join(tmp, "hub"),
    kit = path.join(hub, "packages", "pumpkit"),
    log = path.join(tmp, "said");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.mkdirSync(kit, { recursive: true });
  fs.writeFileSync(
    path.join(hub, ".paperboat", "hub.toml"),
    'id = "h_theirs"\nname = "Pump study"\nauthor = "Mara Lind"\nschema = 3\n',
  );
  fs.writeFileSync(path.join(hub, "sizing.md"), "# Sizing the pumps\n");
  const bin = path.join(tmp, "paperboat-standin");
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv.slice(2), [a, b] = args;
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
if (a === "package" && b === "check") console.log(JSON.stringify([
  { kind: "package", name: "optimization", range: "^0.2", state: "missing", have: null, from: null, install: { package: "optimization", version: "0.2.0", update: false, index: "paperboat-index" } },
  { kind: "package", name: "pumpkit", range: "0.1.0", state: "missing", have: null, from: null, install: { package: "pumpkit", version: "0.1.0", update: false, path: ${JSON.stringify(kit)} }, path: ${JSON.stringify(kit)} },
]));
else if (args.includes("--dry-run")) console.log(JSON.stringify({ ok: true, addons: [{ kind: "toolkit", name: "pumpkit" }] }));
else if (a === "package" && b === "install") console.log(JSON.stringify({ name: "x", addons: [{}] }));
else console.log("[]");
`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.getByRole("button", { name: "Open without them" }).click();
    const notice = page.getByRole("note", { name: "Pump study needs 2 packages." });
    await notice.waitFor({ timeout: 10_000 });
    await notice.getByRole("button", { name: "Install all (2)" }).click();
    const question = page.getByRole("dialog");
    await question.waitFor({ timeout: 10_000 });
    const box = question.locator("li", { hasText: "pumpkit" }).getByRole("checkbox");
    assert.equal(await box.isChecked(), false, "a toolkit, unticked");
    await notice.locator('[data-need="optimization"]').getByText("installed 0.2.0").waitFor({ timeout: 10_000 });
    await shoot(page, "hub-question");
    const installs = () =>
      fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.startsWith("package install") && !l.includes("--dry-run"));
    assert.deepEqual(installs(), ["package install optimization@0.2.0 --json"], "only the index's");
    await question.getByRole("button", { name: "Open without them" }).click();
    await notice.locator('[data-need="pumpkit"]').getByRole("button", { name: "Install pumpkit 0.1.0" }).click();
    await question.waitFor({ timeout: 10_000 });
    assert.deepEqual(installs(), ["package install optimization@0.2.0 --json"], "its own Install asks too");
  } finally {
    await close();
  }
});
