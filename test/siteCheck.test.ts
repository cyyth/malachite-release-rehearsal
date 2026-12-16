// Export a docs hub from a checkout, with --check (malachite#344): `paperboat hub site <folder> <out>` on a hub this
// machine doesn't know, copied read-only, with HOME and PAPERBOAT_HOME an empty folder: the export's files as
// expected, and nothing in the hub or the home changed. Then one fixture hub per problem, each failing the check with
// its message, and the clean hub passing. Needs the build's renderer (dist/render.js), as site.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readExport, readGuides } from "../server/guides.ts";
import { Hub, type HubError } from "../server/hub.ts";
import { RENDER_JS } from "../server/reader.ts";
import { MARK, siteOf } from "../server/site.ts";
import type { SiteProblem } from "../server/siteCheck.ts";
import { tempDir } from "./browser.ts";

const skip = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const helpIds = (...ids: string[]) =>
  `${JSON.stringify({ schema: "paperboat-help-ids/1", app: "rig", version: "0.1.0", ids: ids.map((id) => ({ id, kind: "page", title: id })) }, null, 2)}\n`;

/** An app's docs/ as a hub, clean: every link resolves, every note is in the contents, every help id documented. */
const DOCS: Record<string, string | Buffer> = {
  ".malachite/hub.toml": 'id = "h_rigdocs"\nname = "Rig guide"\nschema = 3\n',
  "index.md":
    "# Rig guide\n\nRead [[getting-started]] first.\n\n![The rig running](shots/rig-run-light.webp)\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
  "getting-started.md":
    "---\nhelp: [rig.page.start, 'rig.dialog.run#First run']\n---\n# Getting started\n\n## First run\n\nSee [the wiring](stations/wiring.md) and [the site](https://example.org).\n",
  "stations/index.md": "# Stations\n\n![A rig](images/rig.png)\n\n```toctree\n[[wiring]]\n```\n",
  "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring a station\n\n![[stations/images/rig.png]]\n",
  "stations/images/rig.png": PNG,
  // a screenshot as Shots names it: the light one shown, the dark one goes with it
  "shots/rig-run-light.webp": PNG,
  "shots/rig-run-dark.webp": PNG,
  "export/help-ids.json": helpIds("rig.page.start", "rig.dialog.run", "rig.panel.wires"),
};
const PAGES = ["index.html", "getting-started.html", "stations/index.html", "stations/wiring.html"];

