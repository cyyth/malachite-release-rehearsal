// The reader's contents from the toctree blocks (malachite#320): the lines, the walk from `start`, numbers, previous
// and next, Other pages and every check; a toctree's lines as the index's links and backlinks.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { contents, folderNamed, neighbours, problemText, toctreeLines } from "../shared/reader/contents.ts";
import { Hub } from "../server/hub.ts";
import { parse } from "../server/note.ts";
import { Index } from "../server/noteIndex.ts";
import { readerContents, withRenames } from "../server/reader.ts";
import { missingIn } from "../client/create.ts";
import { bookContents } from "../shared/reader/book.ts";
import { tempDir } from "./browser.ts";

/** The mockup's hub: Simplicial's user guide. */
const GUIDE: Record<string, string> = {
  ".paperboat/hub.toml": 'id = "h_guide"\nname = "guide"\nschema = 3\n',
  "index.md":
    "# Simplicial user guide\nThe user guide of Simplicial.\n\n```toctree\n[[getting-started/index]]\n[[stations/index]]\n[[toolkits/index]]\n```\n",
  "getting-started/index.md": "# Getting started\n\n```toctree\n[[install]]\n[[first-flow]]\n```\n",
  "getting-started/install.md": "# Install\n",
  "getting-started/first-flow.md": "---\ntitle: Your first flow\n---\n# A flow\n",
  "stations/index.md":
    "# Stations\nA station is one rig.\n\n```toctree\n[[what-a-station-is]]\n[[placing-blocks]]\n[[wiring]]\n[[running]]\n[[reading-a-scope]]\n[[scopes-in-depth]]\n```\n",
  "stations/what-a-station-is.md": "# What a station is\n",
  "stations/placing-blocks.md": "# Placing blocks\n",
  "stations/wiring.md": "# Wiring a station\n",
  "stations/running.md": "# Running and stopping\n",
  "stations/reading-a-scope.md": "# Reading a Scope\n",
  "stations/old-wiring-notes.md": "# Old wiring notes\n",
  "toolkits/index.md": "# Toolkits\n\n```toctree\n[[toolkits/base]]\n```\n",
  "toolkits/base.md": "# The base toolkit\n",
  "glossary.md": "# Glossary\n",
  "release-notes-draft.md": "# Release notes (draft)\n",
};
function hubOf(files: Record<string, string>) {
  const dir = path.join(tempDir("mlc-contents-"), "hub");
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  const hub = new Hub(dir),
    index = new Index(hub);
  index.build();
  return { hub, index, done: () => fs.rmSync(path.dirname(dir), { recursive: true, force: true }) };
}
const rows = (es: ReturnType<typeof contents>["tree"], depth = 0): string[] =>
  es.flatMap((e) => [`${"  ".repeat(depth)}${e.number.join(".")} ${e.title}`, ...rows(e.children, depth + 1)]);

test("a toctree's lines: one [[link]] a line, blank lines skipped, anything else flagged; only toctree fences", () => {
  assert.deepEqual(
    toctreeLines(
      "# x\n\n```toctree\n[[a]]\n\n[[b|B]]\n[[c#part]]\nnot a link\n[[d]] and more\n```\n\n```md\n[[e]]\n```\n",
    ),
    [
      { line: 3, text: "[[a]]", target: "a" },
      { line: 5, text: "[[b|B]]", target: "b" },
      { line: 6, text: "[[c#part]]", target: "c" },
      { line: 7, text: "not a link" },
      { line: 8, text: "[[d]] and more" },
    ],
  );
  assert.deepEqual(toctreeLines("~~~toctree\n[[a]]\n~~~\n"), [{ line: 1, text: "[[a]]", target: "a" }]);
  assert.deepEqual(toctreeLines("```toctreex\n[[a]]\n```\n"), []);
});

