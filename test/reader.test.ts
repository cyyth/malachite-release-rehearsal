// One renderer for a note (malachite#319): a fixture hub with every embed kind, its pages' HTML made by the server's
// bundle (dist/render.js) and kept in test/reader/ (PB_UPDATE=1 writes them again); the same in a browser; and the
// HTML rules (ARCHITECTURE.md rule 10). Needs the build (npm run build), as the browser tests do.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import type { ReaderHub } from "../shared/reader/render.ts";
import type { Run } from "../shared/types.ts";
import { Control } from "../server/control.ts";
import { Hub } from "../server/hub.ts";
import { cellHash } from "../server/note.ts";
import { Index } from "../server/noteIndex.ts";
import { RENDER_JS, readerHub, readerPage, renderModule } from "../server/reader.ts";
import { Sessions } from "../server/sessions.ts";
import { chrome, tempDir } from "./browser.ts";
import { zip } from "./fakes.ts";

const built = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";
const KEPT = path.join(import.meta.dirname, "reader");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const FLOW = {
  paperboat: 1,
  station: { name: "motor", version: "0.1.0" },
  flow: {
    nodes: [
      { id: "src", type: "sine_wave", pos: [0, 0] },
      { id: "k", type: "gain", pos: [200, 0] },
      { id: "out", type: "scope", pos: [400, 0] },
    ],
    edges: [
      { from: ["src", "y"], to: ["k", "u"] },
      { from: ["k", "y"], to: ["out", "u"] },
    ],
    groups: [{ id: "g1", kind: "visual", label: "Spin", nodes: ["src", "k"] }],
  },
};
const PSS = {
  paperboat: 1,
  kind: "subsystem",
  name: "pid",
  version: "0.1.0",
  label: "PID",
  flow: {
    nodes: [
      { id: "in1", type: "inport", pos: [0, 0], params: { name: "error" } },
      { id: "pid", type: "pid", pos: [200, 0] },
      { id: "out1", type: "outport", pos: [400, 0] },
    ],
    edges: [
      { from: ["in1", "y"], to: ["pid", "u"] },
      { from: ["pid", "y"], to: ["out1", "u"] },
    ],
  },
};
const DESCRIPTOR = `domain = "barista"
[station]
objects = [{ id = "bar", type = "barista" }]
[graph]
nodes = [
  { id = "start-1", type = "start", pos = [0, 0] },
  { id = "pour-1", type = "dispense", pos = [200, 0] },
]
edges = [{ from = ["start-1", "next"], to = ["pour-1", "in"] }]
`;
const FIT = 'print("fit: k = 0.42")\n';
const OLD = "x = 1\n";
const CELL = "x = 2 + 2\nprintln(x)";
/** Julix's (0.3.0, julix 4519b8d) and the kit's (paperboat-ui af40d3d) docs/export/ files, as they wrote them. */
const EXPORTS = Object.fromEntries(
  ["julix", "kit"].flatMap((app) =>
    ["keys", "commands", "settings", "messages"].map((k) => [
      app === "julix" ? `export/${k}.json` : `export/kit/${k}.json`,
      fs.readFileSync(path.join(import.meta.dirname, "exports", app, `${k}.json`), "utf8"),
    ]),
  ),
);
const FILES: Record<string, string | Buffer> = {
  ".malachite/hub.toml": 'id = "h_readertest"\nname = "reader"\nschema = 3\n',
  "index.md": `---
id: n_index
title: Every embed
---
# Every embed

Text with $e^{i\\pi} + 1 = 0$, a [[e1|link to E1]], a [link](e1.md), [the web](https://paperboatlab.org) and
[mail](mailto:a@b.c).

$$
\\int_0^1 x\\,dx = \\tfrac{1}{2}
$$

> [!tip] A tip
> With **bold** text.

| a | b |
| - | - |
| 1 | [[e1]] |

## A cell, with its saved output

\`\`\`julia
${CELL}
\`\`\`

## Run cards

![[fit.py]]

![[models/old.jl]]

![[never.py]]

## Files

![[e1#Result]]

![[e1]]

![[e1#Nope]]

![[runs/run.csv]]

![names](runs/names.csv)

![[runs/big.csv]]

![[model/Rig.mo]]

![[flows/spin.psf]]

![[flows/spin.psf#Spin]]

![[flows/pid.pss]]

![[bar.pst]]

![[pictures/dot.png|A dot]]

![a dot](pictures/dot.png)

![[media/clip.mp4]]

![[media/tone.ogg]]

![a diagram](diagrams/loop.diagram.svg)

![[model/Plant.fmu]]

![[not-yet.md]]
`,
  "e1.md":
    "---\nid: n_e1\n---\n# E1 on the rig\n\nThe baseline.\n\n## Result\n\nIt **held**, see [[index]].\n\n![[fit.py]]\n\n![[pictures/dot.png]]\n\n## Next\n\nE2.\n",
  "rules.md": `# The HTML rules

<script>alert(1)</script> and <b onclick="x()">bold</b> and <img src=x onerror=alert(1)>.

[js](javascript:alert(1)) [data](data:text/html,<b>x</b>) [file](file:///etc/passwd) ![x](javascript:alert(1))

[[<b>odd</b>]] and ![[evil.csv]]

\`\`\`python
print("<i>hi</i>")
\`\`\`
`,
  // a toctree block is the list of its notes' titles, under the heading that names the group (malachite#435, #375)
  "guides/index.md":
    "# Guides\n\n## Write\n\n```toctree\n[[guides/new-script]]\n[[guides/split-into-cells|Cells]]\n[[guides/missing]]\n```\n\n## Run\n\n```toctree\n[[guides/run-code]]\n```\n",
  "guides/new-script.md": "# New script\n",
  "guides/split-into-cells.md": "# Split into cells\n",
  "guides/run-code.md": "---\ntitle: Run code\n---\nRuns.\n",
  "evil.csv": 'name,"<img src=x onerror=alert(1)>"\n<script>,x\n',
  "fit.py": FIT,
  "models/old.jl": OLD,
  "never.py": "print(0)\n",
  "runs/run.csv": "t,theta,alpha\n0,0,0\n0.1,1.5,0.2\n0.2,2.8,0.1\n0.3,3.2,-0.1\n",
  "runs/names.csv": "name,role\nada,bench\nbo,model\n",
  "runs/big.csv": `t,x\n${"0.1,2.5\n".repeat(150_000)}`,
  "model/Rig.mo": 'within Furuta;\nmodel Rig "The rig as the lab has it"\n  model Arm end Arm;\nend Rig;\n',
  "model/Plant.fmu": "PK",
  "flows/spin.psf": JSON.stringify(FLOW),
  "flows/pid.pss": JSON.stringify(PSS),
  "bar.pst": zip({
    "PACKAGE.json": JSON.stringify({ name: "barista", version: "0.2.0" }),
    "descriptor.toml": DESCRIPTOR,
  }),
  "pictures/dot.png": PNG,
  "media/clip.mp4": "not really a video",
  "media/tone.ogg": "not really a sound",
  "diagrams/loop.diagram.svg":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
  // the reference blocks (malachite#347): Julix's docs/export/ at the hub's root, the kit's in a folder of its own
  ...EXPORTS,
  "reference.md":
    "# Julix reference\n\n## Keys\n\n```reference keys\n```\n\n## Commands\n\n```reference commands\n```\n\n## Settings\n\n```reference settings\n```\n",
  "messages.md": "# Messages\n\nWhat each message means.\n\n```reference messages\n```\n",
  "kit.md":
    "# The kit\n\n## Keys\n\n```reference keys export/kit/keys.json\n```\n\n## Settings\n\n```reference settings export/kit/settings.json\n```\n\n## Messages\n\n```reference messages export/kit/messages.json\n```\n",
};
const PAGES = ["index.md", "e1.md", "rules.md", "reference.md", "messages.md", "kit.md"];

