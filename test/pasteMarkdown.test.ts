// Pasting Markdown that comes with HTML. A code editor (VS Code), a text page's <pre> and a chat's plain <p>s put the
// Markdown on the clipboard as coloured HTML as well as text, and the note took the HTML: "## Heading" stayed the text
// "\## Heading". The text, read as Markdown, is what was copied unless the HTML has a structure of its own (a heading, a
// list, a link, emphasis, code: a rendered copy), or the editor says the code is in another language.
// The browser test needs the built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pastedMarkdown } from "../client/editor/noteDocument.ts";
import { END, makeHub, tempDir, skip, startApp, waitForFile } from "./browser.ts";

const MD = "## Plan\n\n- one **bold**\n- [[Valve log]]\n\nSee `code` here.";
const CODE_EDITOR = (lines: string[]) =>
  `<meta charset='utf-8'><div style="color: #cccccc;background-color: #1f1f1f;font-family: 'Droid Sans Mono';white-space: pre;">${lines
    .map((l) => `<div><span style="color: #569cd6;">${l}</span></div>`)
    .join("")}</div>`;

test("pastedMarkdown: Markdown text with HTML that only colours it is Markdown; a rendered copy is HTML", () => {
  const lines = MD.split("\n");
  assert.ok(pastedMarkdown(CODE_EDITOR(lines), MD), "a code editor's coloured lines");
  assert.ok(pastedMarkdown(`<pre>${MD}</pre>`, MD), "a text page's <pre>");
  assert.ok(pastedMarkdown("<p>## Plan</p><p>- one</p>", "## Plan\n\n- one"), "a chat's plain <p>s");
  assert.ok(pastedMarkdown(CODE_EDITOR(lines), MD, "markdown"), "VS Code says Markdown");
  assert.ok(pastedMarkdown(CODE_EDITOR(lines), MD, "plaintext"), "or plain text");
  assert.ok(!pastedMarkdown(CODE_EDITOR(lines), MD, "python"), "another language's code is not Markdown");
  assert.ok(!pastedMarkdown("", MD), "no HTML: the text goes through the editor's own text paste");
  // a rendered copy: its structure is in the HTML, which the schema reads
  for (const html of [
    "<h2>Plan</h2><ul><li>one</li></ul>",
    '<p>see <a href="https://example.org">the site</a></p>',
    "<p>some <strong>bold</strong> words</p>",
    "<p>an <em>emphasised</em> one</p>",
    "<table><tr><td>a</td></tr></table>",
    '<pre><code class="language-md">## Plan</code></pre>',
    "<p>a <code>span</code></p>",
    '<img src="x.png">',
  ])
    assert.ok(!pastedMarkdown(html, MD), html);
  // prose with no Markdown in it is left to its HTML, as before
  assert.ok(!pastedMarkdown("<p>Just words.</p><p>More words.</p>", "Just words.\n\nMore words."));
  assert.ok(!pastedMarkdown("<div>a $5 price and 2*3 sums</div>", "a $5 price and 2*3 sums"));
  // a < in the text is escaped in the HTML: it is not a tag
  assert.ok(pastedMarkdown("<div>&lt;a href=x&gt;## Plan</div>", "<a href=x>\n## Plan"));
});

test("Blocks: pasted Markdown that comes with HTML is rendered: a code editor's, a text page's and a chat's; a rendered copy stays HTML", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-pastemd-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "p.md");
  makeHub(hub, { id: "h_pastemdtest", name: "pastemd" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE_P = "# Paste\n\nStart.\n";
  fs.writeFileSync(file, NOTE_P);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/p.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      start = doc.locator("p", { hasText: "Start." });
    await start.waitFor();
    // as a paste event carries it, from another app
    const paste = (data: Record<string, string>) =>
      doc.evaluate((el, d) => {
        const dt = new DataTransfer();
        for (const [k, v] of Object.entries(d)) dt.setData(k, v);
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, data);
    const newLine = async () => {
      await start.click();
      await page.keyboard.press(END);
      await page.keyboard.press("Enter");
    };
    // a code editor's: coloured lines of Markdown (VS Code says so in vscode-editor-data)
    await newLine();
    await paste({
      "text/html": CODE_EDITOR(MD.split("\n")),
      "text/plain": MD,
      "vscode-editor-data": JSON.stringify({ version: 1, mode: "markdown" }),
    });
    const FROM_EDITOR = "# Paste\n\nStart.\n\n## Plan\n\n- one **bold**\n- [[Valve log]]\n\nSee `code` here.\n";
    await saved(FROM_EDITOR);
    assert.equal(await doc.locator("h2", { hasText: "Plan" }).count(), 1, "a heading, not the text ## Plan");
    assert.equal(await doc.locator("ul li strong", { hasText: "bold" }).count(), 1, "a list with bold in it");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_P);
    // a text page's <pre>
    await newLine();
    await paste({ "text/html": `<pre style="white-space: pre-wrap">${MD}</pre>`, "text/plain": MD });
    await saved(FROM_EDITOR);
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_P);
    // a chat's plain <p>s, and a task list
    await newLine();
    await paste({
      "text/html": "<p>## Todo</p><p>- [ ] milk</p><p>- [x] bread</p>",
      "text/plain": "## Todo\n\n- [ ] milk\n- [x] bread",
    });
    await saved("# Paste\n\nStart.\n\n## Todo\n\n- [ ] milk\n- [x] bread\n");
    assert.equal(await doc.locator("input.pm-check").count(), 2, "the tasks are boxes");
    if (shots) {
      await page.keyboard.press("Escape");
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `paste-markdown-${scheme}.png`) });
      }
    }
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_P);
    // a rendered copy (a web page's headings and links): its HTML, as before
    await newLine();
    await paste({
      "text/html": '<h2>Plan</h2><p>see <a href="https://example.org">the site</a> and <strong>this</strong></p>',
      "text/plain": "Plan\nsee the site and this",
    });
    await saved("# Paste\n\nStart.\n\n## Plan\n\nsee [the site](https://example.org) and **this**\n");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_P);
    // another language's code from the editor: not Markdown (its # lines are not headings)
    await newLine();
    await paste({
      "text/html": CODE_EDITOR(["# comment", "- x = 1"]),
      "text/plain": "# comment\n- x = 1",
      "vscode-editor-data": JSON.stringify({ version: 1, mode: "python" }),
    });
    await page.waitForTimeout(800);
    assert.equal(await doc.locator("h1", { hasText: "comment" }).count(), 0, "no heading from python's comment");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
