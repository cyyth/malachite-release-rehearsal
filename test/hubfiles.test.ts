// The hub's files and its other apps end to end in a browser: the well's Files key shows and
// focuses a hidden Files panel; Switch app… (Alt A) lists the app running on this hub and morphs there. A stand-in CLI
// and a stand-in Julix page. Needs the built page (npm run build) and a Chrome or Chromium: set CHROME.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";

test("the Files key shows and focuses the hub's tree; Alt A switches to the app running on the hub", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-hubfiles-");
  const hub = path.join(tmp, "hub"),
    bin = path.join(tmp, "paperboat");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite/hub.toml"), 'id = "h_hubfiles"\nname = "lab"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "step.md"), "# Step\n");
  const julix = http
    .createServer((_q, r) => r.end("<!doctype html><title>lab · Julix</title><p>Julix</p>"))
    .listen(0, "127.0.0.1");
  await new Promise((r) => julix.once("listening", r));
  const there = `http://127.0.0.1:${(julix.address() as { port: number }).port}`;
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncase "$1 $2" in\n  "app list") echo '[{"name":"julix","label":"Julix","installed":{},"opens":["jl"]}]';;\n` +
      `  "session list") echo '[{"id":"julix-1","app":"julix","url":"${there}/","project":"${hub}","started":1}]';;\n  *) echo '[]';;\nesac\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const here = url;
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    await page.goto(here);
    await page
      .getByRole("treeitem", { name: /step\.md/ })
      .first()
      .waitFor();

    // Files hidden (Ctrl B), then the well's Files key: shown, and the focus on a row of it
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("ControlOrMeta+b");
    await page
      .getByRole("treeitem", { name: /step\.md/ })
      .first()
      .waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await page
      .getByRole("treeitem", { name: /step\.md/ })
      .first()
      .waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains("file-row"));

    // Alt A: Julix, running on this hub; choosing it morphs there
    await page.keyboard.press("Alt+a");
    await page.locator(".search-row", { hasText: "Julix" }).first().click();
    await page.waitForURL((u) => u.href.startsWith(`${there}/?morph=julix&back=`), { timeout: 15_000 });
    assert.equal(JSON.parse(new URL(page.url()).searchParams.get("back")!).app, "malachite");
  } finally {
    await close();
    julix.close();
  }
});
