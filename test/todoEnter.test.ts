// End to end in a browser: Enter in a to-do. The new line is a to-do too, unticked (it used to be a plain list item), also
// where the caret splits the words or sits before the box; an item left with only its box ends the list, the box gone,
// as an empty bullet does; a nested to-do's Enter stays nested; a plain list's Enter is as it was; and one Ctrl Z takes
// each Enter back. Needs the built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { END, HOME, makeHub, tempDir, skip, startApp, waitForFile } from "./browser.ts";

/** The note with `list` as its to-do list and `after` between it and "Then:". */
const note = (list: string, after = "", nested = "- [ ] top\n  - [x] sub\n", plain = "- plain\n") =>
  `# Chores\n\n${list}\n${after}Then:\n\n${plain}\nEnd.\n\nNested:\n\n${nested}`;

test("Blocks: Enter in a to-do makes a to-do: unticked, with the words after the caret; an empty one ends the list", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-todoenter-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "t.md");
  makeHub(hub, { id: "h_todoentertest", name: "todoenter" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, note("- [ ] milk\n- [x] bread\n"));
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      item = (words: string) => doc.locator("ul li", { hasText: words }).last();
    await doc.locator("p", { hasText: "End." }).waitFor();
    // Enter at the end of a ticked to-do: a new to-do, unticked, the caret after its box
    await item("bread").click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] \n"));
    assert.equal(await doc.locator("input.pm-check").count(), 5, "a box in the new item");
    assert.equal(await doc.locator("input.pm-check").nth(2).isChecked(), false, "unticked, though the one above is");
    await page.keyboard.type("eggs");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] eggs\n"));
    // Enter in the middle of the words: the rest goes to a new to-do
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] eg\n- [ ] gs\n"));
    // one Ctrl Z takes the Enter back, boxes and all
    await page.keyboard.press("ControlOrMeta+z");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] eggs\n"));
    // Enter with the caret before the box: a new, empty to-do above; the line stays below it
    await page.keyboard.press(HOME);
    await page.keyboard.press("Enter");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] \n- [ ] eggs\n"));
    await page.keyboard.press("ControlOrMeta+z");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] eggs\n"));
    // Enter on a to-do that is only its box: the list ends, the box goes (a plain line), as an empty bullet's does
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    assert.equal(await doc.locator("input.pm-check").count(), 5, "no box left behind: milk, bread, eggs, top, sub");
    await page.keyboard.type("Done.");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] eggs\n", "Done.\n\n"));
    // a plain list's Enter is as it was: a plain item, no box
    await item("plain").click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("more");
    await saved(note("- [ ] milk\n- [x] bread\n- [ ] eggs\n", "Done.\n\n", undefined, "- plain\n- more\n"));
    // a nested to-do: Enter after it makes a nested to-do
    await item("sub").click();
    await page.keyboard.press(END);
    await page.keyboard.press("Enter");
    await page.keyboard.type("next");
    await saved(
      note(
        "- [ ] milk\n- [x] bread\n- [ ] eggs\n",
        "Done.\n\n",
        "- [ ] top\n  - [x] sub\n  - [ ] next\n",
        "- plain\n- more\n",
      ),
    );
    if (shots) {
      await page.keyboard.press("Escape");
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `todo-enter-${scheme}.png`) });
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
