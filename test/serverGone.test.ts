// A window and the server it was opened from: each connection to /events starts with who the server is ({type: "server",
// id}, the kit's ServerHello), a new id each time a server starts, and every answer to /api/ says it too. A window whose
// server stops, or can't be reached, waits and goes on by itself once its own hub answers (client/connection.ts,
// malachite#558, #560): what is typed stays, can be read and copied, and is saved then. Nothing goes to another hub.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import type { Page } from "playwright-core";
import { network } from "./network.ts";
import { END, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

async function hello(base: string): Promise<unknown> {
  const stop = new AbortController(),
    late = setTimeout(() => stop.abort(), 5000); // a server that says nothing
  try {
    const r = await fetch(`${base}/events`, { signal: stop.signal });
    const reader = r.body!.getReader(),
      dec = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return undefined;
      text += dec.decode(value);
      const m = text.match(/^data: (.*)$/m);
      if (m) return JSON.parse(m[1]);
    }
  } catch {
    return undefined;
  } finally {
    clearTimeout(late);
    stop.abort();
  }
}

test("/events says first which server it is: the same on a reconnect, another for another server", {
  skip: process.platform === "win32",
}, async () => {
  const none = () => new Control(path.join(os.tmpdir(), `malachite-none-${process.pid}.sock`), false);
  const one = serve(null, 0, none()).server,
    two = serve(null, 0, none()).server;
  try {
    await Promise.all([one, two].map((s) => new Promise((r) => s.once("listening", r))));
    const at = (s: typeof one) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    const a = (await hello(at(one))) as { type: string; id: string };
    assert.equal(a.type, "server");
    assert.equal(typeof a.id, "string");
    assert.deepEqual(await hello(at(one)), a);
    assert.notEqual(((await hello(at(two))) as { id: string }).id, a.id);
  } finally {
    one.close();
    two.close();
  }
});

