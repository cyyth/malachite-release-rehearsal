// A cell's ran time in the reader (malachite#373): the page says it in UTC and labels it; the reader's script writes it
// in the reader's own zone, with the zone's name (the card's clock, as the editor shows it, without).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { localRan, ranTime } from "../shared/reader/ranTime.ts";
import { cellHash } from "../server/note.ts";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";
import { shoot } from "./shots.ts";

const FIT = 'print("fit: k = 0.42")\n';
const RAN = "2026-12-09T21:32:00.000Z";

test("the page writes a ran time in UTC, labelled, keeping the instant; a time that is none is left as given", () => {
  assert.equal(ranTime(RAN), `<time class="ran" datetime="${RAN}">2026-12-09 21:32 UTC</time>`);
  assert.equal(ranTime(RAN, true), `<time class="ran" datetime="${RAN}" data-clock="">21:32 UTC</time>`);
  assert.equal(ranTime("not a time", false, "an older text"), "an older text");
  assert.equal(ranTime(undefined), "");
});

test("a ran time in a zone: its date and time with the zone's name, or the clock alone", () => {
  const was = process.env.TZ;
  try {
    process.env.TZ = "Europe/Berlin";
    assert.equal(localRan(RAN, false), "2026-12-09 22:32 GMT+1");
    assert.equal(localRan(RAN, true), "22:32");
    process.env.TZ = "America/Los_Angeles";
    assert.equal(localRan(RAN, false), "2026-12-09 13:32 PST");
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("Read mode: a run card's ran time is in the reader's zone, and says which", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("malachite-ran-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_ran", name: "Ran hub" });
  fs.writeFileSync(path.join(hub, "index.md"), "---\nid: n_ran\ntitle: Ran\n---\n# Ran\n\n![[fit.py]]\n");
  fs.writeFileSync(path.join(hub, "fit.py"), FIT);
  const out = path.join(hub, ".paperboat/out/n_ran");
  fs.mkdirSync(out, { recursive: true });
  const hash = cellHash("python", FIT, "fit.py");
  fs.writeFileSync(
    path.join(out, `${hash}.json`),
    JSON.stringify({
      note: "n_ran",
      hash,
      lang: "python",
      file: "fit.py",
      state: "done",
      ran: RAN,
      ms: 1830,
      runtime: { name: "python", version: "3.13.1", backend: "podman" },
      outputs: [{ type: "stream", name: "stdout", text: "fit: k = 0.42\n" }],
    }),
  );
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    for (const [timezoneId, date, clock] of [
      ["Europe/Berlin", "2026-12-09 22:32 GMT+1", "22:32"],
      ["America/Los_Angeles", "2026-12-09 13:32 PST", "13:32"],
    ]) {
      const page = await (await browser.newContext({ timezoneId })).newPage();
      await page.goto(`${url}reader/`);
      const foot = page.locator(".ofoot");
      await foot.waitFor({ timeout: 15_000 });
      assert.ok((await foot.innerText()).endsWith(`ran ${date}`), timezoneId);
      assert.equal((await page.locator(".rstate.fresh").innerText()).trim(), `cached · ${clock}`, timezoneId);
      await shoot(page, `ran-${timezoneId.replace("/", "-")}`);
    }
  } finally {
    await close();
  }
});
