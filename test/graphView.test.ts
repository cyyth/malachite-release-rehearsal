// The Graph follows the current view, in a browser: a view with a filter draws only its notes and their links, Whole
// hub restores the hub, and a view or a filter changed on the Views page shows on the Graph (and the other way round).
// Needs the built page (npm run build) and a Chrome or Chromium: set CHROME.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const note = (title: string, kind: string, status: string, links: string[]) =>
  `---\nkind: ${kind}\nstatus: ${status}\n---\n# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;

test("the Graph draws the current view's notes and their links; Whole hub and a filter on either page", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-graphview-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_graphview", name: "lab" });
  fs.mkdirSync(path.join(hub, ".malachite", "views"));
  fs.writeFileSync(path.join(hub, "a.md"), note("A", "task", "open", ["b", "c"]));
  fs.writeFileSync(path.join(hub, "b.md"), note("B", "task", "done", ["a"]));
  fs.writeFileSync(path.join(hub, "c.md"), note("C", "idea", "open", ["a"]));
  fs.writeFileSync(path.join(hub, "d.md"), note("D", "task", "open", ["c"]));
  fs.writeFileSync(
    path.join(hub, ".malachite", "views", "work.toml"),
    'name = "Work board"\nshow = "board"\n\n[filter]\nkind = "task"\n',
  );
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    await page.goto(url);
    const rail = (name: string) => page.getByRole("button", { name, exact: true }).first().click();
    const graph = () => page.getByRole("img", { name: /^Hub graph:/ });
    const head = () => page.locator(".graphpage .panel-head, .graphpage header").first();
    const drawn = async (text: string) => {
      await graph().waitFor();
      await page.waitForFunction(
        (t) => document.querySelector('[aria-label^="Hub graph:"]')?.getAttribute("aria-label")?.includes(t),
        text,
      );
    };

    // the view's filter: three tasks (A, B, D) and the one link between A and B each way
    await rail("Graph");
    await drawn("3 notes, 2 links");
    assert.match((await head().textContent())!, /Work board · 3 notes · 2 links/);

    // Whole hub: every note again; pressed while it is whole, and pressing it again goes back to the view
    const whole = page.getByRole("button", { name: "Whole hub" });
    assert.equal(await whole.getAttribute("aria-pressed"), "false");
    await whole.click();
    await drawn("4 notes, 5 links");
    assert.match((await head().textContent())!, /All notes · 4 notes · 5 links/);
    assert.equal(await whole.getAttribute("aria-pressed"), "true");
    await whole.click();
    await drawn("3 notes, 2 links");

    // a filter added on the Graph page shows on the Views page: open tasks, A and D (no link between them)
    await addStatus(page);
    await drawn("2 notes, 0 links");
    await rail("Views");
    await page.getByRole("button", { name: /^status/ }).waitFor();
    assert.match(await page.locator(".views").innerText(), /2 notes/);

    // All notes picked on the Views page shows on the Graph; so does a view chosen there again
    await page.locator("button.chip", { hasText: /^Views$/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "All notes" }).click();
    await rail("Graph");
    await drawn("4 notes, 5 links");
    await page.locator("button.chip", { hasText: /^Views$/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "Work board" }).click();
    await drawn("2 notes, 0 links");

    // and the filter taken off on the Graph widens both again
    await page.getByRole("button", { name: /^status/ }).click();
    await page.getByRole("menuitem", { name: "Remove filter" }).click();
    await drawn("3 notes, 2 links");
    await rail("Views");
    assert.match(await page.locator(".views").innerText(), /3 notes/);

    // the local graph in the Links panel stays as it is: A's neighbours, C among them though the view leaves C out
    await rail("Notes");
    await page.getByRole("treeitem", { name: /a\.md/ }).first().click();
    await page.getByRole("img", { name: "Local graph: 3 notes, 4 links" }).waitFor();
  } finally {
    await close();
  }
});

/** Filter ▸ status on whichever page is shown (it takes the first value, "done"), then the open one. */
async function addStatus(page: Page) {
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: "status" }).click();
  await page.getByRole("button", { name: /^status/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "open" }).click();
}
