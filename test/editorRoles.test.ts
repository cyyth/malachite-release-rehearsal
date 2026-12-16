// {kbd} and {menu} in the editor (malachite#441): a key or item of a role is found in the note's text, apart as the
// reader draws them; plain inline code, a role in a code block and a role without its code are not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "prosemirror-state";
import { parse as parseMarkdown, serialize } from "../client/editor/noteDocument.ts";
import { roleViews, roles } from "../client/editor/roles.ts";
import { itemsOf, keysOf, spansOf } from "../shared/reader/roles.ts";

/** The text a range covers in the first textblock-bearing document. */
const view = (md: string) => {
  const doc = parseMarkdown(md),
    state = EditorState.create({ doc, plugins: [roles] });
  return { doc, views: roleViews(doc), state };
};
const at = (doc: ReturnType<typeof view>["doc"], r: { from: number; to: number }) => doc.textBetween(r.from, r.to);

test("a role's keys and items are apart as the reader draws them", () => {
  assert.deepEqual(keysOf("Ctrl Shift Enter"), ["Ctrl", "Shift", "Enter"]);
  assert.deepEqual(keysOf("Ctrl+Z"), ["Ctrl", "Z"]);
  assert.deepEqual(keysOf("Ctrl++"), ["Ctrl", "+"]);
  assert.deepEqual(keysOf("+"), ["+"]);
  assert.deepEqual(itemsOf("Edit > Undo"), ["Edit", "Undo"]);
  assert.deepEqual(itemsOf("File>Open recent › Clear"), ["File", "Open recent", "Clear"]);
  assert.deepEqual(spansOf("kbd", "  F5 "), [{ from: 2, to: 4 }]);
});

test("the editor finds a {kbd} and a {menu} where they are written, and nothing else", () => {
  const { doc, views, state } = view(
    "Press {kbd}`Ctrl Shift Enter` or {menu}`Edit > Undo`; plain `Ctrl Z` stays code, {kbd} alone too.\n",
  );
  assert.equal(views.length, 2);
  assert.equal(
    serialize(doc).trim(),
    "Press {kbd}`Ctrl Shift Enter` or {menu}`Edit > Undo`; plain `Ctrl Z` stays code, {kbd} alone too.",
    "the note is saved as written",
  );
  assert.equal(at(doc, views[0].tag), "{kbd}");
  assert.equal(at(doc, views[0].code), "Ctrl Shift Enter");
  assert.deepEqual(
    views[0].items.map((i) => at(doc, i)),
    ["Ctrl", "Shift", "Enter"],
  );
  assert.deepEqual(
    views[0].gaps.map((g) => g.plus !== undefined),
    [true, true],
    "a + drawn between keys that only have spaces",
  );
  assert.equal(at(doc, views[1].tag), "{menu}");
  assert.deepEqual(
    views[1].items.map((i) => at(doc, i)),
    ["Edit", "Undo"],
  );
  assert.deepEqual(
    views[1].gaps.map((g) => [g.plus, g.marks.map((m) => at(doc, m)), g.spaces.length]),
    [[undefined, [">"], 2]],
    "a menu's > is its own text, between its two spaces",
  );
  assert.deepEqual(
    view("{kbd}`Ctrl+Z`\n").views[0].gaps.map((g) => g.plus),
    [undefined],
    "a + written is the one drawn",
  );
  // the plugin draws them: decorations for both, the text as it was
  const set = roles.getState(state)!;
  assert.ok(set.find().length >= 2 + 2 * 2 + 3 + 2);
  assert.equal(
    doc.textContent,
    "Press {kbd}Ctrl Shift Enter or {menu}Edit > Undo; plain Ctrl Z stays code, {kbd} alone too.",
  );
});

test("a role in a code block or in a heading's text is drawn only where it is a role", () => {
  assert.equal(view("```md\n{kbd}`F5`\n```\n").views.length, 0);
  assert.equal(view("# Run with {kbd}`F5`\n").views.length, 1);
  assert.equal(view("Say **{kbd}**`F5`\n").views.length, 0, "the role in bold, its code not");
  assert.equal(view("Say **{kbd}`F5`**\n").views.length, 1, "both in bold");
});

import fs from "node:fs";
import path from "node:path";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

