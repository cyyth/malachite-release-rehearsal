// usage: node scripts/pack-deps.ts <out node_modules dir> : copies every package the server imports by its bare name, and
// what those import, from this checkout's node_modules into <out>, where the packed app finds them (the kit's own
// node-only modules are copied by pack.sh itself, which lists them).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  console.error("usage: node scripts/pack-deps.ts <out node_modules dir>");
  process.exit(2);
}
// Include the production dependency tree at the same paths npm ci used. Some imports
// come through shared/ (the note parser), and a dependency can have a nested version.
const { packages } = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")) as {
  packages: Record<string, { dev?: boolean }>;
};
for (const [folder, pkg] of Object.entries(packages)) {
  if (!folder.startsWith("node_modules/") || pkg.dev) continue;
  const dest = path.join(out, folder.slice("node_modules/".length));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(path.join(root, folder), dest, { recursive: true, filter: (s) => path.basename(s) !== "node_modules" });
}
