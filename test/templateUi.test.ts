// New note from a template in the page. With no
// template installed, Note › New note from a template… stays, greyed, and says why, as it does on New note's caret (the
// kit SplitKey, its press a blank note). With some, the caret says how many and opens the picker, as the command search
// does; the kit Dialog lists them by package with a look at how the chosen one starts, the filter narrows them; Next…
// asks the name (the kit's AskDialog), and the note is made in the open folder from the template and opened. Needs the
// built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shoot } from "./shots.ts";
import { skip, startApp, tempDir } from "./browser.ts";

test("New note from a template: greyed with why when there are none; the picker, its look, Next…, the note made", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-tplui-");
  const hub = path.join(tmp, "hub"),
    home = path.join(tmp, "home");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.mkdirSync(path.join(hub, "runs"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_tpl"\nname = "Pump study"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "runs", "pump-2-at-30.md"), "# Pump 2 at 30 %\n");
  const bin = path.join(tmp, "paperboat-standin");
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2).filter((x) => x !== "--json");
if (args.join(" ") === "addon list template") console.log(JSON.stringify([{ kind: "template", name: "labnotes", owner: "labnotes" }, { kind: "template", name: "pumps", owner: "mytools" }]));
else if (args.join(" ") === "package list") console.log(JSON.stringify([{ name: "labnotes", version: "0.2.0", hub: null }, { name: "mytools", version: "0.3.0", hub: "Pump study" }]));
else console.log("[]");
`,
    { mode: 0o755 },
  );
  const { browser, url, close } = await startApp(hub, { tmp, home, bin });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);

    // none installed: the item stays, greyed, and says why
    await page
      .getByRole("menuitem", { name: "Note", exact: true })
      .or(page.getByRole("button", { name: "Note", exact: true }))
      .first()
      .click();
    const item = page.getByRole("menuitem", { name: /New note from a template…/ });
    await item.waitFor({ timeout: 10_000 });
    assert.equal(await item.isDisabled(), true);
    await page.getByText("no templates: Make a package from these… makes some").waitFor();
    await page.keyboard.press("Escape");
    // and on New note's caret (the kit's SplitKey): Blank note, From a template… greyed
    const caret = page.getByRole("button", { name: "New note: more" });
    await caret.click();
    const ways = page.getByRole("menu", { name: "New note" });
    await ways.getByRole("menuitem", { name: /Blank note/ }).waitFor({ timeout: 5000 });
    assert.equal(await ways.getByRole("menuitem", { name: /From a template…/ }).getAttribute("aria-disabled"), "true");
    await ways.getByText("no templates: Make a package from these… makes some").waitFor();
    await page.keyboard.press("Escape");
    // its main press: a blank note, as before (New file's name)
    await page.getByRole("banner").getByRole("button", { name: "New note", exact: true }).click();
    await page.getByRole("dialog", { name: "New file" }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");

    // two packages' templates, installed for you (in every hub)
    for (const [f, text] of [
      [
        "labnotes/run.md",
        "---\nid: n_template\ntags: [run, pump]\nkind: experiment\n---\n# Run log\n\nSetpoint:\n\nResult:\n",
      ],
      ["labnotes/plan.md", "# Experiment plan\n\nAim:\n"],
      ["pumps/sizing.md", "# Pump sizing\n\nFlow:\n"],
    ] as const) {
      fs.mkdirSync(path.dirname(path.join(home, "templates", f)), { recursive: true });
      fs.writeFileSync(path.join(home, "templates", f), text);
    }
    await page.goto(`${url}?open=runs/pump-2-at-30.md`);
    await page.getByText("Pump 2 at 30 %").first().waitFor({ timeout: 10_000 });

    // the caret says how many, and opens the picker
    await page.getByRole("button", { name: "New note: more" }).click();
    await page.getByRole("menu", { name: "New note" }).getByText("3 templates").waitFor({ timeout: 5000 });
    await page
      .getByRole("menu", { name: "New note" })
      .getByRole("menuitem", { name: /From a template…/ })
      .click();
    await page.getByRole("dialog", { name: "New note from a template" }).waitFor({ timeout: 5000 });
    await page
      .getByRole("dialog", { name: "New note from a template" })
      .getByRole("button", { name: /Cancel/ })
      .click();

    // the command search finds it; the dialog lists them by package
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("from a template");
    await page
      .getByRole("option", { name: /New note from a template…/ })
      .first()
      .click();
    const dlg = page.getByRole("dialog", { name: "New note from a template" });
    await dlg.waitFor({ timeout: 10_000 });
    await dlg.getByText("labnotes 0.2.0").waitFor();
    await dlg.getByText("mytools 0.3.0 · from hub Pump study").waitFor();
    await dlg.getByText("3 templates from 2 packages · in every hub").waitFor();
    // the first is chosen, and its look shows how it starts; another chosen shows its own
    await dlg.locator(".template-look").getByText("Experiment plan", { exact: false }).waitFor();
    await dlg.locator(".choice-row", { hasText: "Run log" }).click();
    await dlg.locator(".template-look").getByText("tags: run, pump · kind: experiment", { exact: false }).waitFor();
    await shoot(page, "template-picker");
    // the filter narrows them
    await dlg.getByRole("textbox", { name: "Find a template" }).fill("sizing");
    assert.equal(await dlg.getByRole("radio").count(), 1);
    await dlg.getByRole("textbox", { name: "Find a template" }).fill("");
    await dlg.locator(".choice-row", { hasText: "Run log" }).click();

    // Next… (here Enter, from the radio the click left the focus on) asks the name; the note is made in
    // the open folder and opened
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type), "radio");
    await page.keyboard.press("Enter");
    const ask = page.getByRole("dialog", { name: "New note from Run log" });
    await ask
      .getByText("In runs/ as untitled.md. Its properties and body come from labnotes' Run log; it gets its own id.")
      .waitFor({ timeout: 5000 });
    await ask.getByRole("textbox", { name: "Name" }).fill("Pump 3 at 40 %");
    await ask.getByText("In runs/ as pump-3-at-40.md.", { exact: false }).waitFor({ timeout: 5000 }); // as it is typed
    await ask.getByRole("button", { name: "Make the note" }).click();
    const made = path.join(hub, "runs", "pump-3-at-40.md");
    for (let i = 0; i < 50 && !fs.existsSync(made); i++) await new Promise((r) => setTimeout(r, 100));
    const text = fs.readFileSync(made, "utf8");
    assert.match(text, /^kind: experiment$/m);
    assert.match(text, /^# Pump 3 at 40 %$/m);
    assert.match(text, /^Setpoint:$/m);
    assert.doesNotMatch(text, /n_template/);
    await page.getByRole("heading", { name: "Pump 3 at 40 %" }).first().waitFor({ timeout: 10_000 });
  } finally {
    await close();
  }
});
