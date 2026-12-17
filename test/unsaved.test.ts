// A save that fails keeps the text (malachite#530): "Save changes?" answered with Save goes on only when the save
// worked, and what is typed in a note stays, with its mark, while another shows, until a save of it works or Don't
// save drops it. The failing write is a real one: a folder of a hub of the test's own made read-only. Needs the
// build (dist/) and a Chrome; not as root (a read-only folder stops nothing), not on Windows.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

const cannot =
  skip || (process.platform === "win32" || process.getuid?.() === 0 ? "a read-only folder can't be made here" : false);

async function rig() {
  const tmp = tempDir("mlc-unsaved-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_unsaved", name: "Unsaved hub" });
  fs.writeFileSync(path.join(hub, "index.md"), "# Home\n");
  for (const n of ["one", "two"]) {
    fs.mkdirSync(path.join(hub, n));
    fs.writeFileSync(path.join(hub, n, `${n}.md`), `# ${n}\n\nText of ${n}.\n`);
  }
  const app = await startApp(hub, { tmp });
  const page = await (await app.browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.goto(app.url);
  const file = (n: string) => path.join(hub, n, `${n}.md`);
  const readOnly = (n: string, on: boolean) => fs.chmodSync(path.join(hub, n), on ? 0o555 : 0o755);
  return {
    page,
    file,
    readOnly,
    read: (n: string) => fs.readFileSync(file(n), "utf8"),
    async close() {
      for (const n of ["one", "two"]) readOnly(n, false);
      await app.close();
    },
  };
}

const tab = (page: Page, name: string) =>
  page.locator('[role="tablist"][aria-label="Open notes"] [role="tab"]', { hasText: name });
const marked = (page: Page, name: string) => tab(page, name).locator(".editor-tab-dirty");
const doc = (page: Page) => page.locator(".livecol .pm-doc").first();

/** Opens <n>/<n>.md from Files (its folder unfolded first) and types `words` at the end of its text. */
async function typeIn(page: Page, n: string, words: string) {
  await show(page, n);
  await doc(page).getByText(`Text of ${n}.`).click();
  await page.keyboard.press("End");
  await page.keyboard.type(words);
}
async function show(page: Page, n: string) {
  const file = page.getByRole("treeitem", { name: new RegExp(`^${n}\\.md`) });
  if (!(await file.isVisible())) await page.getByRole("treeitem", { name: new RegExp(`^${n}( |$)`) }).click();
  await file.dblclick(); // a kept tab
  await doc(page).getByText(`Text of ${n}.`).waitFor();
}
const failed = (page: Page, n: string) =>
  page.locator(".toast", { hasText: `${n}.md` }).filter({ hasText: /permission|EACCES/i });
/** What the note's head says of it: "saved", "saving…" or "not saved". */
const head = (page: Page, says: string) =>
  page.locator(".crumb .row-end > span").getByText(says, { exact: true }).waitFor({ timeout: 5000 });
const menu = async (page: Page, item: RegExp) => {
  await page.getByRole("menubar").getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const question = (page: Page) => page.getByRole("dialog", { name: /^Save changes to/ });

test("Close hub, Save, and the write fails: the hub stays open with the text", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const { page, read, readOnly, file, close } = await rig();
  try {
    await show(page, "one");
    readOnly("one", true);
    await typeIn(page, "one", " Kept words.");
    await menu(page, /^Close hub/);
    await question(page).getByRole("button", { name: /^Save/ }).click();
    await failed(page, "one").first().waitFor();
    await page.waitForTimeout(800);
    await doc(page).getByText("Text of one. Kept words.").waitFor({ timeout: 3000 });
    await marked(page, "one").waitFor({ timeout: 3000 });
    assert.doesNotMatch(read("one"), /Kept words/);

    // the folder writable again: Save goes on, and the text is on disk
    readOnly("one", false);
    await menu(page, /^Close hub/);
    await question(page).getByRole("button", { name: /^Save/ }).click();
    await page.getByRole("button", { name: /^Open folder/ }).waitFor();
    await waitForFile(file("one"), (t) => t.includes("Kept words."));
  } finally {
    await close();
  }
});

