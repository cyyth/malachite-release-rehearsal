// What an API route is given and what it answers. Each file in routes/ is a table of `"METHOD /path"` to a handler;
// `serve` (server/main.ts) checks Host and Origin, reads the body, finds the handler and turns what it returns or
// throws into the response.
import type http from "node:http";
import type { Edits } from "../edits.ts";
import type { FlushHistory, History } from "../history.ts";
import type { Example, Hub } from "../hub.ts";
import type { Live } from "../live.ts";
import type { Index } from "../noteIndex.ts";
import type { Sessions } from "../sessions.ts";

/** What the page works in (the kit's `Workspace`): Malachite works in hubs only; null is the Start page. */
export type Workspace = { kind: "hub"; root: string; name: string; hub: string; example?: Example } | null;

/** What is open: one hub with its history, index and sessions; `close` ends them (and saves the history). */
export type Open = {
  hub: Hub;
  history: History;
  /** Whose edit is whose, when others are on the hub too (`--share`). */
  edits?: Edits;
  /** The live notes of this hub, when it is the one shared (live.ts). */
  live?: Live;
  /** The idle version timer, committed now: a version id, or null when nothing changed. */
  flushHistory: FlushHistory;
  /** A version now, that has the file `rel` as it is (none: whatever changed); a refusal that says why there is none. */
  keepNow: (rel?: string) => void;
  index: Index;
  sessions: Sessions;
  saveSoon: () => void;
  holdSave: () => void;
  close: () => void;
};

/** A route's request, and the server's state it may read or change. */
export type Ctx = {
  /** The JSON body ({} for a GET). */
  body: any;
  url: URL;
  /** A query parameter the route needs: a 400 without it. */
  q: (key: string) => string;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  /** `"METHOD /path"`. */
  route: string;
  /** Sends an event to every page on `/events`. */
  emit: (e: Record<string, unknown>) => void;
  workspace: () => Workspace;
  /** Switches the hub (null: none, the Start page); the new one opens before the old one closes. */
  switchTo: (dir: string | null) => void;
  /** The open hub, or a 409 when none is. */
  need: () => Open;
  /** The open hub, or null. */
  current: () => Open | null;
  /** A plain folder the page offers to make a hub (NotAHub), until a hub opens. */
  ask: string | undefined;
  /** The folders this server's make wrote, by their real path. */
  madeHere: Set<string>;
  /** `p`, by its real path, if this server's make wrote it; a 400 otherwise. */
  madeFolder: (p: string) => string;
  real: (p: string) => string;
};

/** A route that works in the open hub: the hub's parts too. */
export type HubCtx = Ctx & Open;

/** An answer other than 200 OK with JSON. */
export class Reply {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    this.status = status;
    this.body = body;
  }
}
/** What a route returns when it has written the response itself (a file's bytes). */
export const ANSWERED = Symbol("answered");

/** A route's handler: what it returns is the JSON body of a 200, a `Reply`, or `ANSWERED`. */
export type Handler<C> = (c: C) => Promise<unknown>;
export type Routes<C> = Record<string, Handler<C>>;

/** One handler for several routes (it tells them apart by `route`). */
export const routesFor = <C>(routes: string[], handler: Handler<C>): Routes<C> =>
  Object.fromEntries(routes.map((r) => [r, handler]));

/** A refusal's body (responses.ts), for the route tables. */
export { refusal } from "../responses.ts";
