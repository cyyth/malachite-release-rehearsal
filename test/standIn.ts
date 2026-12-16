// A stand-in paperboat CLI for the browser tests: `settings set <json>` merges into settings.json (in `home`, `tmp/home`
// unless given) as the CLI does (without its lock), any other command answers `other`. startApp runs it when a test
// names no CLI of its own, so no test runs the paperboat on the machine's PATH (it writes its cache, and asks the net).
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
let s = {}, text = ""; try { text = fs.readFileSync(f, "utf8"); } catch {}
if (text.trim()) try { s = JSON.parse(text); } catch {   // damaged: kept aside and nothing written, as the CLI does
  const bad = f + ".bad-" + Date.now();
  fs.renameSync(f, bad);
  console.log(JSON.stringify({ error: f + " isn't JSON: kept as " + bad + ", nothing written; change the setting again to start a new file", msg: "paperboat.msg.settings-not-json" }));
  process.exit(1);
}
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
