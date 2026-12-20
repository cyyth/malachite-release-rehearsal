// The hub's links as the graph's edges: what the Graph page and the Links card's local graph draw.
import type { Item } from "../shared/types.ts";
import { mdTarget } from "../shared/reader/paths.ts";
import { isFiltered, itemsOf, type View } from "./viewFiles.ts";

export type Link = { from: string; to: string; count?: number };

/** Every resolved link in the hub, as edges: `[[ ]]` links as `resolve` finds them, Markdown links and images by
 *  their path from the note's folder (exactly, or that path's note). A note that names a file twice (`[[x]]` and
 *  `[t](x.md)`) is one edge (QA N1). */
export function hubLinks(items: Item[], resolve: (l: string) => string | null): Link[] {
  const out: Link[] = [],
    has = new Set(items.map((i) => i.path)),
    seen = new Map<string, number>();
  const add = (from: string, to: string | null) => {
    if (!to || to === from) return;
    const key = `${from}\n${to}`,
      at = seen.get(key);
    if (at !== undefined) {
      out[at]!.count = (out[at]!.count ?? 1) + 1;
    } else {
      seen.set(key, out.length);
      out.push({ from, to });
    }
  };
  for (const it of items) {
    for (const l of it.linkOccurrences ?? it.links) add(it.path, resolve(l));
    for (const l of it.mdLinkOccurrences ?? it.mdLinks ?? []) {
      const t = mdTarget(it.path, l);
      add(it.path, has.has(t) ? t : has.has(`${t}.md`) ? `${t}.md` : null);
    }
  }
  return out;
}

/** What the Graph page draws: with no filter set, the whole hub (every note, and every file a note links to); with
 *  the view's filter, only the notes it matches (`itemsOf`, the board's own function) and the links among them. */
export function viewGraph(items: Item[], links: Link[], view: View | undefined): { nodes: string[]; links: Link[] } {
  if (!view || !isFiltered(view)) {
    const notes = items.filter((i) => i.type === "md").map((i) => i.path);
    return { nodes: [...new Set([...notes, ...links.map((l) => l.to)])], links };
  }
  const shown = new Set(itemsOf(items, view).map((i) => i.path));
  return { nodes: [...shown], links: links.filter((l) => shown.has(l.from) && shown.has(l.to)) };
}
