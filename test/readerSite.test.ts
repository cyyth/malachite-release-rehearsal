// reader.js on a site export (client/reader/site.tsx): the <malachite-reader> element on a website's page (two on one
// page; `chapter`, `title` and `icon`; a host stylesheet that must not reach in; links within it and out of it), the
// iframe fallback (`?embed`, its keys, the message to the window around it, `?embed&bare`), an exported page of its
// own moving between pages without a reload, and a docs site (stage 11.9): two versions of a guide and another guide,
// the version picker, the Unreleased banner (also without script), the guides, and search across guides. The export is
// a fixture in the shape server/site.ts writes (contents.json, search.json, a page per note with its note in
// <article class="doc reader-doc">), served by a static server with dist/site/ copied in; and hubs exported by
// server/site.ts, read by the same reader. Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { CONTENTS_SCHEMA, SEARCH_SCHEMA, VERSIONS_SCHEMA, withHeadingIds } from "../shared/reader/book.ts";
import { Control } from "../server/control.ts";
import { Hub } from "../server/hub.ts";
import { Index } from "../server/noteIndex.ts";
import { Sessions } from "../server/sessions.ts";
import { exportSite } from "../server/site.ts";
import { chrome, makeHub, skip, tempDir } from "./browser.ts";
import { shoot } from "./shots.ts";

const SITE = new URL("../dist/site/", import.meta.url);
const skipped = skip || (!fs.existsSync(new URL("reader.js", SITE)) && "no dist/site/ (npm run build)");

