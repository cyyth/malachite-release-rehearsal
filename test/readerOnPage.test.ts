// On this page and the contents' groups in the reader (malachite#440, #435; the kit's Reader, paperboat-ui#419), in Read
// mode (/reader/) and in a site export alike: reader.toml's `on_this_page = "hidden"` opens a page with the panel put away
// to its slim bar; the bar shows it again; the viewer's choice is kept in the browser and wins over the hub's, on the next
// page and the next visit; the headings above toctree blocks are the captions of the contents' groups. PB_SHOTS=<dir> saves
// screenshots, light and dark. Needs the build and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { siteOf } from "../server/site.ts";
import { chrome, makeHub, skip, startApp, tempDir } from "./browser.ts";

const FILES: Record<string, string> = {
  "index.md":
    "# Guide\n\n## First\n\nText.\n\n## Second\n\nMore.\n\n## Start here\n\n```toctree\n[[a]]\n[[b]]\n```\n\n## Reference\n\n```toctree\n[[c]]\n```\n",
  "a.md": "# A page\n\n## One\n\nx\n\n## Two\n\ny\n",
  "b.md": "# B page\n\n## Three\n\nz\n\n## Four\n\nw\n",
  "c.md": "# C page\n\n## Five\n\nv\n\n## Six\n\nu\n",
};

function fixture(hub: string, hidden: boolean) {
  for (const [f, t] of Object.entries(FILES)) fs.writeFileSync(path.join(hub, f), t);
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  if (hidden) fs.writeFileSync(path.join(hub, ".malachite", "reader.toml"), 'on_this_page = "hidden"\n');
}

const isHidden = (page: Page) => page.locator(".pb-reader-onpage").evaluate((e) => e.classList.contains("hidden"));
const wait = async (page: Page, hidden: boolean, why: string) => {
  const end = Date.now() + 8000;
  while ((await isHidden(page)) !== hidden && Date.now() < end) await page.waitForTimeout(100);
  assert.equal(await isHidden(page), hidden, why);
};

/** The checks both places share. `open(ctx)` gives a page of the reader in a context (its own storage). */
async function check(ctx: BrowserContext, open: (p: Page) => Promise<void>, where: string, shots?: string) {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page);
  await page.locator(".reader-doc h1").waitFor({ timeout: 15_000 });
  await page.locator(".pb-reader-onpage").waitFor();
  // the hub says hidden: the panel is put away, its slim bar stays
  await wait(page, true, `${where}: the hub's on_this_page = "hidden" opens it hidden`);
  assert.ok(await page.locator(".pb-reader-onpage .panel-slim").isVisible(), `${where}: its slim bar shows`);
  // the groups' captions over the contents' rows
  assert.deepEqual(
    await page.locator(".pb-reader-toc .pb-reader-caption").allTextContents(), // drawn in capitals, written as the heading is
    ["Start here", "Reference"],
    `${where}: the headings above the toctree blocks are the groups' captions`,
  );
  if (shots) await page.screenshot({ path: path.join(shots, `onpage-${where.replace(/\W+/g, "-")}-hidden-light.png`) });
  // the slim bar shows it; the choice is kept and wins on the next page and the next visit
  await page.locator(".pb-reader-onpage .panel-slim").click();
  await wait(page, false, `${where}: the slim bar shows it`);
  assert.ok((await page.locator(".pb-reader-outline button").count()) >= 2, `${where}: its headings`);
  await page.locator(".pb-reader-toc .nm", { hasText: "A page" }).click();
  await page.locator(".reader-doc h1", { hasText: "A page" }).waitFor();
  await wait(page, false, `${where}: shown on the next page too`);
  await open(page);
  await page.locator(".reader-doc h1").waitFor();
  await wait(page, false, `${where}: the viewer's choice wins over the hub's, on the next visit`);
  if (shots) {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `onpage-${where.replace(/\W+/g, "-")}-shown-dark.png`) });
    await page.emulateMedia({ colorScheme: "light" });
  }
  // its own key puts it away again, and that is kept
  await page.locator(".pb-reader-onpage").getByRole("button", { name: "Hide On this page" }).click();
  await wait(page, true, `${where}: its hide key`);
  await open(page);
  await page.locator(".reader-doc h1").waitFor();
  await wait(page, true, `${where}: hidden is kept`);
  assert.deepEqual(errors, [], `${where}: no script error`);
  await page.close();
}

test("Read mode: on_this_page hides the panel, its bar and key move it, the choice is kept; the groups have captions", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-onpage-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_onpage", name: "Guide hub" });
  fixture(hub, true);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await check(ctx, (p) => p.goto(`${url}reader/`).then(() => undefined), "Read mode", process.env.PB_SHOTS);
    // a hub that says nothing opens it shown; a narrow window has no On this page either way
    fs.rmSync(path.join(hub, ".malachite", "reader.toml"));
    const fresh = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await fresh.goto(`${url}reader/`);
    await fresh.locator(".pb-reader-onpage").waitFor();
    assert.equal(await isHidden(fresh), false, "no on_this_page: shown");
    await fresh.setViewportSize({ width: 480, height: 800 });
    await fresh.waitForTimeout(300);
    assert.equal(await fresh.locator(".pb-reader-onpage").count(), 0, "narrow: as before, none");
  } finally {
    await close();
  }
});

let tmp = "",
  server: http.Server,
  site = "",
  open: Browser;
before(async () => {
  if (skip) return;
  tmp = tempDir("malachite-onpage-site-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_onpage_site", name: "Guide hub" });
  fixture(hub, true);
  await siteOf(hub, path.join(tmp, "site"), undefined);
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = path.join(tmp, "site", path.normalize(p.endsWith("/") ? `${p}index.html` : p));
    if (!file.startsWith(path.join(tmp, "site")) || !fs.existsSync(file) || !fs.statSync(file).isFile())
      return void res.writeHead(404).end();
    const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  site = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  open = await chromium.launch({ executablePath: chrome });
});
after(async () => {
  if (skip) return;
  await open?.close();
  server?.closeAllConnections();
  await new Promise((r) => server?.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a site export: the same, and the page read without script has the group captions", {
  skip,
  timeout: 120_000,
}, async () => {
  const html = fs.readFileSync(path.join(tmp, "site", "index.html"), "utf8");
  assert.match(html, /<li class="site-group">Start here<\/li><li><a href="a\.html">/);
  assert.match(html, /<li class="site-group">Reference<\/li>/);
  const ctx = await open.newContext({ viewport: { width: 1280, height: 800 } });
  await check(ctx, (p) => p.goto(`${site}index.html`).then(() => undefined), "export", process.env.PB_SHOTS);
});
