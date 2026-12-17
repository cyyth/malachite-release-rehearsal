// The connections to a hub shared with `--share` (share.ts): a limit for each computer, so one never takes the room of
// the others.
import net from "node:net";

/** Connections at once from one address. A browser opens six to a host, the event streams of its windows among them;
 *  several people behind one address (a tunnel) share this. */
export const EACH = 64;
/** How long a connection may stay that carries nothing of someone signed in. */
export const WAIT_MS = 10_000;

/** Whose share a connection is in: its address; of IPv6 the network, where one computer has any number of addresses. */
export function ownerOf(address: string | undefined): string {
  const ip = (address ?? "").replace(/^::ffff:/, "").split("%")[0];
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.split("::").map((s) => (s ? s.split(":") : []));
  const all = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return `${all
    .slice(0, 4)
    .map((h) => Number.parseInt(h, 16).toString(16))
    .join(":")}::/64`;
}

export class Doors {
  /** Each address's connections, the oldest first: `wait` ends one that nobody signed in uses. */
  private by = new Map<string, Map<net.Socket, NodeJS.Timeout | null>>();

  /** A connection came. With its address's share used up, the oldest that nobody signed in uses makes room, else it goes. */
  came(s: net.Socket) {
    const owner = ownerOf(s.remoteAddress),
      mine = this.by.get(owner) ?? new Map<net.Socket, NodeJS.Timeout | null>();
    if (mine.size >= EACH) {
      const [oldest] = [...mine].find(([, wait]) => wait) ?? [];
      if (!oldest) return void s.destroy();
      mine.delete(oldest);
      oldest.destroy();
    }
    this.by.set(owner, mine);
    mine.set(s, this.wait(s));
    s.once("close", () => {
      clearTimeout(mine.get(s) ?? undefined);
      mine.delete(s);
      if (!mine.size && this.by.get(owner) === mine) this.by.delete(owner);
    });
  }

  /** A whole request came on it, from someone signed in or not. */
  asked(s: net.Socket, signedIn: boolean) {
    const mine = this.by.get(ownerOf(s.remoteAddress));
    if (!mine?.has(s)) return;
    clearTimeout(mine.get(s) ?? undefined);
    mine.set(s, signedIn ? null : this.wait(s));
  }

  private wait = (s: net.Socket) => setTimeout(() => s.destroy(), WAIT_MS).unref();
}
