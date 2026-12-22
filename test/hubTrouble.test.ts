// A listed hub that can't be used says why: the hub list gives `missing` with `notHub` (the folder is there and has no
// .paperboat/hub.toml) or `problem` (its hub.toml can't be read); `missing` alone means the folder is gone. The kit draws
// the true words from them (hubTrouble), never "can't find the folder" for a folder that is there. Bundled with the kit
// (it ships TypeScript, which node doesn't strip under node_modules), then driven as data.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { infos } from "../server/knownHubs.ts";

const out = path.join(import.meta.dirname, "../node_modules/.cache/hub-trouble-test.mjs");
await build({
  stdin: {
    contents:
      'export { kitHub } from "./client/SettingsDialog.tsx"; export { hubTrouble, MISSING_FOLDER, NOT_A_HUB } from "@paperboatlab/ui/hub";',
    resolveDir: path.join(import.meta.dirname, ".."),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: out,
  plugins: [
    {
      name: "kit-inside",
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (a) =>
          a.path.startsWith("@paperboatlab/ui") ? undefined : { external: true },
        );
      },
    },
  ],
  loader: { ".css": "empty", ".woff2": "empty", ".woff": "empty", ".ttf": "empty", ".webp": "empty", ".png": "empty" },
  jsx: "automatic",
  logLevel: "silent",
});
const { kitHub, hubTrouble, MISSING_FOLDER, NOT_A_HUB } = await import(pathToFileURL(out).href);

test("a listed hub's trouble: gone, no hub.toml, a hub.toml that can't be read; and the kit's words for each", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mlc-trouble-")));
  const home = path.join(tmp, "home");
  const was = process.env.PAPERBOAT_HOME;
  const hub = (name: string, toml?: string) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, ".paperboat"), { recursive: true });
    if (toml !== undefined) fs.writeFileSync(path.join(dir, ".paperboat", "hub.toml"), toml);
    return dir;
  };
  try {
    process.env.PAPERBOAT_HOME = home;
    fs.mkdirSync(home, { recursive: true });
    const entries = {
      fine: hub("fine", 'id = "h_fine"\nname = "Fine"\nschema = 3\n'),
      gone: path.join(tmp, "gone"),
      plain: hub("plain"), // a folder, and a .paperboat/ in it with no hub.toml
      old: path.join(tmp, "old-name"), // a folder of 0.13.x: its settings in .malachite/
      locked: hub("locked", 'id = "h_locked"\nname = "Locked"\nschema = 3\n'),
    };
    fs.mkdirSync(path.join(entries.old, ".malachite"), { recursive: true });
    fs.writeFileSync(path.join(entries.old, ".malachite", "hub.toml"), 'id = "h_old"\nname = "Old"\nschema = 3\n');
    const asRoot = process.platform === "win32" || process.getuid?.() === 0;
    if (!asRoot) fs.chmodSync(path.join(entries.locked, ".paperboat", "hub.toml"), 0o000);
    fs.writeFileSync(
      path.join(home, "hubs.toml"),
      Object.entries(entries)
        .map(([id, p]) => `\n[[hub]]\nid = "h_${id}"\npath = ${JSON.stringify(p)}\nplace = "local"\n`)
        .join(""),
    );
    const by = Object.fromEntries(infos().map((h) => [h.id, h]));

    // the data: missing alone for a folder that is gone; with notHub for a folder with no hub.toml; with problem
    // (no path in it) for one that can't be read; none of them for a hub
    assert.equal(by.h_fine.missing, undefined);
    assert.equal(by.h_fine.name, "Fine");
    assert.deepEqual(
      [by.h_gone.missing, by.h_gone.notHub, by.h_gone.problem],
      [true, undefined, undefined],
      "a folder that is gone",
    );
    assert.deepEqual([by.h_plain.missing, by.h_plain.notHub, by.h_plain.problem], [true, true, undefined]);
    assert.deepEqual([by.h_old.missing, by.h_old.notHub, by.h_old.problem], [true, true, undefined], "no .malachite/");
    if (!asRoot) {
      assert.equal(by.h_locked.missing, true);
      assert.equal(by.h_locked.notHub, undefined);
      const why = by.h_locked.problem ?? "";
      assert.match(why, /^\.paperboat\/hub\.toml can't be read: no permission$/);
      assert.ok(!why.includes(tmp), "no host path in the words");
    }

    // the kit says the true words for each, from what Malachite gives it
    assert.equal(NOT_A_HUB, "isn't a hub");
    assert.equal(MISSING_FOLDER, "can't find the folder");
    assert.equal(hubTrouble(kitHub(by.h_fine)), null);
    assert.equal(hubTrouble(kitHub(by.h_gone)), MISSING_FOLDER);
    assert.equal(hubTrouble(kitHub(by.h_plain)), NOT_A_HUB);
    assert.equal(hubTrouble(kitHub(by.h_old)), NOT_A_HUB);
    if (!asRoot) assert.equal(hubTrouble(kitHub(by.h_locked)), by.h_locked.problem);
  } finally {
    if (was === undefined) delete process.env.PAPERBOAT_HOME;
    else process.env.PAPERBOAT_HOME = was;
    try {
      fs.chmodSync(path.join(tmp, "locked", ".paperboat", "hub.toml"), 0o644);
    } catch {
      /* not there */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
