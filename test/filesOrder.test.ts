// Files in contents order (malachite#378), in the page: the tree as the hub's toctrees order it, a dashed row for a
// line to no note and its fixes (each an edit of the index note, with Undo), the Contents card's fixes, a drop between
// rows moving a line, a file dropped onto a folder taking its line along, Rename… rewriting the line (malachite#327,
// with Undo), and the sort key's By name. Needs the built page and a Chrome, as previewTabs.test.ts. By name is a
// settings write (`paperboat settings set`): the stand-in CLI takes it, so the pick stays without a paperboat
// installed (CI has none; a write that fails reverts it).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { filesMore, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const toc = (title: string, lines: string[]) =>
  `# ${title}\n\n\`\`\`toctree\n${lines.map((l) => `[[${l}]]`).join("\n")}\n\`\`\`\n`;
const FILES: Record<string, string> = {
  "index.md": toc("Pump rig guide", ["getting-started/index", "stations/index", "reference"]),
  "todo.md": "# To do\n",
  "getting-started/index.md": toc("Getting started", ["install", "first-run"]),
  "getting-started/install.md": "# Install\n",
  "getting-started/first-run.md": "# The first run\n",
  "stations/index.md": toc("Stations", ["what-a-station-is", "placing-blocks", "calibration"]),
  "stations/what-a-station-is.md": "# What a station is\n",
  "stations/placing-blocks.md": "# Placing blocks\n",
  "stations/scratch-notes.md": "# Scratch notes\n",
  "reference/index.md": toc("Reference", ["keys"]),
  "reference/keys.md": "# Keys\n",
};