/** The fixture's pages: id, title, the note's HTML as the renderer gives it. */
const PAGES: Record<string, string> = {
  index: '<h1>Rig guide</h1><p>Read this first. Then <a href="getting-started.html">get started</a>.</p>',
  "getting-started":
    '<h1>Getting started</h1><h2>Install</h2><p>Install it.</p><h2>First run</h2><p>See <a href="stations/wiring.html#ports">the ports</a> and <a href="https://example.org/">the vendor</a>.</p>',
  "stations/index": '<h1>Stations</h1><p>A station is one rig.</p><p><img src="images/rig.png" alt="rig"></p>',
  "stations/placing":
    '<h1>Placing blocks</h1><p>Drag a block in.</p><p>Ran <time class="ran" datetime="2026-12-09T21:32:00.000Z">2026-12-09 21:32 UTC</time></p>',
  "stations/wiring": `<h1>Wiring a station</h1><h2>Ports</h2><p>A port takes one flange coupling.</p>${"<p>A long section, for a heading to scroll to.</p>".repeat(40)}<h2>Wires</h2><p>Back to <a href="placing.html">placing</a>.</p>${"<p>More.</p>".repeat(40)}`,
  glossary: "<h1>Glossary</h1><p>Port: where a wire goes.</p>",
};
const TITLES: Record<string, string> = {
  index: "Rig guide",
  "getting-started": "Getting started",
  "stations/index": "Stations",
  "stations/placing": "Placing blocks",
  "stations/wiring": "Wiring a station",
  glossary: "Glossary",
};
const CONTENTS = {
  schema: CONTENTS_SCHEMA,
  contents: {
    root: {
      id: "index",
      title: "Rig guide",
      path: "index.md",
      kids: [
        { id: "getting-started", title: "Getting started", path: "getting-started.md", number: "1" },
        {
          id: "stations/index",
          title: "Stations",
          path: "stations/index.md",
          number: "2",
          kids: [
            { id: "stations/placing", title: "Placing blocks", path: "stations/placing.md", number: "2.1" },
            { id: "stations/wiring", title: "Wiring a station", path: "stations/wiring.md", number: "2.2" },
          ],
        },
      ],
    },
    other: [{ id: "glossary", title: "Glossary", path: "glossary.md" }],
  },
};
// a 1×1 PNG, the page's picture and the embed's own icon
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** The fixture export under `dir/guide/`, reader.js and its files copied in, and the host pages beside it. */
function writeSite(dir: string) {
  const g = path.join(dir, "guide");
  fs.cpSync(SITE, g, { recursive: true });
  const put = (p: string, body: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  };
  for (const [id, note] of Object.entries(PAGES)) {
    const up = "../".repeat(id.split("/").length - 1);
    put(
      `guide/${id}.html`,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="malachite-reader" content="${up}">` +
        `<title>${TITLES[id]} · Rig guide</title><link rel="icon" href="${up}reader/icon.png">` +
        `<link rel="stylesheet" href="${up}reader.css">` +
        `<script type="module" src="${up}reader.js"></script></head><body>` +
        `<article class="doc reader-doc" data-page="${id}">${withHeadingIds(note).html}</article></body></html>`,
    );
  }
  put("guide/stations/images/rig.png", PNG);
  put("guide/reader/icon.png", PNG); // the hub's icon, as server/site.ts writes it
  put("guide/reader/contents.json", JSON.stringify(CONTENTS));
  put(
    "guide/reader/search.json",
    JSON.stringify({
      schema: SEARCH_SCHEMA,
      pages: Object.entries(PAGES).map(([page, html]) => ({
        page,
        title: TITLES[page],
        headings: [...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1]),
        ids: withHeadingIds(html)
          .anchors.filter((a) => a.level === 2)
          .map((a) => a.id),
        text: html.replace(/<[^>]*>/g, " "),
      })),
    }),
  );
  put("logo.png", PNG);
  // a website's page: two readers, and a stylesheet of its own that must not reach into them
  put(
    "two.html",
    `<!doctype html><html><head><meta charset="utf-8"><title>Host</title>
<style>* { color: rgb(255, 0, 0) !important; font-family: serif !important; } h1 { display: none; } .pb-reader-bar { display: none; }
body { margin: 0; display: grid; grid-template-columns: 1fr 1fr; }</style>
<script type="module" src="/guide/reader.js"></script></head><body>
<malachite-reader id="a" src="/guide/" page="getting-started" style="height:100vh"></malachite-reader>
<malachite-reader id="b" src="guide" chapter="stations" title="Rig docs" icon="logo.png" style="height:100vh"></malachite-reader>
</body></html>`,
  );
  put(
    "frame.html",
    `<!doctype html><html><head><meta charset="utf-8"><title>Frame</title></head><body style="margin:0">
<script>window.heard = []; addEventListener("message", (e) => window.heard.push(e.data));</script>
<iframe id="f" src="/guide/stations/wiring.html?embed&chapter=stations&title=Rig%20docs" style="width:1100px;height:700px;border:0"></iframe>
<iframe id="bare" src="/guide/stations/wiring.html?embed&bare#wires" style="width:420px;height:600px;border:0"></iframe>
</body></html>`,
  );
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

let dir = "",
  server: http.Server,
  url = "",
  browser: Browser;
before(async () => {
  if (skipped) return;
  dir = tempDir("malachite-site-");
  writeSite(dir);
  server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = path.join(dir, path.normalize(p));
    if (!file.startsWith(dir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  browser = await chromium.launch({ executablePath: chrome });
});
after(async () => {
  if (skipped) return;
  await browser.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

const opened = async (width = 1600, height = 900): Promise<Page> => {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const failed: string[] = [];
  page.on("pageerror", (e) => failed.push(String(e)));
  page.on("response", (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));
  Object.assign(page, { failed });
  return page;
};
const failures = (page: Page) => (page as Page & { failed: string[] }).failed;

test("<malachite-reader>: two on a page, chapter, title and icon, the host's styles kept out", {
  skip: skipped,
  timeout: 90_000,
}, async () => {
  const page = await opened();
  await page.goto(`${url}two.html`);
  const a = page.locator("#a"),
    b = page.locator("#b");
  const docA = a.locator(".reader-doc"),
    docB = b.locator(".reader-doc");
  await docA.getByRole("heading", { name: "Getting started", level: 1 }).waitFor({ timeout: 15_000 });
  await docB.getByRole("heading", { name: "Stations", level: 1 }).waitFor();

  // A: the default bar, Malachite reader with the guide's name in the well; the whole contents
  assert.match(await a.locator(".pb-reader-lockup").innerText(), /^Malachite\s*reader$/);
  assert.equal(await a.locator(".ws-well .nm").innerText(), "Rig guide");
  assert.match(
    await a.getByRole("navigation", { name: "Contents" }).innerText(),
    /^Rig guide\s*Getting started\s*1\s*Stations\s*2\s*Other pages\s*Glossary$/i,
  );
  // its mark loads from beside reader.js, not beside the host page
  const mark = a.locator(".pb-reader-lockup img.app-mark");
  assert.match((await mark.getAttribute("src")) ?? "", /\/guide\/reader\/marks\/malachite\//);
  assert.ok(await mark.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), "the mark loads");

  // B: its own title and icon (the title attribute kept, not left as the host's tooltip), only the Stations chapter
  assert.equal(await b.locator(".pb-reader-title").innerText(), "Rig docs");
  assert.equal(await b.locator("img.pb-reader-icon").getAttribute("src"), `${url}logo.png`);
  assert.equal(await page.locator("#b").getAttribute("title"), null);
  assert.equal(await b.locator(".ws-well").count(), 0);
  const tocB = await b.getByRole("navigation", { name: "Contents" }).innerText();
  assert.match(tocB, /Placing blocks/);
  assert.doesNotMatch(tocB, /Getting started|Glossary/);

  // the host's stylesheet doesn't reach in: the bar shows, h1 shows, the note's ink isn't red, nor its face serif
  assert.ok(await a.locator(".pb-reader-bar").isVisible());
  const look = await docA
    .locator("h1")
    .evaluate((h) => ({ color: getComputedStyle(h).color, font: getComputedStyle(h).fontFamily }));
  assert.notEqual(look.color, "rgb(255, 0, 0)");
  assert.doesNotMatch(look.font, /^serif$/);
  assert.match(look.font, /Funnel Display/);
  // the fonts are declared on the host's document (a shadow root's @font-face isn't loaded), once for both
  assert.equal(await page.locator("style[data-malachite-reader-fonts]").count(), 1);
  assert.ok(await page.evaluate(() => document.fonts.check('16px "Funnel Display"')));
  // and nothing of the reader's leaks out
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgba(0, 0, 0, 0)");

  // a link to a page moves within the element; the host page stays where it is; a link out opens a new tab
  const at = page.url();
  assert.equal(await docA.getByRole("link", { name: "the vendor" }).getAttribute("target"), "_blank");
  await docA.getByRole("link", { name: "the ports" }).click();
  await docA.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
  assert.equal(page.url(), at);
  await a.getByText("page 5 of 5").waitFor();
  // previous and next, within the element
  await a.getByRole("navigation", { name: "Previous and next" }).locator("button.pv").click();
  await docA.getByRole("heading", { name: "Placing blocks", level: 1 }).waitFor();
  await shoot(page, "reader-element");
  // B didn't move
  await docB.getByRole("heading", { name: "Stations", level: 1 }).waitFor();
  // its picture, from the export's folder
  assert.equal(await docB.locator("img").getAttribute("src"), `${url}guide/stations/images/rig.png`);

  // Ctrl B in A folds A's contents, not B's
  await docA.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+b");
  await a.locator(".pb-reader-contents.hidden").waitFor();
  assert.equal(await b.locator(".pb-reader-contents.hidden").count(), 0);

  // search (Ctrl K) in A, over the words of the pages
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("flange");
  await a.getByText(/one flange coupling/).waitFor();
  await page.keyboard.press("Enter");
  await docA.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
  // a heading in the results: its page, scrolled to that heading
  await a.getByRole("navigation", { name: "Previous and next" }).locator("button.pv").click();
  await docA.getByRole("heading", { name: "Placing blocks", level: 1 }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Wires");
  const wires = a.locator('[id="pb-search-stations/wiring#1"]');
  await wires.waitFor();
  await page.keyboard.press("Enter");
  await docA.locator("h2#wires").waitFor();
  // the scroll to it follows the page's drawing: wait for it
  let seen = false;
  for (let i = 0; i < 50 && !seen; i++) {
    seen = await docA.locator("h2#wires").evaluate((h) => {
      const r = h.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    });
    if (!seen) await page.waitForTimeout(100);
  }
  assert.ok(seen, "the heading is on screen");
  assert.deepEqual(failures(page), []);
});

test("the iframe fallback: ?embed with its keys, the message out, and ?embed&bare", {
  skip: skipped,
  timeout: 90_000,
}, async () => {
  const page = await opened(1600, 1400);
  await page.goto(`${url}frame.html`);
  const f = page.frameLocator("#f");
  await f
    .locator(".reader-doc")
    .getByRole("heading", { name: "Wiring a station", level: 1 })
    .waitFor({ timeout: 15_000 });
  // the same reader, filling the frame: the bar with the query's title, the contents cut to the chapter
  assert.equal(await f.locator(".pb-reader-title").innerText(), "Rig docs");
  assert.doesNotMatch(await f.getByRole("navigation", { name: "Contents" }).innerText(), /Getting started/);
  const box = await f.locator(".pb-reader").boundingBox();
  assert.deepEqual([box?.x, box?.y, box?.width, box?.height], [0, 0, 1100, 700], "edge to edge");
  // the window around it hears each page it shows
  await page.waitForFunction(() => (window as unknown as { heard: unknown[] }).heard.length > 0);
  await f.locator(".reader-doc").getByRole("link", { name: "placing" }).click();
  await f.locator(".reader-doc").getByRole("heading", { name: "Placing blocks", level: 1 }).waitFor();
  await page.waitForFunction(() =>
    (window as unknown as { heard: { type: string; page: string }[] }).heard.some(
      (m) => m.type === "malachite-reader:page" && m.page === "stations/placing",
    ),
  );
  await shoot(page, "reader-embed");
  // its address keeps the keys
  const src = await page.locator("#f").evaluate((i: HTMLIFrameElement) => i.contentWindow?.location.href);
  assert.match(src ?? "", /\/guide\/stations\/placing\.html\?embed&chapter=stations&title=Rig%20docs$/);

  // bare: the page alone, no bar, contents, On this page or foot; its crumbs and previous and next stay
  const bare = page.frameLocator("#bare");
  await bare.locator(".reader-doc").getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
  assert.equal(await bare.locator(".pb-reader-bar").count(), 0);
  assert.equal(await bare.getByRole("navigation", { name: "Contents" }).count(), 0);
  assert.equal(await bare.locator(".pb-reader-onpage").count(), 0);
  assert.equal(await bare.locator(".pb-reader-foot").count(), 0);
  assert.equal(await bare.getByRole("navigation", { name: "Previous and next" }).count(), 1);
  // at its heading
  const top = await bare.locator("#wires").evaluate((h) => {
    const body = h.closest(".pb-reader-body") as HTMLElement;
    return h.getBoundingClientRect().top - body.getBoundingClientRect().top;
  });
  assert.ok(top < 60, `#wires at the top (${top})`);
  assert.deepEqual(failures(page), []);
});

test("an exported page's cell ran time: UTC, labelled, until the reader writes it in the reader's zone", {
  skip: skipped,
  timeout: 90_000,
}, async () => {
  const bare = await (await browser.newContext()).newPage();
  await bare.route("**/*.js", (r) => r.abort()); // without script: what the page says
  await bare.goto(`${url}guide/stations/placing.html`);
  assert.equal(await bare.locator("time.ran").innerText(), "2026-12-09 21:32 UTC");
  for (const [timezoneId, shown] of [
    ["Europe/Berlin", "2026-12-09 22:32 GMT+1"],
    ["America/Los_Angeles", "2026-12-09 13:32 PST"],
  ]) {
    const page = await (await browser.newContext({ timezoneId })).newPage();
    await page.goto(`${url}guide/stations/placing.html`);
    await page.getByRole("navigation", { name: "Contents" }).waitFor({ timeout: 15_000 });
    await page.waitForFunction((t) => document.querySelector("time.ran")?.textContent === t, shown);
  }
});

test("an exported page: the reader over it, moving between pages without a reload, Back", {
  skip: skipped,
  timeout: 90_000,
}, async () => {
  const page = await opened(1400, 900);
  const sheets: string[] = [];
  page.on("request", (r) => r.url().endsWith("/reader.css") && sheets.push(r.url()));
  await page.goto(`${url}guide/index.html`);
  const doc = page.locator(".reader-doc");
  await page.getByRole("navigation", { name: "Contents" }).waitFor({ timeout: 15_000 });
  await doc.getByRole("heading", { name: "Rig guide", level: 1 }).waitFor();
  await page.evaluate(() => Object.assign(window, { stayed: true }));
  await doc.getByRole("link", { name: "get started" }).click();
  await doc.getByRole("heading", { name: "Getting started", level: 1 }).waitFor();
  assert.equal(page.url(), `${url}guide/getting-started.html`);
  await page.getByRole("navigation", { name: "Previous and next" }).locator("button.nx").click();
  await doc.getByRole("heading", { name: "Stations", level: 1 }).waitFor();
  assert.equal(page.url(), `${url}guide/stations/index.html`);
  assert.equal(await doc.locator("img").getAttribute("src"), `${url}guide/stations/images/rig.png`);
  // the icon still names the export's own after a move into a folder (julix#286): moved there without a reload, its
  // relative href would read from stations/, and the browser asks for the icon again at guide/stations/reader/
  assert.equal(
    await page.evaluate(() => document.head.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.href),
    `${url}guide/reader/icon.png`,
  );
  // and the stylesheet was loaded once, for the page: the reader leaves its link as written
  assert.deepEqual(sheets, [`${url}guide/reader.css`]);
  await page.goBack();
  await doc.getByRole("heading", { name: "Getting started", level: 1 }).waitFor();
  assert.equal(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed), true, "no reload");
  assert.equal(await page.title(), "Getting started · Malachite reader");
  // opened at a page in a folder, the reader finds the export's root
  await page.goto(`${url}guide/stations/wiring.html`);
  await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
  await page.getByText("page 5 of 5").waitFor();
  assert.deepEqual(failures(page), []);
});

