// The page and its server across a short loss (malachite#558): Malachite started again, a network gone for a moment.
// The page keeps asking who answers at its address, and goes on by itself once its own hub does: a new event stream,
// what it shows read again, what is typed saved. Until then it sends nothing, and never anything to another hub: every
// answer to `/api/` says which server it is from, and a request names the one it is for. `Disconnected.tsx` is what the
// user sees. The kit's eventStream follows one server for good, so each connection has an address of its own.
import {
  eventStream,
  heardServer,
  type Listen,
  onServerReplaced,
  SERVER_HEADER,
  serverReplaced,
} from "@paperboatlab/ui/workspace";
import { appBase, GONE, type Gone, guest, goneBy, sharedHub } from "./guest.ts";
import { toast } from "./help.ts";

/** "lost": nothing answers; "other": something else does, or another hub; a guest's: signed out, the hub closed. */
export type Way = "here" | "lost" | "other" | Gone;
type Hub = { hub: string; root: string } | null;

let way: Way = "here",
  since = 0; // when it stopped being "here"
let id: string | undefined; // the server's
let place: string | undefined; // the hub the page is on
const placeOf = (h: Hub) => (h ? `${h.hub} ${h.root}` : "none");
/** The page shows this hub now (null: the Start page). */
export const showsHub = (h: Hub) => void (place = placeOf(h));

const told = new Set<() => void>(),
  backs = new Set<() => void>();
const on = (set: Set<() => void>, f: () => void) => {
  set.add(f);
  return () => void set.delete(f);
};
export const onWay = (f: () => void) => on(told, f);
export const wayNow = () => way;
export const lostSince = () => since;
/** The server is back: what the page shows may be old, and what is typed waits to be saved. */
export const onBack = (f: () => void) => on(backs, f);

// ── the event stream ──

const hearing = new Set<(e: any) => void>();
let turn = 0,
  opened = 0,
  soon = 0, // how long until the stream is opened again, while it keeps breaking with the server there
  joined = false, // a stream has been open before
  heard = 0, // when anything last came on it: the server says it is there every ten seconds
  later: ReturnType<typeof setTimeout> | undefined,
  stop: (() => void) | undefined;
// Plain HTTP pages have getRandomValues, even when randomUUID isn't available.
export const windowId = sharedHub
  ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("")
  : "";
const stream = () => {
  const q = new URLSearchParams();
  if (windowId) q.set("window", windowId);
  if (turn) q.set("again", String(turn));
  return appBase + (q.size ? "/events?" + q : "/events");
};
/** An event to the page as if the server had sent it. */
export const tell = (e: Record<string, unknown>) => {
  if (e.type === "alive" && !sharedHub) return;
  if (e.type === "joined") {
    // the browser opens a broken stream again by itself, and what was said between the two is lost
    if (joined) {
      missed = true;
      void look();
    }
    joined = true;
    if (sharedHub) for (const h of [...hearing]) h(e);
    return;
  }
  if (e.type === "signed-out" || e.type === "hub-closed") return refusedAs(e.type);
  for (const h of [...hearing]) h(e);
};
function openStream() {
  clearTimeout(later);
  stop?.();
  stop = undefined;
  if (!hearing.size) return;
  opened = heard = Date.now();
  const off = [
    onServerReplaced(() => void look(), stream()),
    eventStream(stream())((event) => {
      // Socket edits can continue when the stream carrying write failures stalls.
      heard = Date.now();
      tell(event);
    }),
  ];
  stop = () => {
    for (const f of off) f();
  };
}
/** Server-Sent Events: files, cells, runtimes, the log; one stream for the page, whichever connection it is. */
export const listen: Listen = (f) => {
  hearing.add(f);
  if (hearing.size === 1) openStream();
  return () => {
    hearing.delete(f);
    if (!hearing.size) openStream();
  };
};
/** A network that only drops what is sent breaks no stream and ends no request: no word for this long, and the page
 *  asks. A request waits less, and one that does no harm twice (it reads, saves a file, or makes
 *  a version before a save) is given up once nothing answers: what waits for it would wait for ever. */
const SILENT_MS = 25_000,
  SLOW_MS = 10_000;
const silent = () => stop !== undefined && Date.now() - heard > SILENT_MS;
if (typeof window !== "undefined") setInterval(() => way === "here" && silent() && void look(), 5000);
const pending = new Set<AbortController>();
/** The name the kit knows the server by now (its settings' requests). */
export const serverName = stream;

// ── who answers ──

