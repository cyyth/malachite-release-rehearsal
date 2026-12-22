// Another app's file in a hub, shown in its tab: Open in Julix opens the hub there and makes no file. Copy to Julix
// (a copy in Julix's own folder) is an example's only, as an embed's card has it: beside Open in, on a hub's file, a
// click meant for Open in made script.jl copies in ~/Documents/paperboat/julix ("script (2).jl"), and Julix opened
// those, outside the hub (owner, 2026-12-14). A stand-in CLI and a stand-in Julix page. Needs the built page
// (npm run build) and a Chrome or Chromium: set CHROME. Skipped without either.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";

const write = (dir: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};
/** The files under `dir`, dot folders left out ([] when it isn't there). */
const files = (dir: string) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => !f.split(path.sep).some((x) => x.startsWith(".")))
        .sort()
    : [];

test("a hub's .jl: Open in Julix only, the hub opened there, no file made; an example's has Copy to Julix", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-openin-");
  const hub = path.join(tmp, "morph_test"),
    ex = path.join(tmp, "examples", "malachite", "bar"),
    bin = path.join(tmp, "paperboat"),
    copies = path.join(os.homedir(), "Documents", "paperboat", "julix");
  const script = { "script.jl": "# script.jl\n\nmodule Script\n\nend\n" };
  write(hub, { ".paperboat/hub.toml": 'id = "h_openin"\nname = "morph_test"\nschema = 3\n', ...script });
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Bar"\n',
    ".paperboat/hub.toml": 'id = "h_openinexample"\nname = "bar"\nschema = 3\n',
    ...script,
  });
  const examples = JSON.stringify([
    { app: "malachite", id: "malachite/bar", name: "Bar", path: ex, root: path.join(tmp, "examples") },
  ]);
  const julix = http
    .createServer((_q, r) => r.end("<!doctype html><title>morph_test · Julix</title><p>Julix</p>"))
    .listen(0, "127.0.0.1");
  await new Promise((r) => julix.once("listening", r));
  const there = `http://127.0.0.1:${(julix.address() as { port: number }).port}`;
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncase "$1 $2" in\n  "app list") echo '[{"name":"julix","label":"Julix","installed":{},"opens":["jl"]}]';;\n  "app open") echo '{"url":"${there}"}';;\n  *) echo '${examples}';;\nesac\n`,
    { mode: 0o755 },
  );
  const before = { hub: files(hub), copies: files(copies) };
  const { browser, url, close } = await startApp(hub, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const open = async () => {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^script\.jl/ }).click();
      await page.getByRole("button", { name: "Open in Julix" }).waitFor();
      return page;
    };

    // a hub's file: Open in Julix, nothing beside it that makes a file
    const one = await open();
    assert.equal(await one.getByRole("button", { name: "Copy to Julix" }).count(), 0);
    const asked = one.waitForRequest((r) => r.url().endsWith("/api/apps/open"));
    await one.getByRole("button", { name: "Open in Julix" }).click();
    assert.deepEqual(JSON.parse((await asked).postData()!), { app: "julix", path: "script.jl", copy: false });
    await one.waitForURL((u) => u.href.startsWith(`${there}/?open=script.jl`), { timeout: 15_000 });
    assert.deepEqual(files(hub), before.hub, "nothing made in the hub");
    assert.deepEqual(files(copies), before.copies, "nothing made in Julix's own folder");

    // an example: read-only, so Copy to Julix is there to change a copy
    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(r.status, 200, await r.text());
    const two = await open();
    await two.getByRole("button", { name: "Copy to Julix" }).waitFor();
  } finally {
    await close();
    julix.close();
  }
});