test("a hub exported by the site export: the reader over its pages, its contents, a link, the hub's bar", {
  skip: skipped,
  timeout: 90_000,
}, async () => {
  const hub = makeHub(path.join(dir, "hub"), { id: "h_sitereader", name: "Rig hub" });
  const notes: Record<string, string> = {
    ".paperboat/reader.toml": 'title = "Rig handbook"\n',
    "index.md": "# Rig guide\n\nRead this first.\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
    "getting-started.md": "# Getting started\n\n## Install\n\nSee [[stations/wiring|the wiring]].\n",
    "stations/index.md": "# Stations\n\nA station is one rig.\n\n```toctree\n[[wiring]]\n```\n",
    "stations/wiring.md": "# Wiring a station\n\n## Ports\n\nA port takes one flange coupling.\n",
    "glossary.md": "# Glossary\n\nPort: where a wire goes.\n",
  };
  for (const [p, t] of Object.entries(notes)) {
    fs.mkdirSync(path.dirname(path.join(hub, p)), { recursive: true });
    fs.writeFileSync(path.join(hub, p), t);
  }
  const h = new Hub(hub),
    index = new Index(h);
  index.build();
  const sessions = new Sessions(
    h,
    new Control(path.join(dir, "none.sock"), false),
    () => {},
    (l, f) => index.resolve(l, f),
  );
  await exportSite({ hub: h, index, sessions }, path.join(dir, "exported"), fileURLToPath(SITE));

  const page = await opened(1400, 900);
  await page.goto(`${url}exported/stations/wiring.html`);
  const doc = page.locator(".reader-doc");
  const toc = page.getByRole("navigation", { name: "Contents" });
  await toc.waitFor({ timeout: 15_000 });
  await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
  assert.equal(await page.locator(".pb-reader-title").innerText(), "Rig handbook");
  assert.match(
    await toc.innerText(),
    /^Rig guide\s*Getting started\s*1\s*Stations\s*2\s*Wiring a station\s*2\.1\s*Other pages\s*Glossary$/i,
  );
  await page.getByText("page 4 of 4").waitFor();
  await toc.getByText("Getting started").click();
  await doc.getByRole("heading", { name: "Getting started", level: 1 }).waitFor();
  assert.equal(page.url(), `${url}exported/getting-started.html`);
  await doc.getByRole("link", { name: "the wiring" }).click();
  await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
  assert.equal(page.url(), `${url}exported/stations/wiring.html`);
  assert.deepEqual(failures(page), []);
});

