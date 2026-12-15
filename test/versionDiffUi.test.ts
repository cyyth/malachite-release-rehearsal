// The Versions list's bursts (versionBursts.ts, pure) and Restore's diff in the page: a version's Restore shows what
// it would bring back in the kit's DiffView (Unified, Split), the whole hub's Restore lists the files it changes and
// shows the one picked, Restore this version brings them back, and a note typed in gets its version on Ctrl S, on
// the Save command and when another note takes its place. The browser part needs the built page (npm run build) and a Chrome or Chromium:
// set CHROME, or have one where Linux keeps it. Skipped without either.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { groupBursts } from "../client/versionBursts.ts";
import { Hub } from "../server/hub.ts";
import { History } from "../server/history.ts";
import { END, tempDir, skip, startApp, waitForFile } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const at = (s: number) => new Date(Date.UTC(2026, 1, 3, 10, 0, 0) + s * 1000).toISOString();
const v = (id: string, s: number, more: Partial<{ author: string; what: string }> = {}) => ({
  id,
  time: at(s),
  author: "Ada",
  what: "Edited",
  ...more,
});
const ids = (rows: ReturnType<typeof groupBursts>) =>
  rows.map((r) => (r.kind === "one" ? [r.version.id] : r.versions.map((x) => x.id)));

test("versions made seconds apart are one row that opens; the first version and a restore stand on their own", () => {
  // newest first, as the server gives them: three edits 3 s apart, an idle version an hour later, the first version
  assert.deepEqual(ids(groupBursts([v("d", 9), v("c", 6), v("b", 3), v("a", 0)])), [["d", "c", "b"], ["a"]]);
  // two versions minutes apart are two rows; 30 s apart is still a burst, 31 s is not
  assert.deepEqual(ids(groupBursts([v("c", 180), v("b", 120), v("a", 0)])), [["c"], ["b"], ["a"]]);
  assert.deepEqual(ids(groupBursts([v("d", 150), v("c", 60), v("b", 30), v("a", 0)])), [["d"], ["c", "b"], ["a"]]);
  assert.deepEqual(ids(groupBursts([v("d", 150), v("c", 61), v("b", 30), v("a", 0)])), [["d"], ["c"], ["b"], ["a"]]);
  // another author is another burst
  assert.deepEqual(ids(groupBursts([v("c", 6), v("b", 3, { author: "Grace" }), v("a", 0)])), [["c"], ["b"], ["a"]]);
  // a restore is a row of its own, and it ends the burst before it
  assert.deepEqual(
    ids(
      groupBursts([
        v("f", 15),
        v("e", 12, { what: "Restored from 2026-02-03 10:00" }),
        v("d", 9),
        v("c", 6),
        v("b", 3),
        v("a", 0),
      ]),
    ),
    [["f"], ["e"], ["d", "c", "b"], ["a"]],
  );
  // one on its own, and nothing
  assert.deepEqual(ids(groupBursts([v("a", 0)])), [["a"]]);
  assert.deepEqual(groupBursts([]), []);
});

const A = (word: string) => `# A\n\n${word}\n`;
const B = (word: string) => `# B\n\n${word}\n`;
const PIC = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, n]);

/** A hub whose history is made of versions at chosen times, as an older Malachite made them (one every few seconds):
 *  10:00:00 the files, 10:00:03, :06 and :09 three quick edits of a.md, 11:00:00 an idle version. The files on disk
 *  are the idle version's. Returns the versions of a.md, newest first. */
