// The time a cell ran, in a page the reader draws (malachite#373). The page is made on a server, which doesn't know the
// reader's zone, so it writes the time in UTC and says so (`2026-12-09 21:32 UTC`), as a <time> that keeps the instant;
// the reader's script (client/reader/localTime.ts) then writes it in the reader's own zone. A page read without script
// keeps the UTC it labels.

/** `ran` (an ISO instant) as a `<time class="ran">`: its date and time in UTC, or only its clock (`clock`) as a run
 *  card's state does; `fallback` when `ran` is no time. */
export function ranTime(ran: string | undefined, clock = false, fallback = ""): string {
  const d = ran ? new Date(ran) : null;
  if (!d || Number.isNaN(d.getTime())) return fallback;
  const iso = d.toISOString();
  const text = clock ? iso.slice(11, 16) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  return `<time class="ran" datetime="${iso}"${clock ? ' data-clock=""' : ""}>${text} UTC</time>`;
}

/** An instant in the viewer's zone: `2026-12-09 22:32 CET`, or `22:32` for a clock. */
export function localRan(iso: string, clock: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (clock) return time;
  const zone = new Intl.DateTimeFormat("en", { timeZoneName: "short" })
    .formatToParts(d)
    .find((x) => x.type === "timeZoneName");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}${zone ? ` ${zone.value}` : ""}`;
}
