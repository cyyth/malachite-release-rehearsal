// End to end in a browser: a note's `![[x.jl]]` and `![[x.py]]` are run cards. Never run, Run
// (and Ctrl Enter), its output below, cached against the file's text; stale once the file changes; Note › Run all
// runs them; the menu's Clear output; a failed run is an error; the source folds; Open; an example runs them and
// keeps nothing in its folder. A fake paperboatd and runtime (fakes.ts) run the code: they print it. Needs the
// built page and a Chrome, as keys.test.ts. PB_SHOTS=<dir> keeps screenshots, light and dark.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { fakeDaemon, fakeRuntime } from "./fakes.ts";
import { skip, startApp, tempDir } from "./browser.ts";

const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
};
const FILES = {
  "a.md":
    "# Step\n\nThe model and the fit, as run cards:\n\n![[models/step.jl]]\n\n![[fit.py]]\n\n![[dump.py]]\n\n![[huge.py]]\n",
  "dump.py": "x".repeat(1_000_001), // over a card's limit
  "huge.py": "x".repeat(12_345_678), // 12.3 MB: the size in the kit's steps
  "sealed.md": "---\nid: n_sealed\nsealed: 2026-11-29T10:00:00Z\n---\n# Sealed\n\n![[fit.py]]\n",
  "models/step.jl": "step_one\n",
  "fit.py": "fit_one\n",
};
const walk = (d: string): string[] =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test("run cards: never run, Run and Ctrl Enter, cached, stale, Run all, Clear, source, Open; an example writes nothing", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("mlc-cards-");
  const hub = path.join(tmp, "hub"),
    ipc = path.join(tmp, "ipc"),
    shots = process.env.PB_SHOTS,
    evals: string[] = [];
  write(hub, { ".paperboat/hub.toml": 'id = "h_cardstest"\nname = "cards"\nschema = 3\n', ...FILES });
  const ex = path.join(tmp, "examples", "malachite", "lab"),
    bin = path.join(tmp, "paperboat");
  write(ex, {
    "example.toml": 'app = "malachite"\nname = "Lab"\n',
    ".paperboat/hub.toml": 'id = "h_cardsexample"\nname = "lab"\nschema = 3\n',
    ...FILES,
  });
  fs.writeFileSync(
    bin,
    `#!/bin/sh\necho '${JSON.stringify([{ app: "malachite", id: "malachite/lab", name: "Lab", path: ex, root: path.join(tmp, "examples") }])}'\n`,
    { mode: 0o755 },
  );
  fs.mkdirSync(ipc);
  const rsrv = fakeRuntime(path.join(ipc, "runtime.sock"), evals),
    dsrv = fakeDaemon(path.join(tmp, "control.sock"), ipc, { calls: [] });

  const { browser, url, close } = await startApp(hub, { tmp, bin, sock: path.join(tmp, "control.sock") });
  try {
    const open = async (): Promise<Page> => {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
      await page.goto(url);
      await page.getByRole("treeitem", { name: /^a\.md/ }).click();
      await page.locator(".pm-doc").waitFor();
      return page;
    };
    const card = (page: Page, file: string) => page.getByRole("group", { name: `Run card ${file}` });
    const pill = (page: Page, file: string) => card(page, file).locator(".rstate");
    const shoot = async (page: Page, name: string) => {
      if (!shots) return;
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(300);
        await page.locator(".pm-doc").screenshot({ path: path.join(shots, `runcards-${name}-${scheme}.png`) });
      }
    };

    // never run: the path, the language, "not run" and its Run
    const one = await open();
    await card(one, "models/step.jl").waitFor();
    assert.match(
      await card(one, "models/step.jl").locator(".chd").innerText(),
      /models\/step\.jl[\s\S]*julia[\s\S]*not run/,
    );
    assert.match(await card(one, "fit.py").locator(".chd").innerText(), /fit\.py[\s\S]*python[\s\S]*not run/);
    const startButtons = card(one, "models/step.jl").getByRole("button", { name: "Run", exact: true });
    assert.equal(await startButtons.count(), 2);
    for (const key of await startButtons.all()) {
      assert.equal(await key.locator("kbd").count(), 0);
      assert.match((await key.getAttribute("title")) ?? "", /Enter/);
    }
    await shoot(one, "never");

    // Run: the file's text runs; its output below; cached
    await card(one, "models/step.jl").getByRole("button", { name: /^Run/ }).first().click();
    await card(one, "models/step.jl").locator(".out").getByText("step_one").waitFor();
    await pill(one, "models/step.jl")
      .getByText(/^cached · \d\d:\d\d$/)
      .waitFor();
    // Ctrl Enter in a card runs it
    await card(one, "fit.py").locator(".rsrc").focus();
    await one.keyboard.press("ControlOrMeta+Enter");
    await card(one, "fit.py").locator(".out").getByText("fit_one").waitFor();
    assert.deepEqual(evals, ["step_one\n", "fit_one\n"], "each ran once");

    // the source folds open
    await card(one, "models/step.jl")
      .getByRole("button", { name: /Source/ })
      .click();
    await card(one, "models/step.jl").locator(".cm-content").getByText("step_one").waitFor();
    await shoot(one, "fresh");

    // a file over the limit: never read, its card says so, no Run
    await card(one, "dump.py").getByText("Too big to run in a note").waitFor();
    assert.equal(await card(one, "dump.py").getByRole("button", { name: /^Run/ }).count(), 0);
    assert.match(
      await card(one, "huge.py").innerText(),
      /huge\.py is 12 MB; a run card reads files up to 1 MB/,
      "the kit's formatBytes: 12 MB, not 12.3 MB",
    );

    // the file changes: stale, the banner says when with Rerun, the last output kept, dimmed
    fs.writeFileSync(path.join(hub, "models/step.jl"), "step_two\n");
    await pill(one, "models/step.jl").getByText("stale · file changed").waitFor();
    assert.match(
      await card(one, "models/step.jl").getByRole("status").innerText(),
      /step\.jl changed at \d\d:\d\d, after this ran\. The output below is from \d\d:\d\d\.\s*\w{7} → \w{7}[\s\S]*Rerun/,
    );
    assert.ok(await card(one, "models/step.jl").locator(".out.prev").getByText("step_one").isVisible());
    assert.equal(
      await card(one, "models/step.jl")
        .locator(".chd")
        .getByRole("button", { name: /^Rerun/ })
        .count(),
      1,
      "the head's key is Rerun",
    );
    assert.equal(await card(one, "models/step.jl").getByRole("button", { name: "Rerun", exact: true }).count(), 2);
    await shoot(one, "stale");

    // Note › Run all cells runs the cards, in the note's order
    evals.length = 0;
    await one.getByRole("menubar").getByRole("menuitem", { name: "Note", exact: true }).click();
    await one.getByRole("menuitem", { name: /^Run all cells/ }).click();
    await card(one, "models/step.jl").locator(".out").getByText("step_two").waitFor();
    await pill(one, "models/step.jl")
      .getByText(/^cached/)
      .waitFor();
    await waitFor(() => evals.length === 2);
    assert.deepEqual(evals, ["step_two\n", "fit_one\n"]);

    // a run that fails: failed, the runtime's error, and the last good result kept below it, dimmed
    const hash = await card(one, "fit.py").locator(".rsrc .row-end").innerText();
    fs.writeFileSync(path.join(hub, "fit.py"), "fail");
    await one.waitForFunction(
      (h) => document.querySelector('[aria-label="Run card fit.py"] .rsrc .row-end')?.textContent !== h,
      hash,
    ); // the new text, read again
    await card(one, "fit.py")
      .getByRole("status")
      .getByRole("button", { name: /^Rerun/ })
      .click();
    await pill(one, "fit.py")
      .getByText(/^failed · \d\d:\d\d$/)
      .waitFor();
    await card(one, "fit.py")
      .locator(".out pre.err")
      .getByText(/ValueError: no/)
      .waitFor();
    await card(one, "fit.py")
      .getByText(/^the last good result \(\d\d:\d\d, \w{7}\) is kept: Clear output forgets it$/)
      .waitFor();
    assert.ok(await card(one, "fit.py").locator(".out.prev").getByText("fit_one").isVisible());
    await shoot(one, "error");

    // the embed's own ⋯ (malachite#327) is not stacked on the card's: its menu is at a right-click
    const embed = one.locator(".pm-embed", { has: card(one, "fit.py") });
    await embed.hover();
    assert.equal(await embed.getByRole("button", { name: "Embed actions" }).count(), 0);
    await embed.click({ button: "right" });
    await one.getByRole("menu", { name: "Embed actions" }).waitFor();
    await one.keyboard.press("Escape");

    // the menu: Clear output forgets every run, the good one too; Copy path, Rerun, Open are there
    await card(one, "fit.py").getByRole("button", { name: "fit.py actions" }).click();
    for (const name of [/^Open/, /^Copy path/, /^Rerun/]) await one.getByRole("menuitem", { name }).waitFor();
    if (shots) await one.screenshot({ path: path.join(shots, "runcards-menu.png") });
    await one.getByRole("menuitem", { name: /^Clear output/ }).click();
    await pill(one, "fit.py").getByText("not run").waitFor();
    assert.equal(await card(one, "fit.py").locator(".out").count(), 0);

    // the server keeps a sealed note's outputs, whatever asks
    const sealed = await fetch(`${url}api/clear`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: "sealed.md", file: "fit.py" }),
    });
    assert.equal(sealed.status, 409);

    // Open opens the file in a tab
    await card(one, "models/step.jl").getByRole("button", { name: "Open the file" }).first().click();
    await one.locator(".crumb").getByText("step.jl").waitFor();

    // an example: a card runs, and nothing is written in the example
    const before = walk(ex).sort();
    const r = await fetch(`${url}api/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.slice(0, -1) },
      body: JSON.stringify({ path: ex }),
    });
    assert.equal(r.status, 200, await r.text());
    const two = await open();
    await two.getByRole("note", { name: "Lab: an example" }).waitFor({ timeout: 5000 });
    await card(two, "fit.py").getByRole("button", { name: /^Run/ }).first().click();
    await card(two, "fit.py").locator(".out").getByText("fit_one").waitFor();
    await pill(two, "fit.py")
      .getByText(/^cached/)
      .waitFor();
    assert.deepEqual(walk(ex).sort(), before, "the example's folder is as it was");
  } catch (e) {
    if (shots)
      for (const [i, c] of browser.contexts().entries())
        for (const p of c.pages())
          await p.screenshot({ path: path.join(shots, `runcards-failed-${i}.png`) }).catch(() => {});
    throw e;
  } finally {
    await close();
    rsrv.close();
    dsrv.close();
  }
});

async function waitFor(ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
