// F1 in the page (paperboat-ui docs/export.md): with the focus in a panel, a page or a dialog it opens that one's page
// in the docs (help/<id>.html, at the release's own docs on its tag, else at "next"); Settings › Shortcuts says so. A
// refusal's toast offers Learn more on its message's page, and a kit toast on the kit message's page in Malachite's
// docs (DocsScope). Needs the built page (npm run build) and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { docsVersion } from "@paperboatlab/ui/export/files";
import { standInCli } from "./standIn.ts";
import { skip, startApp, tempDir } from "./browser.ts";

// the docs the page opens are the build's (scripts/build.ts): this release's on the commit of its tag, else "next"
const DOCS = `https://paperboatlab.org/docs/malachite/${docsVersion(fileURLToPath(new URL("..", import.meta.url)))}/help/`;

test("F1: the docs' page of the focused panel or dialog; Learn more on a refusal and on a kit toast", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-f1-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".paperboat"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".paperboat", "hub.toml"), 'id = "h_f1test"\nname = "f1"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "pump.md"), "# Pump\n\nThe rate is 42.\n");
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp, []) });
  try {
    const page = await (await browser.newContext()).newPage();
    // what F1 opens: window.open's URL, kept instead of a new tab
    await page.addInitScript(() => {
      (window as any).opened = [];
      window.open = ((u: string) => {
        (window as any).opened.push(String(u));
        return null;
      }) as typeof window.open;
    });
    await page.goto(url);
    const opened = async () => page.evaluate(() => (window as any).opened.splice(0) as string[]);
    const item = page.getByRole("treeitem", { name: /^pump/ }).first();

    // the Files panel
    await item.focus();
    await page.keyboard.press("F1");
    assert.deepEqual(await opened(), [`${DOCS}malachite.panel.files.html`]);

    // the note
    await item.click();
    await page.locator(".pm-doc", { hasText: "The rate is 42" }).click();
    await page.keyboard.press("F1");
    assert.deepEqual(await opened(), [`${DOCS}malachite.panel.note.html`]);

    // a dialog: Settings (Ctrl ,), over the note that had the focus
    await page.keyboard.press("ControlOrMeta+Comma");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.waitFor();
    await settings.locator("button").first().focus();
    await page.keyboard.press("F1");
    assert.deepEqual(await opened(), [`${DOCS}malachite.dialog.settings.html`]);
    // Settings › Shortcuts says what F1 does
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    const f1Row = page.locator(".key-row", { has: page.locator("kbd", { hasText: /^F1$/ }) });
    assert.match(await f1Row.innerText(), /On a panel, page or dialog: its page in the Interface reference/);
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });

    // Ctrl K, the kit's Search
    await page.keyboard.press("ControlOrMeta+k");
    const box = page.locator("[role=dialog] input, [role=combobox]").first();
    await box.waitFor();
    await box.focus();
    await page.keyboard.press("F1");
    assert.deepEqual(await opened(), [`${DOCS}malachite.dialog.search.html`]);
    await page.keyboard.press("Escape");

    // an AskDialog (Rename, F2 in Files), and a refusal from the server: its toast's Learn more is its message's page
    await item.focus();
    await page.keyboard.press("F2");
    const ask = page.getByRole("dialog", { name: "Rename" });
    await ask.waitFor();
    await ask.locator("input").focus();
    await page.keyboard.press("F1");
    assert.deepEqual(await opened(), [`${DOCS}malachite.dialog.rename.html`]);
    await ask.locator("input").fill("../outside.md");
    await page.keyboard.press("Enter");
    const more = page.locator(".toast", { hasText: "outside the hub" }).locator(".toast-more");
    await more.waitFor();
    assert.equal(await more.getAttribute("href"), `${DOCS}malachite.msg.outside-hub.html`);
    assert.equal(await more.textContent(), "Learn more");

    // a kit toast (Files' undo history: the rename) links Learn more to its entry in Malachite's docs (DocsScope)
    if (await ask.isVisible()) await page.keyboard.press("Escape");
    await item.focus();
    await page.keyboard.press("F2");
    await ask.waitFor();
    await ask.locator("input").fill("pumps.md");
    await page.keyboard.press("Enter");
    const kitMore = page.locator(".toast", { hasText: /Renamed pump\.md to pumps\.md/ }).locator(".toast-more");
    await kitMore.waitFor();
    assert.equal(await kitMore.getAttribute("href"), `${DOCS}kit.msg.renamed.html`);
  } finally {
    await close();
  }
});