function write(dir: string, files: Record<string, string | Buffer | null>) {
  for (const [f, t] of Object.entries(files)) {
    const abs = path.join(dir, f);
    if (t === null) {
      fs.rmSync(abs, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, t);
  }
  return dir;
}
/** Every file and folder under `dir`, each with its mode, time and bytes' hash: what "nothing changed" compares. */
function snapshot(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((f) => {
      const abs = path.join(dir, f),
        st = fs.statSync(abs);
      const hash = st.isFile() ? createHash("sha256").update(fs.readFileSync(abs)).digest("hex") : "dir";
      return `${f} ${st.mode.toString(8)} ${st.mtimeMs} ${hash}`;
    });
}
const filesIn = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .sort();
/** The build's reader (dist/site/: reader.js, reader.css, its fonts and marks) left out: the build decides those. */
const ownFiles = (dir: string) =>
  filesIn(dir).filter((f) => !["reader.js", "reader.css"].includes(f) && !/^reader\/(fonts|marks)\//.test(f));

test("a checkout's docs, read-only, on a machine that doesn't know it: the export, and nothing written", {
  skip,
}, () => {
  const tmp = tempDir("malachite-checkout-"),
    root = write(path.join(tmp, "app", "docs"), DOCS),
    home = path.join(tmp, "home"),
    out = path.join(tmp, "site");
  fs.mkdirSync(home);
  const hubBefore = snapshot(root);
  spawnSync("chmod", ["-R", "a-w", root]);
  try {
    const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
    const env = { ...process.env, HOME: home, PAPERBOAT_HOME: home, XDG_DATA_HOME: path.join(home, "data") };
    const r = spawnSync(bin, ["hub", "site", root, out, "--check", "--json"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const j = JSON.parse(r.stdout);
    assert.equal(j.pages, PAGES.length);
    assert.deepEqual(j.problems, []);
    assert.deepEqual(
      ownFiles(out),
      [
        ...PAGES,
        "stations/images/rig.png",
        "shots/rig-run-light.webp",
        "shots/rig-run-dark.webp",
        "reader/contents.json",
        "reader/search.json",
        "reader/help.json",
        "help/rig.page.start.html",
        "help/rig.dialog.run.html",
        "help/rig.panel.wires.html",
        "README.txt",
        MARK,
      ].sort(),
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "reader/help.json"), "utf8")).help, {
      "rig.page.start": "getting-started",
      "rig.dialog.run": "getting-started#first-run",
      "rig.panel.wires": "stations/wiring",
    });
    // the words: a line for the export and one for the check
    const words = spawnSync(bin, ["hub", "site", root, out, "--check"], { env, encoding: "utf8" });
    assert.equal(words.status, 0, words.stderr);
    assert.match(words.stdout, /^exported Rig guide: 4 pages to .*\nthe check: no problems\n$/);
    // nothing in the hub, nothing in the home: no log, no state, no history, no list of hubs
    spawnSync("chmod", ["-R", "u+w", root]);
    assert.deepEqual(
      snapshot(root).map((l) => l.replace(/ \d+ /, " ")),
      hubBefore.map((l) => l.replace(/ \d+ /, " ")),
    );
    assert.deepEqual(fs.readdirSync(home), []);
  } finally {
    spawnSync("chmod", ["-R", "u+w", root]);
  }
});

test("a hub opened read-only: its settings read as they are, every change refused, nothing logged", () => {
  const root = write(path.join(tempDir("malachite-readonly-"), "docs"), { "index.md": "# Home\n" }); // no hub.toml
  const hub = new Hub(root, { readOnly: true });
  assert.equal(hub.name, "docs");
  assert.match(hub.id, /^h_[0-9a-f]{12}$/);
  assert.throws(
    () => hub.write("index.md", "# Changed\n"),
    (e: HubError) => e.status === 403 && /opened to be read/.test(e.message),
  );
  hub.log("note.saved", "index.md");
  assert.deepEqual(fs.readdirSync(root), ["index.md"], "no .malachite/, no log");
});

/** One problem each: what a clean hub gets, the problem's kind and level, and the words that say it. */
const FIXTURES: {
  name: string;
  change: Record<string, string | Buffer | null>;
  kind: string;
  level?: "error" | "warning";
  says: RegExp;
  /** Another problem the same change makes, besides. */
  also?: ["error" | "warning", string];
}[] = [
  {
    name: "a link to no note",
    change: { "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring\n\nSee [[placing]].\n" },
    kind: "link-to-nothing",
    says: /^error: stations\/wiring\.md: placing: a link to no file of the hub$/,
  },
  {
    name: "a Markdown link to no file",
    change: { "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[Ports](ports.md#flanges)\n" },
    kind: "link-to-nothing",
    says: /^error: stations\/wiring\.md: ports\.md#flanges: a link to no file of the hub$/,
  },
  {
    name: "an embed of no file",
    change: { "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n![[rig-dark.png]]\n" },
    kind: "embed-to-nothing",
    says: /^error: stations\/wiring\.md: rig-dark\.png: an embed of no file of the hub$/,
  },
  {
    name: "a picture of no file",
    change: { "stations/index.md": "# Stations\n\n![A rig](images/gone.png)\n\n```toctree\n[[wiring]]\n```\n" },
    kind: "embed-to-nothing",
    says: /^error: stations\/index\.md: images\/gone\.png: an embed of no file of the hub$/,
  },
  {
    name: "a toctree line naming no note",
    change: { "stations/index.md": "# Stations\n\n```toctree\n[[wiring]]\n[[placing]]\n```\n" },
    kind: "no-such-note",
    says: /^error: stations\/index\.md:5: \[\[placing\]\]: no such note$/,
  },
  {
    name: "a note in two toctrees",
    change: {
      "index.md":
        "# Rig guide\n\n![[shots/rig-run-light.webp]]\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n[[stations/wiring]]\n```\n",
    },
    kind: "listed-twice",
    says: /^error: index\.md:8: stations\/wiring\.md is already in the contents/,
  },
  {
    name: "a cycle",
    change: { "stations/index.md": "# Stations\n\n```toctree\n[[wiring]]\n[[index]]\n```\n" },
    kind: "lists-a-parent",
    says: /^error: stations\/index\.md:5: index\.md contains this note: listing it would loop/,
  },
  {
    name: "a note of a folder in no toctree",
    change: { "stations/placing.md": "# Placing blocks\n" },
    kind: "not-listed",
    level: "warning",
    says: /^warning: stations\/index\.md: stations\/placing\.md is in no toctree/,
  },
  {
    name: "a help id no note documents",
    change: { "export/help-ids.json": helpIds("rig.page.start", "rig.dialog.run", "rig.panel.wires", "rig.page.lost") },
    kind: "help-id-undocumented",
    says: /^error: export\/help-ids\.json: help rig\.page\.lost: no page documents it$/,
  },
  {
    name: "a kit message's id no note documents: a warning",
    change: {
      "export/help-ids.json": helpIds("rig.page.start", "rig.dialog.run", "rig.panel.wires", "kit.msg.saved"),
    },
    kind: "help-id-undocumented",
    level: "warning",
    says: /^warning: export\/help-ids\.json: help kit\.msg\.saved: no page documents it/,
  },
  {
    name: "a note naming an id the file lacks",
    change: { "stations/wiring.md": "---\nhelp: [rig.panel.wires, rig.panel.ghost]\n---\n# Wiring\n" },
    kind: "help-id-unknown",
    says: /^error: stations\/wiring\.md: help rig\.panel\.ghost: export\/help-ids\.json has no such id$/,
  },
  {
    name: "a help id at a heading its page hasn't",
    change: {
      "getting-started.md": "---\nhelp: [rig.page.start, 'rig.dialog.run#First run']\n---\n# Getting started\n",
    },
    kind: "help-heading",
    says: /^error: getting-started\.md: help rig\.dialog\.run#First run: getting-started has no heading “First run”$/,
  },
  {
    name: "a note at the path of a help page the export writes",
    change: { "help/rig.page.start.md": "# Run\n" },
    kind: "export-collision",
    says: /^error: help\/rig\.page\.start\.html: the export writes a file at this path and so does a note or file of the hub/,
  },
  {
    name: "a file of the hub at the path of one the export writes",
    change: {
      "reader/contents.json": "{}\n",
      "index.md":
        "# Rig guide\n\n![The rig running](shots/rig-run-light.webp)\n\n![data](reader/contents.json)\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
    },
    kind: "export-collision",
    says: /^error: reader\/contents\.json: the export writes a file at this path/,
  },
  {
    name: "a light picture without its dark twin",
    change: { "shots/rig-run-dark.webp": null },
    kind: "picture-twin",
    says: /^error: shots\/rig-run-light\.webp: no shots\/rig-run-dark\.webp beside it, its twin in the other theme$/,
  },
  {
    name: "a dark picture without its light twin",
    change: { "stations/images/rig-dark.png": PNG },
    kind: "picture-twin",
    says: /^error: stations\/images\/rig-dark\.png: no stations\/images\/rig-light\.png beside it/,
  },
  {
    name: "a screenshot no page shows",
    change: { "shots/old-light.webp": PNG, "shots/old-dark.webp": PNG },
    kind: "shot-not-shown",
    says: /^error: shots\/old-light\.webp: a screenshot no page shows$/,
    also: ["error", "shot-not-shown"], // its twin, as well
  },
  {
    name: "a link into another guide of a released build told no address for it: shown as text, and listed",
    change: {
      "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[Blocks](pb:simplicial/blocks)\n",
    },
    kind: "guide-link-unplaced",
    level: "warning",
    says: /^warning: stations\/wiring\.md: pb:simplicial\/blocks: no address for the simplicial guide/,
  },
  {
    name: "a link into the hub's own guide to a page it hasn't",
    change: {
      "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[Nowhere](pb:rig/nowhere)\n",
    },
    kind: "link-to-nothing",
    says: /^error: stations\/wiring\.md: pb:rig\/nowhere: a link to no file of the hub/,
  },
  {
    name: "a help id of the Launcher's export (export/launcher/help-ids.json) that no page documents",
    change: { "export/launcher/help-ids.json": helpIds("launcher.page.start") },
    kind: "help-id-undocumented",
    says: /^error: export\/help-ids\.json: help launcher\.page\.start: no page documents it$/,
  },
];

test("--check: the clean hub passes; each problem's hub fails with its message", { skip }, async () => {
  const tmp = tempDir("malachite-check-");
  const clean = await siteOf(write(path.join(tmp, "clean"), DOCS), path.join(tmp, "clean-site"), "/no-dist");
  assert.deepEqual(clean.problems, []);
  const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
  for (const [i, f] of FIXTURES.entries()) {
    const root = write(write(path.join(tmp, `hub-${i}`), DOCS), f.change);
    const r = await siteOf(root, path.join(tmp, `site-${i}`), "/no-dist");
    assert.deepEqual(
      r.problems.map((p: SiteProblem) => [p.level, p.kind]),
      [[f.level ?? "error", f.kind], ...(f.also ? [f.also] : [])],
      `${f.name}: ${JSON.stringify(r.problems)}`,
    );
    // the CLI says it, and fails on an error only
    const cli = spawnSync(bin, ["hub", "site", root, path.join(tmp, `cli-${i}`), "--check"], {
      env: { ...process.env, HOME: tmp, PAPERBOAT_HOME: path.join(tmp, "home") },
      encoding: "utf8",
    });
    assert.equal(cli.status, (f.level ?? "error") === "error" ? 1 : 0, `${f.name}: ${cli.stderr}`);
    assert.ok(
      cli.stderr.split("\n").some((l) => f.says.test(l)),
      `${f.name}: ${cli.stderr}`,
    );
  }
});

/** Two other guides, exported: what `pb:` links are checked against (`--guides` with each one's export). */
const PLATFORM: Record<string, string> = {
  "index.md": "# Paperboat\n\n```toctree\n[[reference/interface]]\n```\n",
  "reference/interface.md": "# The interface\n\n## The bar\n\nIt holds the menus.\n\n## Panels\n\n### The bar\n",
};
const TOOLKIT: Record<string, string> = {
  "index.md": "# Simplicial\n\n```toctree\n[[blocks]]\n```\n",
  "blocks.md": "# Blocks\n\n## Ports and wires\n",
  "glossary.md": "# Glossary\n\n## Station\n", // an Other page: in the export, so a link to it is good
};

test("--check with the guides' exports: a good link, a missing page, a missing heading, an unknown guide", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-guides-check-");
  await siteOf(write(path.join(tmp, "paperboat"), PLATFORM), path.join(tmp, "out/paperboat"), "/no-dist");
  await siteOf(write(path.join(tmp, "simplicial"), TOOLKIT), path.join(tmp, "out/simplicial"), "/no-dist");
  const guidesFile = write(path.join(tmp, "site"), {
    "guides.json": JSON.stringify({
      paperboat: { url: "https://paperboatlab.org/docs/paperboat/0.4/", export: "../out/paperboat" },
      simplicial: { export: "../out/simplicial" },
    }),
  });
  const guides = readGuides(path.join(guidesFile, "guides.json"), true);
  // a message section of a reference block: its heading's id is its help id, which help.json names
  const help = path.join(tmp, "out/paperboat/reader/help.json");
  const h = JSON.parse(fs.readFileSync(help, "utf8"));
  h.help["kit.msg.saved"] = "reference/interface#kit.msg.saved";
  fs.writeFileSync(help, JSON.stringify(h));
  const page = (links: string) =>
    `---\nhelp: rig.panel.wires\n---\n# Wiring a station\n\n![[stations/images/rig.png]]\n\n${links}\n`;
  const run = async (name: string, links: string) => {
    const root = write(write(path.join(tmp, name), DOCS), { "stations/wiring.md": page(links) });
    const r = await siteOf(root, path.join(tmp, `${name}-site`), "/no-dist", { guides });
    return { root, html: fs.readFileSync(path.join(tmp, `${name}-site`, "stations/wiring.html"), "utf8"), r };
  };

  // good: a page and its heading (a second "The bar" is the-bar-2), a guide's start, an Other page, a page alone, a
  // message section
  const good = await run(
    "good",
    "[the bar](pb:paperboat/reference/interface#the-bar), [the panels' bar](pb:paperboat/reference/interface#the-bar-2), [the guide](pb:simplicial), [stations](pb:simplicial/glossary#station), [blocks](pb:simplicial/blocks), [saved](pb:paperboat/reference/interface#kit.msg.saved)",
  );
  assert.deepEqual(good.r.problems, []);
  assert.match(
    good.html,
    /href="https:\/\/paperboatlab\.org\/docs\/paperboat\/0\.4\/reference\/interface\.html#the-bar"/,
  );
  assert.match(good.html, /href="https:\/\/paperboatlab\.org\/docs\/simplicial\/next\/blocks\.html"/, "--unreleased");

  const bad: [string, string, string, RegExp][] = [
    [
      "page",
      "[x](pb:simplicial/wires)",
      "guide-page",
      /^error: stations\/wiring\.md: pb:simplicial\/wires: the simplicial guide has no page wires$/,
    ],
    [
      "heading",
      "[x](pb:paperboat/reference/interface#the-menus)",
      "guide-heading",
      /^error: stations\/wiring\.md: pb:paperboat\/reference\/interface#the-menus: paperboat's page reference\/interface has no heading #the-menus$/,
    ],
    [
      "unknown",
      "[x](pb:sails/rigging)",
      "guide-unknown",
      /^error: stations\/wiring\.md: pb:sails\/rigging: no guide sails on the site$/,
    ],
    [
      "malformed",
      "[x](pb:/rigging)",
      "guide-link-bad",
      /^error: stations\/wiring\.md: pb:\/rigging: not a link into a guide/,
    ],
  ];
  const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
  for (const [name, links, kind, says] of bad) {
    const { root, r } = await run(name, links);
    assert.deepEqual(
      r.problems.map((p: SiteProblem) => [p.level, p.kind]),
      [["error", kind]],
      `${name}: ${JSON.stringify(r.problems)}`,
    );
    // the CLI, given the guides file: says it and fails
    const cli = spawnSync(
      bin,
      ["hub", "site", root, path.join(tmp, `cli-${name}`), "--check", "--guides", path.join(guidesFile, "guides.json")],
      { env: { ...process.env, HOME: tmp, PAPERBOAT_HOME: path.join(tmp, "home") }, encoding: "utf8" },
    );
    assert.equal(cli.status, 1, `${name}: ${cli.stderr}`);
    assert.ok(
      cli.stderr.split("\n").some((l) => says.test(l)),
      `${name}: ${cli.stderr}`,
    );
  }

  // an export that isn't one: said once, its links not checked further
  const broken = readGuides(
    write(path.join(tmp, "broken"), { "guides.json": JSON.stringify({ simplicial: { export: "nowhere" } }) }) +
      "/guides.json",
  );
  const root = write(write(path.join(tmp, "broken-hub"), DOCS), {
    "stations/wiring.md": page("[a](pb:simplicial/blocks) [b](pb:simplicial/wires)"),
  });
  const r = await siteOf(root, path.join(tmp, "broken-site"), "/no-dist", { guides: broken });
  assert.deepEqual(
    r.problems.map((p: SiteProblem) => [p.kind, p.message]),
    [["guide-export", "the simplicial guide's export can't be read: reader/contents.json: not there"]],
  );
});

