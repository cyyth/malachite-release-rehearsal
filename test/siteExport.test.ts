// The site export from the page (malachite#323): POST /api/reader/export writes the hub to a folder and remembers it
// (beside the hub's history, not in the hub), the next export goes there; /site/ serves the last export read-only;
// Ctrl K › Export hub as a site… asks for the folder, its toast says how many pages and Open in browser shows it;
// and the export read from a plain static server with script off: the contents, previous and next, as links.
// Needs the build (dist/render.js); the browser tests a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { RENDER_JS } from "../server/reader.ts";
import { MARK } from "../server/site.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const GUIDE: Record<string, string> = {
  "index.md": "# Rig guide\n\nRead this first.\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
  "getting-started.md": "# Getting started\n\n## Install\n\nInstall it. See [[stations/wiring|the wiring]].\n",
  "stations/index.md": "# Stations\n\nA station is one rig.\n\n```toctree\n[[placing]]\n[[wiring]]\n```\n",
  "stations/placing.md": "# Placing blocks\n\nDrag a block in.\n",
  "stations/wiring.md": "# Wiring a station\n\n## Ports\n\nA port takes one flange coupling.\n",
  "glossary.md": "# Glossary\n\nPort: where a wire goes.\n",
};
function guide(dir: string, id: string) {
  makeHub(dir, { id, name: "Rig hub" });
  for (const [p, t] of Object.entries(GUIDE)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), t);
  }
  return dir;
}