/** The fixture hub in `dir`, with the saved outputs of index.md's cell and run cards. */
function fixture(dir: string) {
  for (const [f, t] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  const out = path.join(dir, ".malachite/out/n_index");
  fs.mkdirSync(out, { recursive: true });
  const runtime = { name: "julia", version: "1.12.1", backend: "podman" };
  const save = (run: Run) => fs.writeFileSync(path.join(out, `${run.hash}.json`), JSON.stringify(run));
  save({
    note: "n_index",
    hash: cellHash("julia", CELL),
    lang: "julia",
    state: "done",
    ran: "2026-12-09T10:20:00.000Z",
    ms: 412,
    runtime,
    outputs: [
      { type: "stream", name: "stdout", text: "4\n" },
      { type: "result", data: { "text/plain": "4", "text/html": "<b onclick=x()>4</b>" } },
      {
        type: "display",
        data: { "text/plain": "a plot", "image/svg+xml": '<svg xmlns="http://www.w3.org/2000/svg"/>' },
      },
      { type: "display", data: { "text/plain": "a dot", "image/png": PNG.toString("base64") } },
    ],
  });
  save({
    note: "n_index",
    hash: cellHash("python", FIT, "fit.py"),
    lang: "python",
    file: "fit.py",
    state: "done",
    ran: "2026-12-09T10:21:00.000Z",
    ms: 1830,
    runtime: { name: "python", version: "3.13.1", backend: "podman" },
    outputs: [{ type: "stream", name: "stdout", text: "fit: k = 0.42\n" }],
  });
  save({
    note: "n_index",
    hash: cellHash("julia", "x = 0\n", "models/old.jl"), // an older text of the file: stale
    lang: "julia",
    file: "models/old.jl",
    state: "done",
    ran: "2026-12-08T09:00:00.000Z",
    ms: 20,
    runtime,
    outputs: [{ type: "error", error: { type: "UndefVarError", message: "<y> not defined", traceback: "at line 1" } }],
  });
  const hub = new Hub(dir),
    index = new Index(hub);
  index.build();
  const sessions = new Sessions(
    hub,
    new Control(path.join(dir, "none.sock"), false),
    () => {},
    (l, f) => index.resolve(l, f),
  );
  return { hub, index, sessions };
}

test("every embed's static form: the fixture hub's pages are their kept copies", { skip: built }, async () => {
  const tmp = tempDir("mlc-reader-");
  try {
    const o = fixture(path.join(tmp, "hub"));
    for (const p of PAGES) {
      const { html } = await readerPage(o, p),
        kept = path.join(KEPT, p.replace(/\.md$/, ".html"));
      if (process.env.PB_UPDATE) fs.writeFileSync(kept, html);
      assert.equal(html, fs.readFileSync(kept, "utf8"), `${p}: PB_UPDATE=1 writes it again, then read the diff`);
    }
    const { html } = await readerPage(o, "index.md");
    const card = (name: string) => {
      const at = html.indexOf(`aria-label="${name}"`);
      assert.ok(at >= 0, `no ${name}`);
      const end = html.indexOf('<div class="cell', at + 1);
      return html.slice(at, end < 0 ? undefined : end);
    };
    // a cell: its code and its saved output, no Run; a runtime's HTML shows as its text
    assert.match(
      card("Cell 1, julia"),
      /x = <span class="tok-n">2<\/span> \+ <span class="tok-n">2<\/span>[\s\S]*<pre class="stream stdout">4\n<\/pre>/,
    );
    assert.match(card("Cell 1, julia"), /data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    assert.match(card("Cell 1, julia"), /data:image\/png;base64,iVBOR/);
    assert.match(card("Cell 1, julia"), /julia 1\.12\.1 · podman/);
    // run cards: fresh, stale (the file changed), never run
    assert.match(
      card("Run card fit.py"),
      /cached · <time class="ran" datetime="2026-12-09T10:21:00.000Z" data-clock="">10:21 UTC<\/time>[\s\S]*fit: k = 0\.42[\s\S]*ran <time class="ran" datetime="2026-12-09T10:21:00.000Z">2026-12-09 10:21 UTC<\/time>/,
    );
    assert.match(
      card("Run card models/old.jl"),
      /stale · file changed[\s\S]*old\.jl changed[\s\S]*&lt;y&gt; not defined/,
    );
    assert.match(card("Run card never.py"), /not run[\s\S]*Not run yet/);
    // the one button is a video's expand key (the kit's, malachite#442): it opens the lightbox, nothing runs
    assert.doesNotMatch(
      html,
      /\bRun\b(?! card)|Rerun|<button(?! type="button" class="pb-expand")/,
      "no Run key, no button",
    );
    // a note's section, the whole note, a heading it hasn't; its own embeds are links, a picture still shows
    assert.match(
      card("Embed e1.md#Result"),
      /E1 on the rig[\s\S]*It <strong>held<\/strong>[\s\S]*data-wl="fit.py">fit.py<\/a>/,
    );
    assert.match(card("Embed e1.md"), /<img src="\/api\/raw\?path=pictures%2Fdot\.png" alt="">/);
    assert.match(card("Embed e1.md#Nope"), /has no heading “Nope”\. It has:[\s\S]*Result/);
    // a CSV's plot as SVG, names as rows, over 1 MB named
    assert.match(card("Embed runs/run.csv"), /4 rows · 3 columns[\s\S]*<svg class="rd-plot"[\s\S]*theta/);
    assert.match(card("Embed runs/names.csv"), /<td>ada<\/td><td>bench<\/td>/);
    assert.match(card("Embed runs/big.csv"), /is 1\.\d MB; an embed reads files up to 1 MB/);
    // a Modelica card; flows as the kit's FlowPreview in SVG, a part with its crumb; a subsystem; a station's starter
    assert.match(
      card("Embed model/Rig.mo"),
      /Furuta\.Rig[\s\S]*The rig as the lab has it[\s\S]*<code>Arm<\/code> model/,
    );
    assert.match(card("Embed flows/spin.psf"), /<svg class="fp-svg"[\s\S]*aria-label="k: gain"/);
    assert.match(card("Embed flows/spin.psf#Spin"), /<b>Spin<\/b>[\s\S]*<svg class="fp-svg"/);
    assert.doesNotMatch(card("Embed flows/spin.psf#Spin"), /out: scope/, "only the part's blocks");
    assert.match(card("Embed flows/pid.pss"), /subsystem[\s\S]*aria-label="pid: pid"/);
    assert.match(card("Embed bar.pst"), /station[\s\S]*aria-label="pour-1: dispense"/);
    // pictures, video, sound, a quick diagram: the files themselves
    assert.match(html, /<img class="rd-media" src="\/api\/raw\?path=pictures%2Fdot\.png" alt="A dot">/);
    assert.match(
      html,
      /<span class="rd-video" data-pb-media><video class="rd-media" controls preload="metadata" src="\/api\/raw\?path=media%2Fclip\.mp4"><\/video><button type="button" class="pb-expand"/,
    );
    assert.match(html, /<audio class="rd-media" controls preload="metadata" src="\/api\/raw\?path=media%2Ftone\.ogg">/);
    assert.match(html, /<img class="rd-media" src="\/api\/raw\?path=diagrams%2Floop\.diagram\.svg" alt="a diagram">/);
    // another app's file named; one not written yet said so (no Create in a page)
    assert.match(
      html,
      /<span class="embed-card"><a class="wl" data-wl="model\/Plant.fmu"><b>Plant\.fmu<\/b><\/a><small>a file in the hub<\/small>/,
    );
    assert.match(html, /<span class="embed-card miss"><b>not-yet\.md<\/b><small>not written yet<\/small><\/span>/);
    // math by the kit's KaTeX, a callout, a table with a link
    assert.match(html, /<span class="katex">/);
    assert.match(html, /<div class="math-block"><span class="katex-display">/);
    assert.match(html, /class="callout accent" data-callout="tip"/);
    assert.match(html, /<td><a class="wl" data-wl="e1.md">e1<\/a><\/td>/);
    assert.doesNotMatch(html, /<p>\s*<div/, "a card is never inside a paragraph");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the HTML rules: raw HTML is text, links only to http(s), mailto or the hub, nothing runs", {
  skip: built,
}, async () => {
  const tmp = tempDir("mlc-reader-rules-");
  try {
    const o = fixture(path.join(tmp, "hub"));
    const all = (await Promise.all(PAGES.map((p) => readerPage(o, p)))).map((x) => x.html).join("\n");
    assert.doesNotMatch(
      all,
      /<(script|iframe|object|embed|style|form|input)\b|<button(?! type="button" class="pb-expand")/i,
      "no element that runs or acts",
    );
    assert.doesNotMatch(all, /<[^>]+\son\w+\s*=/i, "no event handler attribute");
    assert.doesNotMatch(
      all,
      /(href|src)="\s*(javascript|data:text|file|vbscript):/i,
      "no link to a script or a local file",
    );
    for (const m of all.matchAll(/href="([^"]*)"/g))
      assert.match(m[1], /^(https?:|mailto:)/, `a link goes to the web or mail: ${m[1]}`);
    const { html } = await readerPage(o, "rules.md");
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /&lt;b onclick=&quot;x\(\)&quot;&gt;bold&lt;\/b&gt;/);
    assert.match(
      html,
      /<div class="para"><a class="wl miss"[^>]*>&lt;b&gt;odd&lt;\/b&gt;<\/a> and <div class="cell runcard/,
    );
    assert.match(html, /<th>&lt;img src=x onerror=alert\(1\)&gt;<\/th>/, "a CSV's text is text");
    assert.match(
      html,
      /<span class="tok-f">print<\/span>\(<span class="tok-s">&quot;&lt;i&gt;hi&lt;\/i&gt;&quot;<\/span>\)/,
      "a cell's code is text",
    );
    assert.match(html, /js data file x/, "a link to another scheme is its text");
    const index = (await readerPage(o, "index.md")).html;
    assert.match(index, /<pre class="val">4<\/pre>/, "a runtime's HTML output shows as its text");
    assert.match(index, /<a href="https:\/\/paperboatlab.org" target="_blank" rel="noreferrer">the web<\/a>/);
    assert.match(index, /<a href="mailto:a@b.c" target="_blank" rel="noreferrer">mail<\/a>/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the page gives the same: the bundle in a browser, from the same hub, makes the same HTML", {
  skip: built || (!chrome && "no Chrome (set CHROME)"),
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("mlc-reader-page-");
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const o = fixture(path.join(tmp, "hub"));
    const r = await renderModule();
    // what the server's hub answered, kept to answer the browser the same
    const calls: Record<string, unknown> = {};
    const pages = PAGES.map((p) => {
      const { hub, body } = readerHub(o, p);
      const rec: ReaderHub = {
        cells: hub.cells,
        outputs: hub.outputs,
        resolve: (l, f) => (calls[JSON.stringify(["resolve", l, f])] = hub.resolve(l, f)) as string | null,
        file: (x) => (calls[JSON.stringify(["file", x])] = hub.file!(x)) as ReturnType<NonNullable<ReaderHub["file"]>>,
        station: (x) =>
          (calls[JSON.stringify(["station", x])] = hub.station!(x)) as ReturnType<NonNullable<ReaderHub["station"]>>,
      };
      return { path: p, body, cells: hub.cells, outputs: hub.outputs, html: r.renderNote(rec, p, body) };
    });
    const page = await browser.newPage();
    await page.route("http://reader.test/**", (route) =>
      route.fulfill(
        route.request().url().endsWith("/render.js")
          ? { body: fs.readFileSync(RENDER_JS), contentType: "text/javascript" }
          : { body: "<!doctype html><title>reader</title>", contentType: "text/html" },
      ),
    );
    await page.goto("http://reader.test/");
    const got = await page.evaluate(
      async ({ pages, calls }) => {
        const url = "http://reader.test/render.js",
          r: typeof import("../shared/reader/render.ts") = await import(url);
        await r.ready();
        // biome-ignore lint/suspicious/noExplicitAny: what the server's hub answered, as it was
        const ask = (...a: unknown[]): any => calls[JSON.stringify(a)];
        return pages.map((p) =>
          r.renderNote(
            {
              cells: p.cells,
              outputs: p.outputs,
              resolve: (l: string, f?: string) => ask("resolve", l, f) ?? null,
              file: (x: string) => ask("file", x),
              station: (x: string) => ask("station", x),
            },
            p.path,
            p.body,
          ),
        );
      },
      { pages: pages.map(({ html: _, ...p }) => p), calls },
    );
    for (const [i, p] of pages.entries()) assert.equal(got[i], p.html, p.path);
    // and the browser reads the page's HTML as it was written: no card cut out of a paragraph
    const same = await page.evaluate((html) => {
      const d = document.createElement("div");
      d.innerHTML = html;
      return d.querySelectorAll("p div, p figure, p table").length;
    }, pages[0].html);
    assert.equal(same, 0);
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a toctree block is the list of its notes' titles, a link each, never code", { skip: built }, async () => {
  const dir = tempDir("malachite-toctree-");
  const { hub, index, sessions } = fixture(dir);
  const html = (await readerPage({ hub, index, sessions }, "guides/index.md")).html;
  assert.ok(!html.includes("<pre"), "no code block");
  assert.ok(!html.includes("[["), "no wiki text");
  assert.match(
    html,
    /<h2>Write<\/h2>\s*<ul class="toctree">\s*<li><a class="wl" data-wl="guides\/new-script\.md">New script<\/a><\/li>\s*<li><a class="wl" data-wl="guides\/split-into-cells\.md">Cells<\/a><\/li>\s*<\/ul>\s*<h2>Run<\/h2>\s*<ul class="toctree">\s*<li><a class="wl" data-wl="guides\/run-code\.md">Run code<\/a><\/li>/,
  );
});