test("a hub exported with a Margin: the column's width and gutter, under reader.js, without script and in the element", {
  skip: skipped,
  timeout: 90_000,
}, async () => {
  const { hub, index, sessions } = hubOf("margins", "h_sitemargins", {
    ".paperboat/reader.toml": 'margin = "zen"\n',
    "index.md": "# Rig guide\n\nRead this first.\n",
  });
  await exportSite({ hub, index, sessions }, path.join(dir, "margins-export"), fileURLToPath(SITE));
  const look = (page: Page) =>
    page.locator(".reader-doc").evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.maxWidth, s.paddingLeft, s.paddingRight];
    });

  // the page as written, read without script: the 580 px column, 24 px beside it; on a phone, 8 px
  const off = await (
    await browser.newContext({ viewport: { width: 1200, height: 800 }, javaScriptEnabled: false })
  ).newPage();
  await off.goto(`${url}margins-export/index.html`);
  await off.getByRole("heading", { name: "Rig guide", level: 1 }).waitFor();
  assert.deepEqual(await look(off), ["580px", "24px", "24px"]);
  await off.setViewportSize({ width: 420, height: 800 });
  assert.deepEqual(await look(off), ["580px", "8px", "8px"]);

  // reader.js over the page keeps them
  const on = await opened(1400, 900);
  await on.goto(`${url}margins-export/index.html`);
  await on.getByRole("navigation", { name: "Contents" }).waitFor({ timeout: 15_000 });
  assert.deepEqual(await look(on), ["580px", "24px", "24px"]);

  // <malachite-reader> on a page of its own: the hub's Margin (contents.json) reaches the note in its shadow root,
  // where the exported page's own style can't
  fs.writeFileSync(
    path.join(dir, "margins.html"),
    `<!doctype html><html><head><meta charset="utf-8"><title>Host</title>
<script type="module" src="/margins-export/reader.js"></script></head><body style="margin:0">
<malachite-reader id="m" src="/margins-export/" style="height:100vh"></malachite-reader></body></html>`,
  );
  await on.goto(`${url}margins.html`);
  await on.locator("#m .reader-doc").getByRole("heading", { name: "Rig guide", level: 1 }).waitFor({ timeout: 15_000 });
  assert.deepEqual(await look(on), ["580px", "24px", "24px"]);
  assert.deepEqual(failures(on), []);
});

