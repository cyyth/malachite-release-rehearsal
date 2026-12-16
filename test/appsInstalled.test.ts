// An app installed (or removed) while Malachite is open is noticed when the window is back in front, without a reload
// (malachite#354): the file's card goes from "Julix draws this once it is installed" to Open in Julix and back. A stand-in
// CLI whose `app list` changes. Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";

test("an app installed or removed while Malachite is open shows on the file's card when the window gets the focus back", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("mlc-appsinst-");
  const hub = path.join(tmp, "hub"),
    bin = path.join(tmp, "paperboat"),
    state = path.join(tmp, "installed.txt");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_appsinst"\nname = "appsinst"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "fit.jl"), "x = 1\n");
  fs.writeFileSync(state, "no");
  fs.writeFileSync(
    bin,
    `#!/bin/sh
case "$1 $2" in
  "app list") if [ "$(cat ${JSON.stringify(state)})" = yes ]; then i='{}'; else i=false; fi
    echo '[{"name":"julix","label":"Julix","installed":'$i',"opens":["jl"]}]';;
  *) echo '[]';;
esac
`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^fit\.jl/ }).click();
    const words = page.getByText(/Julix draws this once it is installed/);
    const open = page.getByRole("button", { name: "Open in Julix" });
    await words.waitFor();
    // paperboat app install julix, in a terminal; the window comes back in front
    fs.writeFileSync(state, "yes");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await open.waitFor({ timeout: 5000 });
    assert.equal(await words.count(), 0);
    // paperboat app remove julix
    fs.writeFileSync(state, "no");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await words.waitFor({ timeout: 5000 });
    assert.equal(await open.count(), 0);
  } finally {
    await close();
  }
});
