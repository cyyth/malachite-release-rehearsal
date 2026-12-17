// usage: node scripts/pack-deps.ts <out node_modules dir> : copies every package the server imports by its bare name, and
// what those import, from this checkout's node_modules into <out>, where the packed app finds them (the kit's own
// node-only modules are copied by pack.sh itself, which lists them).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "server");
const out = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  console.error("usage: node scripts/pack-deps.ts <out node_modules dir>");
  process.exit(2);
}
// a package's folder: where its entry is, up to the folder that holds its package.json (npm puts them side by side)
const require = createRequire(path.join(server, "x.js"));
function folderOf(name: string): string {
  let dir = path.dirname(require.resolve(name));
  while (!fs.existsSync(path.join(dir, "package.json"))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`no package.json in ${name}`);
    dir = up;
  }
  return dir;
}
const bare = (spec: string) => !/^(node:|\.|\/)/.test(spec);
const wanted = new Set<string>();
for (const f of fs.readdirSync(server).filter((n) => n.endsWith(".ts")))
  for (const m of fs.readFileSync(path.join(server, f), "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g))
    if (bare(m[1])) wanted.add(m[1]);

const done = new Set<string>();
function take(name: string) {
  if (done.has(name)) return;
  done.add(name);
  const dir = folderOf(name),
    dest = path.join(out, name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // its own node_modules stays: what it needs is copied beside it, where every package looks first
  fs.cpSync(dir, dest, { recursive: true, filter: (s) => path.basename(s) !== "node_modules" });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  for (const dep of Object.keys(pkg.dependencies ?? {})) take(dep);
}
for (const name of wanted) if (name !== "@paperboatlab/ui") take(name);
