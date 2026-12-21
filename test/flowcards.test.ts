// End to end in a browser: a note's `![[x.psf]]` and `![[x.pst]]` draw the flow read-only: its
// blocks by type and id, a part by `#name` with a breadcrumb and stubs, a name that isn't there listing the parts,
// a damaged file in Simplicial's words, a station package with its starter flow, a subsystem file (.pss) as its block
// with its parameters, Expand for its inside; a link names its part; Open in
// Simplicial; an example offers Copy. Needs the built page and a Chrome, as keys.test.ts.
// PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { zip } from "./fakes.ts";
import { skip, startApp, tempDir } from "./browser.ts";

const write = (root: string, files: Record<string, string | Buffer>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
// a recipe as a Step flow: a frame of pours, a subsystem of two blocks, a story; a monitor beside it
const MIX = {
  paperboat: 1,
  station: { name: "barista", version: "0.2.0", path: "../stations/bar.pst" },
  overrides: { objects: { bar: { props: { volume: 0.25 } } } },
  flow: {
    flow: "step",
    nodes: [
      { id: "start-1", type: "start", pos: [0, 0] },
      { id: "pour-1", type: "dispense", pos: [200, 0] },
      { id: "pour-2", type: "dispense", pos: [400, 0] },
      { id: "shake", type: "shake_chill", pos: [600, 0] },
      { id: "ice", type: "constant", pos: [600, 120] },
      { id: "serve", type: "serve", pos: [800, 0] },
      { id: "cup", type: "cup_sensor", pos: [0, 200] },
      { id: "show", type: "display", pos: [200, 200] },
    ],
    edges: [
      { from: ["start-1", "next"], to: ["pour-1", "in"] },
      { from: ["pour-1", "next"], to: ["pour-2", "in"] },
      { from: ["pour-2", "next"], to: ["shake", "in"] },
      { from: ["ice", "y"], to: ["shake", "ice"] },
      { from: ["shake", "next"], to: ["serve", "in"] },
      { from: ["cup", "fill_ml"], to: ["show", "in"] },
    ],
    groups: [
      { id: "pour", kind: "visual", label: "Pour Base", nodes: ["pour-1", "pour-2"] },
      { id: "mix", kind: "subsystem", label: "Shake & Chill", nodes: ["shake", "ice"] },
      { id: "s1", kind: "story", label: "Serve", nodes: ["serve"], params: { seconds: 2 } },
    ],
  },
};
const DESCRIPTOR = `domain = "barista"\nimport = ["base", "step"]\n[station]\nobjects = [{ id = "bar", type = "barista" }]\n[graph]\nnodes = [\n  { id = "start-1", type = "start", pos = [0, 0] },\n  { id = "pour-1", type = "dispense", pos = [200, 0] },\n]\nedges = [{ from = ["start-1", "next"], to = ["pour-1", "in"] }]\n`;
const FILES = {
  "a.md":
    "# Bar\n\nThe mixer is [[flows/mix.psf#Shake & Chill]].\n\n![[flows/mix.psf]]\n\n![[flows/mix.psf#shake & chill]]\n\n![[flows/mix.psf#Nope]]\n\n![[flows/broken.psf]]\n\n![[stations/bar.pst]]\n\n![the big one](flows/big.psf)\n\n![[flows/huge.psf]]\n\n![[parts/pid.pss]]\n",
  "parts/pid.pss": JSON.stringify(
    {
      paperboat: 1,
      kind: "subsystem",
      name: "pid",
      version: "0.1.0",
      label: "PID",
      toolkits: [{ name: "control", version: "^0.3.1" }],
      params: [
        { name: "kp", type: "number", label: "Gain", value: 2.4, min: 0, max: 50, group: "Controller" },
        { name: "ti", type: "number", value: 1, unit: "s", group: "Controller" },
        { name: "mode", type: "enum", value: "fast", options: ["slow", "fast"] },
      ],
      flow: {
        nodes: [
          { id: "in1", type: "inport", params: { name: "error" }, pos: [0, 0] },
          { id: "k", type: "pid", params: { kp: { var: "kp" } }, pos: [120, 0] },
          { id: "out1", type: "outport", pos: [240, 0] },
        ],
        edges: [
          { from: ["in1", "y"], to: ["k", "u"] },
          { from: ["k", "y"], to: ["out1", "u"] },
        ],
      },
    },
    null,
    2,
  ),
  "flows/mix.psf": JSON.stringify(MIX, null, 2),
  "flows/broken.psf": JSON.stringify({
    paperboat: 1,
    station: { name: "barista" },
    flow: { nodes: [{ id: "a", type: "t" }, { id: "b" }], edges: [] },
  }),
  "flows/huge.psf": "x".repeat(12_345_678), // 12.3 MB: the size in the kit's steps
  "flows/big.psf": JSON.stringify({ ...MIX, pad: "x".repeat(1_100_000) }),
  "stations/bar.pst": zip({
    "PACKAGE.json": JSON.stringify({ format: 0, name: "barista", version: "0.2.0", language: "python" }),
    "descriptor.toml": DESCRIPTOR,
  }),
};

test("flow cards: a .psf, a part, a missing part, a damaged file, a .pst; the link; Open in Simplicial; an example", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-flows-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    bin = path.join(tmp, "paperboat");
  write(hub, { ".paperboat/hub.toml": 'id = "h_flowstest"\nname = "flows"\nschema = 3\n', ...FILES });
  const ex = path.join(tmp, "examples", "malachite", "bar");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Bar"\n',
    ".paperboat/hub.toml": 'id = "h_flowsexample"\nname = "bar"\nschema = 3\n',
    ...FILES,
  });
  const examples = JSON.stringify([
    { app: "malachite", id: "malachite/bar", name: "Bar", path: ex, root: path.join(tmp, "examples") },
  ]);
  // Simplicial installed; `app open` answers where its window is
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncase "$1 $2" in\n  "app list") echo '[{"name":"simplicial","label":"Simplicial","installed":true,"opens":["psf","pst"]}]';;\n  "app open") echo '{"url":"about:blank"}';;\n  *) echo '${examples}';;\nesac\n`,
    { mode: 0o755 },
  );

  const { browser, url, close } = await startApp(hub, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const raws: string[] = []; // every file the pages fetched
    const open = async (): Promise<Page> => {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
      page.on("request", (r) => {
        if (r.url().includes("/api/raw")) raws.push(decodeURIComponent(r.url()));
      });
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a\.md/ }).click();
      await page.locator(".pm-doc").waitFor();
      return page;
    };
    const card = (page: Page, name: string) => page.getByRole("group", { name: `Flow ${name}`, exact: true });
    const blocks = async (page: Page, name: string) =>
      (
        await card(page, name)
          .locator(".fp-block")
          .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))
      ).sort();
    const shoot = async (page: Page, name: string, which: string) => {
      if (!shots) return;
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await card(page, name).screenshot({ path: path.join(shots, `flowcards-${which}-${scheme}.png`) });
      }
    };

    const one = await open();
    // the whole flow: each block by its id and full type, the subsystem and the story as one block each
    await card(one, "flows/mix.psf").locator(".fp-block").first().waitFor();
    assert.deepEqual(await blocks(one, "flows/mix.psf"), [
      "Serve: story",
      "Shake & Chill: subsystem",
      "cup: cup_sensor",
      "pour-1: dispense",
      "pour-2: dispense",
      "show: display",
      "start-1: start",
    ]);
    assert.match(
      await card(one, "flows/mix.psf").innerText(),
      /step flow[\s\S]*Pour Base[\s\S]*on barista 0\.2\.0 · 8 blocks · 6 wires · sets bar\.volume = 0\.25 · read-only/,
    );
    assert.equal(
      await card(one, "flows/mix.psf").locator(".fp-wires .fp-step").count(),
      4,
      "the step wires drawn as steps",
    );
    await shoot(one, "flows/mix.psf", "flow");

    // a part, by its label in any case: its blocks, a breadcrumb, the wires to the rest as stubs
    const part = card(one, "flows/mix.psf#shake & chill");
    assert.deepEqual(await blocks(one, "flows/mix.psf#shake & chill"), ["ice: constant", "shake: shake_chill"]);
    assert.match(await part.locator(".chd").innerText(), /mix\.psf\s*›\s*Shake & Chill\s*subsystem/);
    assert.deepEqual(await part.locator(".fp-stub").allInnerTexts(), ["pour-2.next", "Serve.in"]);
    await shoot(one, "flows/mix.psf#shake & chill", "part");

    // a name the file doesn't have: it says so and lists what it has
    const nope = card(one, "flows/mix.psf#Nope");
    assert.match(await nope.innerText(), /flows\/mix\.psf has no group, subsystem or story called “Nope”\. It has:/);
    assert.deepEqual(await nope.locator(".fnames li").allInnerTexts(), [
      "Pour Base frame · #Pour Base",
      "Shake & Chill subsystem · #Shake & Chill",
      "Serve story · #Serve",
    ]);
    await shoot(one, "flows/mix.psf#Nope", "notfound");

    // damaged: Simplicial's own words (the kit's parseFlow)
    assert.match(
      await card(one, "flows/broken.psf").innerText(),
      /can't read[\s\S]*Can't draw flows\/broken\.psf: it is damaged: flow\.nodes\[1\] needs an id and a type\./,
    );
    await shoot(one, "flows/broken.psf", "damaged");

    // a station package: what it holds and its starter flow
    const pst = card(one, "stations/bar.pst");
    await pst.locator(".fp-block").first().waitFor();
    assert.match(
      await pst.innerText(),
      /station[\s\S]*barista 0\.2\.0 python[\s\S]*Objects bar barista[\s\S]*Toolkits base, step[\s\S]*its starter flow/,
    );
    assert.deepEqual(await blocks(one, "stations/bar.pst"), ["pour-1: dispense", "start-1: start"]);
    await shoot(one, "stations/bar.pst", "station");

    // ![](x.psf) draws a card as ![[x.psf]] does; one over 1 MB says so and is never fetched
    assert.match(
      await card(one, "flows/big.psf").innerText(),
      /can't read[\s\S]*it is 1\.1 MB; a note draws flow files up to 1 MB/,
    );
    assert.equal(raws.filter((u) => u.includes("big.psf")).length, 0, "the big flow file isn't fetched");
    assert.match(
      await card(one, "flows/huge.psf").innerText(),
      /it is 12 MB; a note draws flow files up to 1 MB/,
      "the kit's formatBytes: 12 MB, not 12.3 MB",
    );

    // a subsystem file: its block with its ports and its parameters; Expand draws its inside
    const pss = card(one, "parts/pid.pss");
    await pss.locator(".fp-subsystem").waitFor();
    assert.match(await pss.locator(".chd").innerText(), /subsystem · 0\.1\.0/);
    assert.deepEqual(
      [
        await pss.locator(".fp-subsystem-ports.fp-in li").allInnerTexts(),
        await pss.locator(".fp-subsystem-ports.fp-out li").allInnerTexts(),
      ],
      [["error"], ["Out 1"]],
    );
    assert.deepEqual(
      await pss
        .locator(".pss-mask tr")
        .evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent))),
      [["Controller"], ["Gain kp", "2.4", "0 … 50"], ["ti", "1 s", ""], ["mode", "fast", "slow · fast"]],
    );
    // the kit's .table, dense: hairlines under the rows, never the note's Markdown grid round each cell
    assert.deepEqual(
      await pss
        .locator(".pss-mask th")
        .first()
        .evaluate((th) => [getComputedStyle(th).borderTopWidth, getComputedStyle(th).borderBottomWidth]),
      ["0px", "1px"],
    );
    assert.match(await pss.locator(".ofoot").innerText(), /3 blocks inside · needs control \^0\.3\.1 · read-only/);
    // its names start where the card's foot does, not a cell's padding further in
    const left = async (sel: string) =>
      pss
        .locator(sel)
        .first()
        .evaluate((e) => {
          const r = document.createRange();
          r.selectNodeContents(e);
          return Math.round(r.getBoundingClientRect().left);
        });
    assert.equal(await left(".pss-mask td"), await left(".ofoot"));
    assert.equal(await left(".pss-mask th"), await left(".ofoot"));
    await shoot(one, "parts/pid.pss", "subsystem-block");
    await pss.getByRole("button", { name: "Expand" }).click();
    assert.deepEqual(await blocks(one, "parts/pid.pss"), ["in1: inport", "k: pid", "out1: outport"]);
    await shoot(one, "parts/pid.pss", "subsystem-inside");
    await pss.getByRole("button", { name: "Collapse" }).click();
    await pss.locator(".fp-subsystem").waitFor();

    // a link stays a link and names its part
    assert.equal(await one.locator(".pm-doc .cm-lp-wiki").first().innerText(), "flows/mix.psf › Shake & Chill");

    // zoom: the keys change the scale, Fit goes back
    const zoom = card(one, "flows/mix.psf").locator(".fp-zoom");
    const fitted = await zoom.innerText();
    await card(one, "flows/mix.psf").getByRole("button", { name: "Zoom in" }).click();
    assert.notEqual(await zoom.innerText(), fitted);
    await card(one, "flows/mix.psf").getByRole("button", { name: "Fit" }).click();
    assert.equal(await zoom.innerText(), fitted);

    // Open in Simplicial opens the file in it, on this hub
    const asked = one.waitForRequest((r) => r.url().endsWith("/api/apps/open"));
    await card(one, "flows/mix.psf").getByRole("button", { name: "Open in Simplicial" }).click();
    assert.deepEqual(JSON.parse((await asked).postData()!), { app: "simplicial", path: "flows/mix.psf", copy: false });

    // an example: read-only; Open in Simplicial opens it there as the example, Copy to Simplicial
    // gives a copy to change
    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(r.status, 200, await r.text());
    const two = await open();
    await two.getByRole("note", { name: "Bar: an example" }).waitFor({ timeout: 5000 });
    await card(two, "flows/mix.psf").getByRole("button", { name: "Copy to Simplicial" }).waitFor();
    assert.equal(await card(two, "flows/mix.psf").getByRole("button", { name: "Open in Simplicial" }).count(), 1);
  } catch (e) {
    if (shots)
      for (const [i, c] of browser.contexts().entries())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, `flowcards-failed-${i}.png`) }).catch(() => {});
    throw e;
  } finally {
    await close();
  }
});
