// Morph mode end to end in a browser: a Julia script (Julix opens it, by apps.toml `opens`) shown
// in Malachite, typed in, then Open in Julix: the page becomes Julix's at that file, once what is typed is saved. A
// save that fails keeps the page here, the typing kept, and says why. A stand-in CLI and a stand-in Julix page.
// Needs the built page (npm run build) and a Chrome or Chromium: set CHROME. Skipped without either.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { launched } from "../server/hub.ts";
import { END, tempDir, skip, startApp } from "./browser.ts";

test("Open in Julix morphs the page into Julix at the file, after a save; a failed save stays", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-morph-");
  const hub = path.join(tmp, "hub"),
    bin = path.join(tmp, "paperboat"),
    jl = path.join(hub, "fit.jl");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat/hub.toml"), 'id = "h_morphtest"\nname = "morph"\nschema = 3\n');
  fs.writeFileSync(jl, "k = 1\n");
  const julix = http
    .createServer((_q, r) => r.end("<!doctype html><title>morph · Julix</title><p>Julix</p>"))
    .listen(0, "127.0.0.1");
  await new Promise((r) => julix.once("listening", r));
  const there = `http://127.0.0.1:${(julix.address() as { port: number }).port}`;
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncase "$1 $2" in\n  "app list") echo '[{"name":"julix","label":"Julix","installed":{},"opens":["jl"]}]';;\n  "app open") echo '{"url":"${there}"}';;\n  *) echo '[]';;\nesac\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const here = url;
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    page.on("dialog", (d) => void d.accept()); // the unsaved page's leave prompt, were it asked
    await page.goto(here);
    await page
      .getByRole("treeitem", { name: /fit\.jl/ })
      .first()
      .click();
    const openIn = page.getByRole("button", { name: "Open in Julix" });
    await openIn.waitFor();

    // typed, and the save fails: Open in Julix stays here, the typing kept, the failure said
    let asked = 0;
    page.on("request", (q) => {
      if (q.url().endsWith("/api/apps/open")) asked++;
    });
    await page.route("**/api/note?path=fit.jl", (r) =>
      r.request().method() === "PUT"
        ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"disk full"}' })
        : r.continue(),
    );
    await page.locator(".fedit .cm-line").first().click();
    await page.keyboard.press(END);
    await page.keyboard.type(" + 1");
    await openIn.click();
    await page.getByText("Couldn't save fit.jl").first().waitFor();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(page.url(), here);
    assert.equal(asked, 0, "no other app asked for");
    assert.match(await page.locator(".fedit .cm-content").innerText(), /k = 1 \+ 1/);

    // the save goes through: the page is Julix's, at the file, by a morph
    await page.unroute("**/api/note?path=fit.jl");
    await openIn.click();
    await page.waitForURL((u) => u.href.startsWith(`${there}/?open=fit.jl&morph=`), { timeout: 15_000 });
    assert.equal(fs.readFileSync(jl, "utf8"), "k = 1 + 1\n");

    // the file menu's Open in Julix: there, enabled, and the same morph (never greyed
    // as "Julix isn't installed yet")
    await page.goto(here);
    await page
      .getByRole("treeitem", { name: /fit\.jl/ })
      .first()
      .click({ button: "right" });
    const item = page.locator(".file-menu").getByRole("menuitem", { name: /^Open in Julix/ });
    await item.waitFor();
    assert.notEqual(await item.getAttribute("aria-disabled"), "true", "Open in Julix is enabled");
    await item.click();
    await page.waitForURL((u) => u.href.startsWith(`${there}/?open=fit.jl&morph=`), { timeout: 15_000 });
    await page.route("**/api/settings*", (route) => route.fulfill({ json: { version: 1, rev: 2, otherFiles: "app" } }));
    for (const via of ["Files", "Search"]) {
      await page.goto(here);
      const row = page.getByRole("treeitem", { name: /fit\.jl/ }).first();
      await row.waitFor();
      if (via === "Files") await row.click();
      else {
        await page.keyboard.press("ControlOrMeta+k");
        const search = page.getByRole("combobox");
        await search.fill("fit.jl", { timeout: 5000 });
        await search.press("Enter");
      }
      await page.waitForURL((u) => u.href.startsWith(`${there}/?open=fit.jl&morph=`), { timeout: 5000 });
    }
  } finally {
    await close();
    julix.close();
  }
});

test("in an example: Open in Julix is there and morphs; the CLI opens Julix on the example as the example", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-morph-ex-");
  const ex = path.join(tmp, "hubs", "lab"),
    bin = path.join(tmp, "paperboat"),
    asked = path.join(tmp, "asked");
  fs.mkdirSync(path.join(ex, "pedal"), { recursive: true });
  fs.writeFileSync(path.join(ex, "example.toml"), 'kind = "hub"\nname = "Lab"\n');
  fs.writeFileSync(path.join(ex, "pedal", "knobs.jl"), "k = 1\n");
  const julix = http
    .createServer((_q, r) => r.end("<!doctype html><title>Lab · Julix</title><p>Julix</p>"))
    .listen(0, "127.0.0.1");
  await new Promise((r) => julix.once("listening", r));
  const there = `http://127.0.0.1:${(julix.address() as { port: number }).port}`;
  fs.writeFileSync(
    bin,
    `#!/bin/sh\necho "$@" >> ${asked}\ncase "$1 $2" in\n  "app list") echo '[{"name":"julix","label":"Julix","installed":{},"opens":["jl"]}]';;\n  "app open") echo '{"url":"${there}"}';;\n  *) echo '[]';;\nesac\n`,
    { mode: 0o755 },
  );
  launched(ex, { PAPERBOAT_EXAMPLE: "hubs/lab" }); // `paperboat example open hubs/lab` started this server
  const { browser, url, close } = await startApp(ex, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const here = url;
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    await page.goto(here);
    await page.getByRole("treeitem", { name: /^pedal/ }).click(); // folders start closed
    await page
      .getByRole("treeitem", { name: /knobs\.jl/ })
      .first()
      .click();
    const openIn = page.getByRole("button", { name: "Open in Julix" });
    await openIn.waitFor({ timeout: 10_000 });
    await openIn.click();
    await page.waitForURL((u) => u.href.startsWith(`${there}/?open=pedal%2Fknobs.jl&morph=`), { timeout: 15_000 });
    assert.match(
      fs.readFileSync(asked, "utf8"),
      new RegExp(`app open julix ${ex} --no-open`),
      "Julix on the example's own folder, not a copy",
    );
  } finally {
    launched(null);
    await close();
    julix.close();
  }
});
