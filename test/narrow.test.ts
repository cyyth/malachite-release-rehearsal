// End to end in a browser: the narrow layout. Below the kit's 860 px the rail is a tab bar at the bottom of the
// window, and the note column spans the window: no blank column where the rail stood, with Files and Links open or
// collapsed and in focus mode (Ctrl Shift F). The wide layout keeps the rail at the left. Needs the built page
// (npm run build) and a Chrome or Chromium: set CHROME, or have one where Linux keeps it. Skipped without either.
// The second test: the note keeps its width (the kit's usePanelFit). With Files and Links open, at 1280 px both are
// docked as before; narrower, Links and then Files fold to their slim bars so the note keeps NOTE_MIN (or all the room
// left once both are slim bars), no panel covers another, and nothing runs past the window's right edge but the top
// bar's keys. A folded panel opened again lies over the note without squeezing it; Esc or a click in the note folds
// it. Focus mode still folds both; wide again, both are docked. PB_SHOTS=<dir> saves the screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { skip, startApp, tempDir } from "./browser.ts";

const NOTE_MIN = 360; // the note's minimum (App.tsx NOTE_MIN)
type Rect = { x: number; y: number; w: number; h: number };
const rect = (page: Page, sel: string) =>
  page
    .locator(sel)
    .first()
    .evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    }) as Promise<Rect>;

test("below 860 px the note column spans the window and the rail is a bar at the bottom", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-narrow-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_narrowtest"\nname = "narrow"\nschema = 3\n');
  fs.writeFileSync(
    path.join(hub, "a.md"),
    "# A note\n\nSome text that wraps across the column. ".repeat(4) + "\n\n[[b]]\n",
  );
  fs.writeFileSync(path.join(hub, "b.md"), "b links to [[a]]\n");
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^a/ }).first().click();
    await page.locator(".pm-doc").waitFor();
    const shot = async (name: string) => {
      if (process.env.PB_SHOTS)
        await page.screenshot({ path: path.join(process.env.PB_SHOTS, `malachite-narrow-${name}.png`) });
    };
    const settle = () => page.waitForTimeout(900); // the panels' slide
    const states = [
      ["open", async () => {}],
      [
        "collapsed",
        async () => {
          await page.keyboard.press("ControlOrMeta+Alt+KeyB");
        },
      ], // Links hidden by hand
      [
        "focus",
        async () => {
          await page.locator(".pm-doc").click();
          await page.keyboard.press("ControlOrMeta+Shift+KeyF");
        },
      ],
    ] as const;
    for (const [state, go] of states) {
      await go();
      for (const width of [1280, 879, 720, 480]) {
        await page.setViewportSize({ width, height: 800 });
        await settle();
        await shot(`${state}-${width}`);
        const win = await rect(page, ".win"),
          rail = await rect(page, ".rail");
        const bay = await rect(page, ".notes-page"); // Files, the note, Links
        const gutter = await page.evaluate(() =>
          parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gutter")),
        );
        if (width > 860) {
          assert.ok(rail.h > rail.w && rail.x < bay.x, `${state} at ${width}: the rail stands at the left`);
          continue;
        }
        // the note column: from the window's left edge to its right, with only the frame's gutters
        assert.ok(
          bay.x <= win.x + gutter + 1,
          `${state} at ${width}: the notes start at the window's left (x ${bay.x})`,
        );
        assert.ok(
          bay.x + bay.w >= win.x + win.w - gutter - 1,
          `${state} at ${width}: the notes reach the window's right (${bay.x + bay.w} of ${win.w})`,
        );
        // in focus mode Files and Links are slim bars at the window's edges, and the note takes all between them
        if (state === "focus") {
          const note = await rect(page, ".panel.note"),
            files = await rect(page, '.panel[aria-label="Files"]'),
            links = await rect(page, '.panel[aria-label="Links"]');
          assert.ok(files.w <= 40 && links.w <= 40, `focus at ${width}: Files and Links collapsed`);
          assert.ok(
            note.x - (files.x + files.w) <= 2 * gutter &&
              links.x - (note.x + note.w) <= 2 * gutter &&
              note.w >= win.w - 2 * (40 + 2 * gutter),
            `focus at ${width}: the note spans the window between the slim bars (${JSON.stringify({ files, note, links, w: win.w })})`,
          );
        }
        // the rail: a tab bar across the bottom, under the notes
        assert.ok(
          rail.w > rail.h && rail.w >= win.w - 2 * gutter - 1,
          `${state} at ${width}: the rail is a bar across the window (${rail.w}×${rail.h})`,
        );
        assert.ok(
          rail.y >= bay.y + bay.h - 1 && rail.y + rail.h <= win.y + win.h + 1,
          `${state} at ${width}: the rail sits under the notes`,
        );
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await settle();
    }
  } finally {
    await close();
  }
});

