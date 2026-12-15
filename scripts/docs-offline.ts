// node scripts/docs-offline.ts <export>: the docs export Malachite ships reads with no connection. A release exports
// its docs hub (`malachite hub site docs <export> --check`, with no --site, --guides or --version) and F1 opens it in
// Malachite reader, offline: nothing it loads may come from another host. (Julix's scripts/docs-offline.ts, the same
// check: keep them alike.)
//
// 1. The files: no page, stylesheet or script loads from another host (a script, a stylesheet, a font, a picture, a
//    frame, a redirect); help/<id>.html goes on to a page of the export. A link (<a href>) to the web is allowed: the
//    reader opens it in the browser, when there is a connection.
// 2. The reader, in Chrome (set CHROME, or have one where Linux keeps it), with every request to another host refused:
//    it draws the contents, moves between pages, searches, shows each theme's picture of a pair (when the docs have
//    one), and a help id's page lands on its page and heading. Any request off the export's own server fails it, as
//    does a page error or a 404.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium, type Page } from "playwright-core";

const root = process.argv[2];
if (!root || !fs.existsSync(path.join(root, "reader/contents.json"))) {
  console.error("usage: node scripts/docs-offline.ts <export> (a folder `malachite hub site` wrote)");
  process.exit(2);
}

const problems: string[] = [];
const fail = (what: string) => problems.push(what);
const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i; // http://, https://, //host

// what Malachite 0.7.0's export still sends to paperboatlab.org (a gap, listed for malachite; not a regression):
// the kit's messages (kit.msg.*) are the platform guide's, and their help/<id>.html go on to it
const KNOWN_REDIRECT = /^help\/kit\.msg\.[^/]+\.html$/;
// absolute addresses reader.js holds that it never loads: SVG and XML namespaces, React's error text, and the base of
// a pb: link into another guide (a link, opened in the browser; also in a message's example)
const SCRIPT_TEXT = [
  /^http:\/\/www\.w3\.org\//,
  /^https:\/\/react\.dev\/errors\//,
  /^https:\/\/paperboatlab\.org\/docs\//,
];

// --- 1. the files ---------------------------------------------------------------------------------------------------
const files: string[] = [];
const walk = (dir: string) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }))
    e.isDirectory() ? walk(path.join(dir, e.name)) : files.push(path.relative(root, path.join(dir, e.name)));
};
walk(root);

