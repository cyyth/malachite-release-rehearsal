// A wide table or code block in the reader stays in its column, in Read mode (/reader/) and in a site export alike
// (malachite#447, #453): at 390 px the page never scrolls sideways, a block scrolls inside itself, and long inline code
// in a table's first column leaves its share of the width to the prose beside it. Needs the build and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { chrome, makeHub, skip, startApp, tempDir } from "./browser.ts";
import { siteOf } from "../server/site.ts";

const INDEX = `# Wide things

Prose before, then a very long address that must break: https://example.org/${"a-long-path-".repeat(14)}end

Press {kbd}\`Ctrl Shift Enter\`, a key with a long name {kbd}\`Ctrl ${"Compose".repeat(12)}\`, or pick {menu}\`File > ${"Export".repeat(14)}\`.

| Command | What it does |
| --- | --- |
| \`paperboat run --station <name> --flow <file> --rate <hz> --duration <seconds> --out <folder>\` | Runs a station from the command line for a while, writes its signals to the folder, and stops when the duration has passed or the flow stops by itself. |
| \`paperboat.station.signals.export_to_folder_with_a_very_long_unbroken_name_that_cannot_wrap_at_all\` | Exports. |

| a | b | c | d | e | f | g | h |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a very long cell of words one | a very long cell of words two | a very long cell of words three | a very long cell of words four | a very long cell of words five | a very long cell of words six | seven seven seven | eight |

\`\`\`sh
paperboat run --station motor --flow flows/motor.flow --rate 1000 --duration 60 --out out/motor-run-2026 --log-level debug --no-color
\`\`\`

After.
`;

/** What a page of the reader measures: the page's and the scroller's overflow, each table's columns, each block's overflow. */
async function measure(page: Page) {
  await page.locator(".reader-doc h1").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const body = document.querySelector(".pb-reader-body") ?? document.documentElement;
    const tables = [...document.querySelectorAll(".reader-doc table")].map((t) => ({
      inside: t.scrollWidth > t.clientWidth,
      fits: t.getBoundingClientRect().right <= (t.closest(".reader-doc")?.getBoundingClientRect().right ?? 0) + 1,
      cols: [...t.querySelectorAll("tr:nth-child(2) td")].map((c) => Math.round(c.getBoundingClientRect().width)),
    }));
    const pre = document.querySelector(".reader-doc pre") as HTMLElement;
    const pills = [...document.querySelectorAll(".reader-doc :is(kbd, .role-item)")] as HTMLElement[];
    return {
      pills: pills.every((k) => k.getBoundingClientRect().right <= innerWidth),
      chord: new Set(pills.slice(0, 3).map((k) => Math.round(k.getBoundingClientRect().top))).size, // its lines
      page: [document.documentElement.scrollWidth, innerWidth],
      body: [body.scrollWidth, body.clientWidth],
      tables,
      pre: { scrolls: pre.scrollWidth > pre.clientWidth, fits: pre.getBoundingClientRect().right <= innerWidth },
    };
  });
}

function check(m: Awaited<ReturnType<typeof measure>>, narrow: boolean, where: string) {
  assert.ok(m.page[0] <= m.page[1], `${where}: the document doesn't scroll sideways ${m.page}`);
  assert.ok(m.body[0] <= m.body[1], `${where}: the reader's page doesn't scroll sideways ${m.body}`);
  assert.ok(m.pills, `${where}: a long key or menu item wraps inside its pill (malachite#522)`);
  assert.equal(m.chord, 1, `${where}: a chord that fits stays on one line`);
  assert.ok(
    m.tables.every((t) => t.fits),
    `${where}: tables end inside the column`,
  );
  const [code, prose] = m.tables[0].cols;
  assert.ok(prose >= 120, `${where}: the prose beside long code keeps its width (${code} | ${prose})`);
  assert.ok(m.pre.scrolls && m.pre.fits, `${where}: the code block scrolls inside itself`);
  if (narrow) assert.ok(m.tables[1].inside, `${where}: the wide table scrolls inside itself`);
}

test("Read mode: wide tables and code scroll inside themselves, 390 px and wide", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-wide-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_wide", name: "Wide hub" });
  fs.writeFileSync(path.join(hub, "index.md"), INDEX);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    for (const [width, narrow] of [
      [390, true],
      [1100, false],
    ] as const) {
      const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
      await page.goto(`${url}reader/`);
      check(await measure(page), narrow, `Read mode ${width}`);
    }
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
  tmp = tempDir("malachite-wide-site-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_wide_site", name: "Wide hub" });
  fs.writeFileSync(path.join(hub, "index.md"), INDEX);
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

test("a site export: the same, 390 px and wide", { skip, timeout: 90_000 }, async () => {
  for (const [width, narrow] of [
    [390, true],
    [1100, false],
  ] as const) {
    const page = await (await open.newContext({ viewport: { width, height: 900 } })).newPage();
    await page.goto(`${site}index.html`);
    check(await measure(page), narrow, `export ${width}`);
  }
});
