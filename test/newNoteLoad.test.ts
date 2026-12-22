// What is typed right after New note's Enter is kept until the new note is ready, however late it comes (malachite#272):
// the kit's holdKeys let go after 3 s, and what was typed was lost. Here the note's creation, or its reading, takes 4.5 s.
// Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip, startApp, tempDir } from "./browser.ts";

const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
async function waitFor(f: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

for (const slow of ["create", "note"] as const)
  test(`New note: what is typed after Enter is kept when the ${slow === "create" ? "note is made" : "new note is read"} 4.5 s late (#272)`, {
    skip,
    timeout: 120_000,
  }, async () => {
    const dir = tempDir("mlc-nnload-"),
      hub = path.join(dir, "hub"),
      bin = path.join(dir, "paperboat");
    write(hub, {
      ".paperboat/hub.toml": 'id = "h_nnload"\nname = "nnload"\nschema = 3\n',
      "motor.md": "# Motor notes\n\nThe rack.\n",
    });
    fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
    const { browser, url, close } = await startApp(hub, { tmp: dir, bin });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
      let late = false;
      await page.route("**/api/note*", async (route) => {
        const q = route.request();
        const mine = slow === "create" ? q.method() === "POST" : q.method() === "GET" && q.url().includes("fast.md");
        if (mine) {
          late = true;
          await new Promise((r) => setTimeout(r, 4500));
        }
        await route.continue();
      });
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^motor\.md/ }).click();
      await page.locator(".pm-doc p", { hasText: "The rack." }).click();
      await page.locator(".pm-doc.ProseMirror-focused").waitFor({ timeout: 5000 });
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("dialog", { name: "New file" }).waitFor();
      await page.keyboard.type("Fast");
      await page.keyboard.press("Enter");
      await page.keyboard.type(" typed-at-once");
      const fast = path.join(hub, "fast.md");
      await waitFor(
        () => fs.existsSync(fast) && /^# Fast typed-at-once$/m.test(fs.readFileSync(fast, "utf8")),
        20_000,
      ).catch(() =>
        assert.fail(
          `the new note: ${fs.existsSync(fast) ? JSON.stringify(fs.readFileSync(fast, "utf8")) : "not made"}`,
        ),
      );
      assert.ok(late, "the request was made late");
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(fs.readFileSync(path.join(hub, "motor.md"), "utf8"), "# Motor notes\n\nThe rack.\n");
    } finally {
      await close();
    }
  });
