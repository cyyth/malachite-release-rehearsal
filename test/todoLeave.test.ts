// End to end in a browser: a to-do that leaves its list keeps no box. Backspace before the box, Shift Tab on a top-level
// to-do and a '/' kind on its line used to lift the item out and leave the box behind, a checkbox of its own in a
// paragraph, to the left of the caret. Now the line is plain text. A nested to-do lifted into its parent's list is still
// an item, so it keeps its box; one Ctrl Z takes each back.
// Needs the built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { END, HOME, makeHub, tempDir, skip, startApp, waitForFile } from "./browser.ts";

const NOTE_L = "# Chores\n\n- [ ] sweep\n- [ ] mop the floor\n- [x] dishes\n\nNotes below.\n";

test("Blocks: a to-do taken out of its list loses its box: Backspace, Shift Tab and '/' kinds leave plain text, never a ghost checkbox", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-todoleave-");
  const hub = path.join(tmp, "hub"),
    shots = process.env.PB_SHOTS,
    file = path.join(hub, "notes", "t.md");
  makeHub(hub, { id: "h_todoleavetest", name: "todoleave" });
  fs.mkdirSync(path.join(hub, "notes"));
  fs.writeFileSync(file, NOTE_L);
  const { browser, url, close } = await startApp(hub, { tmp });
  const saved = (want: string) => waitForFile(file, want);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=notes/t.md&mode=blocks`);
    const doc = page.locator(".pm-doc"),
      mop = () => doc.locator("ul li", { hasText: "mop" }).locator("p");
    await doc.locator("p", { hasText: "Notes below." }).waitFor();
    const lifted = "# Chores\n\n- [ ] sweep\n\nmop the floor\n\n- [x] dishes\n\nNotes below.\n";
    const boxes = (n: number, why: string) =>
      doc
        .locator("input.pm-check")
        .count()
        .then((c) => assert.equal(c, n, why));
    // Backspace before the box of a top-level to-do: the item is plain text, and no box stays in the paragraph
    await mop().click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("Backspace");
    await saved(lifted);
    await boxes(2, "sweep and dishes only: no ghost box beside the caret");
    assert.equal(await doc.locator(":scope > p input.pm-check").count(), 0, "no checkbox outside a list item");
    await page.keyboard.type("Then ");
    await saved(lifted.replace("mop", "Then mop"));
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_L);
    await boxes(3, "one Ctrl Z or two bring the box back");
    // Shift Tab on a top-level to-do: out of the list, as text
    await mop().click();
    await page.keyboard.press(END);
    await page.keyboard.press("Shift+Tab");
    await saved(lifted);
    await boxes(2, "no ghost box");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_L);
    // a to-do that is only its box: Backspace before it leaves an empty line, not a lone checkbox
    await page.keyboard.press(END);
    await page.keyboard.press(`Shift+${HOME}`);
    await page.keyboard.press("Backspace"); // the words and the box
    await saved("# Chores\n\n- [ ] sweep\n- \n- [x] dishes\n\nNotes below.\n");
    await page.keyboard.type("[ ] ");
    await saved(NOTE_L.replace("- [ ] mop the floor", "- [ ] "));
    await page.keyboard.press(HOME);
    await page.keyboard.press("Backspace");
    await saved("# Chores\n\n- [ ] sweep\n\n\n- [x] dishes\n\nNotes below.\n".replace("\n\n\n", "\n\n"));
    await boxes(2, "no lone checkbox in a paragraph");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await saved(NOTE_L);
    // a nested to-do lifted with Shift Tab goes into its parent's list: it is still an item, so still a to-do
    await mop().click();
    await page.keyboard.press(HOME);
    await page.keyboard.press("Tab");
    await saved("# Chores\n\n- [ ] sweep\n  - [ ] mop the floor\n- [x] dishes\n\nNotes below.\n");
    await page.keyboard.press("Shift+Tab");
    await saved(NOTE_L);
    await boxes(3, "the nested to-do kept its box");
    // '/' on a to-do's line: Heading 1 makes a heading with no box in it
    await mop().click();
    await page.keyboard.press(END);
    await page.keyboard.type(" ");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("heading 1");
    await page.keyboard.press("Enter");
    await saved("# Chores\n\n- [ ] sweep\n\n# mop the floor\n\n- [x] dishes\n\nNotes below.\n");
    await boxes(2, "the heading holds no box");
    await page.keyboard.press("ControlOrMeta+z"); // the line as typed, with its '/'
    await saved(NOTE_L.replace("mop the floor", "mop the floor /"));
    await boxes(3, "the box is back");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await saved(NOTE_L);
    // '/' To-do on a to-do's line: still one box, not two
    await mop().click();
    await page.keyboard.press(END);
    await page.keyboard.type(" ");
    await page.keyboard.type("/");
    await page.locator(".search.line").waitFor();
    await page.keyboard.type("checkbox");
    await page.keyboard.press("Enter");
    await saved(
      NOTE_L.replace(
        "- [ ] sweep\n- [ ] mop the floor\n- [x] dishes",
        "- [ ] sweep\n\n- [ ] mop the floor\n\n- [x] dishes",
      ),
    );
    await boxes(3, "the same three boxes: a to-do made a to-do again is not given a second box");
    if (shots) {
      await mop().click();
      await page.keyboard.press(HOME);
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Escape");
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".note").screenshot({ path: path.join(shots, `todo-leave-${scheme}.png`) });
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
