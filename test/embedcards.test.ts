// End to end in a browser: an embed of a note, a section of it, a CSV and a Modelica file, drawn
// read-only; their links stay links. Needs the built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps
// screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { skip, startApp, tempDir } from "./browser.ts";

const FILES: Record<string, string> = {
  "a.md":
    "# Report\n\nSee [[e1#Result]] and [[runs/run.csv]].\n\n![[e1#result]]\n\n![[e1]]\n\n![[e1#Nope]]\n\n![[runs/run.csv]]\n\n![names](runs/names.csv)\n\n![[model/Rig.mo]]\n\n![[runs/big.csv]]\n\n![[model/Big.mo]]\n\n![[runs/huge.csv]]\n",
  "e1.md":
    "---\nid: n_e1\n---\n# E1 on the rig\n\nThe baseline.\n\n## Result\n\nIt **held**, see [[a]].\n\n![[fit.py]]\n\n## Next\n\nE2.\n",
  "fit.py": "print(1)\n",
  "runs/run.csv": "t,theta,alpha\n0,0,0\n0.1,1.5,0.2\n0.2,2.8,0.1\n0.3,3.2,-0.1\n",
  "runs/names.csv": "name,role\nada,bench\nbo,model\n",
  "runs/big.csv": "t,x\n" + "0.1,2.5\n".repeat(150_000),
  "runs/huge.csv": "x".repeat(12_345_678), // 12.3 MB: the size in the kit's steps
  "model/Big.mo": "model Big\n" + "  Real x;\n".repeat(120_000) + "end Big;\n",
  "model/Rig.mo": 'within Furuta;\nmodel Rig "The rig as the lab has it"\n  model Arm end Arm;\nend Rig;\n',
};

test("embeds: a note's section, a note, a heading it hasn't, a CSV's plot and rows, a Modelica class; links stay links", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-embeds-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    bin = path.join(tmp, "paperboat");
  for (const [f, t] of Object.entries({
    ".paperboat/hub.toml": 'id = "h_embedstest"\nname = "embeds"\nschema = 3\n',
    ...FILES,
  })) {
    fs.mkdirSync(path.dirname(path.join(hub, f)), { recursive: true });
    fs.writeFileSync(path.join(hub, f), t);
  }
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncase "$1 $2" in\n  "app list") echo '[{"name":"articula","label":"Articula","installed":true,"opens":["mo","fmu"]}]';;\n  *) echo '[]';;\nesac\n`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const raws: string[] = []; // every file the page fetched
    page.on("request", (r) => {
      if (r.url().includes("/api/raw")) raws.push(decodeURIComponent(r.url()));
    });
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^a\.md/ }).click();
    await page.locator(".pm-doc > h1", { hasText: "Report" }).waitFor();
    const card = (name: string) => page.getByRole("group", { name: `Embed ${name}`, exact: true });
    const shoot = async (name: string, which: string) => {
      if (!shots) return;
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await card(name).screenshot({ path: path.join(shots, `embeds-${which}-${scheme}.png`) });
      }
    };

    // a section: its heading (any case) down to the next as high; its own embeds are links, not cards
    const sec = card("e1.md#result");
    await sec.locator(".notebody").waitFor();
    assert.match(await sec.locator(".chd").innerText(), /E1 on the rig\s*›\s*result\s*note/);
    assert.equal(
      (await sec.locator(".notebody").innerText()).replace(/\s+/g, " ").trim(),
      "Result It held, see a. fit.py",
    );
    assert.equal(await sec.locator(".runcard").count(), 0, "no run card inside an embedded note");
    await shoot("e1.md#result", "section");
    // the whole note, without its properties
    assert.match(
      await card("e1.md").locator(".notebody").innerText(),
      /^E1 on the rig[\s\S]*The baseline[\s\S]*Next\s+E2\.$/,
    );
    // a heading it hasn't: says so, lists them
    assert.match(
      await card("e1.md#Nope").innerText(),
      /e1\.md has no heading “Nope”\. It has:[\s\S]*E1 on the rig #[\s\S]*Result ##[\s\S]*Next ##/,
    );
    // a link inside opens its note
    await sec.locator(".notebody a.wl").first().click();
    await page.locator(".crumb").getByText("a.md").waitFor();
    await page.getByRole("treeitem", { name: /^a\.md/ }).click();
    await page.locator(".pm-doc > h1", { hasText: "Report" }).waitFor();

    // a CSV: numbers plot; names show their first rows
    await card("runs/run.csv").locator(".csvplot canvas, .csvplot svg").first().waitFor();
    assert.match(await card("runs/run.csv").locator(".chd").innerText(), /4 rows · 3 columns/);
    await shoot("runs/run.csv", "csv");
    assert.deepEqual(await card("runs/names.csv").locator("td").allInnerTexts(), ["ada", "bench", "bo", "model"]);
    // the kit's .table, as wide as its columns: a small file's two columns stay together
    const [tw, cw] = await card("runs/names.csv").evaluate((c) => [
      c.querySelector("table")!.getBoundingClientRect().width,
      c.getBoundingClientRect().width,
    ]);
    assert.ok(tw < cw / 2, `the table is ${tw}px in a ${cw}px card`);
    await shoot("runs/names.csv", "csv-rows");

    // over 1 MB: named, never fetched or read
    for (const f of ["runs/big.csv", "model/Big.mo"])
      assert.match(
        await card(f).innerText(),
        new RegExp(`${f.replace(".", "\\.")} is 1\\.\\d MB; an embed reads files up to 1 MB`),
      );
    assert.match(
      await card("runs/huge.csv").innerText(),
      /runs\/huge\.csv is 12 MB; an embed reads files up to 1 MB/,
      "the kit's formatBytes: 12 MB, not 12.3 MB",
    );
    assert.deepEqual(
      raws.filter((u) => /big\.csv|Big\.mo|huge\.csv/.test(u)),
      [],
      "the big files aren't fetched",
    );

    // a Modelica class: its name in its package, its description, the classes inside, Open in Articula
    const mo = card("model/Rig.mo");
    assert.match(
      await mo.innerText(),
      /model[\s\S]*Furuta\.Rig[\s\S]*The rig as the lab has it[\s\S]*Classes Arm model/,
    );
    await mo.getByRole("button", { name: "Open in Articula" }).waitFor();
    await shoot("model/Rig.mo", "modelica");

    // the links stay links, the part in their text
    assert.deepEqual(await page.locator(".pm-doc p .cm-lp-wiki").allInnerTexts(), ["e1 › Result", "runs/run.csv"]);
  } catch (e) {
    if (shots)
      for (const [i, c] of browser.contexts().entries())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, `embeds-failed-${i}.png`) }).catch(() => {});
    throw e;
  } finally {
    await close();
  }
});
