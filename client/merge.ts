// Two texts typed from one (malachite#523): merged in their lines, as a Git merge is, except that two lines next to
// each other, one changed on each side, are two places. Pure: the draft (useDraft.ts) and Edit source use it.

import { diff, type Hunk } from "../shared/diff.ts";

export { diff, type Hunk };

/** Whether two changes to one text are to the same place: their items overlap, or both put something at one spot. */
const clash = <T>(p: Hunk<T>, q: Hunk<T>) =>
  (p.from < q.to && q.from < p.to) || (p.from === p.to && q.from === q.to && p.from === q.from);

const equal = (p: Hunk<string>, q: Hunk<string>) =>
  p.from === q.from && p.to === q.to && p.with.length === q.with.length && p.with.every((l, i) => l === q.with[i]);

const linesOf = (s: string) => s.split(/\r\n|\n|\r/);

/** `mine` and `theirs`, both made from `base`, as one text: each side's changes. Where both changed the same lines,
 *  `text` has mine there and `clashes` counts it. Lines end as `mine` ends them. */
export function merge3(base: string, mine: string, theirs: string): { text: string; clashes: number } {
  if (mine === base || mine === theirs) return { text: theirs, clashes: 0 };
  if (theirs === base) return { text: mine, clashes: 0 };
  const lines = linesOf(base),
    ours = diff(lines, linesOf(mine)),
    others = diff(lines, linesOf(theirs));
  let clashes = 0;
  const take = [...ours];
  for (const t of others) {
    if (ours.some((o) => equal(o, t))) continue; // the same change on both sides: once
    if (ours.some((o) => clash(o, t))) clashes++;
    else take.push(t);
  }
  // in the text's order; an insertion before a replacement that starts where it stands
  take.sort((p, q) => p.from - q.from || p.to - q.to);
  const out: string[] = [];
  let at = 0;
  for (const h of take) {
    out.push(...lines.slice(at, h.from), ...h.with);
    at = h.to;
  }
  out.push(...lines.slice(at));
  return { text: out.join(mine.includes("\r\n") ? "\r\n" : "\n"), clashes };
}
