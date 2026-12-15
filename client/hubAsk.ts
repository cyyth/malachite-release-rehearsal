// The words of a hub's packages as it opens (the server's side is hubPackages.ts):
// the question for a hub that isn't yours, a row per
// package with what it adds and "unverified" (it comes from the hub's folder, not an index), a toolkit's native-code
// line, Trust this hub; and the toasts for what installed, a clash that changed nothing, and a refusal.
import { say, type Said } from "../shared/messages.ts";

export type Ask = {
  name: string;
  version: string;
  update: boolean;
  adds: string;
  native: boolean;
  ticked: boolean;
  folder?: string;
};
export type Installed = { name: string; version: string; update: boolean; addons: number };

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The question's words: `picked` are the names ticked now. */
export function askLines(hub: string, author: string, ask: Ask[], picked: string[]) {
  const n = ask.filter((a) => picked.includes(a.name)).length;
  return {
    title: `${hub} brings ${count(ask.length, "package")}`,
    text: `This hub was made ${author ? `by ${author}` : "elsewhere"}. Its packages install for you, like any package, and stay after the hub closes. They come from the hub's folder, not an index, so nobody has checked them.`,
    rows: ask.map((a) => ({
      name: a.name,
      head: `${a.name} ${a.version}`,
      sub: `${a.folder ?? `packages/${a.name}`} · ${a.adds ? `${a.adds} · ` : ""}unverified`,
    })),
    native: ask.some((a) => a.native)
      ? `A toolkit is native code: it is built and runs on this computer with your rights. Install it only if you trust ${author || "who made this hub"}.`
      : undefined,
    trust: "Trust this hub: install and update its packages without asking",
    foot: "The hub opens either way.",
    skip: "Open without them",
    go: n ? `Install ${n} and open` : "Open",
  };
}

/** Where a package you have came from, in words: its source as the record says it. */
export function fromWords(from: string | null): string {
  if (!from) return "elsewhere";
  if (from.startsWith("git:"))
    return `git (${from
      .slice(4)
      .replace(/^https?:\/\//, "")
      .replace(/\.git$/, "")})`;
  if (from.startsWith("index:")) return `the index ${from.slice(6)}`;
  return from;
}

/** The toasts, as the catalogue says them (shared/messages.ts): the page shows them with `news`. */
export const installedToast = (hub: string, x: Installed): Said =>
  x.update
    ? say("malachite.msg.hub-package-updated", {
        name: x.name,
        version: x.version,
        hub,
        addons: count(x.addons, "app package"),
      })
    : say("malachite.msg.hub-package-installed", {
        name: x.name,
        version: x.version,
        hub,
        addons: count(x.addons, "app package"),
      });

export const clashToast = (hub: string, x: { name: string; have: string | null; from: string | null }): Said =>
  say("malachite.msg.hub-package-clash", {
    name: x.name,
    hub,
    have: `${x.name}${x.have ? ` ${x.have}` : ""}`,
    from: fromWords(x.from),
  });

/** A refusal in the CLI's words, without its "paperboat package install:" lead-in. */
export const failedToast = (hub: string, x: { name: string; version: string; why: string }): Said =>
  say("malachite.msg.hub-package-failed", {
    name: x.name,
    version: x.version,
    hub,
    error: x.why.replace(/^paperboat [\w-]+ [\w-]+: /, "").trim(),
  });

/** The hub's [packages] that `paperboat package check` can't read (a range it doesn't take): said, in its
 *  words, rather than nothing at all, since none of the hub's needs can be checked then. A CLI with no package
 *  command (older than hub packages) says "no command 'package'": that is the CLI's age, not the list (#386). */
export const unreadToast = (hub: string, e: unknown): Said => {
  const error = String((e as Error)?.message ?? e)
    .replace(/^paperboat [\w-]+ [\w-]+: /, "")
    .trim();
  const old = /no command '[^']*'/.exec(error);
  return old
    ? say("malachite.msg.hub-packages-old-cli", { hub, error: old[0] })
    : say("malachite.msg.hub-packages-unreadable", { hub, error });
};

/** What removing a hub from your list offers: the server's broughtBy. */
export type Brought = { remove: { name: string; version: string }[]; stays: { name: string; why: string }[] };
export function removeLines(hub: string, b: Brought) {
  return {
    title: `Remove ${hub} from your hubs?`,
    text: "Its folder stays on disk; only Malachite's list forgets it.",
    rows: b.remove.map((p) => ({
      name: p.name,
      head: `Also remove ${p.name} ${p.version}`,
      sub: "only this hub brought it; nothing else you have needs it",
    })),
    stays: b.stays.map((s) => `${s.name} stays: ${s.why}.`),
    go: "Remove",
  };
}
