// A text file shown after another shows its own text, never the one before's, and typing in it saves to it: from
// Files, by Ctrl K, and from tab to tab, for every kind the source view opens (.txt, .json, .html). The text was the
// file before's until the new one came, and the editor, drawn once per file, kept it: its first edit then overwrote
// the second file with the first one's text. Needs the built page and a Chrome, as previewTabs.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { skip, startApp, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const FILES: Record<string, string> = {
  "a.txt": "AAA first text file\n",
  "b.txt": "BBB second text file\n",
  "c.json": '{ "ccc": "a json file" }\n',
  "one.html": "<p>ONE html</p>\n",
  "two.html": "<p>TWO html</p>\n",
};

/** The source view's text, as it shows. */
const shown = (page: Page) =>
  page
    .locator(".fedit .cm-content")
    .first()
    .evaluate((e) => (e as HTMLElement).innerText)
    .catch(() => "");

test("a text file shown after another shows its own text, and an edit saves its own text", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-stale-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_stale"\nname = "stale"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "index.md"), "# Index\n\nThe words.\n");
  const put = () => {
    for (const [n, t] of Object.entries(FILES)) fs.writeFileSync(path.join(hub, n), t);
  };
  put();
  const disk = (n: string) => fs.readFileSync(path.join(hub, n), "utf8");

  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    const row = (n: string) => page.getByRole("treeitem", { name: new RegExp(`^${n.replace(".", "\\.")}\\b`) });
    /** The source view shows `n`'s text (else the assert says what it shows). */
    const shows = async (n: string) => {
      const want = FILES[n].trim();
      for (let i = 0; i < 50 && !(await shown(page)).includes(want); i++) await page.waitForTimeout(100);
      // a moment more: a late text of the file before would land now
      await page.waitForTimeout(300);
      assert.equal((await shown(page)).trim(), want, `${n} shows its own text`);
    };
    /** Typing at the end of the shown file saves it as its own text plus the typing. */
    const typeInto = async (n: string, words: string) => {
      await page.locator(".fedit .cm-content").first().click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(words);
      const want = `${FILES[n]}${words}`;
      for (let i = 0; i < 50 && disk(n) !== want; i++) await page.waitForTimeout(100);
      assert.equal(disk(n), want, `${n} on disk is its own text and the typing`);
    };
    const others = (...n: string[]) => {
      for (const x of Object.keys(FILES).filter((x) => !n.includes(x)))
        assert.equal(disk(x), FILES[x], `${x} unchanged`);
    };

    // from Files: a file after another, of the same kind and of another, and .html (its source in the view too)
    for (const [first, second] of [
      ["a.txt", "b.txt"],
      ["b.txt", "c.json"],
      ["one.html", "two.html"],
    ]) {
      await row(first).click();
      await shows(first);
      await row(second).click();
      await shows(second);
      await typeInto(second, "ZED");
      others(second);
      put();
    }

    // by Ctrl K
    await row("a.txt").click();
    await shows("a.txt");
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("b.txt");
    await page.keyboard.press("Enter");
    await shows("b.txt");
    await typeInto("b.txt", "KAY");
    others("b.txt");
    put();

    // from tab to tab, back and forth: kept tabs (a double click), each shows its own text every time
    for (const n of ["a.txt", "b.txt", "one.html", "two.html"]) {
      await row(n).dblclick();
      await shows(n);
    }
    const tab = (n: string) => page.getByRole("tab", { name: new RegExp(`^${n.replace(".", "\\.")}`) });
    for (const n of ["a.txt", "b.txt", "a.txt", "two.html", "one.html", "two.html", "b.txt"]) {
      await tab(n).click();
      await shows(n);
    }
    await typeInto("b.txt", "TAB");
    others("b.txt");
    await tab("one.html").click();
    await shows("one.html");
    await typeInto("one.html", "<p>ok</p>");
    assert.equal(disk("two.html"), FILES["two.html"]);
  } finally {
    await close();
  }
});
