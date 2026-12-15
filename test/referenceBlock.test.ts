// The reference block (malachite#347): ```reference messages``` in a docs hub draws the app's messages from its
// export/messages.json. Exported, each of the app's own messages is a section whose heading's id is its help id: in
// help.json, with a help/<id>.html that lands on it, so Julix's message ids are documented without a line of front
// matter. The block's file is a link (backlinks, the graph). `--check` fails a block of no kind, of a file the hub
// hasn't, or of a file of another schema. The tables and sections themselves are test/reader.test.ts's kept copies.
// Needs the build's renderer (dist/render.js), as site.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Hub } from "../server/hub.ts";
import { parse } from "../server/note.ts";
import { Index } from "../server/noteIndex.ts";
import { RENDER_JS } from "../server/reader.ts";
import { siteOf } from "../server/site.ts";
import type { SiteProblem } from "../server/siteCheck.ts";
import { referenceOf } from "../shared/reader/reference.ts";
import { tempDir } from "./browser.ts";

const skip = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";
const JULIX = path.join(import.meta.dirname, "exports", "julix");
const julix = (f: string) => fs.readFileSync(path.join(JULIX, f), "utf8");
type Message = { id: string; from: string; title: string };
const MESSAGES: Message[] = JSON.parse(julix("messages.json")).messages;
const OWN = MESSAGES.filter((m) => m.from !== "kit").map((m) => m.id);
const KIT = MESSAGES.filter((m) => m.from === "kit").map((m) => m.id);
/** Julix's help ids, its messages' only: the rest would want pages of their own. */
const HELP_IDS = (() => {
  const j = JSON.parse(julix("help-ids.json"));
  return `${JSON.stringify({ ...j, ids: j.ids.filter((e: { kind: string }) => e.kind === "message") }, null, 2)}\n`;
})();

const DOCS: Record<string, string> = {
  ".malachite/hub.toml": 'id = "h_julixref"\nname = "Julix"\nschema = 3\n',
  "index.md": "# Julix\n\n```toctree\n[[reference]]\n[[messages]]\n```\n",
  "reference.md":
    "# Reference\n\n## Keys\n\n```reference keys\n```\n\n## Commands\n\n```reference commands\n```\n\n## Settings\n\n```reference settings\n```\n",
  "messages.md": "# Messages\n\n```reference messages\n```\n",
  "export/keys.json": julix("keys.json"),
  "export/commands.json": julix("commands.json"),
  "export/settings.json": julix("settings.json"),
  "export/messages.json": julix("messages.json"),
  "export/help-ids.json": HELP_IDS,
};
function write(dir: string, files: Record<string, string | null>) {
  for (const [f, t] of Object.entries(files)) {
    const abs = path.join(dir, f);
    if (t === null) fs.rmSync(abs, { force: true });
    else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, t);
    }
  }
  return dir;
}

test("the info string: a kind, and a file from the hub's root, export/<kind>.json unless it names one", () => {
  assert.deepEqual(referenceOf("reference keys"), { kind: "keys", file: "export/keys.json" });
  assert.deepEqual(referenceOf(" reference  messages export/launcher/messages.json "), {
    kind: "messages",
    file: "export/launcher/messages.json",
  });
  assert.equal(referenceOf("referencekeys"), null);
  assert.equal(referenceOf("julia"), null);
});

test("Julix's messages: a section each, its help id in help.json and help/<id>.html", { skip }, async () => {
  const tmp = tempDir("malachite-reference-");
  const root = write(path.join(tmp, "docs"), DOCS),
    out = path.join(tmp, "site");
  const r = await siteOf(root, out, "/no-dist");
  // documented by the block alone; the kit's messages by the export's own pages, from the file's kit entries
  assert.deepEqual(r.problems, []);
  for (const id of KIT) assert.ok(fs.existsSync(path.join(out, "help", `${id}.html`)), `${id}: a help page`);
  const help = JSON.parse(fs.readFileSync(path.join(out, "reader/help.json"), "utf8")).help;
  assert.deepEqual(help, Object.fromEntries(OWN.map((id) => [id, `messages#${id}`])));
  const page = fs.readFileSync(path.join(out, "messages.html"), "utf8");
  for (const id of OWN) {
    assert.ok(page.includes(`<h2 id="${id}">`), `${id}: its section`);
    assert.match(
      fs.readFileSync(path.join(out, "help", `${id}.html`), "utf8"),
      new RegExp(`url=\\.\\./messages\\.html#${id.replace(/\./g, "\\.")}"`),
    );
  }
  for (const id of KIT) assert.ok(!page.includes(`id="${id}"`), `${id}: the platform's`);
  // On this page lists them, by the help id (search.json has the page's words)
  assert.match(page, /<p class="pb-shared">The messages every Paperboat app shows the same way/);
});