function crafted(tmp: string, hub: string) {
  const was = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  try {
    const opened = new Hub(hub),
      h = new History(opened);
    const write = (a: string, b: string, pic: number) => {
      fs.writeFileSync(path.join(hub, "a.md"), a);
      fs.writeFileSync(path.join(hub, "b.md"), b);
      fs.writeFileSync(path.join(hub, "pic.png"), PIC(pic));
    };
    const add = () =>
      execFileSync("git", ["add", "-A"], { cwd: hub, env: { ...process.env, GIT_DIR: h.gitDir, GIT_WORK_TREE: hub } });
    const git = (args: string[], s: number) =>
      execFileSync("git", [...args], {
        cwd: hub,
        env: {
          ...process.env,
          GIT_DIR: h.gitDir,
          GIT_WORK_TREE: hub,
          GIT_AUTHOR_NAME: opened.author,
          GIT_AUTHOR_EMAIL: `${opened.author}@test`,
          GIT_COMMITTER_NAME: "Malachite",
          GIT_COMMITTER_EMAIL: "malachite@test",
          GIT_AUTHOR_DATE: at(s),
          GIT_COMMITTER_DATE: at(s),
        },
      });
    const version = (s: number, what: string) => {
      add();
      git(["commit", "-q", "--no-verify", "-m", what], s);
    };
    write(A("one"), B("bee"), 1);
    version(0, "Added 3 files: a.md, b.md, pic.png");
    write(A("two"), B("bee"), 1);
    version(3, "Edited a.md");
    write(A("three"), B("bee"), 1);
    version(6, "Edited a.md");
    write(A("four"), B("bee"), 1);
    version(9, "Edited a.md");
    write(A("five"), B("bee two"), 2);
    version(3600, "Edited 3 files: a.md, b.md, pic.png");
    return h.versions("a.md");
  } finally {
    if (was === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = was;
  }
}

test("Restore shows what a version would bring back (Unified, Split), the hub's files one by one, and brings them back", {
  skip,
  timeout: 120_000,
}, async () => {
  const tmp = tempDir("malachite-diff-");
  const hub = path.join(tmp, "hub");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_difftest"\nname = "diff"\nschema = 3\n');
  const [idle, newest, middle, oldest] = crafted(tmp, hub);
  const { browser, url, close } = await startApp(hub, { tmp, bin: standInCli(tmp) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page
      .getByRole("treeitem", { name: /^a\.md/ })
      .first()
      .click();
    await page.locator(".pm-doc").waitFor();
    const panel = page.locator('.panel[aria-label="Links"]');
    const rows = (time: string) => panel.locator(".ver").filter({ has: page.locator(`time[title="${time}"]`) });
    const row = (time: string) => rows(time).last(); // a burst's header shows its newest version's time as well
    const burst = panel.getByRole("button", { name: "3 rapid edits" });
    await burst.waitFor({ timeout: 10_000 });
    assert.equal(await burst.getAttribute("aria-expanded"), "false");
    assert.equal(await rows(idle.time).count(), 1, "the idle version is a row of its own");
    assert.equal(await rows(middle.time).count(), 0, "the burst's versions are inside it");
    await burst.click();
    assert.equal(await burst.getAttribute("aria-expanded"), "true");
    assert.equal(await rows(newest.time).count(), 2, "the burst's header and its newest version");
    for (const x of [newest, middle, oldest])
      await row(x.time).getByRole("button", { name: "Restore" }).waitFor({ timeout: 10_000 });

    // the note's version: its diff against the copy now, Unified then Split
    await row(middle.time).getByRole("button", { name: "Restore" }).click();
    const dlg = page.getByRole("dialog", { name: /Restore a\.md as it was 2026-02-03 10:00/ });
    await dlg.locator(".pb-diff").waitFor({ timeout: 10_000 });
    assert.match(await dlg.locator(".pb-diff-caption").innerText(), /2026-02-03 10:00 → Current/);
    assert.match(await dlg.locator(".pb-diff-stats").innerText(), /\+1 -1/);
    assert.equal(await dlg.locator(".pb-diff-row.del .pb-diff-text").textContent(), "three");
    assert.equal(await dlg.locator(".pb-diff-row.add .pb-diff-text").textContent(), "five");
    assert.equal(await dlg.locator(".pb-diff-body.unified").count(), 1);
    await dlg.getByRole("radio", { name: "Split" }).click();
    assert.equal(await dlg.locator(".pb-diff-body.split .pb-diff-cell.del .pb-diff-text").textContent(), "three");
    assert.equal(await dlg.locator(".pb-diff-body.split .pb-diff-cell.add .pb-diff-text").textContent(), "five");
    await dlg.getByRole("radio", { name: "Unified" }).click();
    assert.equal(await dlg.locator(".pb-diff-body.unified").count(), 1);
    await page.keyboard.press("Escape"); // Esc takes the safe choice
    await dlg.waitFor({ state: "detached" });
    assert.equal(fs.readFileSync(path.join(hub, "a.md"), "utf8"), A("five"), "nothing was restored");

    // the whole hub's version: the files it changes, each one to look at
    await panel.getByRole("radio", { name: "Whole hub" }).click();
    await row(idle.time).waitFor({ timeout: 10_000 });
    if ((await burst.getAttribute("aria-expanded")) === "false") await burst.click();
    await row(middle.time).waitFor({ timeout: 10_000 });
    await row(middle.time).getByRole("button", { name: "Restore" }).click();
    const hubDlg = page.getByRole("dialog", { name: /Restore the whole hub as it was 2026-02-03 10:00/ });
    const files = hubDlg.locator(".restore-diff-files li");
    await files.first().waitFor({ timeout: 10_000 });
    assert.deepEqual(
      await files.evaluateAll((els) =>
        els.map((li) => [...li.querySelectorAll(":scope > button > span")].map((x) => x.textContent).join(" ")),
      ),
      ["a.md modified +1 -1", "b.md modified +1 -1", "pic.png modified +0 -0"],
    );
    // the first file with text is shown; another one is looked at; a picture has no text diff
    await hubDlg.locator(".restore-diff .pb-diff-row.del .pb-diff-text").waitFor({ timeout: 10_000 });
    assert.equal(await hubDlg.locator(".restore-diff-file").innerText(), "a.md");
    assert.equal(await hubDlg.locator(".restore-diff .pb-diff-row.del .pb-diff-text").textContent(), "three");
    await files.nth(1).locator("button").click();
    await hubDlg.locator(".restore-diff .pb-diff-row.add .pb-diff-text").waitFor({ timeout: 10_000 });
    assert.equal(await hubDlg.locator(".restore-diff-file").innerText(), "b.md");
    assert.equal(await hubDlg.locator(".restore-diff .pb-diff-row.del .pb-diff-text").textContent(), "bee");
    assert.equal(await hubDlg.locator(".restore-diff .pb-diff-row.add .pb-diff-text").textContent(), "bee two");
    await files.nth(2).locator("button").click();
    await hubDlg.getByText("Binary or non-text file — no text diff").waitFor({ timeout: 10_000 });
    assert.equal(await hubDlg.locator(".pb-diff").count(), 0);

    // Restore this version: the files come back as they were, and the page shows the note as it is now
    await hubDlg.getByRole("button", { name: "Restore this version" }).click();
    await hubDlg.waitFor({ state: "detached", timeout: 10_000 });
    await waitForFile(path.join(hub, "a.md"), A("three"));
    await waitForFile(path.join(hub, "b.md"), B("bee"));
    await waitForFile(path.join(hub, "pic.png"), PIC(1).toString("utf8"));
    await page.locator(".pm-doc", { hasText: "three" }).waitFor({ timeout: 10_000 });

    // a note typed in gets its version on Ctrl S, and when another note takes its place
    const versions = (p: string) =>
      page.evaluate((q) => fetch(`/api/versions?path=${encodeURIComponent(q)}`).then((r) => r.json()), p) as Promise<{
        versions: { id: string; what: string }[];
      }>;
    const count = async () => (await versions("a.md")).versions.length;
    /** Waits for the versions of a.md to be `n` (the version a save asks for follows the save). */
    const versionsAre = async (n: number) => {
      for (let i = 0; i < 100 && (await count()) !== n; i++) await page.waitForTimeout(100);
      assert.equal(await count(), n);
    };
    const before = await count();
    await page.locator(".pm-doc p", { hasText: "three" }).click();
    await page.keyboard.press(END);
    await page.keyboard.type(" saved");
    await page.keyboard.press("ControlOrMeta+s");
    await waitForFile(path.join(hub, "a.md"), A("three saved"));
    await versionsAre(before + 1); // Ctrl S: a version at once, not after the idle time
    await page.keyboard.type(" and commanded");
    await page.keyboard.press("ControlOrMeta+k"); // the Save command, from Ctrl K
    await page.keyboard.type("Save");
    await page.keyboard.press("Enter");
    await waitForFile(path.join(hub, "a.md"), A("three saved and commanded"));
    await versionsAre(before + 2);
    await page.keyboard.type(" and switched");
    await page
      .getByRole("treeitem", { name: /^b\.md/ })
      .first()
      .click();
    await waitForFile(path.join(hub, "a.md"), A("three saved and commanded and switched"));
    await versionsAre(before + 3); // the note switch: a version at once
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
