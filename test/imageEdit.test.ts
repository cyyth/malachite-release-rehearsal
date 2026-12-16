// Editing a picture in Malachite with the kit's image editor (paperboat-ui, malachite#442's pin): Edit opens it, the pen
// and the crop are saved into the file (the original goes to the trash), and the editor's keys are its own: a letter
// picks a tool, Ctrl Z takes back the stroke, Ctrl S saves, and none of them reaches the note behind. Needs the build and
// a Chrome. PB_SHOTS=<dir> saves screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { END, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";
import { png } from "./png.ts";

const NOTE = "# Pictures\n\n![[pics/rig.png|The rig]]\n";

/** Draws along the picture on the editor's stage, from one point to the next, as fractions of the picture. */
async function drag(page: Page, pts: [number, number][]) {
  const b = (await page.locator(".shot-image").boundingBox())!;
  const at = ([fx, fy]: [number, number]) => ({ x: b.x + fx * b.width, y: b.y + fy * b.height });
  await page.mouse.move(at(pts[0]).x, at(pts[0]).y);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(at(p).x, at(p).y, { steps: 6 });
  await page.mouse.up();
}

/** The picture file's size and one pixel, as the browser decodes it. */
const look = (page: Page, rel: string, x: number, y: number) =>
  page.evaluate(
    async ([u, px, py]) => {
      const bmp = await createImageBitmap(await (await fetch(u as string, { cache: "reload" })).blob());
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, px: [...g.getImageData(px as number, py as number, 1, 1).data] };
    },
    [`/api/raw?path=${encodeURIComponent(rel)}`, x, y],
  );

test("Edit opens the picture editor; the pen and the crop are saved to the file; its keys stay its own", {
  skip,
  timeout: 150_000,
}, async () => {
  const tmp = tempDir("malachite-imgedit-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_imgedit", name: "Pictures" }),
    file = path.join(hub, "pics", "rig.png"),
    note = path.join(hub, "pictures.md"),
    shots = process.env.PB_SHOTS;
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, png(600, 400, [204, 51, 51]));
  fs.writeFileSync(note, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=pictures.md&mode=blocks`);
    const figure = page.locator(".pm-doc figure.media").first();
    await figure.waitFor({ timeout: 15_000 });
    // a typed word the note's own undo would take back: it must survive the editor's Ctrl Z
    await page.locator(".pm-doc h1").click();
    await page.keyboard.press(END);
    await page.keyboard.type(" kept");
    const typed = NOTE.replace("# Pictures", "# Pictures kept");
    await waitForFile(note, typed);
    await figure.hover();
    await figure.getByRole("button", { name: "Edit (crop, rotate)" }).click();
    const editor = page.locator(".pb-imgedit");
    await editor.waitFor({ timeout: 15_000 });
    await page.locator(".shot-image svg image").first().waitFor({ state: "attached" });
    assert.equal(await editor.getAttribute("aria-label"), "Edit rig.png");

    // the window's keys stay clear: a letter picks the editor's tool, and the note behind is as it was
    await page.keyboard.press("p");
    assert.equal(
      await page.locator(".shot-tool", { hasText: "Pen" }).first().getAttribute("aria-pressed"),
      "true",
      "P picks the pen",
    );
    await page.getByRole("button", { name: "Large pen" }).click();
    // the pen's colour key opens the kit's wheel; gold is one of its ready colours, and Escape closes the panel only
    await page.getByRole("button", { name: /^Colour #/ }).click();
    await page.getByRole("button", { name: "Gold", exact: true }).click();
    await page.keyboard.press("Escape");
    await editor.waitFor();
    await drag(page, [
      [0.2, 0.5],
      [0.5, 0.5],
      [0.8, 0.5],
    ]);
    assert.equal(await page.locator(".shot-mark").count(), 1, "one stroke, one mark");
    // Ctrl Z is the editor's: it takes the stroke back and does not undo the note
    await page.keyboard.press("Control+z");
    assert.equal(await page.locator(".shot-mark").count(), 0, "the stroke is taken back");
    await drag(page, [
      [0.2, 0.5],
      [0.5, 0.5],
      [0.8, 0.5],
    ]);
    assert.equal(await page.locator(".shot-mark").count(), 1);
    if (shots) await page.screenshot({ path: path.join(shots, "image-editor-pen-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: path.join(shots, "image-editor-pen-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });
    // Ctrl S saves the picture over the file: the stroke is in its pixels, at its size
    await page.keyboard.press("Control+s");
    await editor.waitFor({ state: "detached", timeout: 15_000 });
    const after = await look(page, "pics/rig.png", 300, 200);
    assert.deepEqual([after.w, after.h], [600, 400], "the file keeps its size");
    assert.ok(after.px[0] > 150 && after.px[1] > 120 && after.px[2] < 90, `gold on the stroke: ${after.px}`);
    assert.deepEqual((await look(page, "pics/rig.png", 20, 20)).px.slice(0, 3), [204, 51, 51], "and none elsewhere");
    assert.equal(
      fs.readFileSync(note, "utf8"),
      typed,
      "the note is as it was: the editor's Ctrl Z and Ctrl S were its own",
    );

    // the crop: its box dragged on the picture, Save: the file is smaller
    await figure.hover();
    await figure.getByRole("button", { name: "Edit (crop, rotate)" }).click();
    await editor.waitFor();
    await page.locator(".shot-image svg image").first().waitFor({ state: "attached" });
    await page.locator(".shot-tool", { hasText: "Crop" }).click();
    await drag(page, [
      [0.1, 0.1],
      [0.6, 0.6],
    ]);
    await page.locator(".pb-imgedit-foot button", { hasText: /^Save$/ }).click();
    await editor.waitFor({ state: "detached", timeout: 15_000 });
    const cropped = await look(page, "pics/rig.png", 5, 5);
    assert.ok(cropped.w < 600 && cropped.h < 400, `the file is cropped: ${cropped.w} × ${cropped.h}`);
    assert.deepEqual(errors, [], "no script error");
  } finally {
    await close();
  }
});