test("a hub that says it is the platform guide (reader.toml platform = true) draws the kit's messages too", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-reference-");
  const root = write(path.join(tmp, "docs"), {
    ...DOCS,
    ".malachite/reader.toml": "platform = true\n",
    "export/help-ids.json": JSON.stringify({
      schema: "paperboat-help-ids/1",
      ids: MESSAGES.map((m) => ({ id: m.id, kind: "message", title: m.title })),
    }),
  });
  const out = path.join(tmp, "site");
  const r = await siteOf(root, out, "/no-dist");
  assert.deepEqual(r.problems, []);
  const page = fs.readFileSync(path.join(out, "messages.html"), "utf8");
  for (const id of [...OWN, ...KIT]) assert.ok(page.includes(`<h2 id="${id}">`), `${id}: its section`);
  assert.ok(!page.includes("pb-shared"), "nothing left to the platform's guide: it is the platform's guide");
  const help = JSON.parse(fs.readFileSync(path.join(out, "reader/help.json"), "utf8")).help;
  for (const id of KIT) assert.equal(help[id], `messages#${id}`);
  assert.match(
    fs.readFileSync(path.join(out, "help", `${KIT[0]}.html`), "utf8"),
    new RegExp(`url=\\.\\./messages\\.html#${KIT[0].replace(/\./g, "\\.")}"`),
  );
  // off by default: the same hub without the key leaves them out
  fs.rmSync(path.join(root, ".malachite/reader.toml"));
  const off = await siteOf(root, path.join(tmp, "off"), "/no-dist");
  assert.ok(!fs.readFileSync(path.join(tmp, "off", "messages.html"), "utf8").includes(`id="${KIT[0]}"`));
  assert.deepEqual(off.problems, []);
});

test("the block's file is a link of its note: backlinks and the graph see it", () => {
  const root = write(path.join(tempDir("malachite-reference-"), "docs"), DOCS);
  assert.deepEqual(parse(DOCS["messages.md"]).links, ["export/messages.json"]);
  assert.deepEqual(parse("```reference messages export/launcher/messages.json\n```\n").links, [
    "export/launcher/messages.json",
  ]);
  assert.deepEqual(parse("```reference shortcuts\n```\n").links, [], "no kind: no file");
  const index = new Index(new Hub(root));
  index.build();
  assert.deepEqual(index.backlinks("export/messages.json"), ["messages.md"]);
  assert.deepEqual(index.backlinks("export/keys.json"), ["reference.md"]);
});

const BAD: { name: string; block: string; files?: Record<string, string>; says: RegExp }[] = [
  {
    name: "a kind that isn't one",
    block: "reference shortcuts",
    says: /^reference shortcuts: “shortcuts” is not a kind of reference \(keys, commands, settings, messages\)$/,
  },
  {
    name: "a file the hub hasn't",
    block: "reference messages export/launcher/messages.json",
    says: /^reference messages export\/launcher\/messages\.json: export\/launcher\/messages\.json: no such file/,
  },
  {
    name: "an old schema",
    block: "reference keys export/old-keys.json",
    files: { "export/old-keys.json": '{ "schema": "paperboat-keys/0", "keys": [] }\n' },
    says: /^reference keys export\/old-keys\.json: export\/old-keys\.json: schema "paperboat-keys\/0", not paperboat-keys\/1$/,
  },
  {
    name: "another kind's file",
    block: "reference keys export/messages.json",
    says: /schema "paperboat-messages\/1", not paperboat-keys\/1$/,
  },
];

test("--check: a reference block of no kind, no file or another schema fails", { skip }, async () => {
  const tmp = tempDir("malachite-reference-");
  for (const [i, b] of BAD.entries()) {
    const root = write(path.join(tmp, `hub-${i}`), {
      ...DOCS,
      ...b.files,
      "reference.md": `# Reference\n\n\`\`\`${b.block}\n\`\`\`\n`,
    });
    const r = await siteOf(root, path.join(tmp, `site-${i}`), "/no-dist");
    const errors = r.problems.filter((p: SiteProblem) => p.level === "error");
    assert.deepEqual(
      errors.map((p) => [p.kind, p.note]),
      [["reference", "reference.md"]],
      `${b.name}: ${JSON.stringify(errors)}`,
    );
    assert.match(errors[0].message, b.says, b.name);
    // the page says so where the block is
    assert.match(
      fs.readFileSync(path.join(tmp, `site-${i}`, "reference.html"), "utf8"),
      /<div class="nudge"[^>]*>[\s\S]*?Can't show <code>reference /,
    );
  }
});

test("the line on the shared entries links the platform guide's page, from --guides; with no address it is words", {
  skip,
}, async () => {
  const tmp = tempDir("malachite-reference-");
  const root = write(path.join(tmp, "docs"), DOCS);
  await siteOf(root, path.join(tmp, "given"), "/no-dist", {
    guides: { urls: { paperboat: "https://example.org/pb/0.4" } },
  });
  const page = fs.readFileSync(path.join(tmp, "given", "reference.html"), "utf8");
  for (const [kind, at] of [
    ["Shortcuts", "user/shortcuts"],
    ["Commands", "user/commands"],
    ["Settings", "user/settings"],
  ])
    assert.ok(
      page.includes(
        `<a href="https://example.org/pb/0.4/${at}.html" target="_blank" rel="noreferrer">the Paperboat ${kind} reference</a>`,
      ),
      `${kind}: its page, not the guide's start`,
    );
  await siteOf(root, path.join(tmp, "none"), "/no-dist");
  const none = fs.readFileSync(path.join(tmp, "none", "reference.html"), "utf8");
  assert.ok(none.includes("the Paperboat Shortcuts reference."));
  assert.ok(!none.includes("paperboatlab.org"));
  // the platform guide itself: a link to its own page
  write(root, {
    ".malachite/reader.toml": "platform = true\n",
    "user/shortcuts.md": "# Shortcuts\n",
    "index.md": "# Julix\n\n```toctree\n[[reference]]\n[[messages]]\n[[user/shortcuts]]\n```\n",
  });
  await siteOf(root, path.join(tmp, "own"), "/no-dist");
  assert.match(
    fs.readFileSync(path.join(tmp, "own", "reference.html"), "utf8"),
    /<a href="user\/shortcuts\.html" target="_blank" rel="noreferrer">the Paperboat Shortcuts reference<\/a>/,
  );
});
