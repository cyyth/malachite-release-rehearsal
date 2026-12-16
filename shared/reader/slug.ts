// A heading's id from its words. Malachite's own (`slug`): lower case, letters and digits, `-` between ("Read-only
// projects: examples (pb#85)" → read-only-projects-examples-pb-85); and GitHub's (`githubSlug`), which a link written
// for GitHub (docs/apps.md#read-only-projects-examples-pb85) names: lower case, its punctuation dropped, spaces made
// `-`. A page answers to both. Pure, and the same in Node and the page.

/** A heading's id from its words: lower case, letters and digits, `-` between ("Wiring a station" → wiring-a-station). */
export const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "section";

/** The id GitHub gives a heading: lower case, everything but letters, digits, `-`, `_` and spaces dropped, spaces
 *  made `-` ("Read-only projects: examples (pb#85)" → read-only-projects-examples-pb85). "" for a heading of none. */
export const githubSlug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** The ids of a page's headings, in order (`own`: an id a heading already has, a message section's help id, kept as it
 *  is). First every heading gets its own id, the ones that have none from their words, a second "Ports" `ports-2`, so
 *  a heading's id never depends on the aliases; then each heading gets GitHub's id when that differs from its own and
 *  no heading has taken it (a second "Ports" is `ports-1` there; if a heading "Ports 1" has that id, it is not an
 *  alias). `ids[i]` and `aliases[i]` ("" for none) are the heading `i`'s. One rule for the export's pages and for
 *  another guide's export that `--check` reads. */
export function anchorIds(headings: readonly { text: string; own?: string }[]): { ids: string[]; aliases: string[] } {
  const taken = new Set<string>();
  const ids = headings.map((h) => {
    let id = h.own ?? slug(h.text);
    for (let n = 2; h.own === undefined && taken.has(id); n++) id = `${slug(h.text)}-${n}`;
    taken.add(id);
    return id;
  });
  const github = new Map<string, number>();
  const aliases = headings.map((h, i) => {
    if (h.own !== undefined) return "";
    const base = githubSlug(h.text),
      seen = github.get(base) ?? 0;
    github.set(base, seen + 1);
    const gid = base && seen ? `${base}-${seen}` : base;
    if (!gid || gid === ids[i] || taken.has(gid)) return "";
    taken.add(gid);
    return gid;
  });
  return { ids, aliases };
}