test("a request that names another server is refused, and writes nothing", {
  skip: process.platform === "win32",
}, async () => {
  const tmp = tempDir("mlc-other-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_named", name: "named" }),
    home = process.env.PAPERBOAT_HOME;
  process.env.PAPERBOAT_HOME = path.join(tmp, "home");
  fs.writeFileSync(path.join(hub, "a.md"), "alpha\n");
  const { server } = serve(hub, 0, new Control(path.join(tmp, "none.sock"), false));
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const save = (text: string, id?: string) =>
      fetch(`${url}/api/note?path=a.md`, {
        method: "PUT",
        headers: { "content-type": "application/json", ...(id && { "X-Paperboat-Server": id }) },
        body: JSON.stringify({ text }),
      });
    const other = await save("beta\n", "another");
    assert.deepEqual([other.status, ((await other.json()) as { id: string }).id], [409, "malachite.msg.other-server"]);
    assert.equal(fs.readFileSync(path.join(hub, "a.md"), "utf8"), "alpha\n");
    const id = other.headers.get("X-Paperboat-Server")!;
    assert.equal(id, ((await hello(url)) as { id: string }).id);
    assert.equal((await save("beta\n", id)).status, 200);
    assert.equal((await save("gamma\n")).status, 200, "one that names none is served");
  } finally {
    await new Promise((r) => server.close(r));
    if (home === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("a folder is shown in the file manager by the kit's reveal, without the session's tag (paperboat's S1)", () => {
  const routes = fs.readFileSync(new URL("../server/routes/fileRoutes.ts", import.meta.url), "utf8");
  assert.match(routes, /reveal\(dir\)/);
  assert.doesNotMatch(routes, /xdg-open/);
});

const NOTE = "# Motor notes\n\nThe rack.\n\nThe pinion.\n";

/** Malachite with a note open, and what stops and starts it on its port. */
async function rig() {
  const tmp = tempDir("mlc-gone-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_gonetest", name: "gone" }),
    file = path.join(hub, "motor.md");
  fs.writeFileSync(file, NOTE);
  const app = await startApp(hub, { tmp });
  const port = Number(new URL(app.url).port),
    stop = (s = app.server) => {
      const closed = new Promise((r) => s.close(r));
      s.closeAllConnections();
      return closed;
    };
  const started: (typeof app.server)[] = [];
  const start = async (dir = hub) => {
    const { server } = serve(dir, port, new Control(path.join(tmp, "none.sock"), false));
    started.push(server);
    await new Promise((r) => server.once("listening", r));
    return server;
  };
  const errors: string[] = [];
  const open = async (proxy?: string): Promise<Page> => {
    const context = await app.browser.newContext({
      permissions: ["clipboard-read", "clipboard-write"],
      ...(proxy && { proxy: { server: proxy } }),
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${app.url}?open=motor.md`);
    await page.locator(".pm-doc p", { hasText: "The rack." }).click();
    await page.locator(".pm-doc.ProseMirror-focused").waitFor({ timeout: 5000 });
    await page.keyboard.press(END);
    return page;
  };
  const close = async () => {
    await app.browser.close();
    for (const s of started) if (s.listening) await stop(s);
    await app.close();
  };
  return { tmp, hub, file, port, stop, start, open, errors, close };
}
const lost = (page: Page) => page.getByRole("dialog", { name: "Malachite isn't answering" });
const unsaved = (page: Page) => page.getByRole("textbox", { name: "What you typed in motor.md" });

test("its server stopped and started again: what was typed is there to read and copy, and is saved by itself", {
  skip,
  timeout: 120_000,
}, async () => {
  const t = await rig();
  try {
    const page = await t.open();
    await page.keyboard.type(" Typed");
    await t.stop();
    await page.keyboard.type(" late");
    await lost(page).waitFor({ timeout: 10_000 });
    assert.equal(fs.readFileSync(t.file, "utf8"), NOTE);
    assert.match((await lost(page).textContent()) ?? "", /Not saved yet/);
    // the note's head behind it says the same
    const head = page.locator(".crumb .row-end > span");
    await head.getByText("not saved", { exact: true }).waitFor({ timeout: 5000 });
    const typed = NOTE.replace("The rack.", "The rack. Typed late");
    assert.equal(await unsaved(page).inputValue(), typed);
    await lost(page).getByRole("button", { name: "Copy" }).click();
    await lost(page).getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), typed);
    // nothing runs behind it
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("ControlOrMeta+n");
    await page.keyboard.press("Escape");
    await page.keyboard.type("stale");
    assert.equal(await page.getByRole("dialog").count(), 1, "no search, no New file: the dialog only");
    await lost(page).getByRole("button", { name: "Try now" }).click();
    await lost(page).getByRole("alert").getByText("Still no answer.").waitFor();
    // another program wrote in the note meanwhile
    fs.writeFileSync(t.file, NOTE.replace("The pinion.", "The pinion turns."));
    await t.start();
    await lost(page).waitFor({ state: "detached", timeout: 10_000 });
    const both = typed.replace("The pinion.", "The pinion turns.");
    await waitForFile(t.file, both);
    await head.getByText("saved", { exact: true }).waitFor({ timeout: 5000 });
    await page.keyboard.type(" on"); // without a click
    await waitForFile(t.file, (s) => s.includes("Typed late on"));
    // and the window is as before: it hears the files, saves, and its undo is there
    fs.writeFileSync(t.file, both.replace("Typed late", "Typed late on").replace("# Motor notes", "# Motors"));
    await page.locator(".pm-doc h1", { hasText: /^Motors$/ }).waitFor({ timeout: 10_000 });
    await page.locator(".pm-doc p", { hasText: "Typed late on" }).click();
    await page.keyboard.press(END);
    await page.keyboard.type(" again");
    await waitForFile(t.file, (s) => s.includes("Typed late on again") && s.includes("# Motors"));
    assert.equal(await page.locator(".toast", { hasText: "Couldn't save" }).count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("nothing typed is sent to another hub on its port; its own hub there again, the window goes on", {
  skip,
  timeout: 120_000,
}, async () => {
  const t = await rig();
  try {
    const page = await t.open();
    const other = makeHub(path.join(t.tmp, "other"), { id: "h_other", name: "other" }),
      theirs = path.join(other, "motor.md");
    fs.writeFileSync(theirs, NOTE);
    await page.keyboard.type(" Typed");
    await t.stop();
    const second = await t.start(other);
    const card = page.getByRole("dialog", { name: "Malachite stopped" });
    await card.waitFor({ timeout: 10_000 });
    assert.match(await unsaved(page).inputValue(), /The rack\. Typed/);
    assert.deepEqual(await card.getByRole("button").allTextContents(), ["Copy", "Reload"]);
    await page.waitForTimeout(1500);
    assert.equal(fs.readFileSync(theirs, "utf8"), NOTE);
    await t.stop(second);
    await t.start();
    await card.waitFor({ state: "detached", timeout: 15_000 });
    await waitForFile(t.file, NOTE.replace("The rack.", "The rack. Typed"));
    assert.equal(fs.readFileSync(theirs, "utf8"), NOTE);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a network that drops everything, then is back: it says so while it lasts, and saves and reads by itself after", {
  skip,
  timeout: 150_000,
}, async () => {
  const t = await rig();
  const way = await network(t.port);
  try {
    const page = await t.open(way.url);
    await page.keyboard.type(" first");
    await waitForFile(t.file, (s) => s.includes("rack. first"));
    way.set("lost");
    await page.keyboard.type(" second");
    await lost(page).waitFor({ timeout: 25_000 });
    assert.match(await unsaved(page).inputValue(), /rack\. first second/);
    fs.writeFileSync(t.file, fs.readFileSync(t.file, "utf8").replace("The pinion.", "The pinion turns."));
    await page.waitForTimeout(1500);
    assert.ok(await lost(page).isVisible(), "for as long as it lasts");
    way.set("up");
    await lost(page).waitFor({ state: "detached", timeout: 15_000 });
    await waitForFile(t.file, (s) => s.includes("rack. first second") && s.includes("The pinion turns."));
    await page.locator(".pm-doc p", { hasText: "The pinion turns." }).waitFor({ timeout: 10_000 });
    // with nothing typed it is noticed too, by the silence
    way.set("lost");
    await lost(page).waitFor({ timeout: 45_000 });
    assert.match((await lost(page).textContent()) ?? "", /Everything you typed is saved/);
    way.set("up");
    await lost(page).waitFor({ state: "detached", timeout: 15_000 });
    assert.deepEqual(t.errors, []);
  } finally {
    way.close();
    await t.close();
  }
});

test("what changed while the event stream was away shows once it is back, with nothing typed and nothing said", {
  skip,
  timeout: 60_000,
}, async () => {
  const t = await rig();
  const way = await network(t.port);
  try {
    const page = await t.open(way.url);
    way.set("refused");
    way.set("up");
    fs.writeFileSync(t.file, NOTE.replace("The pinion.", "The pinion turns."));
    await page.locator(".pm-doc p", { hasText: "The pinion turns." }).waitFor({ timeout: 10_000 });
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    way.close();
    await t.close();
  }
});

test("Keep mine pressed as the network goes: it is asked again, and works once the network is back", {
  skip,
  timeout: 90_000,
}, async () => {
  const t = await rig();
  const way = await network(t.port);
  try {
    const page = await t.open(way.url);
    const asked = page.getByRole("dialog", { name: "motor.md changed on disk" });
    await page.keyboard.type(" mine");
    fs.writeFileSync(t.file, NOTE.replace("The rack.", "The rack. theirs"));
    await asked.waitFor({ timeout: 10_000 });
    way.set("lost");
    await asked.getByRole("button", { name: "Keep mine" }).click();
    await lost(page).waitFor({ timeout: 25_000 });
    assert.match(await unsaved(page).inputValue(), /rack\. mine/);
    way.set("up");
    await lost(page).waitFor({ state: "detached", timeout: 15_000 });
    await asked.getByRole("button", { name: "Keep mine" }).click();
    await waitForFile(t.file, NOTE.replace("The rack.", "The rack. mine"));
    assert.deepEqual(t.errors, []);
  } finally {
    way.close();
    await t.close();
  }
});

test("a save that arrived, its answer lost: its own words aren't taken for another's", {
  skip,
  timeout: 60_000,
}, async () => {
  const t = await rig();
  try {
    const page = await t.open();
    let cut = true;
    await page.route(/\/api\/note\?/, async (r) => {
      if (r.request().method() !== "PUT" || !cut) return r.continue();
      cut = false;
      await r.fetch();
      fs.writeFileSync(t.file, fs.readFileSync(t.file, "utf8").replace("The pinion.", "The pinion turns."));
      await page.keyboard.type(" second");
      await r.abort();
    });
    await page.keyboard.type(" first");
    await waitForFile(t.file, NOTE.replace("The rack.", "The rack. first second").replace("pinion.", "pinion turns."));
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a save that went with a dead connection is sent again, though the server answers everything else", {
  skip,
  timeout: 60_000,
}, async () => {
  const t = await rig();
  try {
    const page = await t.open();
    let first = true;
    await page.route(/\/api\/note\?/, async (r) => {
      if (r.request().method() !== "PUT" || !first) return r.continue();
      first = false; // never answered
    });
    await page.keyboard.type(" first");
    await waitForFile(t.file, NOTE.replace("The rack.", "The rack. first"), 25_000);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await page.locator(".toast").count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});
