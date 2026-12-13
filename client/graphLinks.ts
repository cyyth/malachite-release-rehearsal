// The hub's links as the graph's edges: what the Graph page and the Links card's local graph draw.
import type { Item } from "../shared/types.ts";
import { mdTarget } from "../shared/reader/paths.ts";

export type Link = { from: string; to: string };

/** Every resolved link in the hub, as edges: `[[ ]]` links as `resolve` finds them, Markdown links and images by
 *  their path from the note's folder (exactly, or that path's note). A note that names a file twice (`[[x]]` and
 *  `[t](x.md)`) is one edge (QA N1). */
export function hubLinks(items: Item[], resolve: (l: string) => string | null): Link[] {
  const out: Link[] = [],
    has = new Set(items.map((i) => i.path)),
    seen = new Set<string>();
  const add = (from: string, to: string | null) => {
    if (to && to !== from && !seen.has(`${from}\n${to}`)) {
      seen.add(`${from}\n${to}`);
      out.push({ from, to });
    }
  };
  for (const it of items) {
    for (const l of it.links) add(it.path, resolve(l));
    for (const l of it.mdLinks ?? []) {
      const t = mdTarget(it.path, l);
      add(it.path, has.has(t) ? t : has.has(`${t}.md`) ? `${t}.md` : null);
    }
  }
  return out;
}