test("a link into the hub's own guide (its name's first word) is a link to the page, wherever the site is", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-own-");
  const root = write(path.join(tmp, "rig"), {
    ...DOCS,
    "stations/wiring.md":
      "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[the guide](pb:rig/getting-started#first-run) and [Blocks](pb:simplicial/blocks)\n",
  });
  const r = await siteOf(root, path.join(tmp, "site"), "/no-dist");
  const page = fs.readFileSync(path.join(tmp, "site", "stations/wiring.html"), "utf8");
  assert.match(
    page,
    /<a class="wl" data-wl="getting-started\.md#first-run" href="\.\.\/getting-started\.html#first-run">the guide<\/a>/,
  );
  assert.ok(!page.includes("paperboatlab.org"), "no address on the site, versioned or not");
  assert.match(page, /and Blocks<\/p>/);
  assert.deepEqual(
    r.problems.map((p: SiteProblem) => [p.level, p.kind]),
    [["warning", "guide-link-unplaced"]],
  );
  // a heading it hasn't is the check's, as for any link to a heading
  write(root, {
    "stations/wiring.md": "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[x](pb:rig/getting-started#nothing)\n",
  });
  const bad = await siteOf(root, path.join(tmp, "site2"), "/no-dist");
  assert.deepEqual(
    bad.problems.map((p: SiteProblem) => p.kind),
    ["link-to-heading"],
  );
});

