// A link to a heading of the same page (malachite#522): `[x](#ports)` and `[[#Ports]]` go to the heading in the reader
// and in an export, from a click and from the keyboard, the export's page without script too, with no new page or tab;
// `--check` fails on one that names no heading. Needs the build (dist/); the browser tests a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { searchPage } from "../shared/reader/book.ts";
import { siteOf } from "../server/site.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const filler = Array.from({ length: 60 }, (_, i) => `Line ${i} of the page.`).join("\n\n");
const NOTE = `# Rig\n\n[to the ports](#ports), [[#Wiring]] and [[#Wiring|the wires]].\n\n${filler}\n\n## Ports\n\nPorts here.\n\n${filler}\n\n## Wiring\n\nWires here.\n\n${filler}\n`;

function rig(dir: string, note = NOTE) {
  makeHub(dir, { id: "h_samelinks", name: "Rig hub" });
  fs.writeFileSync(path.join(dir, "index.md"), note);
  return dir;
}

/** `dir` served as any static server would. */
async function staticServer(dir: string) {
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname).replace(/(^|\/)$/, "$1index.html");
    const abs = path.join(dir, rel);
    if (!abs.startsWith(dir + path.sep) || !fs.existsSync(abs)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": types[path.extname(abs)] ?? "application/json" });
    res.end(fs.readFileSync(abs));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/` };
}

/** The heading `name` is at the top of the view (the page scrolled to it). Asked from here, again and again: a page with
 *  its script off runs no timer of its own. */
async function atTop(page: Page, name: string) {
  let top: number | null = null;
  for (let i = 0; i < 100; i++) {
    top = await page.evaluate((n) => {
      const h = [...document.querySelectorAll(".reader-doc h2")].find((e) => e.textContent?.trim() === n);
      return h ? h.getBoundingClientRect().top : null;
    }, name);
    if (top !== null && top > -2 && top < 160) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`${name} is not at the top of the view (at ${top})`);
}
const toTop = (page: Page) =>
  page
    .locator(".reader-doc h1")
    .first()
    .evaluate((h) => h.scrollIntoView({ block: "center" }));

/** The three links, by click and by Enter. */
async function follows(page: Page, what: string) {
  const doc = page.locator(".reader-doc");
  await doc.getByRole("link", { name: "to the ports" }).click();
  await atTop(page, "Ports");
  await toTop(page);
  await doc.getByRole("link", { name: "Wiring", exact: true }).click();
  await atTop(page, "Wiring");
  await toTop(page);
  await doc.getByRole("link", { name: "to the ports" }).focus();
  await page.keyboard.press("Enter");
  await atTop(page, "Ports");
  await toTop(page);
  await doc.getByRole("link", { name: "the wires" }).focus();
  await page.keyboard.press("Enter");
  await atTop(page, "Wiring");
  assert.equal(page.context().pages().length, 1, `${what}: no new tab`);
}

test("the export: the links have the heading's fragment, and go there with and without script", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-samelinks-");
  const hub = rig(path.join(tmp, "hub"));
  const out = path.join(tmp, "site");
  const r = await siteOf(hub, out);
  assert.deepEqual(
    r.problems.filter((p) => p.level === "error"),
    [],
  );
  const html = fs.readFileSync(path.join(out, "index.html"), "utf8");
  assert.match(html, /<a class="wl" data-wl="index.md" href="#ports">to the ports<\/a>/);
  assert.match(html, /<a class="wl" data-wl="index.md" href="#wiring">Wiring<\/a>/);
  assert.match(html, /<a class="wl" data-wl="index.md" href="#wiring">the wires<\/a>/);
  assert.doesNotMatch(html, /\[\[#/, "no link printed as written");

  const { server, url } = await staticServer(out);
  const { browser, close } = await startApp(hub, { tmp });
  try {
    for (const script of [false, true]) {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 600 }, javaScriptEnabled: script });
      const page = await ctx.newPage();
      await page.goto(url);
      await page.locator(".reader-doc h1").first().waitFor();
      if (script) await page.locator(".pb-reader").first().waitFor();
      let loads = 0;
      page.on("load", () => loads++);
      await follows(page, script ? "with script" : "without script");
      assert.equal(loads, 0, `${script ? "with" : "without"} script: no page loaded again`);
      await ctx.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await close();
  }
});

test("the reader (/reader/): the links go to the heading, in the page", { skip, timeout: 90_000 }, async () => {
  const tmp = tempDir("malachite-samelinks-live-");
  const hub = rig(path.join(tmp, "hub"));
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 600 } })).newPage();
    await page.goto(`${url}reader/`);
    await page.locator(".reader-doc h2").first().waitFor();
    await follows(page, "the reader");
    assert.match(page.url(), /#wiring$/);
  } finally {
    await close();
  }
});

test("--check: a link to a heading the page hasn't fails; the search reads [[#Ports]] as its words", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-samelinks-check-");
  const hub = rig(path.join(tmp, "hub"), "# Rig\n\n[[#Nowhere]] and [x](#gone).\n\n## Ports\n");
  const r = await siteOf(hub, path.join(tmp, "site"));
  const said = r.problems.filter((p) => p.level === "error").map((p) => `${p.kind} ${p.note}: ${p.message}`);
  assert.deepEqual(said, [
    "link-to-heading index.md: index.md#nowhere: index.md has no heading #nowhere",
    "link-to-heading index.md: index.md#gone: index.md has no heading #gone",
  ]);
  const found = searchPage("a.md", "A", "# A\n\n## See [[#Ports]]\n\nGo to [[#Wiring]] or [[#Ports|there]].\n");
  assert.deepEqual(found.headings, ["See Ports"]);
  assert.match(found.text, /See Ports Go to Wiring or there\./);
});