test("the heading above a toctree block is the caption of the group it starts (malachite#435)", () => {
  // the title (#) is the note's own; a ## or deeper above a block names its group, once; fences and inline marks are not headings
  assert.deepEqual(
    toctreeLines(
      "# Guide\n\n```toctree\n[[a]]\n```\n\n## The `Rig` [[guide|guides]]\n\n```toctree\n[[b]]\n[[c]]\n```\n\n```sh\n## not a heading\n```\n\n```toctree\n[[d]]\n```\n\n### Reference ###\n\n```toctree\n[[e]]\n```\n",
    ),
    [
      { line: 3, text: "[[a]]", target: "a" },
      { line: 9, text: "[[b]]", target: "b", group: "The Rig guides" },
      { line: 10, text: "[[c]]", target: "c" },
      { line: 18, text: "[[d]]", target: "d" },
      { line: 24, text: "[[e]]", target: "e", group: "Reference" },
    ],
  );
  // an underscore is taken away only as emphasis around words: a name keeps it
  assert.deepEqual(
    toctreeLines("# T\n\n## The on_this_page key and _emphasis_ and __strong__\n\n```toctree\n[[a]]\n```\n"),
    [{ line: 5, text: "[[a]]", target: "a", group: "The on_this_page key and emphasis and strong" }],
  );
  assert.equal(
    toctreeLines("## snake_case_name, _x_ and a_b_\n\n```toctree\n[[a]]\n```\n")[0].group,
    "snake_case_name, x and a_b_",
  );
  const h = hubOf({
    ".paperboat/hub.toml": 'id = "h_groups"\nname = "groups"\nschema = 3\n',
    "index.md":
      "# Guide\n\n## Start here\n\n```toctree\n[[one]]\n[[two]]\n```\n\n## Reference\n\n```toctree\n[[three]]\n```\n",
    "one.md": "# One\n",
    "two.md": "# Two\n",
    "three.md": "# Three\n",
  });
  try {
    const c = readerContents(h);
    assert.deepEqual(
      c.tree.map((e) => [e.title, e.group]),
      [
        ["One", "Start here"],
        ["Two", undefined],
        ["Three", "Reference"],
      ],
    );
    // the kit's contents carry it
    assert.deepEqual(
      bookContents(c, { hub: "groups", other: "listed" }).contents.root.kids?.map((k) => [k.title, k.group]),
      [
        ["One", "Start here"],
        ["Two", undefined],
        ["Three", "Reference"],
      ],
    );
  } finally {
    h.done();
  }
});

test("the guide: chapters and sections by their titles, numbered, read depth first; Other pages; the checks", () => {
  const h = hubOf(GUIDE);
  try {
    const c = readerContents(h);
    assert.deepEqual(c.start, { path: "index.md", title: "Simplicial user guide" });
    assert.deepEqual(rows(c.tree), [
      "1 Getting started",
      "  1.1 Install",
      "  1.2 Your first flow",
      "2 Stations",
      "  2.1 What a station is",
      "  2.2 Placing blocks",
      "  2.3 Wiring a station",
      "  2.4 Running and stopping",
      "  2.5 Reading a Scope",
      "3 Toolkits",
      "  3.1 The base toolkit",
    ]);
    assert.equal(c.order[0], "index.md");
    assert.deepEqual(neighbours(c, "getting-started/first-flow.md"), {
      prev: "getting-started/install.md",
      next: "stations/index.md",
    });
    assert.deepEqual(neighbours(c, "index.md"), { next: "getting-started/index.md" });
    assert.deepEqual(neighbours(c, "toolkits/base.md"), { prev: "toolkits/index.md" });
    assert.deepEqual(neighbours(c, "glossary.md"), {}, "an Other page has no previous and next");
    assert.deepEqual(
      c.other.map((o) => o.title),
      ["Glossary", "Release notes (draft)", "Old wiring notes"],
    );
    assert.deepEqual(c.problems.map(problemText), [
      "[[scopes-in-depth]]: no such note",
      "glossary.md is in no toctree; the reader lists it under Other pages",
      "release-notes-draft.md is in no toctree; the reader lists it under Other pages",
      "stations/old-wiring-notes.md is in no toctree; the reader lists it under Other pages",
    ]);
    assert.deepEqual(c.problems[0], {
      kind: "no-such-note",
      note: "stations/index.md",
      line: 9,
      target: "scopes-in-depth",
      at: 10,
    });
    assert.deepEqual(c.problems[3], {
      kind: "not-listed",
      note: "stations/index.md",
      path: "stations/old-wiring-notes.md",
    });
  } finally {
    h.done();
  }
});

