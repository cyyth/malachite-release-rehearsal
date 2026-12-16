// The developer code of a hub shared with `--share` (share.ts): where it is kept, how it is made, and how long who typed
// a wrong one waits. It is in Malachite's own folder in Paperboat's home, for the user's eyes only, never in the hub.
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { paperboatHome } from "./hub.ts";

export const sha = (s: string) => createHash("sha256").update(s).digest();
export const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789"; // none that reads as another (i l o 0 1)
const CODE = new RegExp(`^[${LETTERS}]{25}$`); // 123 bits
/** A code as typed: its case, dashes and spaces don't matter. */
const bare = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Where the hub's code is: Malachite's own folder in Paperboat's home, by the hub's folder (an id can be copied). */
export const codeFile = (root: string) =>
  path.join(paperboatHome(), "malachite", "share", `${sha(real(root)).toString("hex").slice(0, 24)}.code`);

/** The hub's code, or null when there is none (or the file isn't one: nobody signs in with that). */
export function readCode(root: string): string | null {
  try {
    const f = codeFile(root);
    if (!fs.lstatSync(f).isFile()) return null;
    const code = bare(fs.readFileSync(f, "utf8"));
    return CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** A new code for the hub, for the user's eyes only. Whoever signed in with the one before is signed out, by a server
 *  that runs now too: it reads the file. */
export function newCode(root: string): string {
  const code = Array.from({ length: 25 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  const f = codeFile(root),
    tmp = `${f}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(f), 0o700);
  fs.rmSync(tmp, { force: true });
  try {
    fs.writeFileSync(tmp, `${code.match(/.{5}/g)!.join("-")}\n`, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return code;
}

/** The hub's code, made the first time. One that others on this computer could read is replaced. */
export function ensureCode(root: string): string {
  const code = readCode(root);
  return code && (process.platform === "win32" || !(fs.statSync(codeFile(root)).mode & 0o077)) ? code : newCode(root);
}
export const spoken = (code: string) => code.match(/.{5}/g)!.join("-");

/** Whether `typed` is the hub's code `code`, in the same time whichever letters are wrong. */
export const isCode = (typed: string, code: string | null) => !!code && timingSafeEqual(sha(bare(typed)), sha(code));

// ── wrong tries ──

/** Who typed a wrong code waits before the next try: 1, 2, 4, 8 seconds, then minutes (1, 2, 4, 8, 15). A try before
 *  that isn't looked at, right or not, so tries sent all at once are one try. */
export class Tries {
  private by = new Map<string, { wrong: number; until: number }>();
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  /** The seconds left to wait; 0: a try is looked at. */
  wait(who: string): number {
    return Math.max(0, Math.ceil(((this.by.get(who)?.until ?? 0) - this.now()) / 1000));
  }
  wrong(who: string) {
    const t = this.by.get(who),
      n = t && this.now() - t.until < 3600_000 ? t.wrong + 1 : 1;
    this.by.delete(who); // last in the map again
    this.by.set(who, {
      wrong: n,
      until: this.now() + (n < 5 ? 1000 * 2 ** (n - 1) : 60_000 * Math.min(15, 2 ** (n - 5))),
    });
    for (const k of this.by.keys()) {
      if (this.by.size <= 4096) break; // an address per try fills no memory
      this.by.delete(k);
    }
  }
  right(who: string) {
    this.by.delete(who);
  }
}
