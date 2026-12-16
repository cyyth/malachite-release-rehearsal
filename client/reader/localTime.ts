// A page's `<time class="ran">` (shared/reader/ranTime.ts: a cell's ran time, written in UTC and labelled) in the reader's
// own zone, with its zone's name for a date and time (a clock, as the editor shows it, has none).
import { useLayoutEffect, type RefObject } from "react";
import { localRan } from "../../shared/reader/ranTime.ts";

/** Writes each `time.ran` under `root` in the local zone. */
export function localTimes(root: ParentNode) {
  for (const t of root.querySelectorAll<HTMLTimeElement>("time.ran[datetime]")) {
    const text = localRan(t.dateTime, t.hasAttribute("data-clock"));
    if (text) t.textContent = text;
  }
}

/** `localTimes` on the page `ref` holds, each time its HTML (`html`) changes. */
export function useLocalTimes(ref: RefObject<HTMLElement | null>, html: string) {
  useLayoutEffect(() => {
    if (ref.current) localTimes(ref.current);
  }, [ref, html]);
}
