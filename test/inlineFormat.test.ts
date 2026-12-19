// Inline formatting triggers (*, **, ***, ~~, `), '/' Inline commands, CursorIndicator (inline marks +
// headings + Source Vim mode), and selection FormatBar. The first tests are plain unit tests; the rest
// run in Chromium (set CHROME), as inlineCode.test.ts and blocks.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { EditorState, TextSelection } from "prosemirror-state";
import { cursorBadgesFor, exitInlineMode } from "../client/editor/inlineFormat.ts";
import { parse, schema, serialize } from "../shared/noteDocument.ts";
import { END, HOME, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

// ── unit tests: badge resolution, Escape exit, and Markdown round-trip ──
test("cursorBadgesFor: returns badges for inline marks, headings, and heading + mark combinations", () => {
  const M = schema.marks;
  const plain = EditorState.create({ schema, doc: parse("Hello\n") });
  assert.equal(cursorBadgesFor(plain), null, "plain paragraph shows no indicator");

  const withMarks = (marks: readonly import("prosemirror-model").Mark[]) => plain.apply(plain.tr.setStoredMarks(marks));

  assert.deepEqual(
    cursorBadgesFor(withMarks([M.strong.create()]))?.badges.map((b) => [b.label, b.style]),
    [["B", "bold"]],
  );
  assert.deepEqual(
    cursorBadgesFor(withMarks([M.em.create()]))?.badges.map((b) => [b.label, b.style]),
    [["I", "italic"]],
  );
  assert.deepEqual(
    cursorBadgesFor(withMarks([M.strong.create(), M.em.create()]))?.badges.map((b) => [b.label, b.style]),
    [["BI", "bold-italic"]],
  );
  assert.deepEqual(
    cursorBadgesFor(withMarks([M.strike.create()]))?.badges.map((b) => [b.label, b.style]),
    [["S", "strike"]],
  );
  assert.deepEqual(
    cursorBadgesFor(withMarks([M.code.create()]))?.badges.map((b) => [b.label, b.style]),
    [["</>", "mono"]],
  );
  assert.deepEqual(
    cursorBadgesFor(withMarks([M.strong.create(), M.strike.create()]))?.badges.map((b) => b.label),
    ["B", "S"],
  );

  // non-empty selection yields null (FormatBar takes over)
  const selected = plain.apply(plain.tr.setSelection(TextSelection.create(plain.doc, 1, 4)));
  assert.equal(cursorBadgesFor(selected), null, "non-empty selection hides CursorIndicator");

  // heading only -> neutral H2 badge
  const h2 = EditorState.create({ schema, doc: parse("## Section\n") });
  const h2Info = cursorBadgesFor(h2);
  assert.equal(h2Info?.tone, "neutral");
  assert.deepEqual(
    h2Info?.badges.map((b) => [b.label, b.style]),
    [["H2", "mono"]],
  );

  // heading + active bold -> both H2 and B badges
  const h2Bold = h2.apply(h2.tr.setStoredMarks([M.strong.create()]));
  const h2BoldInfo = cursorBadgesFor(h2Bold);
  assert.equal(h2BoldInfo?.tone, "accent");
  assert.deepEqual(
    h2BoldInfo?.badges.map((b) => [b.label, b.style, b.tone]),
    [
      ["H2", "mono", "neutral"],
      ["B", "bold", "accent"],
    ],
  );

  // code block -> null
  const codeBlock = EditorState.create({ schema, doc: parse("```js\nconst x = 1\n```\n") });
  assert.equal(cursorBadgesFor(codeBlock), null, "code block hides CursorIndicator");
});

test("exitInlineMode: clears active inline storedMarks and returns false once plain", () => {
  const M = schema.marks;
  const plain = EditorState.create({ schema, doc: parse("Hello\n") });
  assert.equal(exitInlineMode(plain), false, "plain prose lets Escape fall through to blockEscape");

  let st = plain.apply(plain.tr.setStoredMarks([M.strong.create(), M.em.create()]));
  assert.equal(
    exitInlineMode(st, (tr) => {
      st = st.apply(tr);
    }),
    true,
  );
  assert.deepEqual(st.storedMarks, [], "storedMarks cleared");
  assert.equal(exitInlineMode(st), false, "second Escape falls through");
});

test("inline formatting Markdown round-trip: bold, italic, bold italic, strike, and nested marks", () => {
  const cases = [
    "**bold** plain\n",
    "*italic* plain\n",
    "***bold italic*** plain\n",
    "~~strikethrough~~ plain\n",
    "**bold ~~strike~~** and ~~strike *italic*~~\n",
    "## **Bold** heading\n",
    "2 * 3 and approx ~5\n",
  ];
  for (const text of cases) {
    const doc = parse(text);
    doc.check();
    // copy top-level blocks so they serialize through MarkdownSerializer rather than untouched source cache
    const rebuilt = doc.type.create(
      doc.attrs,
      doc.content.content.map((n) => n.type.create(n.attrs, n.content, n.marks)),
    );
    const out = serialize(rebuilt);
    assert.equal(out, text, `serializer round-trip for ${JSON.stringify(text)}`);
    assert.deepEqual(parse(out).toJSON(), doc.toJSON(), `structural round-trip for ${JSON.stringify(text)}`);
  }
});

// ── browser tests ──
const NOTE = "# Tank\n\nThe level\n";

async function setup(prefix: string, notes: Record<string, string>, settings?: Record<string, unknown>) {
  const tmp = tempDir(`malachite-${prefix}-`);
  const hub = path.join(tmp, "hub");
  makeHub(hub, { id: `h_${prefix}`, name: prefix });
  fs.mkdirSync(path.join(hub, "notes"));
  for (const [name, content] of Object.entries(notes)) fs.writeFileSync(path.join(hub, "notes", name), content);
  if (settings) {
    fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "home", "settings.json"), JSON.stringify({ version: 1, ...settings }));
  }
  const app = await startApp(hub, { tmp });
  const file = (name: string) => path.join(hub, "notes", name);
  return { ...app, hub, tmp, file, saved: (name: string, want: string) => waitForFile(file(name), want) };
}