/** A hub of `notes` at `dir/<name>`, opened as the site export opens it. */
function hubOf(name: string, id: string, notes: Record<string, string>) {
  const root = makeHub(path.join(dir, name), { id, name });
  for (const [p, t] of Object.entries(notes)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), t);
  }
  const h = new Hub(root),
    index = new Index(h);
  index.build();
  const sessions = new Sessions(
    h,
    new Control(path.join(dir, `${name}.sock`), false),
    () => {},
    (l, f) => index.resolve(l, f),
  );
  return { hub: h, index, sessions };
}

test("a docs site: two versions of a guide and another guide, the picker, the banner, search across guides", {
  skip: skipped,
  timeout: 120_000,
}, async () => {
  // the rig guide as 0.4.0 and next, the plots guide as 0.3.0, under /docs/ as the website lays them out, with the
  // site's list of versions and its merged search
  const rig = hubOf("rig-hub", "h_rigdocs", {
    ".paperboat/reader.toml": 'title = "Rig guide"\n',
    "index.md": "# Rig guide\n\nRead this first.\n\n```toctree\n[[getting-started]]\n[[stations/wiring]]\n```\n",
    "getting-started.md": "# Getting started\n\n## Install\n\nInstall it.\n",
    "stations/wiring.md": "# Wiring a station\n\n## Ports\n\nA port takes one flange coupling.\n",
  });
  const plots = hubOf("plots-hub", "h_plotsdocs", {
    ".paperboat/reader.toml": 'title = "Plots guide"\n',
    "index.md": "# Plots guide\n\nPlots of a run.\n\n```toctree\n[[axes]]\n```\n",
    "axes.md": "# Axes\n\n## Flange plots\n\nA flange's force against time.\n",
  });
  const docs = path.join(dir, "docs"),
    keys = { site: "../../versions.json", search: "../../_hub/search.json" };
  const dist = fileURLToPath(SITE);
  await exportSite(rig, path.join(docs, "rig/0.4.0"), dist, { version: "0.4.0", ...keys });
  await exportSite(rig, path.join(docs, "rig/next"), dist, { unreleased: true, ...keys });
  await exportSite(plots, path.join(docs, "plots/0.3.0"), dist, { version: "0.3.0", ...keys });
  fs.writeFileSync(
    path.join(docs, "versions.json"),
    JSON.stringify({
      schema: VERSIONS_SCHEMA,
      guides: [
        {
          id: "rig",
          name: "Rig guide",
          versions: [
            { id: "next", unreleased: true, url: "rig/next/" },
            { id: "0.4.0", note: "newest", url: "rig/0.4.0/" },
          ],
        },
        { id: "plots", name: "Plots guide", versions: [{ id: "0.3.0", url: "plots/0.3.0/" }] },
      ],
    }),
  );
  // the merge, as the website writes it: each guide's search.json, its pages' guide added and their url the site's
  const merged = [
    ["rig", "rig/0.4.0"],
    ["plots", "plots/0.3.0"],
  ].flatMap(([guide, at]) =>
    JSON.parse(fs.readFileSync(path.join(docs, at, "reader/search.json"), "utf8")).pages.map((p: { url: string }) => ({
      ...p,
      guide,
      url: `../${at}/${p.url}`,
    })),
  );
  fs.mkdirSync(path.join(docs, "_hub"));
  fs.writeFileSync(path.join(docs, "_hub/search.json"), JSON.stringify({ schema: SEARCH_SCHEMA, pages: merged }));

  const page = await opened(1400, 900);
  const doc = page.locator(".reader-doc");
  const version = page.locator(".pb-reader-bar .pb-reader-version");
  const banner = page.locator(".pb-reader .pb-reader-unreleased");
  const menu = (name: string) => page.locator(".pick-menu .menu-item", { hasText: name });

  // next: the version key says so, the Unreleased line under the bar, its key to the released docs by name
  await page.goto(`${url}docs/rig/next/stations/wiring.html`);
  await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor({ timeout: 15_000 });
  await version.locator(".pick-label", { hasText: "next" }).waitFor();
  await banner.waitFor();
  assert.match(await banner.innerText(), /Unreleased\.\s*These docs follow Rig guide's main branch/);
  await page.getByText("next · page 3 of 3").waitFor();
  await shoot(page, "reader-docs-next");
  await banner.getByRole("button", { name: "The released docs (0.4.0)" }).click();

  // the same page in 0.4.0: no line, the foot names it
  await page.waitForURL(`${url}docs/rig/0.4.0/stations/wiring.html`);
  await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor({ timeout: 15_000 });
  await page.getByText("0.4.0 · page 3 of 3").waitFor();
  assert.equal(await banner.count(), 0);
  // the picker: next first, in the accent, the newest release checked; next is the same page there
  await version.click();
  assert.deepEqual(await page.locator(".pick-menu .menu-item").allTextContents(), ["nextunreleased", "0.4.0newest"]);
  await shoot(page, "reader-docs-versions");
  await menu("next").click();
  await page.waitForURL(`${url}docs/rig/next/stations/wiring.html`);
  await banner.waitFor({ timeout: 15_000 });

  // search across guides: this guide's results first, then the plots guide's, which link out
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("flange");
  const heads = page.locator(".search-group");
  await heads.filter({ hasText: "Plots guide" }).waitFor();
  assert.deepEqual(
    (await heads.allTextContents()).map((t) => t.trim()),
    ["Rig guide · In the textnext", "Plots guide0.3.0"],
  );
  await shoot(page, "reader-docs-search");
  // This guide leaves the others out
  await page.keyboard.press("Tab");
  await heads.filter({ hasText: "Plots guide" }).waitFor({ state: "detached" });
  await page.keyboard.press("Tab");
  await page.getByText("Axes").click();
  await page.waitForURL(`${url}docs/plots/0.3.0/axes.html#flange-plots`);
  await doc.getByRole("heading", { name: "Axes", level: 1 }).waitFor({ timeout: 15_000 });

  // the guides: the lockup opens them; the rig guide's newest release
  await page.locator(".pb-reader-guides").click();
  await menu("Rig guide").click();
  await page.waitForURL(`${url}docs/rig/0.4.0/`);
  await doc.getByRole("heading", { name: "Rig guide", level: 1 }).waitFor({ timeout: 15_000 });
  assert.deepEqual(failures(page), []);

  // a list written for another host (a local build of the site, the live list): the guide's name once, every version
  const live = JSON.parse(fs.readFileSync(path.join(docs, "versions.json"), "utf8"));
  for (const g of live.guides) for (const v of g.versions) v.url = `https://docs.example.org/site/${v.url}`;
  fs.writeFileSync(path.join(docs, "versions.json"), JSON.stringify(live));
  await page.goto(`${url}docs/rig/next/stations/wiring.html`);
  await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor({ timeout: 15_000 });
  await version.click();
  assert.deepEqual(await page.locator(".pick-menu .menu-item").allTextContents(), ["nextunreleased", "0.4.0newest"]);
  assert.match(await page.locator(".pick-menu").innerText(), /^Rig guide docs\n/i, "the guide's name once");
  await page.keyboard.press("Escape");

  // the element and ?embed take the same keys: a release shown as unreleased; the bare page shows the line too
  fs.writeFileSync(
    path.join(dir, "docs-host.html"),
    `<!doctype html><html><head><meta charset="utf-8"><script type="module" src="/docs/rig/0.4.0/reader.js"></script></head>
<body style="margin:0"><malachite-reader id="r" src="/docs/rig/0.4.0/" unreleased style="height:600px"></malachite-reader>
<malachite-reader id="v" src="/guide/" version="0.5.0" unreleased style="height:600px"></malachite-reader>
<iframe id="bare" src="/docs/rig/next/getting-started.html?embed&bare" style="width:420px;height:600px;border:0"></iframe></body></html>`,
  );
  const host = await opened(1400, 1300);
  await host.goto(`${url}docs-host.html`);
  const el = host.locator("#r");
  await el.locator(".pb-reader-unreleased").waitFor({ timeout: 15_000 });
  await el.getByText("0.4.0 · page 1 of 3").waitFor();
  // an export the site doesn't list: the version the key says, and the released docs at the guide's own address
  const v = host.locator("#v");
  await v.locator(".pb-reader-bar .pb-reader-version .pick-label", { hasText: "0.5.0" }).waitFor();
  await v
    .locator(".pb-reader-unreleased")
    .getByRole("button", { name: "The released docs (newest release)" })
    .waitFor();
  const bare = host.frameLocator("#bare");
  await bare.locator(".reader-doc").getByRole("heading", { name: "Getting started", level: 1 }).waitFor();
  await bare.locator(".pb-reader-unreleased").waitFor();
  assert.equal(await bare.locator(".pb-reader-bar").count(), 0);
  assert.deepEqual(failures(host), []);

  // read without script: the line is there all the same, on the example banner's token, its key to the guide's address
  const still = await (
    await browser.newContext({ viewport: { width: 1200, height: 800 }, javaScriptEnabled: false })
  ).newPage();
  await still.goto(`${url}docs/rig/next/stations/wiring.html`);
  const line = still.locator(".site-unreleased");
  assert.match(await line.innerText(), /Unreleased\.\s*These docs follow Rig guide's main branch/);
  const look = await line.evaluate((e) => {
    const s = getComputedStyle(e);
    return { radius: s.borderTopLeftRadius, border: s.borderTopStyle, display: s.display };
  });
  assert.deepEqual([look.border, look.display], ["solid", "flex"], "the example banner's line");
  assert.notEqual(look.radius, "0px");
  assert.equal(
    await line.getByRole("link", { name: "The released docs" }).evaluate((a: HTMLAnchorElement) => a.href),
    `${url}docs/rig/`,
  );
  assert.ok(await still.getByText("next · page 3 of 3").isVisible());
  await shoot(still, "reader-docs-noscript");
});