test("a hub's own file at a path the export writes never replaces the export's; the check still says so", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-own-files-");
  const root = write(path.join(tmp, "docs"), {
    ...DOCS,
    "reader/contents.json": "{}\n",
    "reader/search.json": "{}\n",
    "help/rig.page.start.html": "<p>mine</p>\n",
    "index.md":
      "# Rig guide\n\n![The rig running](shots/rig-run-light.webp)\n\n![a](reader/contents.json) ![b](reader/search.json) ![c](help/rig.page.start.html)\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
  });
  const r = await siteOf(root, path.join(tmp, "site"), "/no-dist");
  const read = (f: string) => fs.readFileSync(path.join(tmp, "site", f), "utf8");
  assert.ok(JSON.parse(read("reader/contents.json")).contents, "the export's contents");
  assert.ok(JSON.parse(read("reader/search.json")).pages, "the export's search");
  assert.ok(!read("help/rig.page.start.html").includes("mine"), "the export's help page");
  assert.deepEqual(
    r.problems
      .filter((p: SiteProblem) => p.kind === "export-collision")
      .map((p: SiteProblem) => p.note)
      .sort(),
    ["reader/contents.json", "reader/search.json", "help/rig.page.start.html"].sort(),
  );
});

test("only platform = true makes a hub the paperboat guide; a name that starts with Paperboat does not", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-platform-name-");
  const files = {
    "index.md": "# Notes\n\n[a](pb:paperboat/index#top) [b](pb:paperboat/other)\n\n```toctree\n[[other]]\n```\n",
    "other.md": "# Other\n",
  };
  const named = write(path.join(tmp, "Paperboat notes"), files);
  await siteOf(named, path.join(tmp, "plain"), "/no-dist");
  const plain = fs.readFileSync(path.join(tmp, "plain", "index.html"), "utf8");
  assert.doesNotMatch(plain, /data-wl="other\.md"[^>]*>b</, "not a link to its own page");
  const marked = write(path.join(tmp, "platform"), {
    ...files,
    ".malachite/reader.toml": "platform = true\n",
  });
  await siteOf(marked, path.join(tmp, "own"), "/no-dist");
  const own = fs.readFileSync(path.join(tmp, "own", "index.html"), "utf8");
  assert.match(own, /data-wl="other\.md"[^>]*>b</, "a link to its own page");
});