test("a save that fails, another note shown, and back: the typed text and its mark; Close file and the x keep it", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const { page, read, readOnly, file, close } = await rig();
  try {
    await show(page, "two");
    await show(page, "one");
    readOnly("one", true);
    await typeIn(page, "one", " Kept words.");
    await failed(page, "one").first().waitFor();
    await tab(page, "two").click();
    await doc(page).getByText("Text of two.").waitFor();
    await marked(page, "one").waitFor({ timeout: 3000 });
    assert.equal(await marked(page, "two").count(), 0, "not on the note in front (#536)");
    await tab(page, "one").click();
    await doc(page).getByText("Text of one. Kept words.").waitFor({ timeout: 5000 });
    await marked(page, "one").waitFor();

    // the x of its tab, from another note and on it: the tab stays
    await tab(page, "two").click();
    await doc(page).getByText("Text of two.").waitFor();
    await page.getByRole("button", { name: "Close one" }).click({ force: true });
    await page.waitForTimeout(800);
    assert.equal(await tab(page, "one").count(), 1);
    await tab(page, "one").click();
    await page.getByRole("button", { name: "Close one" }).click({ force: true });
    await page.waitForTimeout(800);
    await doc(page).getByText("Text of one. Kept words.").waitFor({ timeout: 3000 });
    // Close file, Save: the same
    await menu(page, /^Close file/);
    await question(page).getByRole("button", { name: /^Save/ }).click();
    await page.waitForTimeout(800);
    await doc(page).getByText("Text of one. Kept words.").waitFor({ timeout: 3000 });

    // the next save that works writes it
    readOnly("one", false);
    await doc(page).click();
    await page.keyboard.press("ControlOrMeta+s");
    await waitForFile(file("one"), (t) => t.includes("Text of one. Kept words."));
    await marked(page, "one").waitFor({ state: "detached" });
    assert.match(read("one"), /Kept words/);
  } finally {
    await close();
  }
});

test("two unsaved notes: the one that can be saved is, the other stops the close; Don't save drops it", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const { page, read, readOnly, file, close } = await rig();
  try {
    await show(page, "one");
    await show(page, "two");
    readOnly("one", true);
    readOnly("two", true);
    await tab(page, "one").click();
    await typeIn(page, "one", " First words.");
    await failed(page, "one").first().waitFor();
    await typeIn(page, "two", " Second words.");
    await failed(page, "two").first().waitFor();

    readOnly("two", false);
    await menu(page, /^Close hub/);
    await page
      .getByRole("dialog", { name: /and 1 more/ })
      .getByRole("button", { name: /^Save/ })
      .click();
    await waitForFile(file("two"), (t) => t.includes("Second words."));
    await page.waitForTimeout(800);
    await marked(page, "one").waitFor({ timeout: 3000 });
    assert.equal(await marked(page, "two").count(), 0);
    assert.doesNotMatch(read("one"), /First words/);

    // only the one that can't be saved is asked about now, though another note shows
    await menu(page, /^Close hub/);
    await page
      .getByRole("dialog", { name: "Save changes to one.md?" })
      .getByRole("button", { name: "Don't save" })
      .click();
    await page.getByRole("button", { name: /^Open folder/ }).waitFor();
    assert.doesNotMatch(read("one"), /First words/);
  } finally {
    await close();
  }
});

test("Close hub, Save, one of two can't be written: its toast stays when the other is saved", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const { page, readOnly, file, close } = await rig();
  try {
    await show(page, "two");
    await show(page, "one");
    readOnly("one", true);
    readOnly("two", true);
    await typeIn(page, "two", " Second words.");
    await failed(page, "two").first().waitFor();
    await typeIn(page, "one", " First words.");
    await failed(page, "one").first().waitFor();
    // neither is shown: nothing but Save writes them. The one that can't be is written first
    await page.getByRole("treeitem", { name: /^index\.md/ }).dblclick();
    await doc(page).getByText("Home").waitFor();
    await page.waitForTimeout(500);

    readOnly("one", false);
    await menu(page, /^Close hub/);
    await page
      .getByRole("dialog", { name: /two\.md and 1 more/ })
      .getByRole("button", { name: /^Save/ })
      .click();
    await waitForFile(file("one"), (t) => t.includes("First words."));
    await page.locator(".toast", { hasText: "one.md" }).filter({ hasText: "Saved" }).waitFor();
    await failed(page, "two").first().waitFor({ timeout: 3000 });
  } finally {
    await close();
  }
});