/** Who answers at the page's address, and the server's id; `moved`: the page's server, on another hub by now. */
async function who(): Promise<{ way: Way; id?: string; moved?: boolean }> {
  let r: Response, j: { id?: string; workspace?: Hub } | undefined;
  try {
    r = await fetch(appBase + "/api/workspace", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    j = await r.json().catch(() => undefined);
  } catch {
    return { way: "lost" };
  }
  const gone = goneBy(j?.id);
  if (gone) return { way: gone };
  if (r.status >= 500) return { way: "lost" }; // something between here and there, with nothing behind it
  if (!r.ok || !j || j.workspace === undefined) return { way: "other" };
  const server = r.headers.get(SERVER_HEADER) ?? undefined,
    moved = place !== undefined && placeOf(j.workspace) !== place;
  if (moved && (server === undefined || server !== id)) return { way: "other" };
  return { way: "here", id: server, moved };
}

let asking: Promise<void> | undefined,
  timer: ReturnType<typeof setTimeout> | undefined,
  missed = false, // something asked of the server, or said by it, was lost since
  back = 0; // when the server last answered again
/** Asks who answers now; again every second until it is the page's own hub (every five after a minute). */
export function look(): Promise<void> {
  if (asking) return asking;
  clearTimeout(timer);
  asking = who().then((w) => {
    asking = undefined; // what comes of it may ask again
    if (w.moved)
      tell({ type: "workspace" }); // switched, and the page is about to hear it
    else if (w.way === "here") goOn(w.id);
    else lose(w.way);
  });
  return asking;
}
function lose(w: Way) {
  if (way === "here") since = Date.now();
  clearTimeout(timer);
  timer = setTimeout(() => void look(), Date.now() - since < 60_000 ? 1000 : 5000);
  if (w === way) return;
  way = w;
  if (w === "lost" || w === "other") for (const p of pending) p.abort();
  for (const f of told) f();
}
function goOn(server: string | undefined) {
  const same = way === "here" && server === id;
  id = server;
  if (!same || silent() || serverReplaced(stream())) {
    missed = true;
    // one that breaks as soon as it opens, the server being there, is opened less and less often
    soon = same && Date.now() - opened < soon + 5000 ? Math.min(30_000, soon * 2 || 1000) : 0;
    turn++;
    if (id !== undefined) heardServer(stream(), id);
    clearTimeout(later);
    later = setTimeout(openStream, soon);
  }
  way = "here";
  if (!missed) return; // it only takes its time
  missed = false;
  back = Date.now();
  if (!same) for (const f of told) f();
  for (const f of backs) f();
}
if (typeof window !== "undefined")
  for (const e of ["online", "pageshow", "visibilitychange"])
    (e === "visibilitychange" ? document : window).addEventListener(e, () => way !== "here" && void look());

/** A request the server never answered, or that the page didn't send. `again`: the window says so (Disconnected.tsx),
 *  and reads and saves everything again once the server is back; `read`: so nothing of this one is left to say. */
export class NoAnswer extends Error {
  id = "malachite.msg.not-answering";
  again: boolean;
  read: boolean;
  constructor(again: boolean, read: boolean) {
    super(toast("malachite.msg.not-answering").title);
    this.again = again;
    this.read = read;
  }
}

/** `fetch` from the page's own server and from no other. */
export async function ask(input: string, init: RequestInit = {}): Promise<Response> {
  const read = (init.method ?? "GET") === "GET";
  if (way === "lost" || way === "other") throw new NoAnswer(true, read);
  if (way !== "here") throw Object.assign(new Error(toast(GONE[way]).title), { id: GONE[way], status: 401 });
  const headers = new Headers(init.headers);
  if (id !== undefined) headers.set(SERVER_HEADER, id);
  const ctl = new AbortController(),
    slow = setTimeout(() => void look().then(again), SLOW_MS);
  // the server answers others by now, and never this one: it went with a connection that is no more, so once more
  const again = () =>
    setTimeout(() => {
      if (way !== "here" || read || !pending.has(ctl)) return;
      missed = true;
      ctl.abort();
      void look();
    }, 2000);
  if (
    read ||
    init.method === "PUT" ||
    input.startsWith("/api/live/") ||
    /^\/api\/versions\/(keep|checkpoint)$/.test(input)
  )
    pending.add(ctl);
  let r: Response;
  try {
    r = await fetch(appBase + input, { ...init, headers, signal: ctl.signal });
    const body = await r.blob(); // whole, or no answer: the network may go in the middle of it
    r = new Response(body.size ? body : null, { status: r.status, statusText: r.statusText, headers: r.headers });
  } catch {
    // tried again just now, by a server that is there: said as any failure is, and tried less often
    const first = Date.now() - back > 5000;
    missed = true;
    if (ctl.signal.aborted) throw new NoAnswer(true, read);
    if (first) void look();
    else setTimeout(() => void look(), SLOW_MS);
    throw new NoAnswer(first, read);
  } finally {
    clearTimeout(slow);
    pending.delete(ctl);
  }
  const from = r.headers.get(SERVER_HEADER);
  if (from && from !== id) {
    if (id !== undefined) {
      void look();
      throw new NoAnswer(true, read);
    }
    id = from;
  }
  return r;
}

/** A request refused because the sign-in ended or the hub was closed, or the event stream said so. */
export function refusedAs(g: Gone | undefined) {
  if (guest && g && way !== g) lose(g);
}
