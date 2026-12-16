// A lock between processes, for work that must not run twice at once on one folder or file (two servers opening one
// hub: Git's `init` and its index.lock, the line added to a .gitignore). `mkdir` is atomic everywhere; the folder holds
// the owner's pid, so a lock left by a process that died (or one older than STALE_MS) is taken over. The code that
// holds it is synchronous, like the Git calls it guards, so a process waits with Atomics.wait.
import fs from "node:fs";
import path from "node:path";
import { diskFull } from "./disk.ts";

const STALE_MS = 120_000;
const held = new Map<string, number>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function stale(dir: string): boolean {
  try {
    const age = Date.now() - fs.statSync(dir).mtimeMs;
    if (age > STALE_MS) return true;
    const pid = Number.parseInt(fs.readFileSync(path.join(dir, "pid"), "utf8"), 10);
    // no pid yet: its owner is between mkdir and writing it (a few ms)
    return Number.isInteger(pid) && pid !== process.pid && !alive(pid);
  } catch {
    return false; // gone meanwhile, or not yet written
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Runs `fn` while holding the lock `dir` (a path that does not exist yet; its parent is made). Held again by the same
 *  process, it is not waited for twice. On a disk with no room for the lock, `fn` runs without it: a note is saved
 *  though the settings disk is full (malachite#535). */
export function withLock<T>(dir: string, fn: () => T): T {
  const n = held.get(dir) ?? 0;
  if (n) {
    held.set(dir, n + 1);
    try {
      return fn();
    } finally {
      held.set(dir, n);
    }
  }
  // before the loop: where the parent's path is a file this throws EEXIST too, which below means a held lock
  try {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
  } catch (e) {
    if (diskFull(e)) return fn();
    throw e;
  }
  for (let wait = 5; ; wait = Math.min(wait * 2, 50)) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e) {
      if (diskFull(e)) return fn();
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (stale(dir)) fs.rmSync(dir, { recursive: true, force: true });
      else sleep(wait);
    }
  }
  try {
    fs.writeFileSync(path.join(dir, "pid"), String(process.pid));
  } catch {
    /* a lock without its pid is still a lock: it ages out */
  }
  held.set(dir, 1);
  try {
    return fn();
  } finally {
    held.delete(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