// Restore writes over files (malachite#541): what is typed there and not saved is saved first, so that the version
// Restore keeps holds it, or nothing is restored.
test("Restore over a note whose typed text couldn't be saved: refused; once it can be, the text is in a version", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const r = await rig(),
    { page, read, readOnly, file, close } = r;
  try {
    // a version with a second line, before the note is opened: the panel asks for the versions then
    fs.writeFileSync(file("one"), "# one\n\nText of one.\n\nLater.\n");
    await page.evaluate(() =>
      fetch("/api/versions/checkpoint", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    await show(page, "one");
    await doc(page).getByText("Later.").waitFor();
    readOnly("one", true);
    await doc(page).getByText("Later.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed.");
    await failed(page, "one").first().waitFor();
    await page.locator('.panel[aria-label="Links"]').getByRole("button", { name: "Restore" }).first().click();
    const dlg = page.getByRole("dialog", { name: /^Restore one\.md/ });
    await dlg.locator(".pb-diff").waitFor();
    await dlg.getByRole("button", { name: "Restore this version" }).click();
    await page.locator(".toast", { hasText: "Nothing was restored: one.md has text that isn't saved" }).waitFor();
    await doc(page).getByText("Later. Typed.").waitFor({ timeout: 3000 });
    assert.match(read("one"), /Later\./);

    readOnly("one", false);
    await dlg.getByRole("button", { name: "Restore this version" }).click();
    await dlg.waitFor({ state: "detached" });
    await waitForFile(file("one"), (t) => !t.includes("Later."));
    // what was typed is in one of the versions: the one kept before the restore
    const versions = await page.evaluate(async () => {
      const get = (url: string) => fetch(url).then((x) => x.json());
      const all = (await get("/api/versions?path=one%2Fone.md")) as { versions: { id: string }[] };
      return Promise.all(all.versions.map((v) => get(`/api/version-diff?id=${v.id}&path=one%2Fone.md`)));
    });
    assert.ok(
      versions.some((v) => JSON.stringify(v).includes("Typed.")),
      "the typed text is kept",
    );
  } finally {
    await close();
  }
});

// A kept text stays made on the text it was typed on (malachite#523): the file written meanwhile (another window, a
// Git pull) is merged with it, or asked about, never written over.
const elsewhere = (file: string, from: string, to: string) =>
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(from, to));
const changed = (page: Page, n: string) => page.getByRole("dialog", { name: `${n}.md changed on disk` });

/** `words` typed in one.md, its save failed, two.md shown; the folder writable again, nothing written yet. */
async function keptText(r: Awaited<ReturnType<typeof rig>>, words: string) {
  await show(r.page, "two");
  await show(r.page, "one");
  r.readOnly("one", true);
  await typeIn(r.page, "one", words);
  await failed(r.page, "one").first().waitFor();
  await tab(r.page, "two").click();
  await doc(r.page).getByText("Text of two.").waitFor();
  await marked(r.page, "one").waitFor({ timeout: 3000 });
  r.readOnly("one", false);
}

test("a kept text and its file written meanwhile in another line: Close hub, Save keeps both", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const r = await rig();
  const { page, file, close } = r;
  try {
    await keptText(r, " Kept words.");
    elsewhere(file("one"), "# one", "# one, renamed");
    await menu(page, /^Close hub/);
    await question(page).getByRole("button", { name: /^Save/ }).click();
    await page.getByRole("button", { name: /^Open folder/ }).waitFor();
    await waitForFile(file("one"), "# one, renamed\n\nText of one. Kept words.\n");
  } finally {
    await close();
  }
});

test("a kept text and its file written meanwhile in the same line: asked though another note shows", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const r = await rig();
  const { page, read, file, close } = r;
  try {
    await keptText(r, " Kept words.");
    elsewhere(file("one"), "Text of one.", "Text of one, pulled.");
    await menu(page, /^Close hub/);
    await question(page).getByRole("button", { name: /^Save/ }).click();
    await changed(page, "one")
      .getByRole("button", { name: /^Not now/ })
      .click();
    await page.waitForTimeout(800);
    assert.equal(read("one"), "# one\n\nText of one, pulled.\n", "nothing written over it");
    await marked(page, "one").waitFor({ timeout: 3000 });

    // shown again: the typed text, and Ctrl S asks again
    await tab(page, "one").click();
    await doc(page).getByText("Text of one. Kept words.").waitFor({ timeout: 5000 });
    await page.keyboard.press("ControlOrMeta+s");
    await changed(page, "one").getByRole("button", { name: "Keep mine" }).click();
    await waitForFile(file("one"), "# one\n\nText of one. Kept words.\n");
    await marked(page, "one").waitFor({ state: "detached" });
  } finally {
    await close();
  }
});

