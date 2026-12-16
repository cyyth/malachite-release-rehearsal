// A note's cells, as the server and the page both find them: a fenced block in a runtime's language, known by the
// hash of its language and code. The server hashes with node:crypto, the page with the kit (client/cellHash.ts).
import { split } from "./frontmatter.ts";
import { LANGS, type Lang } from "./langs.ts";
import type { Cell, Run } from "./types.ts";

/** The fenced block that opens at `lines[i]`, if one does: its info word (the language) and the line that closes it,
 *  `lines.length` when none does. Only a bare fence of the same character closes. */
export function fenceAt(lines: string[], i: number): { info: string; close: number } | null {
  const open = /^(`{3,}|~{3,})\s*([\w+-]*)/.exec(lines[i]);
  if (!open) return null;
  let close = i + 1;
  while (close < lines.length && !(/^(`{3,}|~{3,})\s*$/.test(lines[close]) && lines[close][0] === open[1][0])) close++;
  return { info: open[2], close };
}

/** What a cell's hash is taken over. A run card's has its file's path too: two files of the same text keep their
 *  own outputs. */
export const cellHashInput = (lang: Lang, code: string, file?: string) =>
  file ? `${lang}\n${file}\n${code}` : `${lang}\n${code}`;

/** The cell around `pos` in a note's whole text: its language, code and line in the body, else null (outside any
 *  fenced block, or in one of no runtime's language). */
export function cellAt(text: string, pos: number): { lang: Lang; code: string; line: number } | null {
  const front = text.length - split(text).body.length,
    lines = text.slice(front).split("\n");
  let at = front;
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceAt(lines, i);
    if (!fence) {
      at += lines[i].length + 1;
      continue;
    }
    const j = fence.close;
    let end = at;
    for (let k = i; k < j; k++) end += lines[k].length + 1;
    const lang = LANGS[fence.info.toLowerCase()];
    if (pos >= at && pos <= end + (lines[j]?.length ?? 0))
      return lang ? { lang, code: lines.slice(i + 1, j).join("\n"), line: i } : null;
    at = end + (j < lines.length ? lines[j].length + 1 : 0);
    i = j;
  }
  return null;
}

/** A run card's state: a run of its file as it is (fresh), of an older text of it (stale), none, or failed; `good`, under
 *  a failed or a running one, the last run that worked (the server keeps it). */
export function cardState(
  cell: Cell,
  runs: Record<string, Run>,
  saved: Record<string, Run>,
): { run?: Run; good?: Run; state: "fresh" | "stale" | "never" | "error" | "busy" } {
  const live = runs[cell.hash],
    run = (live?.state === "skipped" && saved[cell.hash]) || live || saved[cell.hash]; // a Run all that skipped it: what it had
  const mine = [...Object.values(runs), ...Object.values(saved)]
    .filter((r) => r !== run && r.file === cell.file)
    .sort((a, b) => (b.ran ?? "").localeCompare(a.ran ?? ""));
  const good = mine.find((r) => r.state === "done");
  if (run?.state === "running" || run?.state === "queued") return { run, good, state: "busy" };
  if (run && run.state !== "skipped")
    return run.state === "failed" ? { run, good, state: "error" } : { run, state: "fresh" };
  const old = mine.find((r) => r.state === "done" || r.state === "failed");
  return old ? { run: old, state: "stale" } : run ? { run, state: "never" } : { state: "never" };
}
