// The reader window says so when its server stops (the kit's ServerGone card, as the app's window), instead of a bare
// "Failed to fetch" on the next click (malachite#374). Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";
import { shoot } from "./shots.ts";

test("the reader window shows the server-gone card when its server stops", {
  skip,
  timeout: 90_000,
}, async () => {
  const dir = tempDir("mlc-rgone-"),
    hub = path.join(dir, "hub"),
    bin = path.join(dir, "paperboat");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_rgone"\nname = "rgone"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "index.md"), "# Start\n\nSee [[motor]].\n");
  fs.writeFileSync(path.join(hub, "motor.md"), "# Motor notes\n\nThe rack.\n");
  fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
  const { server, browser, url, close } = await startApp(hub, { tmp: dir, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    await page.goto(`${url}reader/`);
    await page.getByText("See", { exact: false }).first().waitFor({ timeout: 10_000 });
    const closed = new Promise((r) => server.close(r));
    server.closeAllConnections();
    await closed;
    const card = page.getByRole("dialog", { name: "Malachite stopped" });
    await card.waitFor({ timeout: 10_000 });
    assert.match((await card.textContent()) ?? "", /nothing answers at its address/);
    assert.deepEqual(await card.getByRole("button").allTextContents(), ["Reload"]);
    await shoot(page, "reader-server-gone");
  } finally {
    await close();
  }
});
