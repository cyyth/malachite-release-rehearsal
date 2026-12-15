// Three steps fits its drawing to the canvas: on a narrow canvas (Files and Links open, a 1200px window) Plan, Do and
// Check are all inside it (malachite#460). Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { END, skip, startApp, tempDir } from "./browser.ts";

async function openIn(page: Page, folder: RegExp, file: RegExp) {
  await page.getByRole("treeitem", { name: folder }).first().waitFor();
  await page.waitForTimeout(300);
  if (!(await page.getByRole("treeitem", { name: file }).first().isVisible()))
    await page.getByRole("treeitem", { name: folder }).first().click();
  await page.getByRole("treeitem", { name: file }).first().click();
}

test("Three steps fits Plan, Do and Check inside a narrow canvas", { skip, timeout: 120_000 }, async () => {
  const tmp = tempDir("malachite-dgfit-"),
    hub = path.join(tmp, "hub");
  for (const [f, text] of Object.entries({
    ".malachite/hub.toml": 'id = "h_dgfit"\nname = "dgfit"\nschema = 3\n',
    "notes/tank.md": "# Tank\n\nThe steps, in order.\n\nEnd.\n",
  })) {
    fs.mkdirSync(path.dirname(path.join(hub, f)), { recursive: true });
    fs.writeFileSync(path.join(hub, f), text);
  }
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await openIn(page, /^notes/, /^tank/);
    const line = page.locator(".pm-doc p", { hasText: "The steps, in order." });
    await line.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("diagram");
    await page.keyboard.press("Enter");
    const surf = page.locator(".pm-embed .dg-surf");
    // the first frame the three boxes are painted in: each already inside the canvas (no fit after a timer)
    await page.evaluate(() => {
      const w = window as unknown as { firstFrame?: string };
      const look = () => {
        const canvas = document.querySelector(".pm-embed .dg-canvas")?.getBoundingClientRect();
        const ns = [...document.querySelectorAll<HTMLElement>(".pm-embed .dg-n")];
        if (canvas && ns.length === 3) {
          const out = ns
            .map((n) => [n.textContent, n.getBoundingClientRect()] as const)
            .filter(([, b]) => b.left < canvas.left || b.right > canvas.right)
            .map(([t, b]) => `${t} at ${Math.round(b.left)}..${Math.round(b.right)}`);
          w.firstFrame = out.length ? `${out.join(", ")}; canvas ${canvas.left}..${canvas.right}` : "";
        } else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await surf.getByRole("button", { name: "Three steps" }).click();
    await page.waitForFunction(() => (window as unknown as { firstFrame?: string }).firstFrame !== undefined);
    const first = await page.evaluate(() => (window as unknown as { firstFrame?: string }).firstFrame);
    assert.equal(first, "", "every box inside the canvas from the first frame");
    // and still there once it settles: nothing fits it again around one box
    await page.waitForTimeout(800);
    const canvas = (await surf.locator(".dg-canvas").boundingBox())!;
    for (const t of ["Plan", "Do", "Check"]) {
      const b = (await surf.locator(".dg-n", { hasText: t }).boundingBox())!;
      assert.ok(b.x >= canvas.x && b.x + b.width <= canvas.x + canvas.width, `${t} still inside the canvas`);
    }
    assert.deepEqual(errors, [], "no error in the page");
  } finally {
    await close();
  }
});