test("Blocks: **, *, ***, ~~, and ` enter formatting modes with CursorIndicator, close on delimiter or Esc, and round-trip", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("inlinemarks", { "tank.md": NOTE });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first(),
      indicator = page.locator(".pb-cursor-indicator");
    await para.waitFor();

    await para.click();
    await page.keyboard.press(END);

    // **bold** with closing **
    await page.keyboard.type(" **");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["B"]);
    await page.keyboard.type("bold");
    assert.equal(await para.locator("strong").innerText(), "bold");
    await page.keyboard.type("** plain");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **bold** plain\n");

    // *italic* with closing *
    await page.keyboard.type(" *");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["I"]);
    await page.keyboard.type("em* more");
    await indicator.waitFor({ state: "detached" });
    assert.equal(await para.locator("em").innerText(), "em");
    await saved("tank.md", "# Tank\n\nThe level **bold** plain *em* more\n");

    // ***bold italic*** on a fresh empty line (transitions I -> B -> BI)
    await page.keyboard.press("Enter");
    await page.keyboard.type("*");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["I"]);
    await page.keyboard.type("*");
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["B"]);
    await page.keyboard.type("*");
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["BI"]);
    await page.keyboard.type("both*** after");
    await indicator.waitFor({ state: "detached" });
    assert.equal(await doc.locator("hr").count(), 0, "*** on empty line starts bold italic, not hr");
    await saved("tank.md", "# Tank\n\nThe level **bold** plain *em* more\n\n***both*** after\n");

    // ~~strikethrough~~ with closing ~~
    await page.keyboard.type(" ~~");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["S"]);
    await page.keyboard.type("cut~~ done");
    await indicator.waitFor({ state: "detached" });
    assert.equal(await doc.locator("s").innerText(), "cut");
    await saved("tank.md", "# Tank\n\nThe level **bold** plain *em* more\n\n***both*** after ~~cut~~ done\n");

    // `code` shows </> indicator
    await page.keyboard.type(" `");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["</>"]);
    await page.keyboard.type("fn()` ok");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **bold** plain *em* more\n\n***both*** after ~~cut~~ done `fn()` ok\n");

    // Esc exits inline formatting mode BEFORE block selection; second Esc selects the block
    await page.keyboard.press("Enter");
    await page.keyboard.type("**esc");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["B"]);
    await page.keyboard.press("Escape");
    await indicator.waitFor({ state: "detached" });
    assert.equal(await doc.locator(".pm-bsel").count(), 0, "first Esc exits bold mode, does not select block");
    await page.keyboard.type(" plain");
    await saved(
      "tank.md",
      "# Tank\n\nThe level **bold** plain *em* more\n\n***both*** after ~~cut~~ done `fn()` ok\n\n**esc** plain\n",
    );
    await page.keyboard.press("Escape");
    assert.equal(await doc.locator(".pm-bsel").count(), 1, "second Esc in plain prose selects the block");
    await page.keyboard.press("Escape"); // return caret to block

    // literal '* ' mid-line ("2 * 3") and single '~' ("~5") stay literal plain text
    await doc.locator("p").last().click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("2 * 3 and ~5");
    await saved(
      "tank.md",
      "# Tank\n\nThe level **bold** plain *em* more\n\n***both*** after ~~cut~~ done `fn()` ok\n\n**esc** plain\n\n2 * 3 and ~5\n",
    );

    // Ctrl+B still toggles the Files panel (not hijacked for bold)
    const tankRow = page.getByRole("treeitem", { name: /tank/ }).first();
    await tankRow.waitFor({ state: "visible" });
    await page.keyboard.press("ControlOrMeta+b");
    await tankRow.waitFor({ state: "hidden" });
    await page.keyboard.press("ControlOrMeta+b");
    await tankRow.waitFor({ state: "visible" });

    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '* ' at line start still makes a bulleted list (and Backspace reverts it)", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("starlist", { "tank.md": NOTE });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first();
    await para.waitFor();

    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("* first item");
    assert.equal(await doc.locator("ul li").count(), 1, "* space at line start creates a bulleted list");
    assert.equal(await doc.locator("em").count(), 0, "not italic");
    await saved("tank.md", "# Tank\n\nThe level\n\n* first item\n");

    // Backspace right after '* ' reverts it to literal '* '
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("* ");
    assert.equal(await doc.locator("ul li").count(), 2);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("literal");
    await saved("tank.md", "# Tank\n\nThe level\n\n* first item\n\n\\* literal\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '/' Inline commands preserve preceding space, activate storedMarks, and hide CursorIndicator while menus are open", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("slashinline", {
    "tank.md": NOTE,
    "Pump notes.md": "# Pump notes\n",
  });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first(),
      indicator = page.locator(".pb-cursor-indicator"),
      search = page.locator(".search.line");
    await para.waitFor();

    const pickSlash = async (query: string) => {
      await page.keyboard.type(" /");
      await search.waitFor();
      assert.equal(await indicator.count(), 0, "CursorIndicator hidden while slash menu is open");
      await page.keyboard.type(query);
      await page.keyboard.press("Enter");
      await search.waitFor({ state: "detached" });
    };

    await para.click();
    await page.keyboard.press(END);

    // /bold preserves the space after "The level"
    await pickSlash("bold");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["B"]);
    await page.keyboard.type("now");
    await page.keyboard.press("Escape");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **now**\n");

    // /italic preserves space
    await pickSlash("italic");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["I"]);
    await page.keyboard.type("em*");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **now** *em*\n");

    // /bold italic preserves space
    await pickSlash("bold italic");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["BI"]);
    await page.keyboard.type("bi***");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **now** *em* ***bi***\n");

    // /strikethrough preserves space
    await pickSlash("strikethrough");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["S"]);
    await page.keyboard.type("old~~");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **now** *em* ***bi*** ~~old~~\n");

    // /inline code preserves space
    await pickSlash("inline code");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["</>"]);
    await page.keyboard.type("x`");
    await indicator.waitFor({ state: "detached" });
    await saved("tank.md", "# Tank\n\nThe level **now** *em* ***bi*** ~~old~~ `x`\n");

    // '$' popover hides CursorIndicator (even inside a heading)
    await doc.locator("h1").click();
    await page.keyboard.press(END);
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["H1"]);
    await page.keyboard.type(" $");
    await page.locator(".pm-mathpop").waitFor();
    assert.equal(await indicator.count(), 0, "CursorIndicator hidden while MathPop is open");
    await page.keyboard.press("Escape");
    await page.locator(".pm-mathpop").waitFor({ state: "detached" });

    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: CursorIndicator shows heading level (## -> H2) and combines cleanly with active inline marks (H2 + B)", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("headingcur", { "tank.md": NOTE });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first(),
      indicator = page.locator(".pb-cursor-indicator");
    await para.waitFor();

    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("## ");
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["H2"]);

    await page.keyboard.type("Section ");
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["H2"]);

    // Bold inside H2 shows both H2 and B badges
    await page.keyboard.type("**key");
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["H2", "B"]);
    await page.keyboard.type("**");
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["H2"]);
    await saved("tank.md", "# Tank\n\nThe level\n\n## Section **key**\n");

    // Moving caret back to plain paragraph hides CursorIndicator
    await para.click();
    await indicator.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: FormatBar appears on text selection with live active states and hides CursorIndicator", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close, saved } = await setup("formatbar", { "tank.md": "# Tank\n\nThe level is high\n" });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first(),
      bar = page.locator(".pb-format-bar"),
      indicator = page.locator(".pb-cursor-indicator");
    await para.waitFor();

    // Select "level" (move to start, 4 right, 5 shift+right)
    await para.click();
    await page.keyboard.press(HOME);
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
    for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");

    await bar.waitFor();
    assert.equal(await indicator.count(), 0, "CursorIndicator hidden while FormatBar is open");

    const boldBtn = bar.getByRole("button", { name: "Bold" });
    const italicBtn = bar.getByRole("button", { name: "Italic" });
    const strikeBtn = bar.getByRole("button", { name: "Strikethrough" });
    const codeBtn = bar.getByRole("button", { name: "Inline code" });

    assert.equal(await boldBtn.getAttribute("aria-pressed"), "false");
    await boldBtn.click();
    assert.equal(await boldBtn.getAttribute("aria-pressed"), "true");
    await saved("tank.md", "# Tank\n\nThe **level** is high\n");

    await italicBtn.click();
    assert.equal(await boldBtn.getAttribute("aria-pressed"), "true");
    assert.equal(await italicBtn.getAttribute("aria-pressed"), "true");
    await saved("tank.md", "# Tank\n\nThe ***level*** is high\n");

    await boldBtn.click();
    assert.equal(await boldBtn.getAttribute("aria-pressed"), "false");
    assert.equal(await italicBtn.getAttribute("aria-pressed"), "true");
    await saved("tank.md", "# Tank\n\nThe *level* is high\n");

    await strikeBtn.click();
    assert.equal(await strikeBtn.getAttribute("aria-pressed"), "true");
    await strikeBtn.click();
    assert.equal(await strikeBtn.getAttribute("aria-pressed"), "false");

    await codeBtn.click();
    assert.equal(await codeBtn.getAttribute("aria-pressed"), "true");
    await codeBtn.click();
    assert.equal(await codeBtn.getAttribute("aria-pressed"), "false");

    // Esc dismisses FormatBar without selecting the block
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    assert.equal(await doc.locator(".pm-bsel").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Source mode: CursorIndicator shows Vim N/I mode transitions via cursorModeBridge", {
  skip,
  timeout: 120_000,
}, async () => {
  const { browser, url, close } = await setup("sourcevim", { "tank.md": NOTE }, { "editor.keymap": "vim" });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=source`);
    const cm = page.locator(".note .edit > .pb-editor > .cm-editor .cm-content");
    const indicator = page.locator(".pb-cursor-indicator");
    await page.locator(".note .edit > .pb-editor > .cm-editor .cm-vim-panel").waitFor();
    await cm.click();
    await indicator.waitFor();
    assert.deepEqual(await indicator.locator(".pb-cursor-badge").allInnerTexts(), ["N"]);

    await page.keyboard.type("i");
    await page.waitForFunction(
      () => document.querySelector(".pb-cursor-indicator .pb-cursor-badge")?.textContent === "I",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.querySelector(".pb-cursor-indicator .pb-cursor-badge")?.textContent === "N",
    );
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
