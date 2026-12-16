// Two texts typed from one (malachite#523): merged in their lines, as a Git merge is, except that two lines next to
// each other, one changed on each side, are two places. Pure: the draft (useDraft.ts) and Edit source use it.

/** A change to `a`'s items `from..to` (to excluded): put `with` there. */
export type Hunk<T> = { from: number; to: number; with: T[] };

/** How many differing items are looked through before the rest is taken as one change. */
const MOST = 4000;

/** What makes `a` into `b`, in order: Myers' diff over the items, `same` telling two apart. */
export function diff<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean = Object.is): Hunk<T>[] {
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && same(a[start], b[start])) start++;
  while (endA > start && endB > start && same(a[endA - 1], b[endB - 1])) endA--, endB--;
  const n = endA - start,
    m = endB - start;
  if (!n && !m) return [];
  const whole = [{ from: start, to: endA, with: b.slice(start, endB) }];
  if (!n || !m) return whole;
  // v[k]: how far along `a` the furthest path on diagonal k (x - y) has come; `trace[d]` v as it was before step d
  const max = Math.min(n + m, MOST),
    v = new Int32Array(2 * max + 2),
    trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(max - d, max + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && same(a[start + x], b[start + y])) x++, y++;
      v[max + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return whole;
  // back from the end: each step's one removed or added item, joined to the one after it when they touch
  const out: Hunk<T>[] = [];
  let x = n,
    y = m;
  for (let d = found; d > 0; d--) {
    const was = trace[d],
      at = (k: number) => was[k + d];
    const k = x - y,
      down = k === -d || (k !== d && at(k - 1) < at(k + 1)),
      px = at(down ? k + 1 : k - 1),
      py = px - (down ? k + 1 : k - 1);
    const from = start + px,
      to = from + (down ? 0 : 1),
      add = down ? [b[start + py]] : [];
    const next = out[0];
    if (next && next.from === to) out[0] = { from, to: next.to, with: [...add, ...next.with] };
    else out.unshift({ from, to, with: add });
    x = px;
    y = py;
  }
  return out;
}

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