test("a note named reader or help, and a folder of either name, is a page like any other", { skip }, async () => {
  const tmp = tempDir("malachite-names-");
  const root = write(path.join(tmp, "docs"), {
    ...DOCS,
    "index.md":
      "# Rig guide\n\n![The rig running](shots/rig-run-light.webp)\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n[[reader]]\n[[help]]\n[[help/run]]\n[[reader/index]]\n```\n",
    "reader.md": "# Reader\n\nThe reader.\n",
    "help.md": "# Help\n\nHelp.\n",
    "help/run.md": "# Run\n\nRun it.\n",
    "reader/index.md": "# The reader folder\n\n```toctree\n[[notes]]\n```\n",
    "reader/notes.md": "# Notes\n",
  });
  const r = await siteOf(root, path.join(tmp, "site"), "/no-dist");
  assert.deepEqual(r.problems, []);
  for (const f of ["reader.html", "help.html", "help/run.html", "reader/index.html", "reader/notes.html"])
    assert.ok(fs.existsSync(path.join(tmp, "site", f)), f);
  // the export's own files are where the kit's F1 reads them
  for (const f of ["reader/contents.json", "reader/search.json", "reader/help.json", "help/rig.page.start.html"])
    assert.ok(fs.existsSync(path.join(tmp, "site", f)), f);
});

