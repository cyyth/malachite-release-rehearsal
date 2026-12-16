// The cells the page finds are the server's: one fence scanner and one hash input in shared/cells.ts.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { cellAt, fenceAt } from "../shared/cells.ts";
import { cellHash, parse } from "../server/note.ts";

// the page's hash takes the kit's SHA-256, TypeScript that node doesn't strip under node_modules: bundled
const out = path.join(import.meta.dirname, "../node_modules/.cache/cell-hash-test.mjs");
await build({
  entryPoints: [path.join(import.meta.dirname, "../client/cellHash.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: out,
  logLevel: "silent",
});
const { webCellHash } = (await import(pathToFileURL(out).href)) as typeof import("../client/cellHash.ts");

const NOTE = [
  "---",
  "tags: [pump]",
  "---",
  "# Pump",
  "",
  "```julia",
  "x = 1",
  "```",
  "",
  "~~~python",
  "print(1)",
  "```",
  "still the cell",
  "~~~",
  "",
  "```text",
  "not a cell",
  "```",
  "",
  "````py",
  "y = 2",
].join("\n");

test("the page's cell hash is the server's", async () => {
  for (const [lang, code] of [
    ["julia", "x = 1"],
    ["python", "print('é')\n"],
    ["python", ""],
  ] as const)
    assert.equal(await webCellHash(lang, code), cellHash(lang, code));
});

test("a fence closes on a bare fence of its own character, or not at all", () => {
  const lines = ["~~~python", "```", "~~~ not bare", "~~~"];
  assert.deepEqual(fenceAt(lines, 0), { info: "python", close: 3 });
  assert.deepEqual(fenceAt(["```", "a"], 0), { info: "", close: 2 });
  assert.equal(fenceAt(["text"], 0), null);
});

test("the cell around a place in the text is the one the server parses there", () => {
  const cells = parse(NOTE).cells;
  assert.deepEqual(
    cells.map((c) => [c.lang, c.code]),
    [
      ["julia", "x = 1"],
      ["python", "print(1)\n```\nstill the cell"],
      ["python", "y = 2"],
    ],
  );
  for (const c of cells) {
    const pos = NOTE.indexOf(c.code) + 1;
    assert.deepEqual(cellAt(NOTE, pos), { lang: c.lang, code: c.code, line: c.line });
  }
  assert.equal(cellAt(NOTE, NOTE.indexOf("not a cell")), null, "a fence of no runtime's language");
  assert.equal(cellAt(NOTE, NOTE.indexOf("# Pump")), null, "outside any fence");
});