test("a cycle is cut, a second listing flagged (the first counts), a line that isn't a link left out", () => {
  const notes = ["index.md", "a/index.md", "a/x.md", "b/index.md"].map((p) => ({ path: p, title: p }));
  const bodies: Record<string, string> = {
    "index.md": "```toctree\n[[a/index]]\n[[b/index]]\n[[a/x]]\n```\n",
    "a/index.md": "```toctree\n[[a/x]]\n[[index]]\n[[a/index]]\nwords\n```\n",
    "b/index.md": "```toctree\n[[a/x]]\n[[a/index]]\n```\n",
  };
  const has = new Set(notes.map((n) => n.path));
  const c = contents({
    notes,
    body: (p) => bodies[p] ?? "",
    resolve: (l) => (has.has(l) ? l : has.has(`${l}.md`) ? `${l}.md` : null),
  });
  assert.deepEqual(rows(c.tree), ["1 a/index.md", "  1.1 a/x.md", "2 b/index.md"]);
  assert.deepEqual(c.order, ["index.md", "a/index.md", "a/x.md", "b/index.md"]);
  assert.deepEqual(c.problems, [
    { kind: "lists-a-parent", note: "a/index.md", line: 2, path: "index.md" },
    { kind: "lists-a-parent", note: "a/index.md", line: 3, path: "a/index.md" },
    { kind: "not-a-link", note: "a/index.md", line: 4, text: "words" },
    { kind: "listed-twice", note: "b/index.md", line: 1, path: "a/x.md", first: "a/index.md" },
    { kind: "listed-twice", note: "b/index.md", line: 2, path: "a/index.md", first: "index.md" },
    { kind: "listed-twice", note: "index.md", line: 3, path: "a/x.md", first: "a/index.md" },
  ]);
  assert.deepEqual(c.other, []);
});

test("a start that isn't a note: no contents, every note an Other page; another start", () => {
  const notes = [
    { path: "b.md", title: "B" },
    { path: "a.md", title: "A" },
  ];
  const none = contents({ notes, body: () => "", resolve: () => null });
  assert.deepEqual(none, {
    start: null,
    tree: [],
    order: [],
    other: [
      { path: "a.md", title: "A" },
      { path: "b.md", title: "B" },
    ],
    problems: [{ kind: "no-start", note: "index.md" }],
  });
  const fromA = contents({ notes, body: () => "```toctree\n[[b]]\n```\n", resolve: (l) => `${l}.md`, start: "a.md" });
  assert.deepEqual(fromA.order, ["a.md", "b.md"]);
  assert.deepEqual(fromA.problems, [], "a.md isn't an index note: nothing of its folder is flagged");
});

test("a toctree's lines are links: the index's links and backlinks, Create all missing", () => {
  assert.deepEqual(parse(GUIDE["stations/index.md"]).links, [
    "what-a-station-is",
    "placing-blocks",
    "wiring",
    "running",
    "reading-a-scope",
    "scopes-in-depth",
  ]);
  assert.deepEqual(parse("```md\n[[not-a-link]]\n```\n").links, [], "other fences stay code");
  const h = hubOf(GUIDE);
  try {
    assert.deepEqual(h.index.backlinks("stations/wiring.md"), ["stations/index.md"]);
    assert.equal(h.index.context("stations/index.md", "stations/wiring.md"), "[[wiring]]");
    assert.deepEqual(
      missingIn(GUIDE["stations/index.md"], "stations/index.md", (l) => h.index.resolve(l, "stations/index.md")),
      ["stations/scopes-in-depth.md"],
    );
  } finally {
    h.done();
  }
});

test("a line to no note keeps its place in the walk: `at`, the notes of the reading order before it", () => {
  const notes = ["index.md", "a/index.md", "a/x.md", "b.md"].map((p) => ({ path: p, title: p }));
  const bodies: Record<string, string> = {
    "index.md": "```toctree\n[[gone]]\n[[a/index]]\n[[b]]\n[[later]]\n```\n",
    "a/index.md": "```toctree\n[[x]]\n[[calibration]]\n```\n",
  };
  const has = new Set(notes.map((n) => n.path));
  const c = contents({
    notes,
    body: (p) => bodies[p] ?? "",
    resolve: (l, from) =>
      [l, `${l}.md`, `${from.slice(0, from.lastIndexOf("/") + 1)}${l}.md`].find((x) => has.has(x)) ?? null,
  });
  assert.deepEqual(c.order, ["index.md", "a/index.md", "a/x.md", "b.md"]);
  assert.deepEqual(
    c.problems.flatMap((p) => (p.kind === "no-such-note" ? [[p.note, p.target, p.at]] : [])),
    [
      ["index.md", "gone", 1], // right after the start
      ["a/index.md", "calibration", 3], // after a/x.md, inside a/
      ["index.md", "later", 4], // at the end
    ],
  );
});

