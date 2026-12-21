// What the kit asks of Malachite: a screenshot asks before it replaces a file of the hub's, a failed download is one
// toast (paperboat-ui#441, #444), and Ctrl Z on the Views page undoes nothing behind a dialog. Needs the build
// (dist/) and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const rig = (tmp: string, files: Record<string, string>) => {
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_kittake", name: "Kit hub" });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(hub, rel)), { recursive: true });
    fs.writeFileSync(path.join(hub, rel), text);
  }
  return hub;
};
const view = (name: string) => `name = "${name}"\nfrom = "*"\nshow = "table"\n`;

test("Ctrl Z on the Views page: nothing is undone behind a dialog", { skip, timeout: 90_000 }, async () => {
  const tmp = tempDir("mlc-kittake-");
  const hub = rig(tmp, {
    "tide.md": "# Tide\n",
    ".paperboat/views/work.toml": view("Work"),
    ".paperboat/views/later.toml": view("Later"),
  });
  const later = path.join(hub, ".paperboat/views/later.toml");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(`${url}?view=.paperboat/views/later.toml`);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head > b", { hasText: "Later" }).waitFor();
    // a file step of the window's: the view deleted
    await page.getByRole("button", { name: "Later actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.locator(".views .panel-head > b", { hasText: "Work" }).waitFor();
    assert.ok(!fs.existsSync(later));

    await page.getByRole("button", { name: "Work actions" }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    const dlg = page.getByRole("dialog", { name: "Rename view" });
    await dlg.getByRole("button", { name: "Cancel" }).focus();
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(1200);
    assert.ok(!fs.existsSync(later), "Ctrl Z behind the dialog brought the view back");

    // without the dialog it does
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await dlg.waitFor({ state: "detached" });
    await page.keyboard.press("ControlOrMeta+z");
    for (let i = 0; i < 80 && !fs.existsSync(later); i++) await page.waitForTimeout(100);
    assert.ok(fs.existsSync(later), "Ctrl Z with no dialog undoes the delete");
  } finally {
    await close();
  }
});

test("a screenshot saved under the name of a file of the hub's asks before it replaces it", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("mlc-kittake-");
  const hub = rig(tmp, {
    "index.md": "# Home\n",
    "screenshots/taken-light.webp": "the old picture",
    "screenshots/taken-dark.webp": "the old picture",
    "screenshots/taken.scene.toml": "old = true\n",
  });
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    // the browser's screen capture, as a canvas: no prompt, and no tab to be checked
    await page.addInitScript(() => {
      (window as unknown as { paperboatShell: object }).paperboatShell = {};
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = document.createElement("canvas");
        c.width = innerWidth;
        c.height = innerHeight;
        const g = c.getContext("2d") as CanvasRenderingContext2D;
        setInterval(() => {
          g.fillStyle = "#888";
          g.fillRect(0, 0, c.width, c.height);
        }, 30);
        return c.captureStream(30);
      };
    });
    await page.goto(url);
    await page
      .getByRole("treeitem", { name: /^index/ })
      .first()
      .click();
    await page.getByRole("menubar").getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Screenshot and annotate/ }).click();
    await page.getByRole("button", { name: /^Capture/ }).click();
    await page.getByRole("button", { name: /^Save…/ }).click({ timeout: 30_000 });
    const save = page.getByRole("dialog", { name: "Save into the open folder" });
    await save.getByRole("textbox").fill("taken");
    await save.getByRole("button", { name: /^Save/ }).click();
    await page.getByRole("dialog", { name: /Replace/ }).waitFor();
    assert.equal(fs.readFileSync(path.join(hub, "screenshots/taken-light.webp"), "utf8"), "the old picture");
  } finally {
    await close();
  }
});

test("a session whose download failed is one toast, the kit's, in plain words", { skip, timeout: 60_000 }, async () => {
  const tmp = tempDir("mlc-kittake-");
  const { browser, url, close } = await startApp(rig(tmp, { "index.md": "# Home\n" }), { tmp });
  const why = "Error: initializing source docker://julia:1.11: pinging container registry: dial tcp: no such host";
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    const events = [
      { type: "session", lang: "julia", state: "starting" },
      { type: "runtime", event: { event: "runtime.pull_failed", runtime: "julia@1.11.9", error: why } },
      { type: "session", lang: "julia", state: "failed", error: `pull of julia:1.11 failed: ${why}` },
    ];
    let served = false;
    await page.route("**/events", async (route) => {
      if (served) return; // the stream opens again: held, with nothing to say
      served = true;
      await new Promise((r) => setTimeout(r, 2000)); // the window is up
      await route.fulfill({
        contentType: "text/event-stream",
        body: `retry: 60000\n\n${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}`,
      });
    });
    await page.goto(url);
    const toast = page.locator(".toast", { hasText: "The download server can't be reached" });
    await toast.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(800);
    assert.equal(await page.locator(".toast").count(), 1, (await page.locator(".toast").allInnerTexts()).join(" | "));
  } finally {
    await close();
  }
});
