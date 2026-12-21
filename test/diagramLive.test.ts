// End to end in a browser: a note's quick diagram. '/' Diagram opens the surface under the line:
// Esc on an empty one writes nothing; Three steps, a box typed, an arrow from a port, align and Ctrl Z, Done writes
// diagrams/<note>-1.diagram.svg (byte-stable, a picture any browser draws) and one image line. Edit on the figure
// opens it again. A Mermaid fence converts to a drawing. The .diagram.svg opened from the tree is the editor; a plain
// SVG is a picture. A note moved takes its diagram along. An example's diagram opens view-only. Needs the built page
// and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { fromSvg, toSvg } from "../shared/diagram.ts";
import { END, tempDir, skip, startApp } from "./browser.ts";

const MERMAID =
  "```mermaid\nflowchart LR\n  Z[Zero check] --> F[Fill]\n  F --> C{Overshoot?}\n  C -- yes --> N[Next step]\n  C -- no --> F\n```";
const NOTE = `# Tank\n\nThe steps, in order.\n\nAfter.\n\n${MERMAID}\n\nEnd.\n`;
const PLAIN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="teal"/></svg>\n';
// a diagram whose metadata a bad merge broke: still a picture, but no drawing Malachite can read
const BROKEN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><metadata id="malachite-diagram">{"shapes":[<<<<<<< ours</metadata><rect width="40" height="40" fill="teal"/></svg>\n';
const DIA = toSvg({
  shapes: [
    { id: "n1", kind: "box", x: 0, y: 0, w: 120, h: 44, text: "Fill" },
    { id: "n2", kind: "box", x: 176, y: 0, w: 120, h: 44, text: "Hold" },
  ],
  arrows: [{ from: "n1", to: "n2", text: "" }],
});
const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};

test("a quick diagram: drawn on a line, kept as a .diagram.svg beside the note, edited again; Mermaid converts; an example's is view-only", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-diagram-");
  const hub = path.join(tmp, "hub"),
    conf = path.join(tmp, "config"),
    shots = process.env.PB_SHOTS;
  write(hub, {
    ".paperboat/hub.toml": 'id = "h_diagramtest"\nname = "diagrams"\nschema = 3\n',
    "notes/tank.md": NOTE,
    "pic.svg": PLAIN,
    "notes/broken.md": "# Broken\n\n![Merged badly](diagrams/broken-1.diagram.svg)\n",
    "notes/diagrams/broken-1.diagram.svg": BROKEN,
    "notes/Tank run (v2).md": `# Run\n\n${MERMAID}\n`,
  });
  const ex = path.join(tmp, "examples", "malachite", "lab"),
    bin = path.join(tmp, "paperboat");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n',
    ".paperboat/hub.toml": 'id = "h_diagramexample"\nname = "lab"\nschema = 3\n',
    "flow.md": "# Flow\n\n![The flow](diagrams/flow-1.diagram.svg)\n",
    "diagrams/flow-1.diagram.svg": DIA,
  });
  fs.writeFileSync(
    bin,
    `#!/bin/sh\necho '${JSON.stringify([{ app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") }])}'\n`,
    { mode: 0o755 },
  );

  const { browser, url, close } = await startApp(hub, { tmp, config: conf, bin });
  const note = path.join(hub, "notes", "tank.md"),
    svg1 = path.join(hub, "notes", "diagrams", "tank-1.diagram.svg");
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
  const shoot = async (page: Page, name: string, el = ".note") => {
    if (!shots) return;
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(300);
      await page
        .locator(el)
        .first()
        .screenshot({ path: path.join(shots, `diagram-${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
  const pageErrors: string[] = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = pageErrors;
    page.on("pageerror", (e) => errors.push(String(e) + "\n" + ((e as Error).stack ?? "")));
    await page.goto(url);
    await openIn(page, /^notes/, /^tank/);
    const line = page.locator(".pm-doc p", { hasText: "The steps, in order." });
    await line.waitFor();
    // '/' Diagram on a new line under it
    const slashDiagram = async (under: typeof line) => {
      await under.click({ position: { x: 4, y: 8 } });
      await page.keyboard.press(END);
      await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      await page.locator(".search.line").waitFor();
      await page.keyboard.type("diagram");
      await page.keyboard.press("Enter");
    };
    const plus = () => slashDiagram(line);

    // '/' Diagram: an empty surface under the line; Esc writes nothing
    await plus();
    const surf = page.locator(".pm-embed .dg-surf");
    await surf.getByText("Start a diagram").waitFor();
    assert.equal(await surf.getByRole("button", { name: /^Done/ }).count(), 0, "nothing drawn: Cancel, not Done");
    await surf.getByRole("button", { name: /^Cancel/ }).waitFor();
    await shoot(page, "empty");
    await surf.focus();
    await page.keyboard.press("Escape");
    await page.getByText("Nothing drawn").waitFor();
    assert.ok(!fs.existsSync(svg1) && read(note) === NOTE, "nothing written");

    // Three steps, a box typed, an arrow from a port to it, align their tops, Ctrl Z, align again; Done
    await plus();
    await surf.getByRole("button", { name: "Three steps" }).click();
    await surf.locator(".dg-n").nth(2).waitFor();
    const pane = (await surf.locator(".dg-canvas").boundingBox())!;
    await surf.getByRole("button", { name: /^Box/ }).click();
    const check = (await surf.locator(".dg-n", { hasText: "Check" }).boundingBox())!;
    await page.mouse.click(check.x + check.width / 2 + 37, check.y + 140); // under Check, a little off its centre
    await surf.locator("textarea.dg-in").fill("Retune");
    await page.keyboard.press("ControlOrMeta+Enter");
    const node = (t: string) => surf.locator(".dg-n", { hasText: t });
    await node("Retune").waitFor();
    // from Check's bottom port to Retune: the drop near it snaps
    await node("Check").hover();
    const port = (await node("Check").locator(".dg-port.react-flow__handle-bottom").boundingBox())!,
      to = (await node("Retune").boundingBox())!;
    await page.mouse.move(port.x + 4, port.y + 4);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 10, { steps: 8 });
    await page.mouse.up();
    await surf.getByText("4 shapes · 3 arrows").waitFor();
    // the Arrow tool (A): from anywhere on Plan to anywhere on Retune
    await surf.getByRole("button", { name: /^Arrow/ }).click();
    const from = (await node("Plan").boundingBox())!,
      onto = (await node("Retune").boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(onto.x + onto.width / 2 + 20, onto.y + onto.height / 2, { steps: 8 });
    await page.mouse.up();
    await surf.getByText("4 shapes · 4 arrows").waitFor();
    await surf.getByRole("button", { name: /^Select/ }).click();
    await node("Check").click();
    await node("Retune").click({ modifiers: ["Shift"] });
    await page.waitForTimeout(400); // a user's pace: the kit's undo makes changes within 300 ms one step
    await surf.getByRole("button", { name: "Centres" }).click();
    const tops = () =>
      surf.evaluate((s) => [...s.querySelectorAll<HTMLElement>(".react-flow__node")].map((n) => n.style.transform));
    const aligned = await tops();
    await page.waitForTimeout(800); // the kit's undo takes a step once the canvas settles
    await page.mouse.click(pane.x + 20, pane.y + 20); // the canvas clicked: its Ctrl Z, not the note's
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(100);
    assert.notDeepEqual(await tops(), aligned, "Ctrl Z takes the align back");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.waitForTimeout(100);
    assert.deepEqual(await tops(), aligned, "and Ctrl Shift Z does it again");
    await shoot(page, "draw");
    await surf.getByRole("button", { name: /^Done/ }).click();
    await page.getByText("Saved notes/diagrams/tank-1.diagram.svg").waitFor();
    await waitFor(
      () => read(note).includes("The steps, in order.\n\n![Diagram](diagrams/tank-1.diagram.svg)\n"),
      "the image line",
      () => read(note),
    );
    const file = read(svg1),
      d = fromSvg(file)!;
    assert.deepEqual(
      d.shapes.map((s) => s.text),
      ["Plan", "Do", "Check", "Retune"],
    );
    assert.deepEqual(
      d.arrows.map((a) => `${a.from}>${a.to}`),
      ["n1>n2", "n2>n3", "n3>n4", "n1>n4"],
    );
    assert.equal(d.shapes[2].x + d.shapes[2].w / 2, d.shapes[3].x + d.shapes[3].w / 2, "Check and Retune centred");
    assert.ok(d.shapes[3].y > d.shapes[2].y + 60, "Retune under Check");
    assert.equal(toSvg(d), file, "saved and read again, byte for byte");

    // Search finds the note by its diagram's label
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Retune");
    await page.getByRole("option", { name: /Retune.*Tank · in its diagram/ }).waitFor();
    await page.keyboard.press("Escape");

    // the figure: the picture, and Edit opens it again; Done without a change writes the same bytes
    const fig = page.locator(".pm-embed .dg-fig");
    await fig.locator("img").waitFor();
    await waitFor(() => true, "");
    assert.ok(
      await fig.locator("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 100),
      "the picture draws",
    );
    await shoot(page, "figure");
    await fig.getByRole("button", { name: "Edit" }).click();
    const again = page.locator(".pm-embed .dg-surf");
    await again.getByText("4 shapes · 4 arrows").waitFor();
    await again.getByRole("button", { name: /^Done/ }).click();
    await fig.locator("img").waitFor();
    assert.equal(read(svg1), file, "reopened and saved: the same bytes");

    // a shape with several lines: Enter is a new line, the shape grows as it is written, and it is its own
    // height again when the line is gone; Ctrl Enter ends the edit
    await fig.getByRole("button", { name: "Edit" }).click();
    const lines = page.locator(".pm-embed .dg-surf");
    await lines.getByText("4 shapes · 4 arrows").waitFor();
    const plan = lines.locator(".dg-n").first();
    await plan.dblclick();
    const typing = lines.locator("textarea.dg-in");
    await typing.waitFor();
    const before = (await plan.boundingBox())!;
    await typing.fill("Line one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Line two");
    await page.waitForTimeout(200);
    const grown = (await plan.boundingBox())!;
    assert.ok(grown.height > before.height + 8, `the shape grew: ${grown.height} from ${before.height}`);
    const bottom = (await plan.locator(".dg-port.react-flow__handle-bottom").boundingBox())!;
    assert.ok(
      Math.abs(bottom.y + bottom.height / 2 - (grown.y + grown.height)) < 3,
      "the bottom port follows the shape",
    );
    for (let i = 0; i < 9; i++) await page.keyboard.press("Backspace"); // the line and its text
    await page.waitForTimeout(200);
    const back = (await plan.boundingBox())!;
    assert.ok(Math.abs(back.height - before.height) < 2, `the shape shrank back: ${back.height}`);
    await page.keyboard.press("Enter");
    await page.keyboard.type("Line two");
    await page.waitForTimeout(200);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.waitForTimeout(200);
    const taller = (await plan.boundingBox())!;
    assert.ok(taller.height > before.height + 8, "the shape is taller");
    await lines.getByRole("button", { name: /^Done/ }).click();
    await page.getByText("Saved notes/diagrams/tank-1.diagram.svg").last().waitFor();
    await waitFor(() => fromSvg(read(svg1))?.shapes[0]?.text === "Line one\nLine two", "the lines saved");
    const lines2 = fromSvg(read(svg1))!;
    assert.equal(lines2.shapes[0].h, 56, "the shape saved taller");
    assert.equal(toSvg(lines2), read(svg1), "saved and read again, byte for byte");
    await fig.locator("img").waitFor();

    // the file as any viewer draws it, outside Malachite: an <img> of its bytes, light and dark
    const bare = await (await browser.newContext()).newPage();
    await bare.setContent(
      `<body style="margin:0;background:Canvas"><img src="data:image/svg+xml;base64,${Buffer.from(file).toString("base64")}"></body>`,
    );
    for (const scheme of ["light", "dark"] as const) {
      await bare.emulateMedia({ colorScheme: scheme });
      assert.ok(
        await bare.locator("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 100),
        "an SVG any browser draws",
      );
      if (shots) await bare.locator("img").screenshot({ path: path.join(shots, `diagram-bare-${scheme}.png`) });
    }
    const fill = (scheme: "light" | "dark") =>
      bare.evaluate(
        async ([svg, s]) => {
          const doc = new DOMParser().parseFromString(svg, "image/svg+xml"),
            host = document.createElement("div");
          host.style.colorScheme = s;
          document.body.append(host);
          host.append(doc.documentElement);
          return getComputedStyle(host.querySelector(".s")!).fill;
        },
        [file, scheme] as const,
      );
    await bare.emulateMedia({ colorScheme: "dark" });
    const dark = await fill("dark");
    await bare.emulateMedia({ colorScheme: "light" });
    assert.notEqual(await fill("light"), dark, "its own style follows dark mode");

    // Mermaid: the fence shows its source, and Convert to a drawing writes the next diagram in its place; Ctrl Z brings
    // the fence back (the file stays, as a written diagram does)
    const convert = page.locator(".pm-code .pm-convert:visible");
    assert.equal(await convert.count(), 1, "Convert on the Mermaid fence only");
    await convert.click();
    await page.getByText("Converted to notes/diagrams/tank-2.diagram.svg").waitFor();
    await waitFor(
      () =>
        read(note).includes("After.\n\n![Diagram](diagrams/tank-2.diagram.svg)\n\nEnd.") && !read(note).includes("```"),
      "the fence converted",
      () => read(note),
    );
    assert.equal(fromSvg(read(path.join(hub, "notes", "diagrams", "tank-2.diagram.svg")))!.shapes.length, 4);
    await page.locator(".pm-embed .dg-fig img").nth(1).waitFor();
    await page.keyboard.press("ControlOrMeta+z");
    await waitFor(
      () => read(note).includes("```mermaid"),
      "Ctrl Z: the fence again",
      () => read(note),
    );

    assert.deepEqual(errors, []);

    // the .diagram.svg from the tree: the editor, Save writes it back; a plain SVG is a picture
    await openIn(page, /^diagrams/, /^tank-1/);
    const fsurf = page.locator(".dg-file .dg-surf");
    await fsurf.getByText("4 shapes · 4 arrows").waitFor();
    await fsurf.locator(".dg-n", { hasText: "Retune" }).click();
    await page.keyboard.press("Delete");
    await fsurf.getByText("3 shapes · 2 arrows").waitFor();
    await shoot(page, "file", ".dg-file");
    await fsurf.getByRole("button", { name: /^Save/ }).click();
    await waitFor(() => fromSvg(read(svg1))?.shapes.length === 3, "saved from the file view");
    await page.getByRole("treeitem", { name: /^pic/ }).click();
    await page.locator(".fileview img").waitFor();
    assert.equal(await page.locator(".dg-surf").count(), 0, "a plain SVG is a picture");

    // a diagram whose metadata won't read: opened alone, the picture and why; Edit on its figure changes nothing, and
    // Start over keeps the old file beside it before a new drawing
    const brokenSvg = path.join(hub, "notes", "diagrams", "broken-1.diagram.svg");
    await openIn(page, /^diagrams/, /^broken-1/);
    await page.locator(".fileview img").waitFor();
    await page
      .locator(".dg-file")
      .getByRole("alert")
      .getByText(/can't read a drawing/)
      .waitFor();
    await openIn(page, /^notes/, /^broken\.md/);
    const bfig = page.locator(".pm-embed .dg-fig");
    await bfig.getByRole("button", { name: "Edit" }).click();
    await bfig
      .getByRole("alert")
      .getByText(/can't read a drawing/)
      .waitFor();
    assert.equal(await page.locator(".dg-surf").count(), 0, "no surface on a drawing it can't read");
    assert.equal(read(brokenSvg), BROKEN, "Edit changed nothing");
    await shoot(page, "unreadable");
    await bfig.getByRole("button", { name: /Start over/ }).click();
    const bsurf = page.locator(".pm-embed .dg-surf");
    await bsurf.getByText("Start a diagram").waitFor();
    const backups = fs
      .readdirSync(path.join(hub, "notes", "diagrams"))
      .filter((f) => /^broken-1\.backup-\d{8}-\d{6}\.svg$/.test(f));
    assert.equal(backups.length, 1, "a backup beside it");
    assert.equal(read(path.join(hub, "notes", "diagrams", backups[0])), BROKEN, "the old bytes kept");
    assert.equal(read(brokenSvg), BROKEN, "nothing written yet");
    await bsurf.getByRole("button", { name: "Three steps" }).click();
    await bsurf.getByRole("button", { name: /^Done/ }).click();
    await waitFor(() => fromSvg(read(brokenSvg))?.shapes.length === 3, "Done writes the new drawing");

    // a note named with spaces and parentheses: its diagram's line is a link every reader parses, and it is drawn
    await openIn(page, /^notes/, /^Tank run/);
    await slashDiagram(page.locator(".pm-doc h1", { hasText: "Run" }));
    await page.locator(".pm-embed .dg-surf").getByRole("button", { name: "Three steps" }).click();
    await page.locator(".pm-embed .dg-surf").getByRole("button", { name: /^Done/ }).click();
    const spaced = path.join(hub, "notes", "Tank run (v2).md");
    await waitFor(
      () => read(spaced).includes("![Diagram](diagrams/Tank%20run%20%28v2%29-1.diagram.svg)"),
      "an encoded line",
      () => read(spaced),
    );
    assert.ok(fs.existsSync(path.join(hub, "notes", "diagrams", "Tank run (v2)-1.diagram.svg")));
    await page.locator(".pm-embed .dg-fig img").waitFor();
    assert.ok(
      await page.locator(".pm-embed .dg-fig img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 100),
      "drawn",
    );

    // the note moved: its diagrams go with it, its lines still right
    const r = await fetch(`${url}api/move`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ from: "notes/tank.md", to: "archive/tank.md" }),
    });
    assert.equal(r.status, 200, await r.text());
    // (tank-2 was undone above: the note no longer shows it, so it stays where it is)
    assert.ok(fs.existsSync(path.join(hub, "archive", "diagrams", "tank-1.diagram.svg")));
    assert.ok(!fs.existsSync(svg1));

    // an example: the figure has no Edit; its .diagram.svg opens view-only
    const w = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(w.status, 200, await w.text());
    const three = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    await three.goto(url);
    await three.getByRole("treeitem", { name: /^flow\.md/ }).click();
    await three.locator(".pm-embed .dg-fig img").waitFor();
    assert.equal(await three.locator(".dg-fig").getByRole("button", { name: "Edit" }).count(), 0);
    await openIn(three, /^diagrams/, /^flow-1/);
    const ro = three.locator(".dg-file .dg-surf.ro");
    await ro.getByText("read-only").waitFor();
    assert.equal(await ro.locator(".dg-tools, .dg-port:not(.off)").count(), 0, "no tools, no ports");
    assert.equal(
      await ro.locator(".react-flow__edge-path").first().getAttribute("d"),
      "M120 22H176",
      "its arrow drawn",
    );
    await shoot(three, "example", ".dg-file");
    assert.equal(
      fs.readFileSync(path.join(ex, "diagrams", "flow-1.diagram.svg"), "utf8"),
      DIA,
      "the example as it was",
    );
  } catch (e) {
    console.log("PAGE ERRORS", JSON.stringify(pageErrors));
    if (shots)
      for (const [i, c] of browser.contexts().entries())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, `diagram-failed-${i}.png`) }).catch(() => {});
    throw e;
  } finally {
    await close();
  }
});

/** A file in a folder of the tree, the folder opened if it is closed. */
async function openIn(page: Page, folder: RegExp, file: RegExp) {
  await page.getByRole("treeitem", { name: folder }).first().waitFor();
  await page.waitForTimeout(300);
  if (!(await page.getByRole("treeitem", { name: file }).first().isVisible()))
    await page.getByRole("treeitem", { name: folder }).first().click();
  await page.getByRole("treeitem", { name: file }).first().click();
}

async function waitFor(ok: () => boolean, what: string, got?: () => string, ms = 6000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}${got ? `\n${got()}` : ""}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
