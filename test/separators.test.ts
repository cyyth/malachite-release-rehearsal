// Separators (malachite#490): `---`, `***` and `___` in a note are a separator line, drawn in the design's line colour
// with clear space around it in the editor, a sealed note's reading view, an embedded note and Malachite reader's export;
// on an empty line --- and ___ make one as they are typed (*** starts bold italic; existing *** in files still parses,
// renders and round-trips as a separator; the caret goes on a new line under a typed separator; Backspace or one undo
// gives the characters back); '/' offers Separator (found by separator, divider, line, hr); a separator is selected,
// deleted, dragged and passed with the arrow keys like any block; the file stays plain Markdown (a new one is `---`
// with an empty line before and after, an existing `***` or `___` stays as written); and what only looks like one is
// left alone
// (front matter, a heading underlined with ---, code, a table). The first tests are plain, the rest need the built page
// and a Chrome (set CHROME), as keys.test.ts. PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { EditorState } from "prosemirror-state";
import { history, undo } from "prosemirror-history";
import type { Browser, Page } from "playwright-core";
import { parse, schema, serialize, sourceOf } from "../shared/noteDocument.ts";
import { END, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

const kinds = (text: string) => {
  const out: string[] = [];
  parse(text).forEach((n) => out.push(n.type.name));
  return out;
};
const HR = schema.nodes.horizontal_rule;

// ── plain: what a note's Markdown reads as, and writes as ──
test("---, *** and ___ alone between blocks are separators, written back as they were", () => {
  const text = "A.\n\n---\n\nB.\n\n***\n\nC.\n\n___\n\nD.\n\n-----\n\nE.\n\n- - -\n\nF.\n";
  const P = "paragraph",
    H = "horizontal_rule";
  assert.deepEqual(kinds(text), [P, H, P, H, P, H, P, H, P, H, P]);
  const doc = parse(text);
  doc.check();
  assert.equal(serialize(doc), text);
  // each one's own text, untouched
  const rules: string[] = [];
  doc.forEach((n) => n.type === HR && rules.push(sourceOf(n)!));
  assert.deepEqual(rules, ["---", "***", "___", "-----", "- - -"]);
});

test("an existing *** or ___ comes back as written after an undo, among separators of another spelling", () => {
  const text = "A.\n\n---\n\n***\n\n___\n\nB.\n";
  const doc = parse(text);
  let state = EditorState.create({ doc, plugins: [history()] });
  // delete the *** and bring it back with one undo
  let at = 0;
  state.doc.forEach((n, off) => {
    if (n.type === HR && sourceOf(n) === "***") at = off;
  });
  state = state.apply(state.tr.delete(at, at + state.doc.nodeAt(at)!.nodeSize));
  assert.equal(serialize(state.doc), "A.\n\n---\n\n___\n\nB.\n");
  undo(state, (tr) => (state = state.apply(tr)));
  assert.equal(serialize(state.doc), text);
});

test("front matter, a heading underlined with ---, code and a table are not separators", () => {
  // the front matter is the note's own, not a block; a --- after it is a separator
  const fm = "---\ntags: [a]\n---\n# T\n\nBody.\n\n---\n\nEnd.\n";
  assert.deepEqual(kinds(fm), ["heading", "paragraph", "horizontal_rule", "paragraph"]);
  assert.equal(parse(fm).attrs.front, "---\ntags: [a]\n---\n");
  assert.equal(serialize(parse(fm)), fm);
  // under text with no blank line: a heading (level 2), not text and a separator
  const setext = "Title\n---\n\nText\n===\n\nAfter.\n";
  assert.deepEqual(kinds(setext), ["heading", "heading", "paragraph"]);
  assert.equal(serialize(parse(setext)), setext);
  // in code, fenced or indented
  const code = "```\n---\n***\n```\n\n    ---\n";
  assert.deepEqual(kinds(code), ["code_block", "code_block"]);
  assert.equal(serialize(parse(code)), code);
  // a table's delimiter row, and a row of dashes in a cell
  const table = "| a | b |\n| - | - |\n| --- | *** |\n";
  assert.deepEqual(kinds(table), ["table"]);
  assert.equal(serialize(parse(table)), table);
  // in a quote or a list item it is a separator of that block, kept
  const nested = "> ---\n\n- a\n\n  ---\n";
  assert.equal(serialize(parse(nested)), nested);
});

test("a new separator is written --- with an empty line before and after, so the text above never becomes a heading", () => {
  // a paragraph that a list follows on the very next line (its gap is one newline), a separator put after it
  const doc = parse("Intro\n- one\n- two\n");
  assert.deepEqual(kinds("Intro\n- one\n- two\n"), ["paragraph", "bullet_list"]);
  const made = schema.nodes.doc.create(doc.attrs, [doc.child(0), HR.create(), doc.child(1)]);
  assert.equal(serialize(made), "Intro\n\n---\n\n- one\n- two\n");
  assert.deepEqual(kinds(serialize(made)), ["paragraph", "horizontal_rule", "bullet_list"]);
  // under a heading written with no blank line below it, and as the last block
  const h = parse("# T\nText\n");
  const two = schema.nodes.doc.create(h.attrs, [h.child(0), HR.create(), h.child(1), HR.create()]);
  assert.equal(serialize(two), "# T\n\n---\n\nText\n\n---\n");
  // a paragraph typed as --- is text, escaped (the line shortcut, not this, makes the separator)
  const typed = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create(null, schema.text("Start.")),
    schema.nodes.paragraph.create(null, schema.text("---")),
  ]);
  assert.equal(serialize(typed), "Start.\n\n\\---\n");
  // first in a note, a `---` with another one later would read as front matter: written ***, the same separator
  const body = parse("Text\n\nMore.\n");
  const first = schema.nodes.doc.create(body.attrs, [HR.create(), body.child(0), HR.create(), body.child(1)]);
  assert.equal(serialize(first), "***\n\nText\n\n---\n\nMore.\n");
  assert.deepEqual(kinds(serialize(first)), ["horizontal_rule", "paragraph", "horizontal_rule", "paragraph"]);
  assert.equal(parse(serialize(first)).attrs.front, "", "no front matter made");
  // with no other --- it stays as it is
  assert.equal(serialize(schema.nodes.doc.create(body.attrs, [HR.create(), body.child(0)])), "---\n\nText\n");
  // a note of CRLF lines keeps them
  const crlf = parse("A.\r\n\r\nB.\r\n");
  const withHr = schema.nodes.doc.create(crlf.attrs, [crlf.child(0), HR.create(), crlf.child(1)]);
  assert.equal(serialize(withHr), "A.\r\n\r\n---\r\n\r\nB.\r\n");
});