type Box = Rect & { name: string };
const box = (page: Page, sel: string) =>
  page
    .locator(sel)
    .first()
    .evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { name: e.getAttribute("aria-label") ?? e.className, x: r.x, y: r.y, w: r.width, h: r.height };
    }) as Promise<Box>;
const cards = async (page: Page) => ({
  files: await box(page, '.panel[aria-label="Files"]'),
  bay: await box(page, ".notes-page > .bay"),
  note: await box(page, ".panel.note"),
  links: await box(page, '.panel[aria-label="Links"]'),
});
/** Cards side by side that overlap: one starts before the one to its right ends. */
const overlaps = (row: Box[]) =>
  row.flatMap((a) =>
    row.filter((b) => a !== b && a.x < b.x && a.x + a.w > b.x + 0.5).map((b) => `${a.name} over ${b.name}`),
  );
/** What runs past the window's right edge, the top bar's keys aside (topbar.test.ts checks those): the page's
 *  scroll width, and any shown element outside the bar that ends past the edge. */
const past = (page: Page) =>
  page.evaluate(() => {
    const w = window.innerWidth,
      out: string[] = [];
    for (const e of document.querySelectorAll<HTMLElement>(".win > :not(.bar), .win > :not(.bar) *")) {
      if (e.closest("[inert]") || !e.getClientRects().length) continue;
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.right > w + 0.5)
        out.push(`${e.tagName.toLowerCase()}.${[...e.classList].join(".")} to ${Math.round(r.right)}`);
    }
    for (const e of document.querySelectorAll<HTMLElement>(".pages, .notes-page, .notes-page > .bay, .panel.note"))
      if (e.scrollWidth > e.clientWidth + 1) out.push(`${e.className} scrolls (${e.scrollWidth} of ${e.clientWidth})`);
    return out;
  });

