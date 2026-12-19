// Who is signed in to a hub shared with `--share` (share.ts), and who of them has it open now: one `Person` per sign-in,
// with the name they typed and their open pages' event streams. Kept in memory only: a restart signs everybody out.
import { randomBytes } from "node:crypto";
import type http from "node:http";
import { broadcast } from "./responses.ts";
import { sha } from "./shareCode.ts";

export const SESSION_MS = 7 * 86400_000;
const NAME_MAX = 60;

/** Someone signed in. `name` is whatever they typed, anyone's text: escape it wherever it is shown. */
export type Person = {
  /** For others to know them by: says nothing of their cookie. */
  id: string;
  color?: number;
  name: string;
  /** When the sign-in ends, and the developer code it was made with (a new code ends it). */
  until: number;
  code: string;
  /** The event streams (`/events`) of their open pages; none: not connected now. */
  streams: Set<http.ServerResponse>;
};

/** A name as typed, on one line and not endless, without what doesn't show or turns text around, nor the < and > that
 *  Git takes out of an author; "": none (a name has a letter or a digit). */
export const personName = (typed: string) => {
  const name = [
    ...typed
      .normalize("NFC")
      .replace(/[\p{C}\p{Zl}\p{Zp}<>]/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, NAME_MAX)
    .join("")
    .trim();
  return /[\p{L}\p{N}]/u.test(name) ? name : "";
};

export class People {
  readonly gateway = new Map<string, Person>();
  private by = new Map<string, Person>(); // by their token's hash: the token itself is only in their cookie
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Signs someone in; the token for their cookie. */
  add(name: string, code: string): string {
    const token = randomBytes(32).toString("base64url");
    this.by.set(sha(token).toString("hex"), {
      id: randomBytes(9).toString("base64url"),
      name,
      until: this.now() + SESSION_MS,
      code,
      streams: new Set(),
    });
    return token;
  }

  /** Whose token it is, while their sign-in holds: made with `code`, the hub's now, and not over. */
  find(token: string, code: string | null): Person | null {
    const p = this.by.get(sha(token).toString("hex"));
    return p && p.until > this.now() && p.code === code ? p : null;
  }

  /** Who has the hub open now. */
  connected(): Person[] {
    return [...this.by.values(), ...this.gateway.values()].filter((p) => p.streams.size);
  }

  /** The sign-ins that are over (their time, or another code than `code`), taken out. */
  ended(code: string | null): Person[] {
    const over = [...this.by].filter(([, p]) => p.code !== code || p.until <= this.now());
    for (const [k] of over) this.by.delete(k);
    return over.map(([, p]) => p);
  }

  /** Says `e` on the streams of `to`. */
  tell(to: Iterable<Person>, e: Record<string, unknown>) {
    const s = `data: ${JSON.stringify(e)}\n\n`;
    for (const p of to) broadcast(p.streams, s);
  }
}
