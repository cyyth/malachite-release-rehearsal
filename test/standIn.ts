// A stand-in paperboat CLI for the browser tests: `settings set <json>` merges into settings.json (in `home`, `tmp/home`
// unless given) as the CLI does (without its lock), any other command answers `other`. startApp runs it when a test
// names no CLI of its own, so no test runs the paperboat on the machine's PATH (it writes its cache, and asks the net).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function standInCli(tmp: string, other: unknown = [], home = path.join(tmp, "home")): string {
  const cli = path.join(tmp, "paperboat-standin"),
    file = path.join(home, "settings.json");
  fs.writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs = require("node:fs"), f = ${JSON.stringify(file)};
if (process.argv[2] !== "settings") { console.log(${JSON.stringify(JSON.stringify(other))}); process.exit(0); }
let s = {}; try { s = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
const p = JSON.parse(require("node:fs").readFileSync(0, "utf8") || "{}"), fill = p.$fill; delete p.$fill;
for (const [k, v] of Object.entries(p)) if (!fill || !(k in s)) s[k] = v;   // $fill: only what is missing, as the CLI does
s.rev = (s.rev || 0) + 1;
fs.mkdirSync(require("node:path").dirname(f), { recursive: true });
fs.writeFileSync(f + ".tmp", JSON.stringify(s)); fs.renameSync(f + ".tmp", f);
console.log(JSON.stringify(s));
`,
    { mode: 0o755 },
  );
  return cli;
}

/** A `git` before the real one in PATH that finds no room for a version between `fill()` and `room()`, as a full disk of
 *  the settings. Linux and macOS only (a shell script). `close` puts PATH back. */
export function fullGit(dir: string) {
  const flag = path.join(dir, "git-full"),
    remaining = path.join(dir, "git-commits"),
    bin = path.join(dir, "git-bin"),
    was = process.env.PATH,
    real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh
if [ -e '${flag}' ]; then case "$1" in init|add|commit)
  echo "fatal: unable to write loose object file: No space left on device" >&2; exit 128;; esac; fi
if [ -e '${remaining}' ]; then
  read -r n < '${remaining}'
  if [ "$1" = commit ]; then
    '${real}' "$@" || exit $?
    echo "$((n - 1))" > '${remaining}'
    exit 0
  elif [ "$1" = rev-parse ] && [ "$n" = 0 ]; then
    rm '${remaining}'
    echo "failed to read the new commit id" >&2
    exit 128
  fi
fi
exec '${real}' "$@"
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  return {
    fill: () => fs.writeFileSync(flag, ""),
    failLookupAfter: (commits: number) => fs.writeFileSync(remaining, commits + "\n"),
    room: () => fs.rmSync(flag, { force: true }),
    close: () => {
      process.env.PATH = was;
      fs.rmSync(flag, { force: true });
      fs.rmSync(remaining, { force: true });
    },
  };
}
