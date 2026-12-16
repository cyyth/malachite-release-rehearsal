// A CSV's plot in the reader takes its card's width (malachite#372): at 480 px the page doesn't scroll sideways and the
// plot ends inside its card, in Read mode. Needs the build and a Chrome.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";
import { shoot } from "./shots.ts";

test("Read mode: a CSV's plot fits its card, 480 px and wide", { skip, timeout: 90_000 }, async () => {
  const tmp = tempDir("malachite-plot-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_plot", name: "Plot hub" });
  fs.mkdirSync(path.join(hub, "runs"));
  fs.writeFileSync(path.join(hub, "runs", "run.csv"), "t,theta,alpha\n0,0,0\n0.1,1.5,0.2\n0.2,2.8,0.1\n0.3,3.2,-0.1\n");
  fs.writeFileSync(path.join(hub, "index.md"), "# Plots\n\n![[runs/run.csv]]\n\nAfter.\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    for (const width of [480, 900, 1280]) {
      const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
      await page.goto(`${url}reader/`);
      await page.locator("svg.rd-plot").waitFor({ timeout: 15_000 });
      const m = await page.evaluate(() => {
        const svg = document.querySelector("svg.rd-plot") as SVGElement;
        const card = svg.closest(".embedcard") as HTMLElement;
        const body = document.querySelector(".pb-reader-body") ?? document.documentElement;
        const s = svg.getBoundingClientRect(),
          c = card.getBoundingClientRect();
        return { svg: [s.left, s.right], card: [c.left, c.right], body: [body.scrollWidth, body.clientWidth] };
      });
      await shoot(page, `plot-${width}`);
      assert.ok(m.svg[1] <= m.card[1] + 1, `${width}: the plot ends inside its card ${m.svg} ${m.card}`);
      assert.ok(m.body[0] <= m.body[1], `${width}: the page doesn't scroll sideways ${m.body}`);
    }
  } finally {
    await close();
  }
});
