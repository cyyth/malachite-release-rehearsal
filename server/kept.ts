// What is written over is in a version first, or nothing is written: what Keep mine, Restore and a save in a shared hub
// (edits.ts) promise, checked. A version may not be there for want of room on the settings' disk, without Git, or for a
// file the versions leave out.
import fs from "node:fs";
import path from "node:path";
import { diskFull } from "./disk.ts";
import type { History } from "./history.ts";
import { type Hub, HubError } from "./hub.ts";
import { whoActs } from "./who.ts";
import { say } from "../shared/messages.ts";

/** The refusal: nothing was written over `rel`, and why no version has it as it is. `e`: why one couldn't be made. */
export function notKept(rel: string, history: History, e?: unknown): HubError {
  const full = history.full || (e !== undefined && diskFull(e));
  const why = full
    ? `the disk of ${whoActs() ? "the computer that shares this hub" : "your settings"} is full`
    : !history.ok
      ? "this hub keeps no versions"
      : e === undefined
        ? "its versions leave this file out"
        : "Malachite couldn't make one";
  return new HubError(say("malachite.msg.not-written-over", { path: rel || "the hub", why }), full ? 507 : 409);
}

/** Whether the last version has a file as it is on disk now. */
export function kept(history: History): (rel: string) => boolean {
  if (!history.ok) return () => false;
  const changed = new Set(history.changed().map((c) => c.rel));
  return (rel) => !changed.has(rel) && history.last(rel) !== null;
}

/** A file on disk that restoring `rel` as it was in a version would write over, or take away, though no version has it
 *  as it is now; undefined: none. */
export async function unkept(hub: Hub, history: History, id: string, rel: string): Promise<string | undefined> {
  const has = kept(history);
  for (const f of await history.diffSummary(id, rel || undefined)) {
    if (f.status === "added") continue; // not in the version: it stays
    const parts = f.path.split("/");
    for (let n = 1; n <= parts.length; n++) {
      const p = parts.slice(0, n).join("/"),
        st = fs.lstatSync(path.join(hub.root, p), { throwIfNoEntry: false });
      if (!st) break;
      const last = n === parts.length;
      if (st.isDirectory() && !last) continue;
      // a folder where the version has a file goes with all that is in it
      const lost = (st.isDirectory() ? under(hub.root, p) : [p]).find((x) => !has(x));
      if (lost && !(last && st.isFile() && (await history.show(id, p)) === read(path.join(hub.root, p)))) return lost;
      break;
    }
  }
}
const under = (root: string, dir: string): string[] =>
  fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() ? under(root, `${dir}/${d.name}`) : [`${dir}/${d.name}`]));
const read = (abs: string) => {
  try {
    return fs.readFileSync(abs, "utf8");
  } catch {
    return undefined;
  }
};
