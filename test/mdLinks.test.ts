// Markdown link and image paths in the index (the owner's choice B in "Moved media links", 2026-12-13): `parse()`
// records `[t](p)`, `![](p)` and `[label]: p` paths from the note's folder; a rename or move rewrites them along with
// the `[[ ]]` links, in the form they were written in (escapes, `<…>`, `%20`, a title, a `#part`), as one undo; a
// move made outside Malachite gets "Rewrite links to this file"; Backlinks and the graph see them. URLs, absolute
// paths and code are left alone, and a sealed note is never written. The last test drives a move in a browser.
// Needs the built page (npm run build) and a Chrome or Chromium for the last test: set CHROME.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import { hubLinks } from "../client/graphLinks.ts";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { destText, mdDests, parse } from "../server/note.ts";
import { rewriteLinks } from "../server/noteIndex.ts";
import type { Item } from "../shared/types.ts";
import { makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";
import { shoot } from "./shots.ts";

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const bin = path.join(tmp("mdlinks-bin-"), "paperboat");
fs.writeFileSync(bin, '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
process.env.PAPERBOAT_BIN = bin;
process.env.PAPERBOAT_HOME = tmp("mdlinks-pb-");
process.env.HOME = tmp("mdlinks-home-");
process.env.XDG_CONFIG_HOME = tmp("mdlinks-cfg-");

const paths = (line: string) => mdDests(line).map((d) => d.path);

test("mdDests: the forms of a destination, decoded as the renderer decodes them", () => {
  assert.deepEqual(paths("![](pic.png) and [t](notes/a.md)"), ["pic.png", "notes/a.md"]);
  assert.deepEqual(paths("![a](pic.png \"A title\") [b](<my pic.png> 't') [c](x.md (t))"), [
    "pic.png",
    "my pic.png",
    "x.md",
  ]);
  assert.deepEqual(paths("![](my%20pic.png) ![](50%.csv) ![](a\\(1\\).png) ![](f(1).png)"), [
    "my pic.png",
    "50%.csv",
    "a(1).png",
    "f(1).png",
  ]);
  assert.deepEqual(paths("[t](guide.md#setup) [u](data.csv?raw) [v](#only-a-heading)"), ["guide.md", "data.csv"]);
  assert.deepEqual(paths("[![shot](shot.png)](big.png)"), ["shot.png", "big.png"], "an image in a link's text");
  assert.deepEqual(
    paths("[w](https://x.org/a.png) ![](http://x/b.png) [m](mailto:a@b) ![](/abs/c.png) [f](file:///d.png)"),
    [],
    "URLs and absolute paths are no file in the hub",
  );
  assert.deepEqual(paths("\\[not](a.png) [a](b c) [x]() [y](<>)"), [], "escaped, a space, empty");
  assert.deepEqual(paths("[ref]: assets/pic.png"), ["assets/pic.png"], "a reference definition");
  assert.deepEqual(paths('[ref]: <assets/my pic.png> "Title"'), ["assets/my pic.png"]);
  assert.deepEqual(paths("[^1]: footnote.md is a footnote"), [], "a footnote");
  assert.deepEqual(paths("[[wiki]] and ![[pic.png]]"), [], "wikilinks are the other kind");
});

test("destText: any name round-trips, in the form it was written in", () => {
  const names = [
    "pic.png",
    "my pic.png",
    "a(1).png",
    "un)balanced.png",
    "50%.csv",
    "a%20b.png",
    "hash#tag.png",
    "what?.png",
    "back\\slash.png",
    "<angle>.png",
    "ünïcødé 图.png",
    "../up/x.png",
    "./here.png",
  ];
  for (const n of names)
    for (const was of [
      { raw: "plain.png", angle: false },
      { raw: "my pic.png", angle: true },
      { raw: "my%20pic.png", angle: false },
    ]) {
      const t = destText(n, was),
        line = was.angle && t.startsWith("<") ? `![](${t} "t")` : `![](${t} "t")`;
      assert.deepEqual(paths(line), [n], `${n} written as ${t} (${JSON.stringify(was)})`);
    }
  assert.equal(destText("img/pic.png", { raw: "pic.png", angle: false }), "img/pic.png");
  assert.equal(destText("img/my pic.png", { raw: "pic.png", angle: false }), "<img/my pic.png>", "a space: <…>");
  assert.equal(destText("img/my pic.png", { raw: "my pic.png", angle: true }), "<img/my pic.png>");
  assert.equal(destText("img/my pic.png", { raw: "my%20pic.png", angle: false }), "img/my%20pic.png");
  assert.equal(destText("f(1).png", { raw: "x.png", angle: false }), "f\\(1\\).png");
});

test("parse: a note's Markdown paths, not in code or the front matter", () => {
  const n = parse(
    [
      "---",
      "cover: '![](front.png)'",
      "---",
      "# N",
      "![](pic.png) ![again](pic.png) [doc](other.md#part)",
      "`![](code.png)` and [web](https://x.org/y.png)",
      "```python",
      "s = '![](fence.png)'",
      "```",
      "[ref]: refs/r.png",
    ].join("\n"),
  );
  assert.deepEqual(n.mdLinks, ["pic.png", "other.md", "refs/r.png"]);
  assert.deepEqual(n.mdLinkOccurrences, ["pic.png", "pic.png", "other.md", "refs/r.png"]);
  assert.deepEqual(n.links, [], "they are not [[ ]] links");
});

test("rewriteLinks: Markdown paths keep their form, title and #part; code, URLs and the front matter stay", () => {
  const text = [
    "---",
    "image: ![](pic.png)",
    "---",
    "![](pic.png) ![A](<pic.png> \"Title\") [see](pic.png#zoom 'T') ![](./pic.png)",
    "`![](pic.png)` and [web](https://x.org/pic.png) and ![](/pic.png) and [[pic.png]]",
    "```",
    "![](pic.png)",
    "```",
    "[ref]: pic.png (Ref)",
    "![](my%20pic.png) ![](<my pic.png>)",
  ].join("\n");
  const r = rewriteLinks(
    text,
    new Map([["pic.png", "media/pic.png"]]),
    new Map([
      ["pic.png", "../media/pic.png"],
      ["./pic.png", "../media/pic.png"],
      ["my pic.png", "../media/my pic(1).png"],
    ]),
  );
  assert.equal(
    r.text,
    [
      "---",
      "image: ![](pic.png)",
      "---",
      "![](../media/pic.png) ![A](<../media/pic.png> \"Title\") [see](../media/pic.png#zoom 'T') ![](../media/pic.png)",
      "`![](pic.png)` and [web](https://x.org/pic.png) and ![](/pic.png) and [[media/pic.png]]",
      "```",
      "![](pic.png)",
      "```",
      "[ref]: ../media/pic.png (Ref)",
      "![](../media/my%20pic\\(1\\).png) ![](<../media/my pic(1).png>)",
    ].join("\n"),
  );
  assert.equal(r.count, 8);
  assert.deepEqual(rewriteLinks(text, new Map(), new Map()), { text, count: 0 });
});

test("rewriteLinks: a #part or ?query stays inside <…> when the new name needs it (QA M1), and a broken one is mended", () => {
  const md = (pairs: [string, string][]) => new Map(pairs);
  const r = rewriteLinks(
    "[see](notes/other.md#Section) ![p](./pic.png#top) [q](data.csv?raw 'T') [a](<pic.png#x y>)",
    new Map(),
    md([
      ["notes/other.md", "notes/Other notes.md"],
      ["./pic.png", "my photo.png"],
      ["data.csv", "my data (1).csv"],
      ["pic.png", "my photo.png"],
    ]),
  );
  assert.equal(
    r.text,
    "[see](<notes/Other notes.md#Section>) ![p](<my photo.png#top>) [q](<my data (1).csv?raw> 'T') [a](<my photo.png#x y>)",
  );
  // each reads back as a link to the new file, its part kept
  assert.deepEqual(
    mdDests(r.text).map((d) => [d.path, d.rest]),
    [
      ["notes/Other notes.md", "#Section"],
      ["my photo.png", "#top"],
      ["my data (1).csv", "?raw"],
      ["my photo.png", "#x y"],
    ],
  );
  // a part with a space can't go into a plain path: the new one takes <…>
  assert.equal(
    rewriteLinks("[a](<pic.png#x y>)", new Map(), md([["pic.png", "img/pic.png"]])).text,
    "[a](<img/pic.png#x y>)",
  );
  // what 0.6.2's first build wrote, `<…>#part`, is found and written right the next time its file moves
  const broken = '[see](<notes/Other notes.md>#Section) and ![p](<my photo.png>?v=1 "T")';
  assert.deepEqual(
    mdDests(broken).map((d) => [d.path, d.rest]),
    [
      ["notes/Other notes.md", "#Section"],
      ["my photo.png", "?v=1"],
    ],
  );
  assert.deepEqual(parse(broken).mdLinks, ["notes/Other notes.md", "my photo.png"]);
  assert.equal(
    rewriteLinks(
      broken,
      new Map(),
      md([
        ["notes/Other notes.md", "notes/More notes.md"],
        ["my photo.png", "photo.png"],
      ]),
    ).text,
    '[see](<notes/More notes.md#Section>) and ![p](<photo.png?v=1> "T")',
  );
});

test("parse and rewriteLinks: an indented code block and an HTML comment hold no links (QA M3)", () => {
  const text = [
    "# N",
    "",
    "    ![](pic.png) indented code",
    "\t[[pic.png]] a tab",
    "",
    "Text ![](pic.png)",
    "    ![](pic.png) goes on with the paragraph",
    "",
    "- an item",
    "",
    "    ![](pic.png) the item's paragraph",
    "",
    "<!-- ![](pic.png) [[pic.png]] -->",
    "<!--",
    "![](pic.png)",
    "--> after ![](pic.png) (the block's last line: raw too)",
    "`<!--` ![](pic.png)",
    "#tagged",
    "",
    "    #nottag",
  ].join("\n");
  const n = parse(text);
  assert.deepEqual(n.mdLinks, ["pic.png"]);
  assert.deepEqual(n.links, [], "no [[ ]] link outside code and comments");
  assert.deepEqual(n.tags, ["tagged"]);
  const r = rewriteLinks(text, new Map([["pic.png", "img/pic.png"]]), new Map([["pic.png", "img/pic.png"]]));
  assert.equal(r.count, 4);
  assert.equal(
    r.text,
    text
      .replace("Text ![](pic.png)", "Text ![](img/pic.png)")
      .replace("    ![](pic.png) goes on", "    ![](img/pic.png) goes on")
      .replace("    ![](pic.png) the item's", "    ![](img/pic.png) the item's")
      .replace("`<!--` ![](pic.png)", "`<!--` ![](img/pic.png)"),
  );
});

test("parse and rewriteLinks: HTML comments as CommonMark reads them, and indented code in a quote (QA R5, R6)", () => {
  const text = [
    "Write <!-- to open a comment. Then [after](pic.png) is a real link.",
    "",
    "Next para [later](pic.png) too.",
    "",
    "A comment <!-- across",
    "[inside](pic.png) lines --> and [outside](pic.png) it.",
    "",
    "Empty <!--> [short](pic.png) and <!---> [shorter](pic.png).",
    "",
    "A paragraph",
    "<!-- opens a block that",
    "[hides](pic.png)",
    "--> [this line too](pic.png)",
    "",
    "- an item",
    "  <!--",
    "  [in the item's comment](pic.png)",
    "  -->",
    "  [the item's](pic.png)",
    "",
    ">     ![](pic.png) code in a quote",
    "",
    "> a quote",
    "    ![lazy](pic.png) goes on with its paragraph",
    "",
    "> > ![](pic.png) quoted twice",
  ].join("\n");
  const n = parse(text);
  assert.deepEqual(n.mdLinks, ["pic.png"]);
  const r = rewriteLinks(text, new Map(), new Map([["pic.png", "my pic.png"]]));
  const kept = ["inside", "hides", "this line too", "in the item's comment"];
  const moved = ["after", "later", "outside", "short", "shorter", "the item's", "lazy"];
  for (const t of kept) assert.ok(r.text.includes(`[${t}](pic.png)`), `${t}: in a comment, left as it is`);
  for (const t of moved) assert.ok(r.text.includes(`[${t}](<my pic.png>)`), `${t}: a link, rewritten`);
  assert.ok(r.text.includes(">     ![](pic.png) code in a quote"), "indented code in a quote is code");
  assert.ok(r.text.includes("> > ![](<my pic.png>) quoted twice"));
  assert.equal(r.count, moved.length + 1);
});

test("the graph: Markdown links and images are edges, by their path from the note's folder", () => {
  const item = (p: string, mdLinks: string[] = []): Item => ({
    path: p,
    name: path.basename(p, ".md"),
    type: path.extname(p).slice(1),
    title: p,
    props: {},
    tags: [],
    links: [],
    cells: 0,
    mtime: 0,
    size: 0,
    ...(mdLinks.length ? { mdLinks } : {}),
  });
  const items = [
    item("notes/n.md", ["pic.png", "../other", "gone.png", "./pic.png"]),
    item("notes/pic.png"),
    item("other.md"),
    item("pic.png"),
  ];
  assert.deepEqual(
    hubLinks(items, () => null),
    [
      { from: "notes/n.md", to: "notes/pic.png", count: 2 },
      { from: "notes/n.md", to: "other.md" },
    ],
    "a file named twice is one edge (QA N1)",
  );
  assert.deepEqual(
    hubLinks([...items, { ...item("a.md", ["pic.png"]), links: ["pic"] }], (l) =>
      l === "pic" ? "pic.png" : null,
    ).filter((l) => l.from === "a.md"),
    [{ from: "a.md", to: "pic.png", count: 2 }],
  );
});

/** A PNG of `w` × `h`: a sea under a sky, for a test to draw. */
function seaPng(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.concat([Buffer.from(type), data]),
      out = Buffer.alloc(t.length + 8);
    out.writeUInt32BE(data.length, 0);
    t.copy(out, 4);
    out.writeUInt32BE(crc(t), t.length + 4);
    return out;
  };
  const rows: number[] = [];
  for (let y = 0; y < h; y++) {
    rows.push(0);
    for (let x = 0; x < w; x++) {
      const sea = y > h * 0.55,
        t = y / h;
      rows.push(sea ? 20 : 150 + 80 * t, sea ? 90 + 60 * (1 - t) : 190 + 40 * t, sea ? 140 + 40 * (1 - t) : 235);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.from(rows.map(Math.round)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The server on a hub of its own, and a way to ask it. */
async function open(dir: string) {
  const { server } = serve(dir, 0, new Control(path.join(dir, "none.sock"), false));
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const ask = (method: string, url: string, body?: object) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
  return { ask, close: () => server.close() };
}

const NOTE = [
  "# Trip",
  "",
  '![](pic.png) and ![Sea](<pic.png> "The sea") and [the photo](./pic.png#top)',
  "",
  "[Guide](../guide.md) · [web](https://example.org/pic.png) · ![](/pic.png) · `![](pic.png)`",
  "",
].join("\n");
const ROOT = "# Home\n\n![](notes/pic.png) and [[notes/pic.png]]\n";
function hubFiles(dir: string) {
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(dir, "notes", "trip.md"), NOTE);
  fs.writeFileSync(path.join(dir, "notes", "pic.png"), "png");
  fs.writeFileSync(path.join(dir, "index.md"), ROOT);
  fs.writeFileSync(path.join(dir, "guide.md"), "# Guide\n");
}

test("a move rewrites Markdown paths to the file, and from a moved note; one undo takes them back", async () => {
  const dir = makeHub(tmp("mdlinks-move-"), { id: "h_mdlinks_move", name: "md" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    // the index knows them: links, backlinks with their line, and the Rename dialog's count
    const links = await ask("GET", "/api/links?path=notes/trip.md");
    // `pic.png` and `./pic.png` are one file: listed once (QA N1)
    assert.deepEqual(links.json.links, [
      { link: "pic.png", path: "notes/pic.png" },
      { link: "../guide.md", path: "guide.md" },
    ]);
    const back = await ask("GET", "/api/links?path=notes/pic.png");
    assert.deepEqual(
      back.json.backlinks.map((b: { path: string }) => b.path),
      ["notes/trip.md", "index.md"],
    );
    assert.deepEqual(
      back.json.backlinks.map((b: { path: string; count: number }) => [b.path, b.count]),
      [
        ["notes/trip.md", 3],
        ["index.md", 2],
      ],
    );
    const impact = await ask("GET", "/api/link-impact?path=notes/pic.png");
    assert.deepEqual(impact.json, { links: 5, notes: 2, sealed: [], stale: [] }, "4 Markdown and 1 [[ ]]");

    // the picture moves: every path to it follows, in the form it was written in
    const moved = await ask("POST", "/api/move", { from: "notes/pic.png", to: "media/pic.png" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.deepEqual(moved.json.links, {
      notes: ["index.md", "notes/trip.md"],
      links: 5,
      sealed: [],
      sealedLinks: 0,
    });
    assert.equal(
      read("notes/trip.md"),
      NOTE.replace(
        '![](pic.png) and ![Sea](<pic.png> "The sea") and [the photo](./pic.png#top)',
        '![](../media/pic.png) and ![Sea](<../media/pic.png> "The sea") and [the photo](../media/pic.png#top)',
      ),
    );
    assert.equal(read("index.md"), "# Home\n\n![](media/pic.png) and [[media/pic.png]]\n");

    // undo: the file and every path back, byte for byte (the `./` too: the texts are put back, QA M2)
    const undo = await ask("POST", "/api/move", { from: "media/pic.png", to: "notes/pic.png", undone: true });
    assert.equal(undo.status, 200, JSON.stringify(undo.json));
    const plain = NOTE;
    assert.equal(read("notes/trip.md"), plain);
    assert.equal(read("index.md"), ROOT);
    // and redo puts the rewrite back as it was
    const redo = await ask("POST", "/api/move", { from: "notes/pic.png", to: "media/pic.png", undone: true });
    assert.equal(redo.status, 200, JSON.stringify(redo.json));
    assert.equal(read("index.md"), "# Home\n\n![](media/pic.png) and [[media/pic.png]]\n");
    assert.equal(
      (await ask("POST", "/api/move", { from: "media/pic.png", to: "notes/pic.png", undone: true })).status,
      200,
    );
    assert.equal(read("notes/trip.md"), NOTE);

    // the note moves deeper: its own paths to what stayed follow it
    const note = await ask("POST", "/api/move", { from: "notes/trip.md", to: "notes/2026/trip.md" });
    assert.equal(note.status, 200, JSON.stringify(note.json));
    assert.equal(
      read("notes/2026/trip.md"),
      plain
        .replace(
          '![](pic.png) and ![Sea](<pic.png> "The sea") and [the photo](./pic.png#top)',
          '![](../pic.png) and ![Sea](<../pic.png> "The sea") and [the photo](../pic.png#top)',
        )
        .replace("[Guide](../guide.md)", "[Guide](../../guide.md)"),
    );
    const undoNote = await ask("POST", "/api/move", {
      from: "notes/2026/trip.md",
      to: "notes/trip.md",
      undone: true,
    });
    assert.equal(undoNote.status, 200, JSON.stringify(undoNote.json));
    assert.equal(read("notes/trip.md"), plain);

    // the folder with the note and the picture: the paths inside it still hold; only the root's change
    const folder = await ask("POST", "/api/move", { from: "notes", to: "journal" });
    assert.equal(folder.status, 200, JSON.stringify(folder.json));
    assert.equal(read("journal/trip.md"), plain, "nothing inside the folder changed");
    assert.equal(read("index.md"), "# Home\n\n![](journal/pic.png) and [[journal/pic.png]]\n");
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a rename to a name with a space keeps a link's #part inside <…>, and undo puts every file back (QA M1, M2)", async () => {
  const dir = makeHub(tmp("mdlinks-undo-"), { id: "h_mdlinks_undo", name: "md" });
  const files: Record<string, string> = {
    "index.md": "# Home\n\n[see](notes/other.md#Section) and [[notes/sub/deep]] and ![](./notes/pic.png?v=1)\n",
    "notes/other.md": "# Other\n\n## Section\n",
    "notes/trip.md": "# Trip\n\n[[sub/deep]] and [o](./other.md#Section) and [1]\n\n[1]: pic.png\n",
    "notes/sub/deep.md": "# Deep\n",
    "notes/pic.png": "png",
    "media/.keep": "",
  };
  for (const [p, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), t);
  }
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  const same = () => {
    for (const [p, t] of Object.entries(files)) assert.equal(read(p), t, `${p} byte for byte`);
  };
  const move = async (from: string, to: string, undone = false) => {
    const r = await ask("POST", "/api/move", { from, to, undone });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };
  try {
    // M1: the #part stays inside the brackets, and the link is still one (the Links panel counts it)
    await move("notes/other.md", "notes/Other notes.md");
    assert.equal(
      read("index.md"),
      "# Home\n\n[see](<notes/Other notes.md#Section>) and [[notes/sub/deep]] and ![](./notes/pic.png?v=1)\n",
    );
    assert.equal(
      read("notes/trip.md"),
      files["notes/trip.md"].replace("(./other.md#Section)", "(<./Other notes.md#Section>)"),
    );
    const links = (await ask("GET", "/api/links?path=index.md")).json.links;
    assert.deepEqual(
      links.map((l: { path: string }) => l.path),
      ["notes/sub/deep.md", "notes/Other notes.md", "notes/pic.png"],
    );
    // M2: undo puts every file back as it was, and so does each later undo
    await move("notes/Other notes.md", "notes/other.md", true);
    same();
    await move("notes/pic.png", "media/my photo.png");
    assert.match(read("index.md"), /!\[\]\(<\.\/media\/my photo\.png\?v=1>\)/);
    await move("media/my photo.png", "notes/pic.png", true);
    same();
    // a folder: the links into it, and those inside it that its move made longer, back as they were
    await move("notes", "media/notes");
    assert.notEqual(read("index.md"), files["index.md"]);
    await move("media/notes", "notes", true);
    same();
    // a note changed since the move has its links rewritten back instead; the others are put back as they were
    await move("notes/other.md", "other.md");
    const edited = `${read("index.md")}\nA line typed since.\n`;
    fs.writeFileSync(path.join(dir, "index.md"), edited);
    await new Promise((r) => setTimeout(r, 300)); // the watcher sees the edit
    await move("other.md", "notes/other.md", true);
    assert.equal(read("index.md"), `${files["index.md"]}\nA line typed since.\n`);
    assert.equal(read("notes/trip.md"), files["notes/trip.md"]);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a sealed note keeps its Markdown paths, and the move says so", async () => {
  const dir = makeHub(tmp("mdlinks-sealed-"), { id: "h_mdlinks_sealed", name: "md" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    assert.equal((await ask("POST", "/api/seal", { path: "notes/trip.md" })).status, 200);
    const sealed = read("notes/trip.md");
    const impact = await ask("GET", "/api/link-impact?path=notes/pic.png");
    assert.deepEqual(impact.json.sealed, ["notes/trip.md"]);
    const moved = await ask("POST", "/api/move", { from: "notes/pic.png", to: "media/pic.png" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    // only the sealed note's own links are left: "3 links left in 1 sealed note" (QA M4)
    assert.deepEqual(moved.json.links, { notes: ["index.md"], links: 2, sealed: ["notes/trip.md"], sealedLinks: 3 });
    assert.equal(read("notes/trip.md"), sealed);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("moved outside Malachite: Rewrite links to this file covers Markdown paths, and its undo", async () => {
  const dir = makeHub(tmp("mdlinks-outside-"), { id: "h_mdlinks_outside", name: "md" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    await ask("POST", "/api/versions/checkpoint", {});
    fs.mkdirSync(path.join(dir, "notes", "assets"));
    fs.renameSync(path.join(dir, "notes", "pic.png"), path.join(dir, "notes", "assets", "pic.png"));
    const indexed = async () =>
      (await ask("GET", "/api/index")).json.some((i: { path: string }) => i.path === "notes/assets/pic.png");
    for (let n = 0; n < 100 && !(await indexed()); n++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(await indexed(), "the index follows the file");
    assert.ok((await ask("POST", "/api/versions/checkpoint", {})).json.id, "a version with the move");

    const impact = await ask("GET", "/api/link-impact?path=notes/assets/pic.png");
    assert.deepEqual(impact.json.stale, [{ path: "notes/assets/pic.png", from: "notes/pic.png", links: 5, notes: 2 }]);

    const done = await ask("POST", "/api/rewrite-links", { from: "notes/pic.png", to: "notes/assets/pic.png" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.deepEqual(done.json.links, {
      notes: ["index.md", "notes/trip.md"],
      links: 5,
      sealed: [],
      sealedLinks: 0,
    });
    assert.equal(
      read("notes/trip.md"),
      NOTE.replace(
        '![](pic.png) and ![Sea](<pic.png> "The sea") and [the photo](./pic.png#top)',
        '![](assets/pic.png) and ![Sea](<assets/pic.png> "The sea") and [the photo](./assets/pic.png#top)',
      ),
    );
    assert.equal(read("index.md"), "# Home\n\n![](notes/assets/pic.png) and [[notes/assets/pic.png]]\n");
    assert.deepEqual((await ask("GET", "/api/link-impact?path=notes/assets/pic.png")).json.stale, []);

    const undone = await ask("POST", "/api/rewrite-links", {
      from: "notes/pic.png",
      to: "notes/assets/pic.png",
      undo: true,
    });
    assert.equal(undone.status, 200, JSON.stringify(undone.json));
    assert.equal(read("notes/trip.md"), NOTE);
    assert.equal(read("index.md"), ROOT);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a note moved outside Malachite: its own Markdown paths are offered too", async () => {
  const dir = makeHub(tmp("mdlinks-own-"), { id: "h_mdlinks_own", name: "md" });
  hubFiles(dir);
  const { ask, close } = await open(dir);
  const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
  try {
    await ask("POST", "/api/versions/checkpoint", {});
    fs.renameSync(path.join(dir, "notes", "trip.md"), path.join(dir, "trip.md"));
    const indexed = async () =>
      (await ask("GET", "/api/index")).json.some((i: { path: string }) => i.path === "trip.md");
    for (let n = 0; n < 100 && !(await indexed()); n++) await new Promise((r) => setTimeout(r, 50));
    assert.ok((await ask("POST", "/api/versions/checkpoint", {})).json.id);
    const stale = (await ask("GET", "/api/link-impact?path=trip.md")).json.stale;
    assert.deepEqual(stale, [{ path: "trip.md", from: "notes/trip.md", links: 4, notes: 1 }]);
    const done = await ask("POST", "/api/rewrite-links", { from: "notes/trip.md", to: "trip.md" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(
      read("trip.md"),
      NOTE.replace(
        '![](pic.png) and ![Sea](<pic.png> "The sea") and [the photo](./pic.png#top)',
        '![](notes/pic.png) and ![Sea](<notes/pic.png> "The sea") and [the photo](./notes/pic.png#top)',
      ).replace("[Guide](../guide.md)", "[Guide](guide.md)"),
    );
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Files: dragging a picture into a folder keeps the note's ![](path) drawing it, and Ctrl Z takes it back (and the sealed-note warning, QA L-a)", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmpDir = tempDir("malachite-mdlinks-ui-");
  const dir = path.join(tmpDir, "hub");
  makeHub(dir, { id: "h_mdlinks_ui", name: "md" });
  fs.mkdirSync(path.join(dir, "media"));
  fs.writeFileSync(path.join(dir, "media", ".keep"), "");
  const png = seaPng(320, 140); // a real picture, so the note draws it
  fs.writeFileSync(path.join(dir, "photo.png"), png);
  const note = '# Trip\n\n![The sea](photo.png)\n\n[Full size](<photo.png> "Open it")\n';
  fs.writeFileSync(path.join(dir, "trip.md"), note);
  fs.writeFileSync(path.join(dir, "kept.md"), "# Kept\n\n![](photo.png)\n");
  const { browser, url, close } = await startApp(dir, { tmp: tmpDir });
  const read = () => fs.readFileSync(path.join(dir, "trip.md"), "utf8");
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=trip.md&mode=blocks`);
    await page.locator(".pm-doc .pm-media img").waitFor();
    const sealed = await page.evaluate(() =>
      fetch("/api/seal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"path":"kept.md"}',
      }).then((r) => r.status),
    );
    assert.equal(sealed, 200);
    const kept = fs.readFileSync(path.join(dir, "kept.md"), "utf8");

    const row = (name: string) => page.locator(`.file-row[data-path="${name}"]`);
    // the Rename dialog counts the Markdown paths with the [[ ]] links
    await row("photo.png").click();
    await row("photo.png").focus();
    await page.keyboard.press("F2");
    const dialog = page.getByRole("dialog", { name: "Rename" });
    await dialog.getByText("Rewrites 2 links across 1 note").waitFor();
    await shoot(page, "md-links-rename");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.goto(`${url}?open=trip.md&mode=blocks`);
    await page.locator(".pm-doc .pm-media img").waitFor();

    await row("photo.png").dragTo(row("media"));
    await waitForFile(path.join(dir, "trip.md"), (t) => t.includes("media/photo.png"));
    assert.equal(read(), '# Trip\n\n![The sea](media/photo.png)\n\n[Full size](<media/photo.png> "Open it")\n');
    assert.ok(fs.existsSync(path.join(dir, "media", "photo.png")));
    // the note still draws the picture, from where it is now
    await page.waitForFunction(() => {
      const i = document.querySelector<HTMLImageElement>(".pm-doc .pm-media img");
      return !!i && i.complete && i.naturalWidth > 0 && decodeURIComponent(i.src).includes("path=media/photo.png");
    });
    await page.locator(".toast", { hasText: /link/i }).first().waitFor();
    const warning = page.locator(".toast", { hasText: "left in 1 sealed note" });
    await warning.waitFor();
    await shoot(page, "md-links-moved");

    // Ctrl Z in Files: the picture and the note's paths go back, and the sealed note's links name it again: the
    // warning that they don't leaves with the undo (QA L-a)
    await row("media").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await waitForFile(path.join(dir, "trip.md"), note);
    assert.ok(fs.existsSync(path.join(dir, "photo.png")));
    await page.locator(".toast", { hasText: "back" }).first().waitFor();
    await warning.waitFor({ state: "detached" });
    assert.equal(fs.readFileSync(path.join(dir, "kept.md"), "utf8"), kept);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