test("Blocks: {kbd} and {menu} are pills in the editor, each key apart, the file keeps them as written", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-roles-"),
    hub = path.join(tmp, "hub"),
    file = path.join(hub, "keys.md"),
    shots = process.env.PB_SHOTS;
  makeHub(hub, { id: "h_roles", name: "roles" });
  const note = "# Keys\n\nPress {kbd}`Ctrl Shift Enter` to run, or {menu}`Edit > Undo`. Plain `Ctrl Z` stays code.\n";
  fs.writeFileSync(file, note);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
    await page.goto(`${url}?open=keys.md&mode=blocks`);
    const para = page.locator(".pm-doc p").first();
    await para.waitFor();
    const pills = await para.locator(".role-pill").allInnerTexts();
    assert.deepEqual(pills, ["Ctrl", "Shift", "Enter", "Edit", "Undo"]);
    assert.equal(await para.locator(".role-sep").count(), 3, "a + between the keys, the menu's > between its items");
    // the room around a separator is even: as much before it as after it
    const room = await para.locator(".role-sep").evaluateAll((all) =>
      all.map((e) => {
        const r = e.getBoundingClientRect(),
          before = e.previousElementSibling?.getBoundingClientRect(),
          after = e.nextElementSibling?.getBoundingClientRect();
        return before && after ? [Math.round(r.left - before.right), Math.round(after.left - r.right)] : null;
      }),
    );
    for (const [b, a] of room.filter((x): x is number[] => !!x))
      assert.ok(Math.abs(b - a) <= 1, `room ${b} before, ${a} after`);
    const box = async (sel: string) =>
      para
        .locator(sel)
        .first()
        .evaluate((e) => {
          const s = getComputedStyle(e);
          return { border: s.borderTopWidth, bg: s.backgroundColor };
        });
    assert.notEqual((await box(".role-pill")).border, "0px", "a pill has its border");
    const plain = para.locator("code", { hasText: "Ctrl Z" });
    assert.equal(await plain.locator(".role-pill").count(), 0, "plain inline code stays code");
    assert.notEqual(await plain.evaluate((e) => getComputedStyle(e).borderTopWidth), "0px", "and keeps its box");
    assert.equal(fs.readFileSync(file, "utf8"), note, "nothing was rewritten");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `roles-editor-${scheme}.png`) });
      }
  } finally {
    await close();
  }
});

/** The vertical gap between a line's pills and the next line's: none may touch. */
const lineGaps = (sel: string) =>
  [...document.querySelectorAll(sel)].reduce<number[]>((gaps, e, i, all) => {
    const r = e.getBoundingClientRect(),
      p = i ? all[i - 1].getBoundingClientRect() : null;
    if (p && r.top > p.bottom - 1 && r.left < p.left) gaps.push(Math.round((r.top - p.bottom) * 10) / 10);
    return gaps;
  }, []);

const LONG = `# Many keys\n\n${Array.from({ length: 14 }, (_, i) => `{kbd}\`Ctrl Alt Shift F${i + 1}\``).join(" and ")} and {menu}\`File > Open recent > Clear list\`.\n`;

test("Read mode and the editor: pills on two lines have room between them, a menu path wraps at its items", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-roles-lines-"),
    hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS;
  makeHub(hub, { id: "h_roleslines", name: "roles" });
  fs.writeFileSync(path.join(hub, "index.md"), LONG);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 700, height: 800 } })).newPage();
    await page.goto(`${url}reader/`);
    await page.locator(".reader-doc kbd").first().waitFor();
    const read = (await page.evaluate(
      `(${lineGaps.toString()})(".reader-doc kbd, .reader-doc .kbd.role-item")`,
    )) as number[];
    assert.ok(read.length >= 2, `the pills wrap onto several lines: ${read}`);
    assert.ok(
      read.every((g) => g >= 1),
      `Read mode: a gap of at least a pixel between lines: ${read}`,
    );
    const item = await page.locator(".reader-doc .role-item").first().boundingBox();
    assert.ok(item && item.width < 200, `a menu item is as wide as its words: ${item?.width}`);
    if (shots) await page.screenshot({ path: path.join(shots, "roles-lines-read.png") });
    await page.goto(`${url}?open=index.md&mode=blocks`);
    await page.locator(".pm-doc .role-pill").first().waitFor();
    const edit = (await page.evaluate(`(${lineGaps.toString()})(".pm-doc .role-pill")`)) as number[];
    assert.ok(edit.length >= 2, `the editor's pills wrap too: ${edit}`);
    assert.ok(
      edit.every((g) => g >= 1),
      `the editor: a gap of at least a pixel between lines: ${edit}`,
    );
    if (shots) await page.screenshot({ path: path.join(shots, "roles-lines-editor.png") });
  } finally {
    await close();
  }
});
