// A link to a file that isn't written yet: where Create puts it, and a note's links that could be
// created (Note › Create all missing). The starters themselves are the server's (shared/starters.ts).
import { createPath, decoded, dirOf } from "../shared/reader/paths.ts";
import { startable } from "../shared/starters.ts";
import { wikiLink } from "../shared/wikilink.ts";

export { createPath, decoded, startable };
/** Where a Create “name” from an embed picker makes its file (as `![[name]]` finds it, `createPath`), or null: no
 *  name, one with # | [ ] ^ (a wikilink's syntax), a path that climbs above the hub's root (`..` is never clamped to
 *  it), or a file Malachite doesn't start. */
export function createIn(name: string, here: string): string | null {
  const t = name.trim().replace(/\\/g, "/");
  if (!t || /[#|[\]^]/.test(t)) return null; // ![[a#b]] would read as a's section b: no name a wikilink reads otherwise
  let depth = 0;
  for (const s of (t.includes("/") ? t : dirOf(here) + t).split("/")) {
    if (s === "..") {
      if (--depth < 0) return null;
    } else if (s && s !== ".") depth++;
  }
  const p = createPath(t, true, here);
  return p && startable(p) ? p : null;
}

/** The links of a note's body that name no file yet and that Create can start, as the paths it would make (once
 *  each, in order); links in code are not links. `resolve`: a wikilink's target, or a path, to its hub path. */
export function missingIn(body: string, here: string, resolve: (link: string) => string | null): string[] {
  const out = new Set<string>();
  // code is not links, but a toctree block's lines are (the reader's contents)
  const text = body
    .replace(/^(`{3,}|~{3,})([^\n]*)\n[\s\S]*?^\1\s*$/gm, (m, _f, info: string) =>
      /^\s*toctree\s*$/i.test(info) ? m : "",
    )
    .replace(/`[^`\n]*`/g, "");
  for (const m of text.matchAll(
    new RegExp(`${wikiLink().source}|!?\\[[^\\]]*\\]\\(<?([^)\\s>]+)>?(?:\\s+"[^"]*")?\\)`, "g"),
  )) {
    const wiki = m[2] !== undefined,
      target = (m[2] ?? m[5]).trim();
    if (!wiki && (/^[a-z][\w+.-]*:/i.test(target) || target.startsWith("#"))) continue; // a web address, a heading
    const p = createPath(target, wiki, here);
    if (/^(\.malachite|~)(\/|$)/.test(p)) continue; // the hub's own, a home path: never Malachite's to make
    if (startable(p) && !(wiki ? resolve(target) : resolve(p))) out.add(p);
  }
  return [...out];
}

/** New file's types: Malachite's own, and those of the apps installed beside it (their files open there). Never
 *  Simplicial's .psf or .pst: a flow or a station is made in Simplicial on its station, not empty here. */
export function newFileTypes(apps: readonly { name: string }[]): { value: string; label: string }[] {
  const has = (name: string) => apps.some((a) => a.name === name);
  return [
    { value: ".md", label: "Note" },
    { value: ".diagram.svg", label: "Diagram" },
    { value: ".csv", label: "Table (.csv)" },
    { value: ".py", label: "Python (.py)" },
    ...(has("julix") ? [{ value: ".jl", label: "Julia (.jl), Julix" }] : []),
    ...(has("articula") ? [{ value: ".mo", label: "Modelica model (.mo), Articula" }] : []),
  ];
}

/** Where New file puts `name` of type `ext` in `dir`: the name as typed (its own end dropped if it is the type's). */
export function newFilePath(dir: string, name: string, ext: string): string {
  const base = name.trim().replace(/[/\\]/g, "-");
  const file = base.toLowerCase().endsWith(ext) ? base : `${base}${ext}`;
  return dir ? `${dir}/${file}` : file;
}
