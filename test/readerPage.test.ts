// Malachite reader in Read mode (/reader/) on a fixture guide: the contents, previous and next, a link to a page,
// search, Other pages listed and hidden, the hub's own bar, 480 px with Ctrl B; no request but GETs leaves the page,
// and a cell has no Run key. And the command that opens it, Ctrl K › Open in reader, in commands.json.
// Needs the built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shoot } from "./shots.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const GUIDE: Record<string, string> = {
  "index.md": "# Rig guide\n\nRead this first.\n\n```toctree\n[[getting-started]]\n[[stations/index]]\n```\n",
  "getting-started.md":
    "# Getting started\n\n## Install\n\nInstall it.\n\n## First run\n\nSee [[stations/wiring|the wiring]].\n\n```julia\nx = 1 + 1\n```\n",
  "stations/index.md": "# Stations\n\nA station is one rig.\n\n```toctree\n[[placing]]\n[[wiring]]\n```\n",
  "stations/placing.md": "# Placing blocks\n\nDrag a block in.\n",
  "stations/wiring.md": `# Wiring a station\n\n${"A wire runs from block to block.\n\n".repeat(60)}## Ports\n\nA port takes one flange coupling.\n\n## Ports\n\nA second one.\n`,
  "glossary.md": "# Glossary\n\nPort: where a wire goes.\n",
};

test("Read mode: contents, previous and next, search, Other pages, the hub's bar, narrow", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-reader-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_reader", name: "Rig hub" });
  for (const [p, t] of Object.entries(GUIDE)) {
    fs.mkdirSync(path.dirname(path.join(hub, p)), { recursive: true });
    fs.writeFileSync(path.join(hub, p), t);
  }
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext()).newPage();
    const sent: string[] = [];
    page.on("request", (r) => sent.push(`${r.method()} ${new URL(r.url()).pathname}`));
    await page.goto(`${url}reader/`);
    const toc = page.getByRole("navigation", { name: "Contents" });
    await toc.waitFor({ timeout: 10_000 });

    // the default bar: Malachite reader, and the hub's name in its well
    assert.match(await page.locator(".pb-reader-lockup").innerText(), /^Malachite\s*reader$/);
    assert.equal(await page.locator(".ws-well .nm").innerText(), "Rig hub");
    // the start note first; the contents by title, numbered; the Other page apart
    const doc = page.locator(".reader-doc");
    await doc.getByRole("heading", { name: "Rig guide", level: 1 }).waitFor();
    assert.match(await toc.innerText(), /^Rig guide\s*Getting started\s*1\s*Stations\s*2\s*Other pages\s*Glossary$/i);
    assert.ok(!(await toc.innerText()).includes("getting-started.md"), "titles, never file names");
    await shoot(page, "reader-start");

    // previous and next walk the reading order
    const next = page.getByRole("navigation", { name: "Previous and next" }).locator("button.nx");
    await next.click();
    await doc.getByRole("heading", { name: "Getting started", level: 1 }).waitFor();
    assert.match(page.url(), /\?page=getting-started$/);
    await page.getByText("page 2 of 5").waitFor();
    // On this page: its headings
    await page.getByRole("button", { name: "First run" }).or(page.getByText("First run").first()).first().waitFor();
    // a cell shows its code and no Run key
    await doc.getByText("x = 1 + 1").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Run/ }).count(), 0);
    await shoot(page, "reader");

    // a link to a page moves the reader there; Back comes back
    await doc.getByRole("link", { name: "the wiring" }).click();
    await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
    await page.getByText("page 5 of 5").waitFor();
    await page.goBack();
    await doc.getByRole("heading", { name: "Getting started", level: 1 }).waitFor();

    // search: titles and headings, then the words in the pages
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("flange");
    await page.getByText(/one flange coupling/).waitFor(); // the words around it, once the pages' words are read
    await page.keyboard.press("Enter");
    await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();

    // an Other page: listed, "not in the contents"
    await toc.getByRole("button", { name: "Glossary" }).click();
    await doc.getByRole("heading", { name: "Glossary", level: 1 }).waitFor();
    await page.getByText("not in the contents").waitFor();

    // a heading in the results opens its page at that heading, the second of two of a name at its own
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Ports");
    const second = page.locator('[id="pb-search-stations/wiring#1"]');
    await second.waitFor();
    await second.click();
    await doc.locator("h2#ports-2").waitFor();
    assert.equal(new URL(page.url()).hash, "#ports-2");
    // the scroll to it follows the page's drawing: wait for it
    let seen = false;
    for (let i = 0; i < 50 && !seen; i++) {
      seen = await doc.locator("h2#ports-2").evaluate((h) => {
        const r = h.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight;
      });
      if (!seen) await page.waitForTimeout(100);
    }
    assert.ok(seen, "the heading is on screen");

    // the hub's own bar, and Other pages hidden (reader.toml, read again as the page opens)
    fs.writeFileSync(path.join(hub, ".paperboat", "reader.toml"), 'title = "The rig book"\nother_pages = "hidden"\n');
    await page.goto(`${url}reader/?page=stations/placing`);
    await doc.getByRole("heading", { name: "Placing blocks", level: 1 }).waitFor();
    await page.locator(".pb-reader-lockup").getByText("The rig book").waitFor();
    assert.equal(await page.locator(".ws-well").count(), 0, "the well goes with the hub's own title");
    assert.ok(!(await toc.innerText()).includes("Glossary"), "Other pages hidden");
    assert.equal(await page.title(), "Placing blocks · The rig book");

    // 480 px: the contents fold to their slim bar; Ctrl B lays them over the page, a page picked folds them
    await page.setViewportSize({ width: 480, height: 800 });
    await page.locator(".pb-reader-contents.hidden:not(.overlay)").waitFor(); // folded to its slim bar
    await page.locator(".pb-reader-doc").click();
    await page.keyboard.press("ControlOrMeta+b");
    await page.locator(".pb-reader-contents.overlay").waitFor(); // over the page
    await shoot(page, "reader-narrow");
    await toc.getByRole("button", { name: "Wiring a station" }).click();
    await doc.getByRole("heading", { name: "Wiring a station", level: 1 }).waitFor();
    await page.locator(".pb-reader-contents.hidden:not(.overlay)").waitFor(); // folded to its slim bar

    // nothing but GETs left the page
    const writes = sent.filter((r) => !r.startsWith("GET "));
    assert.deepEqual(writes, [], "the reader is read-only");
  } finally {
    await close();
  }
});

