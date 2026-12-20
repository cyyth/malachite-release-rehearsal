// Who a request is from, for what the hub keeps of it: its log, its versions, a new note's author. Only someone signed in
// to a shared hub (share.ts) has a name of their own here; anything else is the hub's author, as ever. It follows the
// request through what it starts (a cell's run), so nothing has to hand it on. And what they may not change goes with
// them: a route that writes more files than it is given asks here for each.
import { AsyncLocalStorage } from "node:async_hooks";

/** `name`: as they typed it at sign-in, anyone's text. `guest`: their sign-in's id, so that someone who signs in under
 *  another's name, or the hub's author's, can be told apart. */
export type Who = { name: string; guest: string; color?: number };
/** Throws when they may not change the file or folder `rel` (`move`: nor what is under it). */
export type Check = (rel: string, how: "write" | "move") => void;

const now = new AsyncLocalStorage<{ who: Who; check: Check; julia?: () => boolean }>();
/** Present only for an explicitly authorised request through the hub gateway. */
export const juliaPermit = () => now.getStore()?.julia;
export const actAs = <T>(who: Who, check: Check, run: () => T, julia?: () => boolean): T =>
  now.run({ who, check, julia }, run);
/** A delayed save by the hub's author may run inside another person's request. */
export const asAuthor = <T>(run: () => T): T => now.exit(run);
/** Who acts now; undefined: the hub's author. */
export const whoActs = (): Who | undefined => now.getStore()?.who;
/** Refuses a change of `rel` that who acts now may not make. The hub's author may make every one. */
export const checkWho: Check = (rel, how) => now.getStore()?.check(rel, how);
/** Whether who acts now may change `rel`, for what is left as it is when they may not. */
export function mayWrite(rel: string): boolean {
  try {
    checkWho(rel, "write");
    return true;
  } catch {
    return false;
  }
}