test("Files in contents order: the order, a dashed row's fixes with Undo, the card's, a drag, a rename, By name", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-order-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_order", name: "order" });
  for (const [f, t] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(hub, f)), { recursive: true });
    fs.writeFileSync(path.join(hub, f), t);
  }
  const at = (f: string) => path.join(hub, f);
  const read = (f: string) => fs.readFileSync(at(f), "utf8");
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${url}?open=stations/index.md`);
    const tree = page.getByRole("tree", { name: "Hub" });
    // a row by its file's name (its path's last part: a name may be cut to its row's room)
    const row = (n: string) => tree.locator(`.file-row[data-path="${n}"], .file-row[data-path$="/${n}"]`).first();
    // a name cut to its row's room has its whole name as its label
    const rows = () =>
      tree
        .locator(".file-row .nm")
        .evaluateAll((ns) => ns.map((n) => n.getAttribute("aria-label") ?? (n as HTMLElement).innerText));
    await tree.locator(".file-row.ghost").first().waitFor({ timeout: 8000 });
    // Important files only: the hub's own files (.malachite) stay out of the walk
    await filesMore(page, "Important files only");
    await page.locator(".files-chip").waitFor();
    // folders start closed but the open note's: open the others
    for (let shut = tree.locator('.file-row[aria-expanded="false"]'); await shut.count(); ) {
      await shut.first().click();
      await page.waitForTimeout(50);
    }
    // the walk: index.md, each chapter where its line stands, the dashed rows in place, the rest after by name
    assert.deepEqual(await rows(), [
      "index.md",
      "getting-started",
      "index.md",
      "install.md",
      "first-run.md",
      "stations",
      "index.md",
      "what-a-station-is.md",
      "placing-blocks.md",
      "calibration.md",
      "scratch-notes.md",
      "reference",
      "reference",
      "index.md",
      "keys.md",
      "todo.md",
    ]);
    assert.match(await row("scratch-notes.md").innerText(), /other page/);
    assert.match(await tree.locator(`.file-row.ghost[data-path*="calibration"]`).innerText(), /no such note/);

    // a line naming a folder: Change the line makes it its index note; Undo puts it back
    await tree.locator(".file-row.ghost", { hasText: "reference" }).click();
    await page.getByRole("menuitem", { name: "Change the line to [[reference/index]]" }).click();
    await waitForFile(at("index.md"), (t) => t.includes("[[reference/index]]"));
    const toast = page.locator(".toast", { hasText: "Changed a line in index.md" });
    await toast.getByRole("button", { name: "Undo" }).click();
    await waitForFile(at("index.md"), FILES["index.md"]);

    // the Contents card's Remove on the missing note's row: an edit of the block, saved like typing
    const card = page.locator(".pm-toc-card");
    await card.locator("li", { hasText: "calibration" }).getByRole("button", { name: "Remove" }).click();
    await waitForFile(at("stations/index.md"), toc("Stations", ["what-a-station-is", "placing-blocks"]));
    await tree.locator(`.file-row.ghost[data-path*="calibration"]`).waitFor({ state: "detached", timeout: 8000 });

    // a drop on the upper half of a row puts the line before it
    await row("placing-blocks.md").dragTo(row("what-a-station-is.md"), { targetPosition: { x: 40, y: 3 } });
    await waitForFile(at("stations/index.md"), toc("Stations", ["placing-blocks", "what-a-station-is"]));
    // a note in no toctree dropped between rows gets its line there
    const h = (await row("placing-blocks.md").boundingBox())!.height;
    await row("scratch-notes.md").dragTo(row("placing-blocks.md"), { targetPosition: { x: 40, y: h - 3 } });
    await waitForFile(
      at("stations/index.md"),
      toc("Stations", ["placing-blocks", "scratch-notes", "what-a-station-is"]),
    );
    // a file dropped onto a folder moves, its line to the end of that folder's index note's toctree
    await row("first-run.md").dragTo(row("stations"), { targetPosition: { x: 40, y: h / 2 } });
    await waitForFile(
      at("stations/index.md"),
      toc("Stations", ["placing-blocks", "scratch-notes", "what-a-station-is", "first-run"]),
    );
    assert.ok(fs.existsSync(at("stations/first-run.md")));
    assert.equal(read("getting-started/index.md"), toc("Getting started", ["install"]));

    // Rename… on a listed note rewrites its line in the index note itself (malachite#327): nothing asks about it again
    await row("what-a-station-is.md").click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Rename/ }).click();
    const name = page.getByRole("dialog").locator("input");
    await name.fill("stations/stations-explained.md");
    await name.press("Enter");
    await waitForFile(
      at("stations/index.md"),
      toc("Stations", ["placing-blocks", "scratch-notes", "stations-explained", "first-run"]),
    );
    assert.ok(fs.existsSync(at("stations/stations-explained.md")));
    // Undo (the rename's toast) takes the note and its line back together
    await page
      .locator(".toast", { hasText: "Renamed what-a-station-is.md to stations-explained.md" })
      .getByRole("button", { name: "Undo" })
      .click();
    await waitForFile(
      at("stations/index.md"),
      toc("Stations", ["placing-blocks", "scratch-notes", "what-a-station-is", "first-run"]),
    );
    assert.ok(fs.existsSync(at("stations/what-a-station-is.md")));
    assert.ok(!fs.existsSync(at("stations/stations-explained.md")));
    assert.equal(
      await page.getByRole("dialog", { name: /Change the line in stations\/index.md too/ }).count(),
      0,
      "no second question: the rename rewrote the line",
    );

    // By name: no dashed rows, folders then files
    await filesMore(page, /^Order/); // Files' ⋯ › Order ›
    await page.getByRole("menuitemcheckbox", { name: "By name" }).click();
    // the pick written (the stand-in's settings.json), so it stays: a write that failed would put contents order back
    await waitForFile(path.join(tmp, "home", "settings.json"), (t) => t.includes('"malachite.files.order":"name"'));
    // the first row a folder: the tree is drawn by name
    await page.waitForFunction(
      () => document.querySelector('[role="tree"][aria-label="Hub"] .file-row .nm')?.textContent === "getting-started",
      undefined,
      { timeout: 8000 },
    );
    assert.equal(await tree.locator(".file-row.ghost").count(), 0);
    assert.deepEqual((await rows()).slice(0, 3), ["getting-started", "index.md", "install.md"]);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