test("--guides takes a localhost preview and a relative path; a relative one is from the export's folder on every page", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-guides-local-");
  const root = write(path.join(tmp, "docs"), {
    ...DOCS,
    "stations/wiring.md":
      "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[a](pb:paperboat/x#y) [b](pb:simplicial/blocks) [c](pb:julix/run)\n",
    "index.md":
      "# Rig guide\n\n[d](pb:simplicial/blocks)\n\n![The rig running](shots/rig-run-light.webp)\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
  });
  const guides = write(path.join(tmp, "g"), {
    "guides.json": JSON.stringify({
      paperboat: "http://localhost:8000/docs/paperboat/next/",
      simplicial: "../simplicial/next/",
      julix: "http://127.0.0.1:8001/julix/",
    }),
  });
  await siteOf(root, path.join(tmp, "site"), "/no-dist", { guides: readGuides(path.join(guides, "guides.json")) });
  const wiring = fs.readFileSync(path.join(tmp, "site", "stations/wiring.html"), "utf8");
  assert.ok(wiring.includes('href="http://localhost:8000/docs/paperboat/next/x.html#y"'));
  assert.ok(wiring.includes('href="http://127.0.0.1:8001/julix/run.html"'));
  assert.ok(wiring.includes('href="../../simplicial/next/blocks.html"'), "from a page in a folder");
  assert.ok(
    fs.readFileSync(path.join(tmp, "site", "index.html"), "utf8").includes('href="../simplicial/next/blocks.html"'),
  );
});

