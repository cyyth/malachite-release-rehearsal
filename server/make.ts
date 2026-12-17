// Make a package: Malachite gathers, the CLI does the
// work. Which files something takes comes from each kind's `make` endings (`paperboat addon kinds`: paperboat knows no
// file types, each app and runtime declares its own); what the chosen ones become from `package make --dry-run`; the
// make from `package make` (in the hub: `--hub`, which also adds the hub.toml entry; else `--to` a folder), then
// `package install --from` it as its own call. Nothing here writes a package itself; the kit's MakePackage words it.
import type { Run } from "./hubPackages.ts";
import type { Made } from "../shared/types.ts";

export type { Made };

export type Kind = { kind: string; by: string; label: string; make?: string[] };
/** A file of the hub as the dialog lists it: what takes it (its kind's label), or null (greyed: nothing takes it). */
export type MakeFile = { path: string; takes: string | null; kind: string | null };

/** The kind a file goes to: the longest ending some kind's `make` has (`x.runtime.toml` is a runtime's even when an
 *  app takes every `.toml`), as the CLI chooses. */
export function kindOf(file: string, kinds: Kind[]): Kind | null {
  let best: Kind | null = null,
    len = 0;
  for (const k of kinds)
    for (const e of k.make ?? [])
      if (file.endsWith(e) && e.length > len) {
        best = k;
        len = e.length;
      }
  return best;
}

/** The files to list, each with what takes it: of `list`, the ones something takes, and the ones in `asked` (a note
 *  chosen in Files) even when nothing does, greyed. Never the hub's own packages (`packages/`) nor its settings. */
export async function makeFiles(run: Run, list: string[], asked: Set<string> = new Set()): Promise<MakeFile[]> {
  const kinds: Kind[] = await run(["addon", "kinds"]);
  return list
    .filter((p) => asked.has(p) || (!p.startsWith("packages/") && !p.startsWith(".malachite/")))
    .map((p) => {
      const k = kindOf(p, Array.isArray(kinds) ? kinds : []);
      return { path: p, takes: k?.label ?? null, kind: k?.kind ?? null };
    })
    .filter((f) => asked.has(f.path) || f.kind)
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** `package make --dry-run`, as the kit's MakePackage takes it (MakeDry): each file and what takes it, the add-ons, and
 *  `installed`, the package of that name you have already (`package list`'s row; warned, never refused), else null. */
export type Dry = {
  name: string;
  folder: string;
  files: { file: string; kind: string | null; label: string | null; by: string | null }[];
  addons: { kind: string; name: string; files: string[] }[];
  installed: { name: string; source?: string; hub?: string | null } | null;
};

/** What the chosen files become (`package make --dry-run`, in the hub); the kit words it. */
export async function makeDry(run: Run, root: string, name: string, abs: string[]): Promise<Dry> {
  return run(["package", "make", name, ...abs, "--hub", root, "--dry-run"]);
}

/** The make: in the hub (`hub`: its root and name) or a folder. A make refused throws the CLI's words (nothing was
 *  written). Installing it is its own call (installMade), so the page can say it is installing. */
export async function make(
  run: Run,
  o: { name: string; files: string[]; licence: string; hub?: { root: string; name: string }; folder?: string },
): Promise<Made> {
  const where = o.hub ? ["--hub", o.hub.root] : ["--to", o.folder!];
  const done: { folder: string; version: string } = await run([
    "package",
    "make",
    o.name,
    ...o.files,
    ...where,
    "--license",
    o.licence,
  ]);
  return {
    name: o.name,
    version: done.version,
    folder: done.folder,
    shown: o.hub ? `${o.hub.name}/packages/${o.name}` : done.folder,
  };
}

/** Install it for me now: `package install --from` the made folder, recorded from the hub when it was made in it. How
 *  many add-ons it installed; a refusal throws the CLI's words. */
export async function installMade(run: Run, folder: string, hub: string | null): Promise<number> {
  const r = await run(["package", "install", "--from", folder, ...(hub ? ["--hub", hub] : [])]);
  return Array.isArray(r?.installed) ? r.installed.length : 0;
}