test("POST /api/reader/export: the folder remembered, the next export there; /site/ read-only", {
  skip: fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)",
}, async () => {
  const tmp = tempDir("malachite-site-route-"),
    home = path.join(tmp, "home");
  const was = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = home;
  const hub = guide(path.join(tmp, "hub"), "h_siteroute");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const r = await fetch(base + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.deepEqual((await call("GET", "/api/reader/export")).body, { folder: null });
    assert.equal((await fetch(`${base}/site/`)).status, 404, "no export yet");
    // none remembered and none given: refused
    assert.equal((await call("POST", "/api/reader/export", {})).status, 400);
    // a folder in the hub: refused, and not remembered
    const inHub = await call("POST", "/api/reader/export", { folder: path.join(hub, "site") });
    assert.equal(inHub.status, 409);
    assert.equal(inHub.body.id, "malachite.msg.site-in-hub");
    assert.deepEqual((await call("GET", "/api/reader/export")).body, { folder: null });

    const out = path.join(tmp, "Sites", "rig");
    const r = await call("POST", "/api/reader/export", { folder: out });
    assert.equal(r.status, 200);
    assert.equal(r.body.pages, 6);
    assert.equal(r.body.folder, out);
    assert.ok(fs.existsSync(path.join(out, "stations/wiring.html")));
    // the page's column without script: Normal, the 24 px gutter, and 8 px beside the text on a narrow screen
    const normal = fs.readFileSync(path.join(out, "index.html"), "utf8");
    assert.match(
      normal,
      /\.doc\.reader-doc\{--reader-doc-max:760px;--reader-doc-pad-x:24px;max-width:var\(--reader-doc-max,760px\);padding:22px var\(--reader-doc-pad-x,24px\) 60px\}/,
    );
    assert.match(normal, /@media \(max-width:520px\)\{\.doc\.reader-doc\{padding-left:8px;padding-right:8px\}\}/);
    // remembered beside the hub's history, outside the hub
    assert.equal((await call("GET", "/api/reader/export")).body.folder, out);
    assert.ok(fs.existsSync(path.join(home, "hubs", "h_siteroute", "site.json")));
    assert.ok(!fs.readdirSync(path.join(hub, ".malachite")).includes("site.json"));

    // the next export, with no folder, goes to the same one: the hub's Margin (reader.toml) sets the column
    fs.writeFileSync(path.join(hub, "stations/wiring.md"), "# Wiring a station\n\nRewired.\n");
    fs.writeFileSync(path.join(hub, ".malachite", "reader.toml"), 'margin = "zen"\n');
    assert.equal((await call("POST", "/api/reader/export", {})).status, 200);
    const zen = fs.readFileSync(path.join(out, "stations/wiring.html"), "utf8");
    assert.match(zen, /Rewired/);
    assert.match(zen, /\.doc\.reader-doc\{--reader-doc-max:580px;--reader-doc-pad-x:24px;/);
    assert.match(zen, /@media \(max-width:520px\)\{\.doc\.reader-doc\{padding-left:8px;padding-right:8px\}\}/);
    // and the export's contents.json carries it, for <malachite-reader> in a shadow root
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, "reader/contents.json"), "utf8")).margin, "zen");

    // /site/: the export as a static server shows it, read-only
    const start = await fetch(`${base}/site/`);
    assert.equal(start.status, 200);
    assert.match(start.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await start.text(), /<h1>Rig guide<\/h1>/);
    assert.match(await (await fetch(`${base}/site/stations/`)).text(), /<h1>Stations<\/h1>/);
    assert.match(await (await fetch(`${base}/site/stations/wiring.html`)).text(), /Rewired/);
    assert.equal((await fetch(`${base}/site/reader/contents.json`)).status, 200);
    assert.equal((await fetch(`${base}/site/${MARK}`)).status, 404, "no dot file");
    assert.equal((await fetch(`${base}/site/..%2Fhub%2Findex.md`)).status, 404, "nothing outside the folder");
    assert.equal((await fetch(`${base}/site/index.html`, { method: "PUT", body: "x" })).status, 405);
  } finally {
    await new Promise((r) => server.close(r));
    if (was === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = was;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Ctrl K › Export hub as a site…: the folder asked, the toast, Open in browser; read without script", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-site-ui-");
  const hub = guide(path.join(tmp, "hub"), "h_siteui");
  const out = path.join(tmp, "Sites", "rig");
  const { browser, url, close } = await startApp(hub, { tmp });
  let plain: http.Server | null = null;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(url);
    await page
      .getByRole("treeitem", { name: /^index/ })
      .first()
      .waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Export hub as a site");
    await page.keyboard.press("Enter");
    // no Paperboat window here: the folder is typed
    const ask = page.getByRole("dialog");
    await ask.getByRole("textbox").fill(out);
    await ask.getByRole("button", { name: "Choose" }).click();
    await page.getByText("Exported the hub as a site").waitFor({ timeout: 20_000 });
    await page.getByText(/6 pages to .*Sites\/rig/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Show folder" }).count(), 0, "no Show folder in a browser");
    const [site] = await Promise.all([
      ctx.waitForEvent("page"),
      page.getByRole("button", { name: "Open in browser" }).click(),
    ]);
    await site.waitForLoadState();
    assert.match(site.url(), /\/site\/$/);
    await site.getByRole("heading", { name: "Rig guide", level: 1 }).waitFor();

    // the export from any static server, from a path of its own (/docs/), script off: the contents and previous and
    // next are links, relative
    plain = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)
        .replace(/^\/docs\//, "")
        .replace(/(^|\/)$/, "$1index.html");
      const abs = path.join(out, rel);
      if (!abs.startsWith(out + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile())
        return res.writeHead(404).end();
      res.writeHead(200, { "content-type": abs.endsWith(".html") ? "text/html; charset=utf-8" : "text/plain" });
      res.end(fs.readFileSync(abs));
    });
    await new Promise<void>((r) => plain!.listen(0, "127.0.0.1", r));
    const at = `http://127.0.0.1:${(plain.address() as { port: number }).port}/docs/`;
    const off = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
    await off.goto(at);
    await off.getByRole("heading", { name: "Rig guide", level: 1 }).waitFor();
    const toc = off.getByRole("navigation", { name: "Contents" });
    assert.match(
      await toc.innerText(),
      /Rig guide\s*1 Getting started\s*2 Stations\s*2\.1 Placing blocks\s*2\.2 Wiring a station\s*Other pages\s*Glossary/i,
    );
    await toc.getByRole("link", { name: "2.1 Placing blocks" }).click();
    await off.getByRole("heading", { name: "Placing blocks", level: 1 }).waitFor();
    assert.equal(off.url(), `${at}stations/placing.html`);
    await off.getByRole("navigation", { name: "Previous and next" }).getByRole("link", { name: /Next/ }).click();
    await off.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
    await off.getByText("page 5 of 5").waitFor();
    await off
      .getByRole("navigation", { name: "Previous and next" })
      .getByRole("link", { name: /Previous/ })
      .click();
    await off.getByRole("heading", { name: "Placing blocks", level: 1 }).waitFor();
    await toc.getByRole("link", { name: "Glossary" }).click();
    await off.getByRole("heading", { name: "Glossary", level: 1 }).waitFor();
    assert.equal(off.url(), `${at}glossary.html`);
  } finally {
    plain?.close();
    await close();
  }
});

test("Ctrl K › Export hub as a site… is in commands.json, with no menu and no shortcut", () => {
  const all = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "..", "docs", "export", "commands.json"), "utf8"),
  );
  const c = (all.commands as { id: string }[]).find((x) => x.id === "reader.export");
  assert.deepEqual(c, {
    id: "reader.export",
    label: "Export hub as a site…",
    menu: [],
    keys: [],
    when: "a hub is open",
  });
});
