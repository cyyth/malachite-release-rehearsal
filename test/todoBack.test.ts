// End to end in a browser: Backspace, Delete and typing at a to-do's box (QA on 0.6.2: M5, M6, M7, L1). One Backspace
// on the empty to-do Enter just made takes it away (as from 0.5.1), never leaving `- [ ]` to type `- [ ]x` into; a
// nested to-do lifted into the list around it keeps its box with the caret after it; Delete at the end of the line above
// a to-do list leaves no box in a paragraph; Enter on an empty nested to-do lifts it as a to-do; and what is typed before
// a box goes after it. Needs the built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";
import { shoot } from "./shots.ts";

test("Blocks: Backspace, Delete and typing at a to-do's box never leave a ghost box or `- [ ]x`", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-todoback-");
  const hub = path.join(tmp, "hub"),
    file = path.join(hub, "notes", "t.md");
  makeHub(hub, { id: "h_todobacktest", name: "todoback" });
  fs.mkdirSync(path.join(hub, "notes"));
  const NOTE = "Intro line.\n\n- [ ] alpha\n- [ ] beta\n  - [ ] nested\n- [x] gamma\n\nEnd.\n";
  fs.writeFileSync(file, NOTE);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      line = (words: string) => doc.locator("p", { hasText: words }).last();
    await line("End.").waitFor();
    const ghosts = () =>
      doc.evaluate((d) => [...d.querySelectorAll("input.pm-check")].filter((b) => !b.closest("li")).length);
    const boxes = () => doc.locator("input.pm-check").count();

    // M7: Enter at the end of a to-do, then one Backspace: the new empty to-do is gone, the caret back on "alpha"
    await line("alpha").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await saved(NOTE.replace("- [ ] alpha\n", "- [ ] alpha\n- [ ] \n"));
    await page.keyboard.press("Backspace");
    await saved(NOTE);
    assert.equal(await boxes(), 4, "the empty to-do went with one Backspace");
    await page.keyboard.type("x");
    await saved(NOTE.replace("alpha", "alphax"));
    await page.keyboard.press("Backspace");
    await saved(NOTE);
    // and a new to-do's first letter is written after the box's space: `- [ ] y`
    await page.keyboard.press("Enter");
    await page.keyboard.type("y");
    await saved(NOTE.replace("- [ ] alpha\n", "- [ ] alpha\n- [ ] y\n"));
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await saved(NOTE);
    assert.ok(!fs.readFileSync(file, "utf8").includes("[ ]x"));
    await shoot(page, "todo-backspace-empty");

    // M5: Backspace before a nested to-do's box: lifted into the list around it, still a to-do, the caret after the box
    await line("nested").click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Backspace");
    await saved(NOTE.replace("  - [ ] nested", "- [ ] nested"));
    await page.keyboard.type("X");
    await saved(NOTE.replace("  - [ ] nested", "- [ ] Xnested"));
    assert.equal(await ghosts(), 0);
    await shoot(page, "todo-backspace-nested");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await saved(NOTE);

    // typed before a box (Home on its line): the words go after the box, never `- Y[ ] beta`
    await line("beta").click();
    await page.keyboard.press("Home");
    await page.keyboard.type("Y");
    await saved(NOTE.replace("- [ ] beta", "- [ ] Ybeta"));
    await page.keyboard.press("Backspace");
    await saved(NOTE);

    // M6: Delete at the end of the line above the list: no box is left outside a list item
    await line("Intro line.").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Delete");
    await page.keyboard.type("X");
    await page.waitForTimeout(200);
    await waitForFile(file, (t) => t.includes("X"));
    const after = fs.readFileSync(file, "utf8");
    assert.equal(await ghosts(), 0, "no box in a paragraph");
    assert.doesNotMatch(after, /^\[[ x]\]/m, "no line of the file opens with a box outside a list");
    await shoot(page, "todo-delete-above");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await saved(NOTE);
    assert.equal(await boxes(), 4);

    // L1: Enter on an empty nested to-do lifts it into the list around it as a to-do, not a plain bullet
    await line("nested").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await saved(NOTE.replace("  - [ ] nested\n", "  - [ ] nested\n  - [ ] \n"));
    await page.keyboard.press("Enter");
    await page.keyboard.type("Z");
    await saved(NOTE.replace("  - [ ] nested\n", "  - [ ] nested\n- [ ] Z\n"));
    assert.equal(await ghosts(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
