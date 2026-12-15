// End to end in a browser: inline code in the one-mode editor. Typing a backtick ('`') opens an inline
// code span (the code mark, as the file writes it: `code`); the closing backtick ends it and the text
// after that is plain again. Three backticks at the start of an empty paragraph still make a code block.
// Needs the built page and a Chrome, as blocks.test.ts.
// PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { END, makeHub, tempDir, skip, startApp, waitForFile } from "./browser.ts";

const NOTE = "# Tank\n\nThe level\n";

test("Blocks: typing '`' makes an inline code span, the closing '`' ends it, the file keeps the Markdown", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-inline-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_inlinetest", name: "inline" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first();
    await para.waitFor();
    // '`code`': the span is drawn as code, the backticks themselves never show
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" is `code` and more");
    await saved("# Tank\n\nThe level is `code` and more\n");
    assert.equal(await para.locator("code").count(), 1, "the code span is drawn as code");
    assert.equal(await para.locator("code").innerText(), "code", "the span holds the typed text");
    assert.doesNotMatch(await para.innerText(), /`/, "no backtick in sight");
    // the text typed after the closing backtick is plain again, not in the code mark
    assert.match(read(), /`code` and more/, "the file: the span, then plain text");
    assert.doesNotMatch(read(), /`code and more`/, "the span ended at the closing backtick");
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `inline-code-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });
    // the span in the middle of a line: 'a `b` c' is a span in a line
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(", and `x` too");
    await saved("# Tank\n\nThe level is `code` and more, and `x` too\n");
    assert.equal(await para.locator("code").count(), 2, "two spans");
    // a backtick in the middle of a word: the span opens there too, and the file closes it as Markdown reads it
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" then `y");
    await saved("# Tank\n\nThe level is `code` and more, and `x` too then `y`\n");
    // a backslash before a backtick: the backtick is the text's, not a span
    await page.keyboard.press("Enter");
    await page.keyboard.type("\\`");
    await saved("# Tank\n\nThe level is `code` and more, and `x` too then `y`\n\n\\`\n");
    assert.equal(await para.locator("code").count(), 3, "the escaped backtick opened no span");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '```' at the start of an empty paragraph makes a code block, the file keeps the fence", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-fence-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_fencetest", name: "fence" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first();
    await para.waitFor();
    // an empty line, then '```': the code block, drawn as a snippet
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("```");
    await doc.locator(".pm-code").waitFor();
    await saved("# Tank\n\nThe level\n\n```\n\n```\n");
    assert.equal(await doc.locator(".pm-code").count(), 1, "the code block is drawn as a snippet");
    assert.equal((await doc.locator(".pm-code-src code").innerText()).trim(), "", "it is empty");
    // its code is edited in place: a backtick there is the text's, not a span
    await doc.locator(".pm-code-src").click();
    await page.keyboard.type("x = 1");
    await saved("# Tank\n\nThe level\n\n```\nx = 1\n```\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: right after an inline code span the note is normal again: '$' opens the formula's popover", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-inline-after-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_inlineaftertest", name: "inline-after" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first(),
      pop = page.locator(".pm-mathpop");
    await para.waitFor();
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" `code`");
    await saved("# Tank\n\nThe level `code`\n");
    // the caret is right after the span: the code mark is over, the note is normal again
    await page.keyboard.type("$");
    await pop.waitFor();
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    await saved("# Tank\n\nThe level `code`$x$\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: a note with an inline code span opens as one and saves unchanged, byte for byte", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-inline-rt-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_inlinerttest", name: "inline-rt" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_RT = "# Tank\n\nThe level is `code` here, and `x` too.\n\nEnd.\n";
  fs.writeFileSync(file, NOTE_RT);
  const { browser, url, close } = await startApp(hub, { tmp });
  const read = () => fs.readFileSync(file, "utf8");
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p", { hasText: "The level is" });
    await para.waitFor();
    assert.equal(await para.locator("code").count(), 2, "the two spans are drawn as code");
    assert.equal(await para.locator("code").first().innerText(), "code");
    assert.doesNotMatch(await para.innerText(), /`/, "no backtick in sight");
    await page.waitForTimeout(1200);
    assert.equal(read(), NOTE_RT, "opened, nothing typed: nothing written");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: '``' with text on the line opens and closes an empty span, the text after it is plain", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-inline-empty-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_inlineemptytest", name: "inline-empty" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first();
    await para.waitFor();
    // 'foo `` bar': the first backtick opens a span, the second one closes it at once: no code, 'bar' is plain text
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" foo `` bar");
    await waitForFile(file, (t) => /^# Tank\n\nThe level foo {2}bar\n$/.test(t));
    assert.equal(await para.locator("code").count(), 0, "the empty span left no code");
    assert.equal(await para.innerText(), "The level foo  bar", "no backtick in sight");
    // the span is over for good: a backtick typed now opens a new span, as on any text
    await page.keyboard.type(" `x`");
    await saved("# Tank\n\nThe level foo  bar `x`\n");
    assert.deepEqual(await para.locator("code").allInnerTexts(), ["x"], "only the new span is code");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("Blocks: two code spans typed one after the other, '`a``b`': both are code, the text after them is plain again", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-inline-adjacent-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "tank.md");
  makeHub(hub, { id: "h_inlineadjtest", name: "inline-adjacent" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/tank.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      para = doc.locator("p").first();
    await para.waitFor();
    // '`a``b` then': the second span opens right where the first one closed
    await para.click();
    await page.keyboard.press(END);
    await page.keyboard.type(" `a``b` then");
    // the second span opens right where the first one closed: 'a' and 'b' are both code (side by side they are drawn
    // as one code element), 'then' is plain text again
    await saved("# Tank\n\nThe level `ab` then\n");
    assert.deepEqual(await para.locator("code").allInnerTexts(), ["ab"], "the text of both spans is code");
    assert.equal(await para.innerText(), "The level ab then", "no backtick in sight, 'then' is plain text");
    // the text typed after the spans is plain: a backtick there opens a span, as on any text
    await page.keyboard.type(" `c`");
    await saved("# Tank\n\nThe level `ab` then `c`\n");
    assert.deepEqual(await para.locator("code").allInnerTexts(), ["ab", "c"], "the third span, nothing else");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