let webLinks = 0;
for (const f of files) {
  const text = () => fs.readFileSync(path.join(root, f), "utf8");
  if (f.endsWith(".html")) {
    const html = text();
    for (const m of html.matchAll(/<([a-z]+)\b([^>]*)>/gi)) {
      const [tag, attrs] = [m[1].toLowerCase(), m[2]];
      for (const a of attrs.matchAll(/\b(src|srcset|href|poster|data|content|style)\s*=\s*("[^"]*"|'[^']*')/gi)) {
        const name = a[1].toLowerCase(),
          value = a[2].slice(1, -1).replace(/&amp;/g, "&");
        if (name === "href" && tag === "a") {
          if (ABSOLUTE.test(value)) webLinks++;
          continue;
        }
        const urls =
          name === "content"
            ? /http-equiv\s*=\s*["']?refresh/i.test(attrs)
              ? [value.replace(/^[^;]*;\s*url=/i, "")]
              : []
            : name === "style"
              ? [...value.matchAll(/url\(\s*['"]?([^'")]+)/g)].map((u) => u[1])
              : name === "srcset"
                ? value.split(",").map((s) => s.trim().split(/\s+/)[0])
                : [value];
        for (const u of urls.filter((x) => ABSOLUTE.test(x)))
          if (name === "content" && KNOWN_REDIRECT.test(f))
            console.log(`known gap: ${f} goes on to ${u} (the platform guide's page)`);
          else fail(`${f}: <${tag} ${name}> loads ${u}`);
      }
    }
  } else if (f.endsWith(".css")) {
    for (const m of text().matchAll(/(?:url\(\s*['"]?|@import\s+['"])([^'")\s]+)/g))
      if (ABSOLUTE.test(m[1])) fail(`${f}: loads ${m[1]}`);
  } else if (f.endsWith(".js")) {
    for (const u of new Set(text().match(/https?:\/\/[^\s"'`)\\]+/g) ?? []))
      if (!SCRIPT_TEXT.some((ok) => ok.test(u))) fail(`${f}: holds ${u}, which it may load`);
  }
}
const contents = JSON.parse(fs.readFileSync(path.join(root, "reader/contents.json"), "utf8"));
for (const key of ["site", "search"])
  if (contents[key])
    fail(`reader/contents.json: ${key} is ${contents[key]}: the shipped export is built without --${key}`);

// --- 2. the reader, offline -----------------------------------------------------------------------------------------
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = http.createServer((req, res) => {
  let f = path.join(root, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
  if (!f.startsWith(path.resolve(root)) || !fs.existsSync(f)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

const chrome = [
  process.env.CHROME,
  "/usr/bin/google-chrome",
  "/usr/lib64/chromium-browser/chromium-browser",
  "/usr/lib/chromium/chromium",
  "/usr/bin/chromium",
].find((p) => p && fs.existsSync(p));
if (!chrome) {
  console.error("no Chrome: set CHROME");
  process.exit(2);
}
const browser = await chromium.launch({ executablePath: chrome });
const step = async (what: string, fn: () => Promise<void>) => {
  try {
    await fn();
    console.error(`ok: ${what}`);
  } catch (e) {
    fail(`${what}: ${(e as Error).message.split("\n")[0]}`);
  }
};
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    fail(`requested ${url}`);
    return route.abort();
  });
  const page: Page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => fail(`page error on ${page.url()}: ${e.message}`));
  page.on("response", (r) => r.status() >= 400 && fail(`${r.status()} for ${r.url()}`));
  const at = (p: string) => page.waitForFunction((want) => location.href.endsWith(want), p, { timeout: 5000 });
  const doc = page.locator("article.pb-reader-doc"); // the page as the reader draws it
  // the reader changes the address before it scrolls: wait until the heading is at the top of the view, then read where
  // it is (after 5 s, wherever it is: the check fails with its position)
  const landed = async (heading: string) => {
    const inPlace = (sel: string) => {
      const top = document.querySelector(sel)?.getBoundingClientRect().top ?? -1;
      return top >= 0 && top < 300;
    };
    await page.waitForFunction(inPlace, heading, { timeout: 5000 }).catch(() => {});
    const top = await page.locator(heading).evaluate((h) => h.getBoundingClientRect().top);
    assert.ok(top >= 0 && top < 300, `the heading at the top of the view (${Math.round(top)} px)`);
  };

  await step("the start page draws the reader and its contents", async () => {
    await page.goto(base);
    await page.locator(".pb-reader-toc").waitFor({ timeout: 10_000 });
    assert.ok((await page.locator(".pb-reader-toc .nm").count()) > 5, "a row for each chapter");
  });
  await step("a contents row moves to its page", async () => {
    await page.locator(".pb-reader-toc .nm", { hasText: "Getting started" }).click();
    await at("getting_started.html");
    await doc.getByRole("heading", { name: "Getting started", level: 1 }).waitFor();
  });
  // the page that shows a light and dark pair, if any: Malachite's docs have none yet
  const pairPage = files.find(
    (f) =>
      f.endsWith(".html") &&
      !f.startsWith("help/") &&
      /class="[^"]*\bpair-light\b/.test(fs.readFileSync(path.join(root, f), "utf8")),
  );
  if (!pairPage) console.error("skipped: no page shows a light and dark pair");
  else
    for (const scheme of ["light", "dark"] as const)
      await step(`a light and dark pair shows its ${scheme} picture in the ${scheme} theme`, async () => {
        await page.goto(base + pairPage);
        await page.emulateMedia({ colorScheme: scheme });
        const shown = doc.locator(`img.pair-${scheme}`).first(),
          other = doc.locator(`img.pair-${scheme === "light" ? "dark" : "light"}`).first();
        await shown.scrollIntoViewIfNeeded();
        await page.waitForFunction((img) => (img as HTMLImageElement).complete, await shown.elementHandle());
        assert.ok(await shown.isVisible(), "shown");
        assert.ok((await shown.evaluate((img) => (img as HTMLImageElement).naturalWidth)) > 0, "loaded");
        assert.ok(!(await other.isVisible()), "its twin hidden");
      });
  await page.emulateMedia({ colorScheme: "light" });
  await step("search finds a page and goes to it", async () => {
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("cloud hubs");
    await page.getByRole("option").first().waitFor();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.pathname.endsWith("hubs.html"), null, { timeout: 5000 });
  });
  await step("a help id's page goes on to its page and lands on the heading", async () => {
    await page.goto(`${base}help/malachite.panel.files.html`);
    await at("getting_started.html#the-files-panel");
    await landed("#the-files-panel");
  });
  await step("a message's help id lands on its section of Messages", async () => {
    const help: Record<string, string> = JSON.parse(fs.readFileSync(path.join(root, "reader/help.json"), "utf8")).help;
    const id = Object.keys(help).find((i) => i.startsWith("malachite.msg."));
    assert.ok(id, "a malachite.msg.* id in reader/help.json");
    await page.goto(`${base}help/${id}.html`);
    await at(`messages.html#${id}`);
    await page.locator(`[id="${id}"]`).waitFor();
  });
  await context.close();
} finally {
  await browser.close();
  server.close();
}

let size = 0;
for (const f of files) size += fs.statSync(path.join(root, f)).size;
console.log(
  `${files.length} files, ${(size / 1e6).toFixed(1)} MB; ${webLinks} links to the web (opened in the browser)`,
);
if (problems.length) {
  for (const p of problems) console.error(`error: ${p}`);
  console.error(`the docs export doesn't read offline: ${problems.length} problem${problems.length > 1 ? "s" : ""}`);
  process.exit(1);
}
console.log("the docs export reads offline");
