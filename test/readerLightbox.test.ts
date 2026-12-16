// A click on a picture in the reader fills the window with it (malachite#442; the kit's lightbox, paperboat-ui), in Read
// mode (/reader/) and in a site export alike: a click or Esc closes it and focus goes back to the picture, the light and
// dark pair opens the one in view, a video has an expand key that opens it, and the export loads nothing from the
// network and raises no script error. PB_SHOTS=<dir> saves screenshots, light and dark. Needs the build and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { siteOf } from "../server/site.ts";
import { chrome, makeHub, skip, startApp, tempDir } from "./browser.ts";
import { png } from "./png.ts";

const INDEX = `# Pictures

A screenshot, shown at its size in the text:

![[shots/run-light.png]]

![[shots/run-dark.png]]

A tiny badge: ![[shots/badge.png]]

A clip:

![[media/clip.mp4]]
`;

function fixture(hub: string) {
  fs.mkdirSync(path.join(hub, "shots"), { recursive: true });
  fs.mkdirSync(path.join(hub, "media"), { recursive: true });
  fs.writeFileSync(path.join(hub, "shots", "run-light.png"), png(900, 500, [230, 240, 235]));
  fs.writeFileSync(path.join(hub, "shots", "run-dark.png"), png(900, 500, [30, 40, 36]));
  fs.writeFileSync(path.join(hub, "shots", "badge.png"), png(24, 24, [200, 0, 0]));
  fs.writeFileSync(path.join(hub, "media", "clip.mp4"), Buffer.alloc(64));
  fs.writeFileSync(path.join(hub, "index.md"), INDEX);
}

/** The picture's checks, on a page of the reader (either): open, caption, close by click and by Esc, the pair, the badge,
 *  the video's key. */
async function check(page: Page, where: string, shots?: string) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.locator(".reader-doc h1").waitFor({ timeout: 15_000 });
  const pic = page.locator(".reader-doc img[data-pb-zoom]:visible").first();
  await pic.waitFor({ timeout: 15_000 });
  const lightbox = page.locator(".pb-lightbox");
  assert.equal(await lightbox.count(), 0, `${where}: closed at first`);
  // the zoom-in cursor, then a click fills the window, with the picture of the theme in view
  assert.equal(await pic.evaluate((e) => getComputedStyle(e).cursor), "zoom-in", where);
  await pic.click();
  await lightbox.waitFor();
  const shown = await lightbox.locator("img").evaluate((e: HTMLImageElement) => e.currentSrc);
  assert.match(shown, /run-light\.png/, `${where}: the light picture in the light theme`);
  const size = await lightbox.locator("img").boundingBox();
  const view = page.viewportSize()!;
  assert.ok(size && size.width > 600 && size.width <= view.width, `${where}: it fills the window (${size?.width})`);
  if (shots) await page.screenshot({ path: path.join(shots, `lightbox-${where.replace(/\W+/g, "-")}-light.png`) });
  // a click closes it, and focus goes back to the picture
  await lightbox.click({ position: { x: 5, y: 5 } });
  await lightbox.waitFor({ state: "detached" });
  assert.equal(await pic.evaluate((e) => e === document.activeElement), true, `${where}: focus back on the picture`);
  // Esc closes it too
  await pic.click();
  await lightbox.waitFor();
  await page.keyboard.press("Escape");
  await lightbox.waitFor({ state: "detached" });
  // the dark theme opens the dark picture of the pair
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(200);
  const dark = page.locator(".reader-doc img.pair-dark:visible, .reader-doc img[data-pb-zoom]:visible").first();
  await dark.click();
  await lightbox.waitFor();
  assert.match(
    await lightbox.locator("img").evaluate((e: HTMLImageElement) => e.currentSrc),
    /run-dark\.png/,
    `${where}: the dark picture in the dark theme`,
  );
  if (shots) await page.screenshot({ path: path.join(shots, `lightbox-${where.replace(/\W+/g, "-")}-dark.png`) });
  await page.keyboard.press("Escape");
  await lightbox.waitFor({ state: "detached" });
  await page.emulateMedia({ colorScheme: "light" });
  // a badge is not a picture to open
  const badge = page.locator('.reader-doc img[src*="badge.png"]');
  await badge.click();
  assert.equal(await lightbox.count(), 0, `${where}: a badge stays as it is`);
  // a video: its expand key opens it in the lightbox
  const key = page.locator(".reader-doc .rd-video .pb-expand");
  assert.equal(await key.count(), 1, `${where}: a video has an expand key`);
  await key.focus();
  await page.keyboard.press("Enter");
  await lightbox.waitFor();
  assert.equal(await lightbox.locator("video").count(), 1, `${where}: the video is in the lightbox`);
  await page.keyboard.press("Escape");
  await lightbox.waitFor({ state: "detached" });
  assert.deepEqual(errors, [], `${where}: no script error`);
}

test("Read mode: a picture opens in the lightbox and closes, the pair follows the theme, a video has its key", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-lightbox-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_lightbox", name: "Lightbox hub" });
  fixture(hub);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
    await page.goto(`${url}reader/`);
    await check(page, "Read mode", process.env.PB_SHOTS);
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
  tmp = tempDir("malachite-lightbox-site-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_lightbox_site", name: "Lightbox hub" });
  fixture(hub);
  await siteOf(hub, path.join(tmp, "site"), undefined);
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = path.join(tmp, "site", path.normalize(p.endsWith("/") ? `${p}index.html` : p));
    if (!file.startsWith(path.join(tmp, "site")) || !fs.existsSync(file) || !fs.statSync(file).isFile())
      return void res.writeHead(404).end();
    const types: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".png": "image/png",
    };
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

test("a site export: the same, offline, with no script error", { skip, timeout: 120_000 }, async () => {
  const page = await (await open.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  const outside: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith(site) && !r.url().startsWith("data:") && !r.url().startsWith("blob:"))
      outside.push(r.url());
  });
  await page.goto(`${site}index.html`);
  await check(page, "export", process.env.PB_SHOTS);
  assert.deepEqual(outside, [], "nothing loaded from the network");
});
