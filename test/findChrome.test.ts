// The Chrome the browser tests drive: CHROME, else one where Linux or macOS keeps it (malachite#242). Without one they
// are skipped, on any system: a Mac with Chrome runs them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findChrome } from "./browser.ts";

const only = (p: string) => (q: string) => q === p;

test("Chrome is found where Linux or macOS keeps it, CHROME first", () => {
  for (const p of [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ])
    assert.equal(findChrome({}, only(p)), p);
  assert.equal(
    findChrome({ CHROME: "/opt/c/chrome" }, () => true),
    "/opt/c/chrome",
  );
  assert.equal(
    findChrome({}, () => false),
    undefined,
  );
});
