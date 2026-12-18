// A pick the page hasn't written yet when it goes (a morph, a close) is flushed in a request that outlives it
// (the kit's SettingsIO.flush: a keepalive PUT). A stand-in CLI whose first write hangs, then fails: only
// the flush can get the pick into settings.json.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";

test("a pick not yet written when the page goes reaches settings.json through the flush", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("mlc-flush-");
  const home = path.join(tmp, "home"),
    file = path.join(home, "settings.json"),
    cli = path.join(tmp, "paperboat"),
    first = path.join(tmp, "first");
  fs.mkdirSync(home);
  fs.writeFileSync(file, JSON.stringify({ version: 1, rev: 1, theme: "light" }));
  // settings: the file; settings set: the first one hangs 4 s then fails, the next merges
  fs.writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs = require("node:fs"), f = ${JSON.stringify(file)};
if (process.argv[2] !== "settings") { console.log("[]"); process.exit(0); }
if (process.argv[3] !== "set") { console.log(fs.readFileSync(f, "utf8")); process.exit(0); }
const p = JSON.parse(fs.readFileSync(0, "utf8"));
if (!fs.existsSync(${JSON.stringify(first)})) { fs.writeFileSync(${JSON.stringify(first)}, ""); setTimeout(() => process.exit(1), 4000); return; }
const s = JSON.parse(fs.readFileSync(f, "utf8")); Object.assign(s, p); s.rev++;
fs.writeFileSync(f, JSON.stringify(s)); console.log(JSON.stringify(s));
`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(null, {
    tmp,
    home,
    bin: cli,
    sock: path.join(tmp, "control.sock"),
  });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.getByRole("button", { name: /^Open folder/ }).waitFor(); // the Start page, ready
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByRole("radio", { name: /Straight to the app/ }).click();
    await page.getByRole("dialog").getByRole("radio", { name: /Dark/ }).click();
    await new Promise((r) => setTimeout(r, 300)); // its write is out, and hangs
    await page.goto("about:blank"); // the page goes: the flush
    const deadline = Date.now() + 3000;
    while (JSON.parse(fs.readFileSync(file, "utf8")).theme !== "dark" && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).theme, "dark");
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).otherFiles, "app");
  } finally {
    await close();
  }
});
