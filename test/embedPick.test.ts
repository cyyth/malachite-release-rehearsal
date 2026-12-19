// End to end in a browser (malachite#473): typing `![[` in a note opens the same file list as `[[`, and the file chosen
// is embedded: a line of its own becomes the card (a script its run card), saved as `![[script.jl]]`; in a sentence, a
// list item or a table cell it is the embed in the text, as the reader reads it. `[[` and the '/' menu's Note or file
// are as they were. Needs the built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { END, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

const NOTE = "# Pick\n\nLook\n";
const FILES: Record<string, string> = {
  "script.jl": "println(1)\n",
  "Pump notes.md": "# Pump notes\n\nThe head falls.\n",
};

/** A hub with `note` as n.md and the files above, a page on it in the live editor, and the note's file. */
async function open(note: string, o: { home?: string } = {}) {
  const tmp = tempDir("malachite-embedpick-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "n.md");
  makeHub(hub, { id: "h_embedpick", name: "embedpick" });
  for (const [f, t] of Object.entries({ ...FILES, "n.md": note })) fs.writeFileSync(path.join(hub, f), t);
  if (o.home) {
    fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "home", "settings.json"), o.home);
  }
  const app = await startApp(hub, { tmp });
  const page = await (await app.browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${app.url}?open=n.md&mode=blocks`);
  await page.locator(".pm-doc p").first().waitFor();
  return { ...app, page, file, errors, saved: (want: string) => waitForFile(file, want) };
}
const picker = (page: Page) => page.locator(".search.line");
/** The picker is open and has its list: typing before that would go into the note. */
const listed = async (page: Page) => {
  await picker(page).waitFor();
  await picker(page).getByRole("option").first().waitFor();
};
const runCard = (page: Page) => page.getByRole("group", { name: "Run card script.jl" });
/** The caret at the end of the note's first paragraph with `Look`, in a line of its own under it. */
async function newLine(page: Page) {
  await page.locator(".pm-doc p", { hasText: "Look" }).click();
  await page.keyboard.press(END);
  await page.keyboard.press("Enter");
}

test("![[ and script.jl: the run card, saved as ![[script.jl]]; Undo takes it back in one step", {
  skip,
  timeout: 120_000,
}, async () => {
  const { page, close, saved, errors } = await open(NOTE);
  try {
    await newLine(page);
    await page.keyboard.type("![[");
    await listed(page);
    await page.keyboard.type("script");
    await picker(page)
      .getByRole("option", { name: /script\.jl/ })
      .waitFor();
    await page.keyboard.press("Enter");
    await runCard(page).waitFor();
    await saved("# Pick\n\nLook\n\n![[script.jl]]\n");
    assert.equal(await page.locator(".pm-doc").getByText("!", { exact: true }).count(), 0, "no stray !");
    assert.equal(await page.locator(".pm-doc .cm-lp-wiki").count(), 0, "no link beside the card");
    if (process.env.PB_SHOTS)
      await page.locator(".pm-doc").screenshot({ path: path.join(process.env.PB_SHOTS, "embedpick-card.png") });
    // Undo after a choice: one step, back to what was typed; Redo brings the card again
    await page.keyboard.press("ControlOrMeta+z");
    await runCard(page).waitFor({ state: "detached" });
    await saved("# Pick\n\nLook\n\n![\n");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await runCard(page).waitFor();
    await saved("# Pick\n\nLook\n\n![[script.jl]]\n");
    // the caret is on a line under the card
    await page.keyboard.type("after");
    await saved("# Pick\n\nLook\n\n![[script.jl]]\n\nafter\n");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

/** `![[`, the list, `name` filtered and chosen. */
async function pick(page: Page, name: string, keys = "![[") {
  await page.keyboard.type(keys);
  await listed(page);
  await page.keyboard.type(name);
  await picker(page)
    .getByRole("option", { name: new RegExp(name.replace(".", "\\.")) })
    .first()
    .waitFor();
  await page.keyboard.press("Enter");
  await picker(page).waitFor({ state: "detached" });
}

test("![[ in a sentence, a list item and a table cell: the embed stays in its text, as the reader reads it", {
  skip,
  timeout: 120_000,
}, async () => {
  const { page, close, saved, file, errors } = await open(
    "# Pick\n\nLook\n\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
  );
  const doc = page.locator(".pm-doc");
  try {
    // after a word (`Look![[`): the reader reads `![[` there as an embed, so the choice is one, the '!' with it; it is
    // not a card (a card is a line of its own), and it is what the note shows when it is opened again
    await doc.locator("p", { hasText: "Look" }).click();
    await page.keyboard.press(END);
    await pick(page, "script.jl");
    await saved("# Pick\n\nLook![[script.jl]]\n\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    assert.equal(await doc.locator("p .pm-embed-link").count(), 1, "the embed in the line");
    assert.equal(await runCard(page).count(), 0, "not a card");
    assert.equal(await doc.locator("p .cm-lp-wiki").count(), 0, "no link after a stray !");
    assert.ok(!(await doc.locator("p", { hasText: "Look" }).innerText()).includes("!"), "no ! in sight");
    // after a space, and the text after it kept
    await page.keyboard.type(" and ");
    await pick(page, "Pump notes");
    await page.keyboard.type(" end");
    await saved("# Pick\n\nLook![[script.jl]] and ![[Pump notes]] end\n\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    // a list item: the embed in the item (an item's line is never a card; opened again it reads the same)
    await doc.locator("li", { hasText: "item" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await pick(page, "script.jl");
    await saved(
      "# Pick\n\nLook![[script.jl]] and ![[Pump notes]] end\n\n- item\n- ![[script.jl]]\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
    );
    assert.equal(await doc.locator("li .pm-embed-link").count(), 1);
    // a table cell: as `[[` does there, in the cell's text
    await doc.locator("td", { hasText: "2" }).click();
    await page.keyboard.press(END);
    await pick(page, "script.jl");
    await waitForFile(file, (t) => /\| 1 +\| 2!\[\[script\.jl\]\] +\|/.test(t));
    assert.equal(await doc.locator("td .pm-embed-link").count(), 1);
    // opened again, the page draws what it drew
    await page.reload();
    await doc.locator("p").first().waitFor();
    assert.equal(await doc.locator(".pm-embed-link").count(), 4, "the same four embeds after a reload");
    assert.equal(await runCard(page).count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test("![[ by hand and pasted; Esc leaves the text as typed; [[ and the / menu are as they were", {
  skip,
  timeout: 120_000,
}, async () => {
  const { page, close, saved, errors } = await open(NOTE);
  const doc = page.locator(".pm-doc");
  try {
    // Esc closes the list and leaves `![[`; the rest typed by hand is text, saved as typed (and a card when opened)
    await newLine(page);
    await page.keyboard.type("![[");
    await listed(page);
    await page.keyboard.press("Escape");
    await picker(page).waitFor({ state: "detached" });
    await saved("# Pick\n\nLook\n\n![[\n");
    await page.keyboard.type("script.jl]]");
    await saved("# Pick\n\nLook\n\n![[script.jl]]\n");
    await page.reload();
    await runCard(page).waitFor();
    // pasted: a card on a line of its own
    await doc.locator("p", { hasText: "Look" }).click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.evaluate(() => {
      const d = new DataTransfer();
      d.setData("text/plain", "![[Pump notes]]");
      document
        .querySelector(".pm-doc")!
        .dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    });
    await saved("# Pick\n\nLook\n\n![[Pump notes]]\n\n![[script.jl]]\n");
    await page.getByRole("group", { name: /Embed Pump notes/ }).waitFor();
    // `[[` picks a link, as ever: its words in the line, never a card
    await page.reload();
    await doc.locator("p", { hasText: "Look" }).click();
    await page.keyboard.press(END);
    await page.keyboard.type(" see ");
    await pick(page, "script.jl", "[[");
    await saved("# Pick\n\nLook see [[script.jl]]\n\n![[Pump notes]]\n\n![[script.jl]]\n");
    assert.equal(await doc.locator("p .cm-lp-wiki").count(), 1);
    assert.equal(await runCard(page).count(), 1, "only the card that was there");
    // '/' › Note or file: the picker under the block, the file chosen is the card
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await picker(page).waitFor();
    await page.keyboard.type("note or file");
    await page.keyboard.press("Enter");
    await picker(page).locator("input[placeholder^='A note']").waitFor();
    await page.keyboard.type("script");
    await picker(page)
      .getByRole("option", { name: /script\.jl/ })
      .first()
      .waitFor();
    await page.keyboard.press("Enter");
    await runCard(page).nth(1).waitFor();
    assert.equal(await runCard(page).count(), 2);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

// Edit source is the Markdown as it is: no list opens there, `![[script.jl]]` typed is that text, in the Standard keys
// and in Vim's and Helix's (their insert mode); the note, opened again, draws the card
for (const keys of ["standard", "vim", "helix"] as const) {
  test(`![[script.jl]] typed in Edit source (${keys} keys) is saved as typed, and the note draws the card`, {
    skip,
    timeout: 120_000,
  }, async () => {
    const { page, close, file, errors } = await open(
      NOTE,
      keys === "standard" ? {} : { home: JSON.stringify({ version: 1, "editor.keymap": keys }) },
    );
    try {
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type("Edit source");
      await page.keyboard.press("Enter");
      const source = page.locator(".note .cm-content");
      await source.waitFor();
      await source.click();
      await page.keyboard.press("ControlOrMeta+End");
      if (keys === "vim") {
        await page.keyboard.press("Escape");
        await page.keyboard.type("Go");
      } else if (keys === "helix") {
        await page.keyboard.press("Escape");
        await page.keyboard.type("i"); // insert, at the note's end
        await page.keyboard.press("Enter");
      } else await page.keyboard.press("Enter");
      await page.keyboard.type("![[script.jl]]");
      await page.waitForTimeout(300);
      assert.equal(await page.locator(".search.line").count(), 0, "no list in the source");
      if (keys !== "standard") await page.keyboard.press("Escape");
      await waitForFile(file, (t) => /^# Pick\n\nLook\n\n!\[\[script\.jl\]\]\n?$/.test(t));
      await page.locator(".note .notch-peek").hover();
      await page.getByRole("button", { name: "Back to the note" }).click();
      await runCard(page).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await close();
    }
  });
}