test("a line naming a folder: flagged as such, with the folder's index note when it has one", () => {
  const notes = [
    "index.md",
    "reference/keys.md",
    "appendix/glossary.md",
    "stations/sub/a.md",
    "stations/sub/index.md",
  ].map((p) => ({ path: p, title: p }));
  const bodies: Record<string, string> = {
    "index.md": "```toctree\n[[reference]]\n[[appendix/]]\n[[stations/index]]\n```\n",
    "stations/index.md": "```toctree\n[[sub]]\n```\n",
  };
  const all = [...notes, { path: "stations/index.md", title: "S" }, { path: "reference/index.md", title: "R" }];
  const has = new Set(all.map((n) => n.path));
  const c = contents({
    notes: all,
    body: (p) => bodies[p] ?? "",
    resolve: (l) => (has.has(l) ? l : has.has(`${l}.md`) ? `${l}.md` : null),
  });
  assert.deepEqual(
    c.problems.filter((p) => p.kind === "names-a-folder"),
    [
      {
        kind: "names-a-folder",
        note: "index.md",
        line: 1,
        target: "reference",
        at: 1,
        folder: "reference",
        index: "reference/index.md",
      },
      { kind: "names-a-folder", note: "index.md", line: 2, target: "appendix/", at: 1, folder: "appendix" },
      {
        kind: "names-a-folder",
        note: "stations/index.md",
        line: 1,
        target: "sub",
        at: 2,
        folder: "stations/sub",
        index: "stations/sub/index.md",
      },
    ],
  );
  assert.equal(
    problemText(c.problems[0]),
    "[[reference]] names the folder reference/, not a note: [[reference/index]] names its index note",
  );
  assert.equal(problemText(c.problems[1]), "[[appendix/]] names the folder appendix/, not a note");
  // from the root first (as a link's path is read), then from the note's folder; a folder with no note is none
  assert.equal(folderNamed(all, "sub", "stations/index.md"), "stations/sub");
  assert.equal(folderNamed(all, "../reference", "stations/index.md"), "reference");
  assert.equal(folderNamed(all, "../../x", "a.md"), null);
  assert.equal(folderNamed(all, "empty", "index.md"), null);
});

test("a renamed note: the history's rename is the hint on the line that names its old name", () => {
  const notes = ["index.md", "stations/index.md", "stations/wiring-a-station.md", "other/wiring.md"].map((p) => ({
    path: p,
    title: p,
  }));
  const bodies: Record<string, string> = {
    "index.md": "```toctree\n[[stations/index]]\n[[old-glossary]]\n```\n",
    "stations/index.md": "```toctree\n[[wiring-old]]\n[[calibration]]\n```\n",
  };
  const has = new Set(notes.map((n) => n.path));
  const c = contents({
    notes,
    body: (p) => bodies[p] ?? "",
    resolve: (l) => (has.has(l) ? l : has.has(`${l}.md`) ? `${l}.md` : null),
  });
  const renames = new Map([
    ["stations/wiring-old.md", "stations/wiring-a-station.md"], // the line's name, in the note's folder
    ["glossary/old-glossary.md", "gone.md"], // renamed, then gone: no hint
  ]);
  const hinted = withRenames(c, renames, (p) => has.has(p));
  assert.deepEqual(
    hinted.problems.flatMap((p) => (p.kind === "no-such-note" ? [[p.target, p.renamed ?? null]] : [])),
    [
      ["wiring-old", "stations/wiring-a-station.md"],
      ["calibration", null],
      ["old-glossary", null],
    ],
  );
  assert.equal(
    problemText(hinted.problems[0]),
    "[[wiring-old]]: no such note (renamed to stations/wiring-a-station.md)",
  );
  // by its file name elsewhere, the nearest to the listing note
  const far = withRenames(c, new Map([["x/calibration.md", "stations/wiring-a-station.md"]]), (p) => has.has(p));
  assert.equal(far.problems.find((p) => p.kind === "no-such-note" && p.target === "calibration")?.kind, "no-such-note");
  assert.deepEqual(
    far.problems.flatMap((p) => (p.kind === "no-such-note" && p.renamed ? [p.target] : [])),
    ["calibration"],
  );
  assert.equal(
    withRenames(c, new Map(), () => true),
    c,
    "no renames: the contents as they were",
  );
});