test("Ctrl K › Open in reader is in commands.json, with no menu and no shortcut", () => {
  const all = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "..", "docs", "export", "commands.json"), "utf8"),
  );
  const c = (all.commands as { id: string; label: string; menu: string[]; keys: string[]; when?: string }[]).find(
    (x) => x.id === "reader.open",
  );
  assert.deepEqual(c, { id: "reader.open", label: "Open in reader", menu: [], keys: [], when: "a hub is open" });
});

test("Read mode opens in the hub's theme every time, even where the system's is the other (malachite#385 L8)", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-reader-theme-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_readertheme", name: "Rig hub" });
  fs.writeFileSync(path.join(hub, "index.md"), "# Rig guide\n");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const put = await fetch(`${url}api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ theme: "dark" }),
    });
    assert.equal(put.status, 200);
    const context = await browser.newContext({ colorScheme: "light" });
    const themes: (string | undefined)[] = [];
    for (let i = 0; i < 8; i++) {
      const page = await context.newPage();
      await page.goto(`${url}reader/`);
      await page.locator(".reader-doc").waitFor();
      await page.waitForTimeout(500);
      themes.push(await page.evaluate(() => document.documentElement.dataset.theme));
      await page.close();
    }
    assert.deepEqual(themes, Array(8).fill("dark"));
  } finally {
    await close();
  }
});