test("a link to a heading: a wiki link's `#Heading`, a deep heading, and GitHub's id for it all land", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-anchors-");
  const root = write(path.join(tmp, "docs"), {
    ...DOCS,
    "getting-started.md":
      "---\nhelp: [rig.page.start, 'rig.dialog.run#First run']\n---\n# Getting started\n\n## First run\n\n### Read-only: examples (pb#85)\n\n#### Deep one\n\nSee [the wiring](stations/wiring.md).\n",
    "stations/wiring.md":
      "---\nhelp: rig.panel.wires\n---\n# Wiring\n\n[[getting-started#First run]] and [[getting-started#deep-one|deep]] and [gh](../getting-started.md#read-only-examples-pb85) and [ours](../getting-started.md#read-only-examples-pb-85)\n",
  });
  const r = await siteOf(root, path.join(tmp, "site"), "/no-dist");
  assert.deepEqual(r.problems, []);
  const page = fs.readFileSync(path.join(tmp, "site", "stations/wiring.html"), "utf8");
  assert.ok(page.includes('href="../getting-started.html#first-run"'), "a wiki link keeps its heading");
  assert.ok(page.includes('href="../getting-started.html#deep-one"'));
  const target = fs.readFileSync(path.join(tmp, "site", "getting-started.html"), "utf8");
  assert.ok(target.includes('<h4 id="deep-one">Deep one</h4>'), "an h4 has its id");
  assert.ok(target.includes('<span id="read-only-examples-pb85"></span>'), "GitHub's id lands too");
});

test("another guide's export is read with the ids the export gives, aliases and all (one rule)", { skip }, async () => {
  const tmp = tempDir("malachite-ids-");
  const root = write(path.join(tmp, "docs"), {
    ".malachite/hub.toml": 'id = "h_ids"\nname = "Ids"\nschema = 3\n',
    "index.md":
      "# Ids\n\n## Ports\n\n## Ports\n\n## Ports 1\n\n### Ports 1\n\n## Read-only (pb#85)\n\n## Read-only (pb#85)\n\n#### Deep\n",
  });
  const out = path.join(tmp, "site");
  await siteOf(root, out, "/no-dist");
  const page = fs.readFileSync(path.join(out, "index.html"), "utf8");
  const real = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  const read = readExport(out);
  assert.ok(!("bad" in read));
  const ids = [...(read as { headings: Map<string, Set<string>> }).headings.get("index")!];
  for (const id of ids) assert.ok(real.has(id), `${id}: the export's read ids are the page's`);
  for (const id of real) assert.ok(ids.includes(id), `${id}: the page's ids are the ones read`);
  for (const id of [
    "ports",
    "ports-2",
    "ports-1",
    "ports-1-2",
    "read-only-pb-85",
    "read-only-pb-85-2",
    "read-only-pb85",
    "read-only-pb85-1",
    "deep",
  ])
    assert.ok(real.has(id), id);
});