test("a kept text shown again after its file was written: its save merges, a text file's too", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const r = await rig();
  const { page, file, readOnly, close } = r;
  try {
    await keptText(r, " Kept words.");
    elsewhere(file("one"), "# one", "# one, renamed");
    await tab(page, "one").click();
    await doc(page).getByText("Text of one. Kept words.").waitFor({ timeout: 5000 });
    await page.waitForTimeout(500); // read from disk again by now
    await doc(page).getByText("Text of one. Kept words.").click();
    await page.keyboard.press("ControlOrMeta+s");
    await waitForFile(file("one"), "# one, renamed\n\nText of one. Kept words.\n");
    await doc(page).getByText("one, renamed").waitFor();

    const text = path.join(path.dirname(file("one")), "t.txt");
    fs.writeFileSync(text, "alpha\n\nbeta\n");
    await page.getByRole("treeitem", { name: /^t\.txt/ }).dblclick();
    const src = page.locator(".cm-content").first();
    await src.getByText("alpha").click();
    readOnly("one", true);
    await page.keyboard.press("End");
    await page.keyboard.type(" kept");
    await page.locator(".toast", { hasText: "t.txt" }).first().waitFor();
    await tab(page, "two").click();
    await doc(page).getByText("Text of two.").waitFor();
    readOnly("one", false);
    elsewhere(text, "beta", "beta, pulled");
    await tab(page, "t.txt").click();
    await src.getByText("alpha kept").click();
    await page.waitForTimeout(500);
    await page.keyboard.press("ControlOrMeta+s");
    await waitForFile(text, "alpha kept\n\nbeta, pulled\n");
  } finally {
    await close();
  }
});

test("after a save that failed the note's head says it isn't saved, until a later save works", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const { page, readOnly, file, close } = await rig();
  try {
    await show(page, "two");
    await show(page, "one");
    readOnly("one", true);
    await typeIn(page, "one", " Kept words.");
    await failed(page, "one").first().waitFor();
    await head(page, "not saved");
    await page.keyboard.type(" More.");
    await page.waitForTimeout(300); // typed on, the next save not yet due
    await head(page, "not saved");
    await page.waitForTimeout(900);
    await head(page, "not saved");
    // of this note only
    await tab(page, "two").click();
    await head(page, "saved");
    await tab(page, "one").click();
    await head(page, "not saved");

    readOnly("one", false);
    await doc(page).click();
    await page.keyboard.press("ControlOrMeta+s");
    await waitForFile(file("one"), (t) => t.includes("Kept words. More."));
    await head(page, "saved");

    // text dropped takes the word with it
    readOnly("one", true);
    await page.keyboard.type(" Gone.");
    await head(page, "not saved");
    await menu(page, /^Close file/);
    await question(page)
      .getByRole("button", { name: /^Don.t save/ })
      .click();
    readOnly("one", false);
    await show(page, "one");
    await head(page, "saved");
  } finally {
    await close();
  }
});

test("two windows on one note: the one whose save failed says it isn't saved, until a save of it works", {
  skip: cannot,
  timeout: 90_000,
}, async () => {
  const { page, read, readOnly, file, close } = await rig();
  try {
    const other = await (await page.context().browser()!.newContext()).newPage();
    await other.goto(page.url());
    await show(page, "one");
    await show(other, "one");
    readOnly("one", true);
    await typeIn(page, "one", " From here.");
    await failed(page, "one").first().waitFor();
    await head(page, "not saved");
    await head(other, "saved");

    readOnly("one", false);
    await other.locator(".livecol .pm-doc h1").first().click();
    await other.keyboard.press("End");
    await other.keyboard.type(" and two");
    await waitForFile(file("one"), (t) => t.includes("# one and two"));
    await head(other, "saved");
    await head(page, "not saved"); // the other window's save wrote nothing of this one's
    assert.doesNotMatch(read("one"), /From here/);

    await doc(page).click();
    await page.keyboard.press("ControlOrMeta+s");
    await waitForFile(file("one"), (t) => t.includes("From here.") && t.includes("# one and two"));
    await head(page, "saved");
  } finally {
    await close();
  }
});
