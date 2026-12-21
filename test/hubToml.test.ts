// A hub's `[packages]` changed from Settings › Hub › Packages:
// Add to this hub… writes `name = "^<version>"`, × takes an entry off. As text, so the rest of hub.toml stays as it
// was; a [packages] written in a form this doesn't edit is refused, never half changed. And a settings change (the
// hub's name, its author) keeps the file's tables: it used to write the top-level keys only, and [packages] went.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Hub } from "../server/hub.ts";
import { packagesIn, withPackage, withoutPackage } from "../server/hubToml.ts";

const HEAD = 'id = "h1"\nname = "Pump study"\nschema = 3\n';

test("Add to this hub: a new [packages] table at the end, or the entry in the one there, the rest as it was", () => {
  const added = withPackage(HEAD, "control", '"^0.3.1"');
  assert.equal(added, HEAD + '\n[packages]\ncontrol = "^0.3.1"\n');
  assert.deepEqual(packagesIn(added), { control: '"^0.3.1"' });

  const there =
    HEAD + '\n[packages]\n# what the hub wants\nmytools = { path = "packages/mytools" }\n\n[other]\nkeep = 1\n';
  const two = withPackage(there, "control", '"^0.3.1"');
  assert.equal(
    two,
    HEAD +
      '\n[packages]\n# what the hub wants\nmytools = { path = "packages/mytools" }\ncontrol = "^0.3.1"\n\n[other]\nkeep = 1\n',
  );
  assert.deepEqual(packagesIn(two), { mytools: '{ path = "packages/mytools" }', control: '"^0.3.1"' });
  // one there already: its value replaced, in its place
  assert.equal(withPackage(two, "control", '"^0.4.0"'), two.replace('"^0.3.1"', '"^0.4.0"'));
});

test("× takes an entry off: only its line; the table stays, as do its comments", () => {
  const there =
    HEAD +
    '\n[packages]\n# what the hub wants\nmytools = { path = "packages/mytools" }\n"control" = "^0.3.1"  # added here\n';
  assert.equal(
    withoutPackage(there, "control"),
    HEAD + '\n[packages]\n# what the hub wants\nmytools = { path = "packages/mytools" }\n',
  );
  assert.equal(withoutPackage(there, "nothing"), null, "not there: nothing to take off");
});

test("a [packages] written in a form this doesn't edit is refused, not half changed", () => {
  for (const text of [
    HEAD + 'packages = { control = "^0.3" }\n',
    HEAD + 'packages.control = "^0.3"\n',
    HEAD + '[packages.control]\nversion = "^0.3"\n',
    HEAD + '[packages]\nmytools = { path = "packages/mytools",\n  extra = 1 }\n',
  ])
    assert.throws(
      () => withPackage(text, "x", '"^1.0.0"'),
      /hub\.toml's \[packages\] is written in a way Malachite doesn't change/,
      text,
    );
});

test("a settings change keeps hub.toml's tables: renaming the hub never drops its [packages]", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "malachite-hubtoml-")));
  try {
    fs.mkdirSync(path.join(root, ".paperboat"));
    const file = path.join(root, ".paperboat", "hub.toml");
    fs.writeFileSync(file, HEAD + '\n[packages]\nmytools = { path = "packages/mytools" }\n');
    const hub = new Hub(root);
    hub.set("name", "Pump study 2");
    const text = fs.readFileSync(file, "utf8");
    assert.match(text, /^name = "Pump study 2"$/m);
    assert.deepEqual(packagesIn(text), { mytools: '{ path = "packages/mytools" }' });
    hub.setPackage("control", '"^0.3.1"');
    hub.set("author", "Mara Lind");
    assert.deepEqual(packagesIn(fs.readFileSync(file, "utf8")), {
      mytools: '{ path = "packages/mytools" }',
      control: '"^0.3.1"',
    });
    assert.equal(hub.setPackage("control", null), true);
    assert.equal(hub.setPackage("control", null), false);
    assert.deepEqual(packagesIn(fs.readFileSync(file, "utf8")), { mytools: '{ path = "packages/mytools" }' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
