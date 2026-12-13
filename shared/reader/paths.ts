// A link's path in the hub, as the page and the reader both read it: decoded, `..` folded, and where a link to a
// file not written yet would make it.

/** A link's path decoded (`%20`, `%23` too); one that doesn't decode (a stray `%`: `results-50%.csv`) as written, never
 *  thrown (it blanked the page). Every link the page reads is decoded here. */
export const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
/** a/b/../c → a/c */
export const normal = (p: string) =>
  p
    .split("/")
    .reduce<string[]>((o, s) => (s === ".." ? o.slice(0, -1) : s && s !== "." ? [...o, s] : o), [])
    .join("/");
/** The hub path a Markdown link's or image's path (decoded) names from the note `here`, as the renderer reads it. */
export const mdTarget = (here: string, p: string) => normal(dirOf(here) + p);
/** The folder of a hub path, with its trailing `/`; "" at the root. */
export const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "");

/** Where a link from the note `here` makes its file: `[[name]]` a note beside it (`name.md`), `[[models/plant.jl]]`
 *  that path from the hub's root (as the hub resolves it first), `[text](path)` and `![](path)` the path from the note's folder. */
export function createPath(target: string, wiki: boolean, here: string): string {
  const t = target.trim().replace(/\\/g, "/");
  if (!wiki) return normal(dirOf(here) + decoded(t));
  const named = /\.\w+$/.test(t) ? t : `${t}.md`; // a type on its last name: \w never crosses a /
  return normal(t.includes("/") ? named : dirOf(here) + named);
}
