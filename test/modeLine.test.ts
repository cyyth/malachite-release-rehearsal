// End to end in a browser: in a note longer than its pane, Vim's mode line stays at the bottom of the pane while
// editing mid-note (its source, Ctrl K › Edit source), `:` opens there without scrolling the note, and Esc leaves no `:` line or scroll
// behind. A cell's own mode line stays under its code. Needs the built page (npm run build) and a Chrome or
// Chromium: set CHROME, or have one where Linux keeps it. Skipped without either.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { standInCli } from "./standIn.ts";
import { skip, startApp, tempDir } from "./browser.ts";

const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `Line ${from + i} of the note.\n`).join("\n");
const NOTE = `# Long\n\n${lines(1, 3)}\n\`\`\`julia\n${Array.from({ length: 12 }, (_, i) => `x${i} = ${i}`).join("\n")}\n\`\`\`\n\n${lines(4, 120)}`;

test("a long note: the mode line stays at the pane's bottom while editing mid-note, and : then Esc leaves nothing behind", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-modeline-");
  const hub = path.join(tmp, "hub"),
    conf = path.join(tmp, "config");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_modeline"\nname = "modeline"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "long.md"), NOTE);
  fs.mkdirSync(path.join(conf, "paperboat"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "home", "settings.json"), '{"version": 1, "editor.keymap": "vim"}');

  const { browser, url, close } = await startApp(hub, { tmp, config: conf, bin: standInCli(tmp) });
  try {
    const page: Page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^long/ }).first().click();

    // the note's source (Ctrl K › Edit source): Vim's mode line held at the pane's bottom
    await page.locator(".pm-doc").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Edit source");
    await page.keyboard.press("Enter");
    {
      const view = "Edit source",
        note = ".note .edit > .pb-editor > .cm-editor";
      await page.locator(`${note} > .cm-panels-bottom .cm-vim-panel`).waitFor();
      // to the note's middle (the source scrolls its editor), then a click in the pane's middle: a line there
      await page.evaluate((sel) => {
        for (const e of [
          document.querySelector(".note .edit")!,
          document.querySelector(sel)!.querySelector(":scope > .cm-scroller")!,
        ])
          e.scrollTop = (e.scrollHeight - e.clientHeight) / 2;
      }, note);
      await page.waitForTimeout(300);
      const box = (await page.locator(".note .edit").boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(300);
      const clicked = await page.evaluate((sel) => {
        const ed = document.activeElement?.closest(".cm-editor");
        return ed === document.querySelector(sel)
          ? (ed!.querySelector(".cm-activeLine")?.textContent ?? "?")
          : "focus elsewhere";
      }, note);
      assert.match(
        clicked,
        /^(Line \d+ of the note\.)?$/,
        `${view}: the note's editor clicked, mid-note: ${JSON.stringify(clicked)}`,
      );
      // where the mode line is, against the pane; how far the pane and the note's scroller are scrolled
      const at = () =>
        page.evaluate((sel) => {
          const pane = document.querySelector(".note .edit")!,
            ed = document.querySelector(sel)!,
            panel = ed.querySelector(":scope > .cm-panels-bottom")!;
          const p = pane.getBoundingClientRect(),
            r = panel.getBoundingClientRect();
          return {
            top: r.top - p.top,
            bottom: p.bottom - r.bottom,
            height: r.height,
            scroll: [pane.scrollTop, ed.querySelector(":scope > .cm-scroller")!.scrollTop],
            typing: !!panel.querySelector("input"),
            text: (panel as HTMLElement).innerText,
            panels: ed.querySelectorAll(":scope > .cm-panels-bottom > *").length,
          };
        }, note);
      const mid = await at();
      const say = (what: string, m: object) => `${view}, ${what}: ${JSON.stringify(m)}`;
      assert.ok(mid.scroll[0] + mid.scroll[1] > 0, say("the note is scrolled, a long one", mid));
      assert.match(mid.text, /NORMAL/, say("the mode shows", mid));
      assert.ok(mid.top >= 0 && Math.abs(mid.bottom) <= 1, say("the mode line at the pane's bottom, in sight", mid));
      assert.ok(mid.height <= 22, say("one row", mid));

      await page.keyboard.type(":");
      const typing = await at();
      assert.ok(typing.typing, say("the : line open", typing));
      assert.ok(Math.abs(typing.bottom) <= 1, say("the : line at the pane's bottom", typing));
      assert.deepEqual(typing.scroll, mid.scroll, say(": doesn't scroll the note", typing));

      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      const after = await at();
      assert.ok(!after.typing, say("Esc closes the : line", after));
      assert.match(after.text, /NORMAL/, say("the mode again", after));
      assert.equal(after.panels, mid.panels, say("no panel left behind", after));
      assert.ok(after.height <= 22 && Math.abs(after.bottom) <= 1, say("the one row, at the pane's bottom", after));
      assert.deepEqual(after.scroll, mid.scroll, say("no scroll left behind", after));
    }
  } finally {
    await close();
  }
});
