// Keys as a Mac shows them (paperboat-ui#241, malachite#243): the kit's describe() writes Ctrl as ⌘ there, so a key label
// Malachite writes itself goes through it. What may still spell "Ctrl …" is the registry's form the kit shows through
// describe (a command's `shortcut`, a panel's `keys`), and the keys that stay Ctrl on a Mac.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.join(import.meta.dirname, "..");
const DIRS = ["client", "server", "shared"];

const ALLOWED: [file: RegExp, line: RegExp, why: string][] = [
  [
    /./,
    /\bshortcut[:=]\s*"/,
    "a command's or a Key's shortcut: the kit's menus, search and Settings › Shortcuts describe it",
  ],
  [/./, /\bkeys[:=]\s*"/, "a panel's or the notch's keys: the kit describes them"],
  [/^client\/TopBar\.tsx$/, /data-tip-keys="/, "a bar key's tooltip keys: the kit's tooltip describes them"],
  [/^client\/commands\.ts$/, /EDITOR_KEYS: Command\[\] = \(\[\["/, "EDITOR_KEYS: each row is a command's shortcut"],
  [/^client\/help\.ts$/, /\btitle: "/, "a help id's title: read by the docs export and its test as written"],
  [
    /^shared\/messages\.ts$/,
    /\b(title|detail|meaning|fix): "/,
    "the catalogue: client/help.ts shows its words through keyWords (describe), the docs as written",
  ],
  [/^shared\/reader\/reference\.ts$/, /On a Mac, Ctrl is Cmd/, "the reference page says what a Mac's keys are"],
];

test("no key label Malachite writes spells Ctrl itself: each goes through the kit's describe (⌘ on a Mac)", () => {
  const found: string[] = [];
  for (const dir of DIRS) {
    const files = fs
      .readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|tsx|js|jsx)$/.test(f) && !f.endsWith(".d.ts"));
    for (const f of files) {
      const file = `${dir}/${f}`;
      fs.readFileSync(path.join(root, file), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) return; // a comment
          const code = line.replace(/\s\/\/\s.*$/, "");
          if (!/\bCtrl[ +`]/.test(code) || /\bdescribe(Keys)?\(/.test(code)) return;
          if (ALLOWED.some(([f, l]) => f.test(file) && l.test(code))) return;
          found.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
  }
  assert.deepEqual(found, []);
});