test("a narrow window: Files and Links fold so the note keeps its width, and nothing changes at 1280 px", {
  skip,
  timeout: 240_000,
}, async () => {
  const tmp = tempDir("malachite-fit-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_fittest"\nname = "fit"\nschema = 3\n');
  fs.writeFileSync(
    path.join(hub, "pendulum.md"),
    "# Pendulum\n\n" +
      "A mass on a string swings back and forth; its period depends on the length of the string. ".repeat(3) +
      "\n\nSee [[spring]].\n",
  );
  fs.writeFileSync(path.join(hub, "spring.md"), "spring links to [[pendulum]]\n");
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(url);
    await page
      .getByRole("treeitem", { name: /^pendulum/ })
      .first()
      .click();
    await page.locator(".pm-doc").waitFor();
    const settle = () => page.waitForTimeout(900); // the panels' slide
    const shot = async (name: string) => {
      if (process.env.PB_SHOTS)
        await page.screenshot({ path: path.join(process.env.PB_SHOTS, `malachite-fit-${name}.png`) });
    };
    const size = async (width: number) => {
      await page.setViewportSize({ width, height: 800 });
      await settle();
    };
    const slim = (b: Box) => b.w <= 40;
    const inNote = () =>
      page
        .locator(".pm-doc p")
        .first()
        .click({ position: { x: 4, y: 4 } });

    for (const width of [1280, 879, 720, 480]) {
      await size(width);
      await shot(`open-${width}`);
      const c = await cards(page);
      if (width === 1280)
        assert.ok(!slim(c.files) && !slim(c.links), `at 1280 Files and Links docked as before (${JSON.stringify(c)})`);
      assert.ok(
        c.note.w >= NOTE_MIN - 0.5 || (slim(c.files) && slim(c.links)),
        `at ${width} the note keeps ${NOTE_MIN} px, or Files and Links are slim bars (${JSON.stringify(c)})`,
      );
      assert.deepEqual(overlaps([c.files, c.bay, c.links]), [], `at ${width} no panel covers another`);
      assert.deepEqual(await past(page), [], `at ${width} nothing runs past the window's right edge`);
      const foot = await box(page, ".efoot");
      assert.ok(foot.h <= 56, `at ${width} the note's foot takes two rows at most (${foot.h} px)`);
    }

    // 720: Files kept, Links folded; Links opened again lies over the note, which keeps its width; a click in the note
    // folds it, and so do its key again and Esc
    await size(720);
    const c = await cards(page);
    assert.ok(!slim(c.files) && slim(c.links), `at 720 Files is kept and Links folded (${JSON.stringify(c)})`);
    await page.getByRole("button", { name: "Show Links" }).click();
    await settle();
    const over = await box(page, '.panel[aria-label="Links"] > .panel-inner');
    const now = await cards(page);
    assert.ok(
      over.w >= 200 && over.x < now.note.x + now.note.w,
      `the Links card lies over the note (${JSON.stringify(over)})`,
    );
    assert.equal(now.note.w, c.note.w, "the note isn't squeezed");
    assert.deepEqual(await past(page), [], "the Links card stays in the window");
    await shot("overlay-720");
    await inNote();
    await settle();
    assert.equal(await page.locator(".panel.overlay").count(), 0, "a click in the note folds it again");
    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    await settle();
    assert.equal(await page.locator('.panel.overlay[aria-label="Links"]').count(), 1, "Ctrl Alt B: over the note");
    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    await settle();
    assert.equal(await page.locator(".panel.overlay").count(), 0, "Ctrl Alt B again: folded");
    await page.keyboard.press("ControlOrMeta+Alt+KeyB");
    await settle();
    await page.keyboard.press("Escape");
    await settle();
    assert.equal(await page.locator(".panel.overlay").count(), 0, "Esc in the note folds it");

    // 480: both folded; Files opened again lies over the note, Esc folds it
    await size(480);
    await page.getByRole("button", { name: "Show Files" }).click();
    await settle();
    assert.equal(
      await page.locator('.panel.overlay[aria-label="Files"]').count(),
      1,
      "at 480 Files opens over the note",
    );
    assert.deepEqual(await past(page), [], "the Files card stays in the window");
    await shot("overlay-480");
    await page.keyboard.press("Escape");
    await settle();
    assert.equal(await page.locator(".panel.overlay").count(), 0, "Esc in the card folds it");

    // focus mode at 480 folds both, and gives them back as they were
    await inNote();
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    await settle();
    await shot("focus-480");
    let f = await cards(page);
    assert.ok(slim(f.files) && slim(f.links), "focus mode at 480: Files and Links folded");
    assert.deepEqual(await past(page), [], "focus mode at 480: nothing past the edge");
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    await settle();

    // wide again: the layout the user had, both docked
    await size(1280);
    f = await cards(page);
    assert.ok(!slim(f.files) && !slim(f.links), `wide again, Files and Links docked (${JSON.stringify(f)})`);
  } finally {
    await close();
  }
});