// ── in a browser ──
const NOTE = "Start.\n\nEnd.\n";
/** A hub with one note, `notes/<name>.md`, and the app on it. */
async function setup(prefix: string, notes: Record<string, string>) {
  const tmp = tempDir(`malachite-${prefix}-`);
  const hub = path.join(tmp, "hub");
  makeHub(hub, { id: `h_${prefix}`, name: prefix });
  fs.mkdirSync(path.join(hub, "notes"));
  for (const [n, t] of Object.entries(notes)) fs.writeFileSync(path.join(hub, "notes", n), t);
  const app = await startApp(hub, { tmp });
  const file = (n: string) => path.join(hub, "notes", n);
  return { ...app, hub, tmp, file, saved: (n: string, want: string) => waitForFile(file(n), want) };
}
const open = async (browser: Browser, url: string, note: string, scheme: "light" | "dark" = "light") => {
  const page = await (
    await browser.newContext({ viewport: { width: 1100, height: 800 }, colorScheme: scheme })
  ).newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${url}?open=notes/${note}&mode=blocks`);
  await page.locator(".pm-doc").waitFor();
  return { page, errors };
};
/** A block of the editor by its kind in the page: "hr" for a separator (ProseMirror wraps a leaf in a div), else its tag. */
const KIND = `(e) => (e?.querySelector(":scope > hr") ? "hr" : (e?.tagName.toLowerCase() ?? ""))`;
/** The line the caret is on, as the page has it: its text and the block before it ("hr" after a made separator). */
const caretLine = (page: Page) =>
  page.evaluate(`(() => {
    const kind = ${KIND};
    const n = getSelection()?.anchorNode;
    const p = (n?.nodeType === 3 ? n.parentElement : n)?.closest(".pm-doc > *") ?? null;
    return p ? { text: p.textContent ?? "", tag: kind(p), before: kind(p.previousElementSibling) } : null;
  })()`) as Promise<{ text: string; tag: string; before: string } | null>;
/** The selected block, if one is (an arrow, a click): its kind. */
const selectedTag = (page: Page) =>
  page.evaluate(
    `(() => { const kind = ${KIND}; const e = document.querySelector(".pm-doc .ProseMirror-selectednode"); return e ? kind(e) : null; })()`,
  ) as Promise<string | null>;
/** A separator is the selected block (the page takes a moment to draw a selection a click made). */
const separatorSelected = async (page: Page, why: string) => {
  const end = Date.now() + 3000;
  while ((await selectedTag(page)) !== "hr" && Date.now() < end) await page.waitForTimeout(50);
  assert.equal(await selectedTag(page), "hr", why);
};

test("Separators: --- and ___ on an empty line make a separator, the caret on a new line under it; the file says ---", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, file, saved } = await setup("septype", { "t.md": NOTE });
  try {
    for (const marker of ["---", "___"]) {
      fs.writeFileSync(file("t.md"), NOTE);
      const { page, errors } = await open(browser, url, "t.md");
      const doc = page.locator(".pm-doc");
      await doc.locator("p", { hasText: "Start." }).click();
      await page.keyboard.press(END);
      await page.keyboard.press("Enter");
      await page.keyboard.type(marker);
      assert.equal(await doc.locator("hr").count(), 1, `${marker}: a separator`);
      assert.deepEqual(
        await caretLine(page),
        { text: "", tag: "p", before: "hr" },
        `${marker}: the caret on a new line under it`,
      );
      await page.keyboard.type("after");
      await saved("t.md", "Start.\n\n---\n\nafter\n\nEnd.\n");
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await close();
  }
});

test("Separators: typed after text, in a list or with more typed, --- is text; at the note's end the line under it is not written", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("septext", { "t.md": "Start.\n\n- item\n" });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc");
    // after words on the line
    await doc.locator("p", { hasText: "Start." }).click();
    await page.keyboard.press(END);
    await page.keyboard.type("---");
    assert.equal(await doc.locator("hr").count(), 0);
    await saved("t.md", "Start.---\n\n- item\n");
    // in a list item: the item's text
    await doc.locator("li", { hasText: "item" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("---");
    assert.equal(await doc.locator("hr").count(), 0);
    assert.equal(await doc.locator("li").nth(1).innerText(), "---");
    // two typed, then a letter: no separator
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("--x");
    assert.equal(await doc.locator("hr").count(), 0);
    // at the end of a note: the separator, and the empty line under it writes nothing
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("___");
    assert.equal(await doc.locator("hr").count(), 1);
    await saved("t.md", "Start.---\n\n- item\n- \\---\n\n---\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Separators: Backspace right after one, or one Ctrl Z, gives the typed characters back; redo makes it again", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, file, saved } = await setup("sepundo", { "t.md": NOTE });
  try {
    for (const marker of ["---", "___"]) {
      for (const key of ["Backspace", "ControlOrMeta+z"]) {
        fs.writeFileSync(file("t.md"), NOTE);
        const { page, errors } = await open(browser, url, "t.md");
        const doc = page.locator(".pm-doc");
        await doc.locator("p", { hasText: "Start." }).click();
        await page.keyboard.press(END);
        await page.keyboard.press("Enter");
        await page.keyboard.type(marker);
        assert.equal(await doc.locator("hr").count(), 1);
        await page.keyboard.press(key);
        assert.equal(await doc.locator("hr").count(), 0, `${marker}, ${key}: the separator goes`);
        assert.deepEqual(
          await caretLine(page),
          { text: marker, tag: "p", before: "p" },
          `${marker}, ${key}: the three characters back, the caret after them`,
        );
        await saved("t.md", `Start.\n\n\\${marker}\n\nEnd.\n`); // written escaped, so it reads as shown
        if (key !== "Backspace") {
          // redo: the separator again
          await page.keyboard.press("ControlOrMeta+Shift+z");
          assert.equal(await doc.locator("hr").count(), 1, `${marker}: redo`);
          await saved("t.md", "Start.\n\n---\n\nEnd.\n");
        }
        assert.deepEqual(errors, []);
        await page.close();
      }
    }
  } finally {
    await close();
  }
});

test("Separators: first in a note, with another under it, the file does not become front matter", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("sepfirst", { "t.md": "" });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc");
    await page.getByRole("button", { name: "Add property" }).waitFor();
    await doc.click();
    await page.keyboard.type("---");
    await page.keyboard.type("Hello");
    await saved("t.md", "---\n\nHello"); // alone, it stays ---
    await page.keyboard.press("Enter");
    await page.keyboard.type("---");
    await page.keyboard.type("End");
    // a note that opens with --- and has another is front matter to any reader: the first is written ***
    await saved("t.md", "***\n\nHello\n\n---\n\nEnd");
    await page.reload();
    await page.locator(".pm-doc hr").first().waitFor();
    assert.equal(await page.locator(".pm-doc hr").count(), 2, "both are separators when it is opened again");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Separators: a new one is written with an empty line before and after, even under text a list follows at once", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("sepgap", { "t.md": "# Top\nIntro\n- one\n- two\n" });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc");
    await doc.locator("p", { hasText: "Intro" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("---");
    await saved("t.md", "# Top\nIntro\n\n---\n\n- one\n- two\n");
    // the text above is still a paragraph, not a heading
    await page.reload();
    await page.locator(".pm-doc hr").waitFor();
    assert.equal(await page.locator(".pm-doc h2").count(), 0);
    assert.equal(await page.locator(".pm-doc hr").count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Separators: '/' offers Separator, found by separator, divider, line and hr, and makes one: under a line with words, in place of an empty one; one undo", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, file, saved } = await setup("sepslash", { "t.md": "Start.\n\nx\n" });
  const shots = process.env.PB_SHOTS;
  try {
    for (const scheme of ["light", "dark"] as const) {
      fs.writeFileSync(file("t.md"), "Start.\n\nx\n");
      const { page, errors } = await open(browser, url, "t.md", scheme);
      const doc = page.locator(".pm-doc"),
        field = page.locator(".search.line .search-field"),
        rows = page.locator(".search.line .search-row");
      await doc.locator("p", { hasText: /^x$/ }).click();
      await page.keyboard.press(END);
      await page.keyboard.type(" /");
      await field.waitFor();
      for (const q of ["separator", "divider", "line", "hr"]) {
        await field.fill(q);
        assert.match(await rows.first().innerText(), /Separator/, `"${q}" finds Separator first`);
      }
      await field.fill("separator");
      await page.waitForTimeout(400);
      if (shots) await page.screenshot({ path: path.join(shots, `separator-slash-menu-${scheme}.png`) });
      await page.keyboard.press("Enter");
      assert.equal(await doc.locator("hr").count(), 1);
      assert.deepEqual(await caretLine(page), { text: "", tag: "p", before: "hr" }, "the caret on a new line under it");
      await saved("t.md", "Start.\n\nx\n\n---\n");
      await page.keyboard.type("y");
      await saved("t.md", "Start.\n\nx\n\n---\n\ny\n");
      // one undo takes the typed y, one more the separator, the line as it was typed: "x /"
      await page.keyboard.press("ControlOrMeta+z");
      await page.keyboard.press("ControlOrMeta+z");
      await saved("t.md", "Start.\n\nx /\n");
      // on an empty line it takes its place
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("/");
      await field.waitFor();
      await field.fill("divider");
      await page.keyboard.press("Enter");
      assert.equal(await doc.locator("hr").count(), 1);
      assert.equal(await doc.locator("p", { hasText: /^$/ }).count(), 1, "the empty line is under it, not above it");
      await page.keyboard.type("z");
      await saved("t.md", "Start.\n\n---\n\nz\n");
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await close();
  }
});

test("Separators: one is selected by a click, deleted by Backspace or Delete, passed with the arrow keys", {
  skip,
  timeout: 120_000,
}, async () => {
  const note = "Above.\n\n---\n\nBelow.\n\n***\n\nLast.\n";
  const { browser, url, close, saved } = await setup("separrows", { "t.md": note });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc"),
      hr = doc.locator("hr");
    // a click selects it; Backspace, then Delete, remove it; undo brings it back as written
    await hr.first().click();
    await separatorSelected(page, "a click selects it");
    await page.keyboard.press("Backspace");
    await saved("t.md", "Above.\n\nBelow.\n\n***\n\nLast.\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved("t.md", note);
    await hr.nth(1).click();
    await separatorSelected(page, "a click selects it");
    await page.keyboard.press("Delete");
    await saved("t.md", "Above.\n\n---\n\nBelow.\n\nLast.\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved("t.md", note);
    // arrows: down from the line above selects it, down again is the line below
    await doc.locator("p", { hasText: "Above." }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("ArrowDown");
    assert.equal(await selectedTag(page), "hr", "ArrowDown from the line above");
    await page.keyboard.press("ArrowDown");
    assert.equal(await selectedTag(page), null);
    assert.equal((await caretLine(page))?.text, "Below.", "ArrowDown from it: the line below");
    await page.keyboard.press("ArrowUp");
    assert.equal(await selectedTag(page), "hr", "ArrowUp from the line below");
    await page.keyboard.press("ArrowUp");
    assert.equal((await caretLine(page))?.text, "Above.", "ArrowUp from it");
    // left and right the same
    await page.keyboard.press(END);
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTag(page), "hr", "ArrowRight from the line's end");
    await page.keyboard.press("ArrowRight");
    assert.equal((await caretLine(page))?.text, "Below.");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await selectedTag(page), "hr", "ArrowLeft from the line's start");
    await page.keyboard.press("ArrowLeft");
    assert.equal((await caretLine(page))?.text, "Above.");
    // typing on a selected separator puts the text on a line under it, never over it
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("n");
    await saved("t.md", "Above.\n\n---\n\nn\n\nBelow.\n\n***\n\nLast.\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Separators: next to each other, first and last in a note: the arrows pass each, a key typed after the last makes a line", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("sepedge", { "t.md": "---\n\n***\n" });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc");
    assert.equal(await doc.locator("hr").count(), 2);
    await page.getByRole("button", { name: "Add property" }).waitFor(); // the page is laid out: nothing moves under the click
    await doc.locator("hr").first().click();
    await separatorSelected(page, "a click selects the first one");
    // between two blocks with no line a place for a new one (the gap cursor), then the next
    await page.keyboard.press("ArrowDown");
    assert.equal(await doc.locator(".ProseMirror-gapcursor").count(), 1, "between them: the gap cursor");
    await page.keyboard.press("ArrowDown");
    assert.equal(
      await doc
        .locator(".ProseMirror-selectednode")
        .evaluate((e) => e.contains(document.querySelectorAll(".pm-doc hr")[1])),
      true,
      "the second one",
    );
    await page.keyboard.press("ArrowDown");
    assert.equal(await doc.locator(".ProseMirror-gapcursor").count(), 1, "after the last one: the gap cursor");
    await page.keyboard.type("z");
    await saved("t.md", "---\n\n***\n\nz\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Separators: the block's handle names it, its menu deletes it, and a drag moves it", {
  skip,
  timeout: 120_000,
}, async () => {
  const note = "Above.\n\n---\n\nBelow.\n\nLast.\n";
  const { browser, url, close, saved } = await setup("sepdrag", { "t.md": note });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc"),
      handle = page.locator(".pm-handle");
    const hover = async () => {
      const b = (await doc.locator("hr").boundingBox())!;
      await page.mouse.move(b.x + 30, b.y + b.height / 2);
      await handle.waitFor();
    };
    await hover();
    assert.match((await handle.getAttribute("aria-label"))!, /^Separator/);
    // the menu: Delete
    await handle.click();
    const menu = page.locator(".pm-bmenu .menu");
    await menu.waitFor();
    await menu.getByRole("menuitem", { name: /Delete/ }).click();
    await saved("t.md", "Above.\n\nBelow.\n\nLast.\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved("t.md", note);
    // a drag under Below.
    await hover();
    const h = (await handle.boundingBox())!,
      last = (await doc.locator("p", { hasText: "Last." }).boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + 5, h.y + 40, { steps: 4 });
    await page.mouse.move(h.x + 5, last.y + 3, { steps: 6 });
    await page.locator(".pm-dropline").waitFor();
    await page.mouse.up();
    await saved("t.md", "Above.\n\nBelow.\n\n---\n\nLast.\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved("t.md", note);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Separators: a note that has them opens and saves as it was, an edit elsewhere changes only that block; front matter, setext, code and a table stay", {
  skip,
  timeout: 120_000,
}, async () => {
  const note =
    "---\ntags: [a]\n---\n# T\n\nAbove.\n\n---\n\n***\n\n___\n\n- - -\n\nSetext\n---\n\n```\n---\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd.\n";
  const { browser, url, close, saved } = await setup("sepkeep", { "t.md": note });
  try {
    const { page, errors } = await open(browser, url, "t.md");
    const doc = page.locator(".pm-doc");
    await doc.locator("p", { hasText: "End." }).waitFor();
    assert.equal(
      await doc.locator("hr").count(),
      4,
      "---, ***, ___ and - - -; not the front matter, the heading, the code or the table",
    );
    assert.equal(await doc.locator("h2", { hasText: "Setext" }).count(), 1);
    assert.equal(
      await doc
        .locator("hr")
        .first()
        .evaluate((e) => e.parentElement!.previousElementSibling?.textContent),
      "Above.",
    );
    await doc.locator("p", { hasText: "End." }).click();
    await page.keyboard.press(END);
    await page.keyboard.type(" Done");
    await saved("t.md", note.replace("End.\n", "End. Done\n"));
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

/** What the page draws for a separator: its line's colour, thickness and the space between it and the text each side. */
const looks = (page: Page, root: string) =>
  page.evaluate((sel) => {
    const hr = document.querySelector(`${sel} hr`) as HTMLElement;
    const c = getComputedStyle(hr);
    const probe = document.createElement("i");
    probe.style.color = "var(--line)";
    document.body.append(probe);
    const line = getComputedStyle(probe).color;
    probe.remove();
    const border = parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none";
    const box = hr.getBoundingClientRect();
    // the line is the border's, or the background's under a padded box: its middle either way
    const mid = box.top + box.height / 2;
    const own = hr.parentElement!.getAttribute("contenteditable") === "false" ? hr.parentElement! : hr; // the editor wraps a leaf in a div
    const prev = own.previousElementSibling!.getBoundingClientRect(),
      next = own.nextElementSibling!.getBoundingClientRect();
    return {
      colour: border ? c.borderTopColor : c.backgroundColor,
      line,
      thickness: border
        ? parseFloat(c.borderTopWidth)
        : parseFloat(c.height) -
          (c.boxSizing === "border-box" ? parseFloat(c.paddingTop) + parseFloat(c.paddingBottom) : 0),
      above: mid - prev.bottom,
      below: next.top - mid,
      style: border ? c.borderTopStyle : "solid",
    };
  }, root);
const SEALED = "---\nid: n_sealed\nsealed: 2026-11-29T10:00:00Z\n---\nAbove.\n\n---\n\nBelow.\n";

test("Separators: drawn in the line colour, one pixel, with clear space around it: in the editor, a sealed note and an embedded note, light and dark", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close } = await setup("seplook", {
    "t.md": "Above.\n\n---\n\nBelow.\n\n***\n\nMore.\n",
    "sealed.md": SEALED,
    "embed.md": "Before.\n\n![[t]]\n\nAfter.\n",
  });
  const shots = process.env.PB_SHOTS;
  try {
    for (const scheme of ["light", "dark"] as const) {
      const { page, errors } = await open(browser, url, "t.md", scheme);
      await page.locator(".pm-doc hr").first().waitFor();
      const check = (l: Awaited<ReturnType<typeof looks>>, where: string) => {
        assert.equal(l.colour, l.line, `${where}, ${scheme}: the line colour ${JSON.stringify(l)}`);
        assert.equal(l.thickness, 1, `${where}, ${scheme}: one pixel thick`);
        assert.ok(l.above >= 14 && l.below >= 14, `${where}, ${scheme}: clear space around it ${JSON.stringify(l)}`);
      };
      check(await looks(page, ".pm-doc"), "editor");
      if (shots) await page.screenshot({ path: path.join(shots, `separator-editor-${scheme}.png`) });
      // a sealed note is read only: the same line
      await page.goto(`${url}?open=notes/sealed.md&mode=blocks`);
      await page.locator(".pm-doc hr").waitFor();
      assert.equal(await page.locator('.pm-doc[contenteditable="true"]').count(), 0, "read only");
      check(await looks(page, ".pm-doc"), "sealed note");
      // an embedded note
      await page.goto(`${url}?open=notes/embed.md&mode=blocks`);
      await page.locator(".notebody hr").first().waitFor();
      check(await looks(page, ".notebody"), "embedded note");
      assert.deepEqual(errors, []);
      await page.context().close();
    }
  } finally {
    await close();
  }
});

