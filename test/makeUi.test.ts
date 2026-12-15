// Make a package in the page: Make a package from these…
// on a note opens the kit's Make dialog with it chosen, what it becomes, Where this hub; Make package makes it there and
// installs it for you, and the toast says so with Show in Packages. Settings › Hub › Packages' Make a package… opens it
// with the hub's files to pick. The dialog is the kit's MakePackage: a name you have a package of
// already is warned of, and from Files, Add files… offers the hub's other files something takes, unticked. Needs the
// built page and a Chrome, as keys.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shoot } from "./shots.ts";
import { skip, startApp, tempDir } from "./browser.ts";

function cli(tmp: string): { bin: string; said: string } {
  const bin = path.join(tmp, "paperboat-standin"),
    said = path.join(tmp, "said");
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2).filter((x) => x !== "--json");
fs.appendFileSync(${JSON.stringify(said)}, args.join(" ") + "\\n");
const [a, b] = args, opt = (k) => args[args.indexOf(k) + 1];
if (a === "addon" && b === "kinds") console.log(JSON.stringify([{ kind: "template", by: "app malachite", label: "Malachite templates", make: [".md"] }]));
else if (a === "package" && b === "list") console.log(JSON.stringify([{ name: "control", version: "0.3.1", source: "index:paperboat-index" }]));
else if (a === "package" && b === "make" && args.includes("--dry-run")) {
  const files = args.slice(3).filter((x, i, all) => !x.startsWith("--") && !(all[i - 1] ?? "").startsWith("--"));
  console.log(JSON.stringify({ name: args[2], folder: "x", there: false, files: files.map((f) => ({ file: f, kind: "template", label: "Malachite templates", by: "app malachite" })),
    addons: [{ kind: "template", name: args[2], files }] }));
}
else if (a === "package" && b === "make") console.log(JSON.stringify({ name: args[2], version: "0.2.0", folder: path.join(opt("--hub"), "packages", args[2]), files: 1, hub: "Pump study" }));
// what the install put in, which the toast says (QA B3): 2 here, where the dry run says 1
// and the template it brings, where Malachite keeps them (as its add-on kind's install does)
else if (a === "package" && b === "install") {
  fs.mkdirSync(path.join(process.env.PAPERBOAT_HOME, "templates", "labnotes"), { recursive: true });
  fs.writeFileSync(path.join(process.env.PAPERBOAT_HOME, "templates", "labnotes", "run.md"), "# Run log\\n");
  console.log(JSON.stringify({ name: "labnotes", version: "0.2.0", installed: [{ kind: "template", name: "labnotes" }, { kind: "template", name: "labnotes-2" }], pending: [], skipped: [] }));
}
else console.log("[]");
`,
    { mode: 0o755 },
  );
  return { bin, said };
}

test("Make a package from these… on a note, and Make a package… in Settings › Hub › Packages", {
  skip,
  timeout: 60_000,
}, async () => {
  const tmp = tempDir("malachite-make-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_make"\nname = "Pump study"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "run.md"), "# Run log\n\nSetpoint:\n");
  fs.writeFileSync(path.join(hub, "steps.md"), "# Steps\n");
  const { bin, said } = cli(tmp);
  const { browser, url, close } = await startApp(hub, { tmp, bin });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^run/ }).click({ button: "right" });
    await page
      .locator(".file-menu")
      .getByRole("menuitem", { name: /Make a package from these/ })
      .click();
    const dlg = page.getByRole("dialog", { name: "Make a package from 1 file" });
    await dlg.waitFor({ timeout: 10_000 });
    await dlg.getByText("run.md").first().waitFor();
    // a name you have a package of already: warned, from where it came; another name, no warning
    await dlg.getByRole("textbox", { name: "Name" }).fill("control");
    await dlg.getByText("A package named control is installed").waitFor({ timeout: 5000 });
    assert.match((await dlg.locator(".make-taken").textContent()) ?? "", /from paperboat-index/);
    await dlg.getByRole("textbox", { name: "Name" }).fill("labnotes");
    await dlg.locator(".make-taken").waitFor({ state: "detached" });
    // Add files…: the hub's other files something takes (steps.md), unticked
    await dlg.getByRole("button", { name: "Add files…" }).click();
    const steps = dlg.locator(".make-files .choice-row", { hasText: "steps.md" });
    await steps.waitFor({ timeout: 5000 });
    assert.equal(await steps.locator("input").isChecked(), false, "added unticked");
    await dlg.getByText("Malachite templates · Malachite").waitFor({ timeout: 5000 }); // what it becomes
    await dlg.getByText("In this hub: Pump study/packages/labnotes").waitFor();
    await shoot(page, "make-package");
    await dlg.getByRole("button", { name: "Make package" }).click();
    await page.getByText("labnotes 0.2.0 made").waitFor({ timeout: 10_000 }); // the version make's answer says
    await page.getByText("in Pump study/packages/labnotes · installed for you · 2 app packages").waitFor(); // the count the install's answer says
    await page.getByRole("button", { name: "Show in Packages" }).first().waitFor();
    // New note › From a template lists what it made at once, no reload or focus needed (QA 0.4.0 N1)
    await page.getByRole("button", { name: "New note: more" }).click();
    await page.getByRole("menu", { name: "New note" }).getByText("1 template").waitFor({ timeout: 5000 });
    assert.notEqual(
      await page
        .getByRole("menu", { name: "New note" })
        .getByRole("menuitem", { name: /From a template…/ })
        .getAttribute("aria-disabled"),
      "true",
    );
    await page.keyboard.press("Escape");
    const lines = fs.readFileSync(said, "utf8");
    assert.ok(
      lines.includes(`package make labnotes ${path.join(hub, "run.md")} --hub ${hub} --license CC-BY-4.0`),
      lines,
    );
    assert.ok(lines.includes(`package install --from ${path.join(hub, "packages", "labnotes")} --hub ${hub}`), lines);

    // Settings › Hub › Packages: Make a package… with the hub's files to pick
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("button", { name: "Hub", exact: true })
      .or(page.getByRole("tab", { name: "Hub" }))
      .first()
      .click();
    await page.getByRole("button", { name: "Make a package…" }).click();
    const pick = page.getByRole("dialog", { name: "Make a package" });
    await pick.getByText("Pick the hub's files to make it from.", { exact: false }).waitFor({ timeout: 10_000 });
    await pick.getByText("run.md").first().waitFor();
    assert.equal(await pick.getByRole("button", { name: "Make package" }).isDisabled(), true, "nothing chosen yet");
    assert.equal(
      await pick.getByRole("button", { name: "Add files…" }).count(),
      0,
      "the hub's files are all listed already",
    );
  } finally {
    await close();
  }
});
