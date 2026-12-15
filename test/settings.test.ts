// settings.json, every app's: GET is the file as it is, PUT a patch of the keys that changed, written
// by `paperboat settings set` (the CLI's lock; here a stand-in that merges as it does), and a change made anywhere
// reaches the page on /events at once.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

test("settings.json: the file as it is, a per-key patch, and every change pushed to the page", {
  skip: process.platform === "win32",
}, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-settings-")));
  const home = path.join(tmp, "home"),
    file = path.join(home, "settings.json");
  const env = { PAPERBOAT_HOME: process.env.PAPERBOAT_HOME, PAPERBOAT_BIN: process.env.PAPERBOAT_BIN };
  const cli = path.join(tmp, "paperboat"),
    seen = path.join(tmp, "args");
  fs.writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs = require("node:fs"), f = ${JSON.stringify(file)};
const input = process.argv[2] === "settings" ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(seen)}, process.argv.slice(2).join(" ") + " < " + input + "\\n");
if (process.argv[2] !== "settings") { console.log("[]"); process.exit(0); }
const s = JSON.parse(fs.readFileSync(f, "utf8")), p = JSON.parse(input);
for (const [k, v] of Object.entries(p)) if (["string", "number", "boolean"].includes(typeof v)) s[k] = v;
s.rev = (s.rev ?? 0) + 1;
fs.writeFileSync(f + ".tmp", JSON.stringify(s)); fs.renameSync(f + ".tmp", f); // whole, as the CLI writes it
console.log(JSON.stringify(s));
`,
    { mode: 0o755 },
  );
  process.env.PAPERBOAT_HOME = home;
  process.env.PAPERBOAT_BIN = cli;
  fs.mkdirSync(home);
  fs.writeFileSync(file, JSON.stringify({ version: 1, theme: "dark", "malachite.noteSize": 1.25 }));
  const { server } = serve(null, 0, new Control(path.join(tmp, "none.sock"), false));
  const events = new AbortController();
  try {
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const put = (b: object) =>
      fetch(`${base}/api/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify(b),
      });
    assert.deepEqual(await (await fetch(`${base}/api/settings`)).json(), {
      version: 1,
      theme: "dark",
      "malachite.noteSize": 1.25,
    });

    // a patch goes to the CLI as it came, on its stdin (no argv limit) (the CLI merges it under its lock), and the answer is the file as written
    const r0 = await put({ scale: 1.25, open: "window" });
    assert.equal(r0.status, 200);
    assert.ok(
      fs.readFileSync(seen, "utf8").split("\n").includes(`settings set --json < {"scale":1.25,"open":"window"}`),
    ); // the patch on stdin
    assert.deepEqual(await r0.json(), {
      version: 1,
      theme: "dark",
      "malachite.noteSize": 1.25,
      scale: 1.25,
      open: "window",
      rev: 1,
    });

    // the page's first frame is in the user's theme: the server puts it on <html> before the script runs
    if (fs.existsSync(new URL("../dist/index.html", import.meta.url))) {
      assert.match(await (await fetch(`${base}/`)).text(), /<html[^>]* data-theme="dark"/);
    }

    // another app writes the file (as the servers do: a temp file renamed over it): the page hears the file as it is
    const got: unknown[] = [];
    const r = await fetch(`${base}/events`, { signal: events.signal });
    const reader = r.body!.getReader(),
      dec = new TextDecoder();
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          for (const m of dec.decode(value).matchAll(/^data: (.*)$/gm)) got.push(JSON.parse(m[1]));
        }
      } catch {
        /* aborted */
      }
    })();
    await new Promise((z) => setTimeout(z, 200));
    fs.writeFileSync(`${file}.other.tmp`, JSON.stringify({ version: 1, theme: "light", scale: 1.25 }));
    fs.renameSync(`${file}.other.tmp`, file);
    const deadline = Date.now() + 5000;
    const theirs = { type: "settings", settings: { version: 1, theme: "light", scale: 1.25 } };
    while (!got.some((e) => JSON.stringify(e) === JSON.stringify(theirs)) && Date.now() < deadline)
      await new Promise((z) => setTimeout(z, 50));
    assert.deepEqual(got.at(-1), theirs); // (this page's own PUT is heard too, before it)

    // a CLI that never answers (its lock held for ever): the PUT fails in time, and says why
    fs.writeFileSync(cli, "#!/bin/sh\nsleep 60\n", { mode: 0o755 });
    const t0 = Date.now(),
      stuck = await put({ theme: "dark" });
    assert.equal(stuck.status, 504);
    assert.match((await stuck.json()).error, /no answer in 10 s/);
    assert.ok(Date.now() - t0 < 15_000);
  } finally {
    events.abort();
    server.close();
    for (const [k, v] of Object.entries(env))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Settings › Malachite › Margin: Zen, Normal and Fill set the note column's width", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-margin-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_margin", name: "Margin hub" });
  fs.writeFileSync(path.join(hub, "index.md"), "# Guide\n\nSome text.\n");
  // the CLI as it merges a settings patch under its lock (and answers anything else with no packages)
  const file = path.join(tmp, "home", "settings.json"),
    bin = path.join(tmp, "paperboat-standin");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1 }));
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs"), f = ${JSON.stringify(file)};
if (process.argv[2] !== "settings") { console.log("[]"); process.exit(0); }
const s = JSON.parse(fs.readFileSync(f, "utf8")), p = JSON.parse(fs.readFileSync(0, "utf8"));
for (const [k, v] of Object.entries(p)) if (["string", "number", "boolean"].includes(typeof v)) s[k] = v;
fs.writeFileSync(f + ".tmp", JSON.stringify(s)); fs.renameSync(f + ".tmp", f); // whole, as the CLI writes it
console.log(JSON.stringify(s));
`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page
      .getByRole("treeitem", { name: /^index/ })
      .first()
      .click();
    const col = page.locator(".livecol");
    await col.waitFor({ timeout: 10_000 });
    const max = () => col.evaluate((el) => getComputedStyle(el).maxWidth);
    assert.equal(await max(), "760px", "Normal: today's column");

    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("button", { name: "Malachite", exact: true })
      .or(page.getByRole("tab", { name: "Malachite" }))
      .first()
      .click();
    const row = page.locator(".set-row").filter({ has: page.getByText("Margin", { exact: true }) });
    await row.waitFor({ timeout: 10_000 });
    assert.equal(await row.getByRole("radio", { name: "Normal" }).getAttribute("aria-checked"), "true");
    const pick = async (name: string, width: string) => {
      await row.getByRole("radio", { name }).click();
      await page.waitForFunction((w) => getComputedStyle(document.querySelector(".livecol")!).maxWidth === w, width, {
        timeout: 10_000,
      });
      assert.equal(await max(), width);
    };
    await pick("Zen", "580px");
    // the choice is kept in settings.json, so every window has it
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && JSON.parse(fs.readFileSync(file, "utf8"))["malachite.margin"] !== "zen")
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8"))["malachite.margin"], "zen");
    await pick("Fill", "100%");
    await pick("Normal", "760px");
  } finally {
    await close();
  }
});