// ── Malachite reader's export (`malachite hub site`) ──
test("Separators: in the hub's site export (malachite hub site) a separator is drawn the same, light and dark", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-sepsite-");
  const root = path.join(tmp, "hub"),
    home = path.join(tmp, "home"),
    out = path.join(tmp, "site");
  makeHub(root, { id: "h_sepsite", name: "Sep hub" });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(root, "index.md"), "# Parts\n\nAbove.\n\n---\n\nBelow.\n\n***\n\nMore.\n\n___\n\nEnd.\n");
  const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
  const cli = (...a: string[]) =>
    spawnSync(bin, ["hub", ...a], { env: { ...process.env, PAPERBOAT_HOME: home, HOME: home }, encoding: "utf8" });
  assert.equal(cli("add", root).status, 0);
  const r = cli("site", "Sep hub", out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    (fs.readFileSync(path.join(out, "index.html"), "utf8").match(/<hr\s*\/?>/g) ?? []).length,
    3,
    "the page holds three",
  );
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".woff2": "font/woff2",
    ".png": "image/png",
  };
  const server = http.createServer((q, s) => {
    const p = path.join(out, decodeURIComponent(new URL(q.url!, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!p.startsWith(out) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return void s.writeHead(404).end();
    s.writeHead(200, { "content-type": types[path.extname(p)] ?? "application/octet-stream" }).end(fs.readFileSync(p));
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const { chromium } = await import("playwright-core");
  const { chrome } = await import("./browser.ts");
  const browser = await chromium.launch({ executablePath: chrome });
  const shots = process.env.PB_SHOTS;
  try {
    for (const scheme of ["light", "dark"] as const) {
      const page = await (
        await browser.newContext({ viewport: { width: 1100, height: 800 }, colorScheme: scheme })
      ).newPage();
      await page.goto(`${base}index.html`);
      await page.locator(".reader-doc hr").first().waitFor();
      const l = await looks(page, ".reader-doc");
      assert.equal(l.colour, l.line, `reader, ${scheme}: the line colour ${JSON.stringify(l)}`);
      assert.equal(l.thickness, 1);
      assert.ok(l.above >= 14 && l.below >= 14, `reader, ${scheme}: clear space around it ${JSON.stringify(l)}`);
      assert.equal(await page.locator(".reader-doc hr").count(), 3);
      if (shots) await page.screenshot({ path: path.join(shots, `separator-reader-${scheme}.png`) });
      await page.context().close();
    }
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((res) => server.close(res));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
