// Search in Malachite reader (Ctrl K), in Read mode and over a site export alike: the pages' titles and headings as the
// kit's Search lists them, then the pages whose words hold what is typed (search.json's, SearchPage).
import type { SearchItem } from "@paperboatlab/ui";
import type { SearchPage } from "../../shared/reader/book.ts";

/** The titles and headings of the pages, each going to its page, a heading to its place on it (`go(page, "#id")`). */
export function searchItems(
  words: readonly SearchPage[] | null,
  go: (page: string, hash?: string) => void,
): SearchItem[] {
  return (words ?? []).flatMap((p) => [
    { id: p.page, label: p.title, group: "Pages", icon: "file" as const, run: () => go(p.page) },
    ...p.headings.map((h, i) => ({
      id: `${p.page}#${i}`,
      label: h,
      group: "Headings",
      detail: p.title,
      run: () => (p.ids?.[i] ? go(p.page, `#${encodeURIComponent(p.ids[i])}`) : go(p.page)),
    })),
  ]);
}

/** The pages whose words hold `q` (two letters at least), with the words around it. */
export function inTextItems(words: readonly SearchPage[] | null, q: string, go: (page: string) => void): SearchItem[] {
  const t = q.trim().toLowerCase();
  if (t.length < 2 || !words) return [];
  return words
    .filter((p) => p.text.toLowerCase().includes(t))
    .slice(0, 12)
    .map((p) => {
      const at = p.text.toLowerCase().indexOf(t);
      return {
        id: `${p.page}:text`,
        label: p.title,
        group: "In the text",
        detail: `…${p.text.slice(Math.max(0, at - 30), at + t.length + 40)}…`,
        run: () => go(p.page),
      };
    });
}
