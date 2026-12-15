// A window and the server it was opened from: each connection to /events starts with who
// the server is ({type: "server", id}, the kit's ServerHello), a new id each time a server starts. A window whose stream
// reconnects to another id (its session stopped, then another, even another Paperboat's, took the port) says so (the
// kit's ServerGone) instead of carrying on with another hub.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { skip, startApp, tempDir } from "./browser.ts";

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

test("the page says when its server is another (the kit's ServerGone)", () => {
  assert.match(
    fs.readFileSync(new URL("../client/App.tsx", import.meta.url), "utf8"),
    /<ServerGone app="Malachite" \/>/,
  );
});

test("a folder is shown in the file manager by the kit's reveal, without the session's tag (paperboat's S1)", () => {
  const routes = fs.readFileSync(new URL("../server/routes/fileRoutes.ts", import.meta.url), "utf8");
  assert.match(routes, /reveal\(dir\)/);
  assert.doesNotMatch(routes, /xdg-open/);
});

test("in the page: its server stopped, nothing on the port: the card at once, and no command behind it (QA N2, K1)", {
  skip,
  timeout: 120_000,
}, async () => {
  const dir = tempDir("mlc-gone-"),
    hub = path.join(dir, "hub"),
    bin = path.join(dir, "paperboat");
  fs.mkdirSync(path.join(hub, ".malachite"), { recursive: true });
  fs.writeFileSync(path.join(hub, ".malachite", "hub.toml"), 'id = "h_gonetest"\nname = "gone"\nschema = 3\n');
  fs.writeFileSync(path.join(hub, "motor.md"), "# Motor notes\n\nThe rack.\n");
  fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
  const { server, browser, url, close } = await startApp(hub, { tmp: dir, bin });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    await page.getByRole("treeitem", { name: /^motor\.md/ }).click();
    await page.locator(".pm-doc p", { hasText: "The rack." }).click();
    await page.locator(".pm-doc.ProseMirror-focused").waitFor({ timeout: 5000 });
    const closed = new Promise((r) => server.close(r)); // a plain stop: nothing answers there now
    server.closeAllConnections();
    await closed;
    const card = page.getByRole("dialog", { name: "Malachite stopped" });
    await card.waitFor({ timeout: 10_000 });
    assert.match((await card.textContent()) ?? "", /nothing answers at its address/);
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("ControlOrMeta+n");
    await page.keyboard.type("stale");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await page.getByRole("dialog").count(), 1, "no search, no New file: the card only");
    assert.equal(
      await page
        .locator(".pm-doc")
        .textContent()
        .then((t) => t?.includes("stale")),
      false,
      "nothing typed behind it",
    );
    assert.deepEqual(await card.getByRole("button").allTextContents(), ["Reload"]);
  } finally {
    await close();
  }
});
