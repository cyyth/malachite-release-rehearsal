// Live editing of a note in a hub others are on too (share.ts, edits.ts): what one person types shows in every window
// as it is typed. While somebody has a note open the server keeps it as a document, puts the changes in order (a
// window's steps are taken when they were made on the version the server has) and stays the only one that writes the
// file. Each window's event stream is its own: it hears the others' steps, and who is here.
//
// Notes only, and only while a window has the note open. A file that changes on disk meanwhile (another program, a
// route that writes it) is read again; the live edits that were waiting then are a version of their own first.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { writeWhole } from "@paperboatlab/ui/write-server";
import type { Node } from "prosemirror-model";
import { matchesPosition, OrderedSession, Receipts } from "@paperboatlab/collab/core";
import { people, TextPresenceRelay } from "@paperboatlab/collab/presence";
import { applySteps } from "@paperboatlab/collab/rich-text/server";
import { say } from "../shared/messages.ts";
import { parse, serialize } from "../shared/noteDocument.ts";
import type { Presence } from "../shared/types.ts";
import type { Edits, Part } from "./edits.ts";
import { type Hub, HubError } from "./hub.ts";
import { split } from "./note.ts";
import { Reply } from "./routes/context.ts";
import { withoutPlaces } from "./share.ts";
import { actAs, asAuthor, type Who } from "./who.ts";
import { canRead, checkPath } from "./shareRoutes.ts";

const WINDOW_ID = /^[\w-]{8,64}$/;
/** How long after the last change the file is written. */
const WRITE_MS = 700;
/** How long the file is left when it can't be written now (no version can be made, the disk is full). */
const RETRY_MS = 5000;
/** How often the windows are checked and told the current live version. */
const SWEEP_MS = 1000;
/** A window that hasn't answered the server's `alive` for this long has lost its connection. */
const LOST_MS = 30_000;
/** How long a person who lost the connection is still shown. */
const GONE_MS = 120_000;
/** The steps a window may have missed and still catch up from; one further behind is given the text. */
const LOG_MAX = 2000;
/** Steps in one request, a note's bytes, windows of one person, names that keep a colour. */
const STEPS_MAX = 5000,
  NOTE_MAX = 8 << 20,
  WINDOWS_MAX = 24,
  NAMES_MAX = 500;
/** Requests one window, and one person, may send in ten seconds. */
const RATE_MS = 10_000,
  PER_WINDOW = 300,
  PER_PERSON = 600;
/** A person's colours, as the kit draws them (paperboat-ui src/people/personModel.ts). */
const COLORS = 5;

/** A window of a person in the hub: its event stream, the note it shows, and the notes it is in. */
type Window = {
  /** The page's own name for it. */
  id: string;
  /** Whose it is (null: the hub's author). */
  who: Who | null;
  /** Its stream; null: the connection is gone. */
  res: http.ServerResponse | null;
  /** The note it shows; null while it shows none. */
  note: string | null;
  /** The notes it is in: the one it shows, and any whose words it still has to send. */
  notes: Set<string>;
  /** When it last sent anything. */
  seen: number;
  lostAt: number;
};
type WriteRequest = { session?: unknown; window?: unknown; path?: unknown; epoch?: unknown; version?: unknown };
/** A note while windows have it open. */
type Session = {
  rel: string;
  doc: Node;
  order: OrderedSession<unknown>;
  // Old pages expect untagged stream events.
  scoped: Set<string>;
  sequence: number;
  windows: Set<string>;
  /** The file as it was last read or written. */
  written: Buffer;
  /** What was typed since the last write, in order, each part with the version it was made on. */
  pending: (Part & { from: number })[];
  /** One rolling base and the steps since it. Each step's prefix needs its
   * author only inside a turn and until that prefix is queued in Versions. */
  replay?: {
    base: Node;
    steps: unknown[];
    prefixes: (Who | null | undefined)[];
    conflicts: Map<string, number>;
  };
  timer: NodeJS.Timeout | undefined;
  /** Why the file isn't written, while it can't be. */
  held: string | undefined;
};
export type LiveOf = {
  /** The shared hub, while it is the one open. */
  hub: () => Hub | undefined;
  /** Whose edit is whose in it. */
  edits: () => Edits | undefined;
  /** A version now, of whatever was written since the last one. */
  commit: () => unknown;
  now?: () => number;
  /** How long after the last change the file is written. */
  writeMs?: number;
  /** How long the file is left when it can't be written now, or the file's change can't be taken yet. */
  retryMs?: number;
  /** The tests' own times and limits, shorter than the ones above. */
  sweepMs?: number;
  lostMs?: number;
  goneMs?: number;
  logMax?: number;
  perWindow?: number;
  perPerson?: number;
};
/** What the tests may change of the times and limits above (serve's `live`). */
export type LiveTimes = Omit<LiveOf, "hub" | "edits" | "commit">;

const read = (abs: string): Buffer | null => {
  try {
    return fs.readFileSync(abs);
  } catch {
    return null;
  }
};
const words = (e: unknown) => (e as Error).message ?? String(e);
const same = (a: Who | null, b: Who | null) => a?.guest === b?.guest;

/** Split turns at the requested version and other windows' outstanding
 * conflicts. A later request can still reconstruct another prefix from the
 * same log without changing the order of the versions already committed. */
function withDraft(s: Session, version: number, draft: Part) {
  const { replay, pending } = s;
  if (!replay || version >= s.order.version) return;
  const start = s.order.version - replay.steps.length,
    boundaries = new Set([...replay.conflicts.values(), version]),
    included: number[] = [],
    parts: Session["pending"] = [];
  let doc = replay.base,
    from = start,
    i = 0;
  for (const at of [...boundaries].sort((a, b) => a - b)) {
    // Keep the original parts by reference: even a failed commit queues them.
    while (i + 1 < pending.length && pending[i + 1].from <= at) parts.push(pending[i++]);
    const by = replay.prefixes[at - start];
    if (by !== undefined) {
      doc = applySteps(doc, replay.steps.slice(from - start, at - start))!;
      from = at;
      parts.push({ by, text: serialize(doc), from: at });
      included.push(at - start);
    }
    if (at === version) parts.push({ ...draft, from: version });
  }
  // Return history to the live text under its author, even when an earlier
  // recovery already queued it and only the file write is outstanding.
  const last = pending.at(-1)!;
  if (last.queued) parts.push({ by: last.by, text: last.text, from: last.from });
  else parts.push(...pending.slice(i));
  return { parts, included };
}

export class Live {
  private windows = new Map<string, Window>();
  // Each transport expires with the exact authenticated event stream that opened the window.
  readonly sockets = new Map<
    http.ServerResponse,
    { send: (event: Record<string, unknown>) => boolean; close: () => void }
  >();
  stream(id: string, who: Who) {
    const w = this.windows.get(id);
    return w && same(w.who, who) ? w.res : null;
  }
  // Deliver only to other signed-in editors viewing this note. Each socket
  // checks its own credentials and current read access before sending.
  private readonly peers = new TextPresenceRelay((scope, event) => {
    const s = this.sessions.get(scope.document);
    if (!s || s.order.id !== event.session) return;
    for (const id of s.scoped) {
      const other = this.windows.get(id);
      if (other?.res && other.note === s.rel && other.who && other.who.guest !== scope.actor)
        this.sockets.get(other.res)?.send(event);
    }
  });

  presence(id: string, stream: http.ServerResponse, body: Record<string, unknown>) {
    const w = this.windows.get(id);
    if (!w?.who || w.res !== stream || !w.note) return;
    const s = this.sessions.get(w.note);
    if (!s?.scoped.has(id) || !canRead(this.need(), s.rel)) return;
    const { name, color } = w.who;
    const slot = this.names?.list.indexOf(name) ?? -1;
    this.peers.receive(
      s.order,
      this.scope(w, s.rel),
      { name, color: color ?? 1 + (Math.max(0, slot) % COLORS) },
      s.doc.content.size,
      body,
    );
  }

  unplug(id: string, stream: http.ServerResponse) {
    if (this.windows.get(id)?.res === stream) this.peers.clear(id);
  }

  private sessions = new Map<string, Session>();
  // The last accepted batch for each window and note can outlive both the stream and the note's step log.
  private receipts = new Receipts(LOG_MAX);
  private hits = new Map<string, { since: number; n: number }>();
  private busy = 0;
  private sweep: NodeJS.Timeout;
  /** What the windows were last told of who is here. */
  private told = "";
  private names: { root: string; list: string[] } | null = null;
  private o: LiveOf;
  private now: () => number;
  private writeMs: number;
  private retryMs: number;
  private lostMs: number;
  private goneMs: number;
  private logMax: number;
  private perWindow: number;
  private perPerson: number;

  constructor(o: LiveOf) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.writeMs = o.writeMs ?? WRITE_MS;
    this.retryMs = o.retryMs ?? RETRY_MS;
    this.lostMs = o.lostMs ?? LOST_MS;
    this.goneMs = o.goneMs ?? GONE_MS;
    this.logMax = o.logMax ?? LOG_MAX;
    this.perWindow = o.perWindow ?? PER_WINDOW;
    this.perPerson = o.perPerson ?? PER_PERSON;
    this.sweep = setInterval(() => this.tidy(), o.sweepMs ?? SWEEP_MS).unref();
  }

  // ── windows ──

  /** A window's event stream is open: `id` is the page's own name for it, `who` whose it is (null: the hub's author). */
  open(res: http.ServerResponse, id: string | null, who: Who | null) {
    if (!id || !WINDOW_ID.test(id)) return;
    const known = this.windows.get(id);
    if (known && !same(known.who, who)) return; // a name somebody else made up: theirs stays theirs
    if (!known && [...this.windows.values()].filter((x) => same(x.who, who)).length >= WINDOWS_MAX) return;
    const w = known ?? { id, who, res: null, note: null, notes: new Set<string>(), seen: 0, lostAt: 0 };
    if (!w.res) {
      // it was lost: it has its notes open again once it joins them again
      w.note = null;
      w.notes.clear();
    }
    this.peers.clear(w.id);
    w.res?.end(); // its stream before this one
    w.res = res;
    w.seen = this.now();
    w.lostAt = 0;
    this.windows.set(id, w);
    this.tellWho();
  }
  /** The stream is gone. */
  closed(res: http.ServerResponse) {
    const w = [...this.windows.values()].find((x) => x.res === res);
    if (!w) return;
    w.res = null;
    w.lostAt = this.now();
    this.leaveAll(w, true);
    this.tellWho();
  }
  /** `who` is signed out, or the hub closed for them: their windows are gone. */
  drop(who: Who) {
    for (const w of [...this.windows.values()])
      if (same(w.who, who)) {
        if (w.res) this.sockets.get(w.res)?.close();
        this.leaveAll(w);
        w.res = null;
        this.windows.delete(w.id);
      }
    this.tellWho();
  }
  /** The window is no longer in `rel`; `gone`: its connection went, it still has the note open. */
  private leaveNote(w: Window, rel: string, gone = false) {
    this.peers.clear(w.id, rel);
    if (!gone) {
      w.notes.delete(rel);
      if (w.note === rel) w.note = null;
    }
    const s = this.sessions.get(rel);
    if (!s) return;
    s.windows.delete(w.id);
    s.scoped.delete(w.id);
    s.replay?.conflicts.delete(w.id);
    if (s.windows.size) return;
    this.write(rel); // nobody has it open any more: what they typed is written, and the note is let go
    if (!s.pending.length) this.sessions.delete(rel);
  }
  /** The window is in no note any more. */
  private leaveAll(w: Window, gone = false) {
    for (const rel of [...w.notes]) this.leaveNote(w, rel, gone);
    if (!gone) w.note = null;
  }
  private tidy() {
    const now = this.now();
    for (const w of [...this.windows.values()]) {
      if (w.res && now - w.seen > this.lostMs) {
        const res = w.res;
        w.res = null;
        w.lostAt = now;
        this.leaveAll(w, true);
        res.end(); // the page opens its stream again, and joins again
      } else if (!w.res && now - w.lostAt > this.goneMs) this.windows.delete(w.id);
    }
    for (const [k, h] of this.hits) if (now - h.since > RATE_MS) this.hits.delete(k);
    // A stream can lose the last steps and save without closing. A quiet
    // reader then has no next edit to reveal the gap. Send only the cursor.
    for (const s of this.sessions.values()) {
      if (!s.order.version && s.order.epoch === 1) continue;
      for (const id of s.scoped) {
        const w = this.windows.get(id);
        if (w?.res && !w.res.writableNeedDrain)
          this.event(s, w, {
            type: "live-head",
            path: s.rel,
            version: s.order.version,
            sequence: s.sequence,
            saved: !s.pending.length && !s.held,
          });
      }
    }
    this.tellWho();
  }

  // ── who is here ──

  private tellWho() {
    const told = [...this.windows.values()]
      .map((x) => `${x.who?.guest ?? ""}:${[...x.notes].sort().join(",")}:${x.note ?? ""}:${x.res ? 1 : 0}`)
      .sort()
      .join("|");
    if (told === this.told) return;
    this.told = told;
    for (const w of this.windows.values()) if (w.res) this.send(w, { type: "who", people: this.people(w) });
  }
  /** Who else is in the hub, one for each person in each note: two windows of one person in one note are one, in two
   *  notes two. A window without a connection keeps the notes it had. */
  private people(w: Window): Presence[] {
    const hub = this.o.hub();
    const colors = new Map(Array.from(this.windows.values(), (x) => [x.who?.guest, x.who?.color]));
    return people(
      { actor: w.who?.guest ?? "", document: w.note },
      Array.from(this.windows.values(), (x) => ({
        actor: x.who?.guest ?? "",
        name: x.who?.name ?? hub?.author ?? "",
        documents: x.notes.size ? x.notes : [null],
        online: !!x.res,
        lostAt: x.lostAt,
      })),
      (path, actor) => !w.who || !!actor || (!!hub && canRead(hub, path)),
    ).map(({ document, actor, ...p }) => ({
      ...(colors.has(actor) && colors.get(actor) ? { actor } : {}),
      ...p,
      color: colors.get(actor) ?? this.color(p.name),
      ...(document && { note: document }),
    }));
  }
  /** A name's colour, kept in the hub so that it is the same in every window and in the history to come: the order
   *  names first came in, five colours, then round again. */
  private color(name: string): number {
    const hub = this.o.hub();
    if (!hub || !name) return 1;
    if (!this.names || this.names.root !== hub.root) {
      let list: unknown = [];
      try {
        list = JSON.parse(fs.readFileSync(path.join(hub.root, ".malachite", "people.json"), "utf8"));
      } catch {
        /* none yet */
      }
      const names = Array.isArray(list) ? list.filter((n): n is string => typeof n === "string").slice(-NAMES_MAX) : [];
      this.names = { root: hub.root, list: names };
    }
    let at = this.names.list.indexOf(name);
    if (at < 0) {
      this.names.list.push(name);
      if (this.names.list.length > NAMES_MAX) this.names.list.splice(0, this.names.list.length - NAMES_MAX);
      try {
        writeWhole(path.join(hub.root, ".malachite", "people.json"), JSON.stringify(this.names.list), {
          within: hub.root,
        });
      } catch {
        /* kept in memory */
      }
      at = this.names.list.indexOf(name);
    }
    return (at % COLORS) + 1;
  }
  private send(w: Window, e: Record<string, unknown>) {
    const res = w.res;
    // a stream that has ended or is gone (the server is closing) is told nothing
    if (!res || res.writableEnded || res.destroyed || res.socket?.destroyed) return;
    if (e.type === "live-steps" && this.sockets.get(res)?.send(e)) return;
    res.write(`data: ${JSON.stringify(e)}\n\n`);
  }

  // ── what a window asks ──

  private need(): Hub {
    const hub = this.o.hub();
    if (!hub) throw new HubError(say("malachite.msg.share-hub-closed"), 503);
    return hub;
  }
  private window(id: unknown, who: Who | null): Window {
    if (typeof id !== "string" || !WINDOW_ID.test(id))
      throw new HubError(say("malachite.msg.bad-request", { why: "the window" }), 400);
    const w = this.windows.get(id);
    if (!w || !same(w.who, who)) throw new HubError(say("malachite.msg.share-closed"), 403);
    if (!w.res) throw new HubError(say("malachite.msg.bad-request", { why: "the window is not open" }), 409);
    w.seen = this.now();
    return w;
  }
  private limit(w: Window) {
    const now = this.now();
    for (const [key, max] of [
      [`w${w.id}`, this.perWindow],
      [`p${w.who?.guest ?? ""}`, this.perPerson],
    ] as const) {
      const h = this.hits.get(key);
      if (!h || now - h.since > RATE_MS) this.hits.set(key, { since: now, n: 1 });
      else if (++h.n > max) throw new HubError(say("malachite.msg.live-too-many"), 429);
    }
  }
  private note(hub: Hub, p: unknown): string {
    if (typeof p !== "string" || !p.toLowerCase().endsWith(".md"))
      throw new HubError(say("malachite.msg.bad-request", { why: "not a note" }), 400);
    const rel = hub.rel(hub.resolve(p));
    hub.writable(rel);
    return rel;
  }
  private session(w: Window, p: unknown): Session {
    const s = this.sessions.get(this.note(this.need(), p));
    if (!s || !s.order.permits(this.scope(w, s.rel)))
      throw new HubError(say("malachite.msg.bad-request", { why: "the note is not open in this window" }), 409);
    return s;
  }
  private scope(w: Window, rel: string) {
    return { workspace: this.need().root, document: rel, actor: w.who?.guest ?? "", window: w.id };
  }
  private event(s: Session, w: Window, e: Record<string, unknown>) {
    this.send(
      w,
      s.scoped.has(w.id)
        ? {
            session: s.order.id,
            epoch: s.order.epoch,
            ...e,
            ...((e.type === "live-held" || e.type === "live-saved") && { sequence: s.sequence }),
          }
        : e,
    );
  }
  private snapshot(s: Session) {
    const text = serialize(s.doc);
    // Markdown omits empty paragraphs and draft embeds. Steps count them even after a save.
    const doc = s.order.version && !s.doc.eq(parse(text)) ? s.doc.toJSON() : undefined;
    return { epoch: s.order.epoch, version: s.order.version, text, ...(doc && { doc }) };
  }
  private resync(s: Session) {
    return new Reply(409, { resync: true, ...this.snapshot(s) });
  }
  /** A retry with the same failure sends no new event. A join needs the same answer as Save. */
  private saveStatus(s: Session, w: Window) {
    return {
      saved: !s.pending.length && !s.held,
      ...(s.held ? { why: w.who ? withoutPlaces(this.need().root, s.held) : s.held } : {}),
    };
  }

  /** The note a window shows (`shown: false`: one it only has words to send in): its document as the server has it,
   *  and the version steps are made on. A sealed note is only looked at: who is here. */
  join(
    body: { window?: unknown; path?: unknown; shown?: unknown; receipt?: unknown; scoped?: unknown },
    who: Who | null,
  ) {
    const w = this.window(body.window, who);
    this.limit(w);
    const hub = this.need(),
      rel = this.note(hub, body.path),
      bytes = read(hub.resolve(rel));
    if (!bytes) throw new HubError(say("malachite.msg.file-not-found", { path: rel }), 404);
    if (bytes.length > NOTE_MAX) throw new HubError(say("malachite.msg.too-large"), 413);
    // a window is in the note it shows, and stays in another note it still has words to send in
    if (body.shown !== false) {
      if (w.note !== rel) this.peers.clear(w.id);
      w.note = rel;
    }
    w.notes.add(rel);
    const text = bytes.toString("utf8");
    if (split(text).props.sealed) {
      this.tellWho();
      return { sealed: true };
    }
    let s = this.sessions.get(rel);
    if (!s) {
      s = {
        rel,
        doc: parse(text),
        order: new OrderedSession({
          workspace: hub.root,
          document: rel,
          session: randomUUID(),
          receipts: this.receipts,
          limit: this.logMax,
          allowed: ({ window, actor }) => {
            const windowState = this.windows.get(window);
            return (
              !!windowState?.res &&
              (windowState.who?.guest ?? "") === actor &&
              this.sessions.get(rel)?.windows.has(window) === true
            );
          },
        }),
        scoped: new Set(),
        sequence: 0,
        windows: new Set(),
        written: bytes,
        pending: [],
        timer: undefined,
        held: undefined,
      };
      this.sessions.set(rel, s);
    }
    s.windows.add(w.id);
    if (body.scoped === true) s.scoped.add(w.id);
    if (!s.order.permits(this.scope(w, rel))) throw new HubError(say("malachite.msg.share-closed"), 403);
    this.tellWho();
    return {
      session: s.order.id,
      ...this.saveStatus(s, w),
      ...(s.scoped.has(w.id) && { sequence: s.sequence }),
      ...this.snapshot(s),
      ...(body.receipt === true && { receipt: s.order.receipt(this.scope(w, rel)) }),
      sealed: false,
    };
  }

  /** The steps a window made on `version` of `epoch`: taken in order when they are made on what the server has;
   *  else the window is told what it missed, each step with the window that made it (its own among them, when the
   *  answer to its last steps never came), or given the text. */
  steps(
    body: {
      window?: unknown;
      path?: unknown;
      session?: unknown;
      epoch?: unknown;
      version?: unknown;
      steps?: unknown;
      batch?: unknown;
    },
    who: Who | null,
  ) {
    const w = this.window(body.window, who);
    this.limit(w);
    const s = this.session(w, body.path);
    if ((s.scoped.has(w.id) || body.session !== undefined) && body.session !== s.order.id)
      return new Reply(409, { join: true });
    const version = typeof body.version === "number" && Number.isInteger(body.version) ? body.version : -1;
    if (
      (body.batch !== undefined && typeof body.batch !== "string") ||
      version < 0 ||
      version > s.order.version ||
      !Array.isArray(body.steps) ||
      body.steps.length > STEPS_MAX
    )
      throw new HubError(say("malachite.msg.bad-request", { why: "the steps" }), 400);
    // a route is writing the hub's files: its change is made on the file as the note's own are written
    if (this.busy) return new Reply(409, { busy: true, version: s.order.version });
    const before = s.doc;
    let text = "";
    const result = s.order.submit(
      this.scope(w, s.rel),
      {
        session: s.order.id,
        epoch: typeof body.epoch === "number" ? body.epoch : -1,
        version,
        steps: body.steps,
        batch: body.batch,
      },
      (steps) => {
        const doc = applySteps(s.doc, steps);
        if (!doc) return false;
        text = serialize(doc);
        if (Buffer.byteLength(text) > NOTE_MAX) throw new HubError(say("malachite.msg.too-large"), 413);
        if (split(text).props.sealed) return false; // a seal is made by Seal, never by typing it in
        s.doc = doc;
        return true;
      },
    );
    switch (result.kind) {
      case "forbidden":
        throw new HubError(say("malachite.msg.share-closed"), 403);
      case "invalid":
        throw new HubError(say("malachite.msg.bad-request", { why: "the steps" }), 400);
      case "rejoin":
        return new Reply(409, { join: true });
      case "resync":
        return this.resync(s);
      case "behind":
        // The rejected edit may need a version of its own. An empty catch-up
        // request isn't an edit, and a window has just one batch in flight.
        if (body.steps.length) s.replay?.conflicts.set(w.id, version);
        return new Reply(409, { version: result.version, steps: result.steps });
      case "duplicate":
      case "current":
        return { version: result.version };
    }
    const from = version;
    const last = s.pending.at(-1);
    // Keep at least the last whole batch, even when it fills the log by itself.
    if (!s.replay || body.steps.length >= this.logMax)
      s.replay = { base: before, steps: [], prefixes: [], conflicts: new Map() };
    const replay = s.replay;
    replay.conflicts.delete(w.id);
    const excess = replay.steps.length + body.steps.length - this.logMax;
    if (excess > 0) {
      replay.base = applySteps(replay.base, replay.steps.splice(0, excess))!;
      replay.prefixes.splice(0, excess);
    }
    const continues = last && !last.queued && same(last.by, who);
    // At an author change the previous part already contains the prefix.
    for (let i = 0; i < body.steps.length; i++) replay.prefixes.push(i || continues ? who : undefined);
    replay.steps.push(...body.steps);
    if (continues) last.text = text;
    else s.pending.push({ by: who, text, from });
    for (const id of s.windows) {
      const o = id === w.id ? undefined : this.windows.get(id);
      if (o?.res)
        this.event(s, o, {
          type: "live-steps",
          path: s.rel,
          epoch: s.order.epoch,
          from: from + 1,
          version: s.order.version,
          steps: body.steps,
          by: w.id,
        });
    }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => this.write(s.rel), this.writeMs).unref();
    return { version: s.order.version };
  }

  /** The window asks for the note to be saved now (Ctrl S): what was typed is written, and a version made of it.
   *  Nothing is lost when it can't be: `saved` says whether the file has it. */
  save(body: WriteRequest, who: Who | null) {
    const w = this.window(body.window, who);
    this.limit(w);
    const s = this.session(w, body.path);
    return this.flush(s, w, body);
  }

  private flush(s: Session, w: Window, body: WriteRequest) {
    const position = s.order.position;
    const scoped = s.scoped.has(w.id) || body.epoch !== undefined || body.version !== undefined;
    if (scoped ? !matchesPosition(position, body) : body.session !== undefined && body.session !== position.session)
      return new Reply(409, { join: true });
    this.write(s.rel);
    // The writer can detect an external replacement, keep the old draft
    // in Versions and advance the epoch without writing the requested text.
    if (this.sessions.get(s.rel) !== s || !matchesPosition(position, s.order.position))
      return new Reply(409, { join: true });
    return { ...(scoped && position), ...this.saveStatus(s, w) };
  }

  /** The window is still there: its answer to the server's `alive`. */
  here(body: { window?: unknown }, who: Who | null) {
    const w = this.window(body.window, who);
    this.limit(w);
    return {};
  }

  /** The window shows another note, or closes. `closing`: the page is going away; it isn't losing its connection,
   *  and nobody is shown without one for it. */
  leave(body: WriteRequest & { flush?: unknown; closing?: unknown }, who: Who | null) {
    const w = this.window(body.window, who);
    this.limit(w);
    let result: ReturnType<Live["flush"]> | undefined;
    if (body.closing && body.flush === true) return new Reply(409, { join: true });
    // the page is going away: it is in no note any more, and nobody is shown without a connection for it
    if (body.closing) {
      this.leaveAll(w);
      this.windows.delete(w.id);
    } else {
      const rel = this.note(this.need(), body.path);
      if (body.flush === true) {
        const s = this.session(w, rel);
        if (body.session !== s.order.id) return new Reply(409, { join: true });
        result = this.flush(s, w, body);
        if (result instanceof Reply || !result.saved) return result;
      }
      this.leaveNote(w, rel);
    }
    this.tellWho();
    return result ?? {};
  }

  /** Words a window typed where somebody else deleted the paragraph (its steps can't be put on the note any more):
   *  kept as a version of their own, before the deletion, where the server can still place them. */
  keep(
    body: { session?: unknown; window?: unknown; path?: unknown; version?: unknown; text?: unknown },
    who: Who | null,
  ) {
    const w = this.window(body.window, who);
    this.limit(w);
    const s = this.session(w, body.path),
      text = typeof body.text === "string" ? body.text : "",
      version = Number.isInteger(body.version) ? (body.version as number) : undefined;
    if ((s.scoped.has(w.id) || body.session !== undefined) && body.session !== s.order.id)
      return new Reply(409, { join: true });
    if (text.length > NOTE_MAX) throw new HubError(say("malachite.msg.too-large"), 413);
    const edits = this.o.edits();
    if (!edits) return { kept: false, why: say("malachite.msg.share-hub-closed") };
    try {
      // Only a draft from this session can be placed before a pending change. Keep the
      // whole sequence in Versions now, leaving the actual file write on its own timer.
      const position =
          version === undefined ? undefined : JSON.stringify([s.order.id, s.order.epoch, w.id, who?.guest, version]),
        recovery = version === undefined ? undefined : withDraft(s, version, { by: who, text });
      try {
        const added = edits.rescue(s.rel, text, who, this.o.commit, {
          parts: recovery?.parts,
          was: s.written,
          position,
        });
        if (recovery && added)
          s.pending = recovery.parts.filter((part, i) => !part.queued || i === recovery.parts.length - 1);
        s.replay?.conflicts.delete(w.id);
      } finally {
        // A failed commit also hands these snapshots to Edits. A checkpoint
        // or retry can finish it without submitting those prefixes again.
        if (recovery?.parts.at(-1)?.queued)
          for (const index of recovery.included) s.replay!.prefixes[index] = undefined;
      }
      return { kept: true };
    } catch (e) {
      return { kept: false, why: who ? withoutPlaces(this.need().root, words(e)) : words(e) };
    }
  }

  // ── the file ──

  /** A route that writes the hub's files is about to run: what the live notes hold is written now, and their windows
   *  wait for it (a step sent meanwhile is answered `busy`). What ends the wait compares the files with what the
   *  notes were made on: one that changed is read again. `paths`: only these (an upload's own file). */
  hold(paths?: string[]) {
    this.busy++;
    for (const s of [...this.sessions.values()]) if (!paths || paths.includes(s.rel)) this.write(s.rel);
    return () => {
      this.busy--;
      this.settle();
    };
  }
  /** What the watcher saw, or a route that wrote: every live note's file against what it was made on. */
  settle() {
    const hub = this.o.hub();
    if (!hub) return;
    for (const s of [...this.sessions.values()]) {
      const now = read(hub.resolve(s.rel));
      if (!now || !now.equals(s.written)) this.outside(s, now);
    }
  }
  /** Whether windows have the note `rel` open. */
  has(rel: string): boolean {
    return this.sessions.has(rel);
  }
  /** The hub is closed: what was typed is written, and the notes are let go. */
  close() {
    this.receipts.clear();
    for (const s of [...this.sessions.values()]) {
      this.write(s.rel);
      this.end(s);
    }
  }
  stop() {
    clearInterval(this.sweep);
  }

  private write(rel: string) {
    const s = this.sessions.get(rel);
    if (!s) return;
    clearTimeout(s.timer);
    s.timer = undefined;
    const hub = this.o.hub(),
      edits = this.o.edits();
    if (!s.pending.length || !hub || !edits) return;
    // the file is not what this note was made on: somebody else wrote it. Never write over that.
    const now = read(hub.resolve(rel));
    if (!now || !now.equals(s.written)) return this.outside(s, now);
    try {
      edits.saves(rel, s.pending, this.o.commit, (text, by) => {
        // A timer or a request by another person can flush several authors' changes.
        const write = () => hub.write(rel, text);
        if (by) actAs(by, (p, how) => checkPath(hub, p, how), write);
        else asAuthor(write);
        s.written = Buffer.from(text, "utf8");
      });
    } catch (e) {
      this.waiting(s, words(e));
      return;
    }
    s.pending = [];
    s.replay = undefined;
    s.held = undefined;
    s.sequence++;
    if (!s.windows.size) this.sessions.delete(rel);
    for (const id of s.windows) {
      const w = this.windows.get(id);
      if (w?.res) this.event(s, w, { type: "live-saved", path: rel, epoch: s.order.epoch, version: s.order.version });
    }
  }

  /** Nothing is lost when the file can't be written, or when the file's change can't be taken yet because no
   *  version can be made of what was typed: it waits here, and the windows are told once for each reason. */
  private waiting(s: Session, why: string) {
    const hub = this.o.hub();
    if (s.held !== why) {
      s.held = why;
      s.sequence++;
      for (const id of s.windows) {
        const w = this.windows.get(id);
        if (w?.res)
          this.event(s, w, { type: "live-held", path: s.rel, why: hub && w.who ? withoutPlaces(hub.root, why) : why });
      }
    }
    s.timer = setTimeout(() => this.write(s.rel), this.retryMs).unref();
  }

  /** The file changed under the note (another program, a route): what was typed and not written is a version of its
   *  own first, then the note is what the file says. When no version can be made, the file's change waits too. */
  private outside(s: Session, now: Buffer | null) {
    const edits = this.o.edits();
    if (s.pending.length && edits) {
      try {
        edits.asVersions(s.rel, s.pending, this.o.commit, s.written);
      } catch (e) {
        this.waiting(s, words(e));
        return;
      }
    }
    clearTimeout(s.timer);
    s.timer = undefined;
    s.pending = [];
    s.replay = undefined;
    s.held = undefined;
    const text = now?.toString("utf8");
    if (text === undefined || split(text).props.sealed) return this.end(s);
    s.doc = parse(text);
    s.written = now!;
    s.order.reset();
    for (const id of s.windows) {
      const w = this.windows.get(id);
      if (w?.res)
        this.event(s, w, {
          type: "live-resync",
          path: s.rel,
          epoch: s.order.epoch,
          version: 0,
          text,
        });
    }
  }

  /** The note is gone, or sealed: its windows leave it. */
  private end(s: Session) {
    clearTimeout(s.timer);
    s.timer = undefined;
    // Departures need the original session and its recipients. Once membership
    // is gone, a later stream or socket close cannot find this note.
    for (const id of s.windows) this.peers.clear(id, s.rel);
    this.sessions.delete(s.rel);
    for (const id of s.windows) {
      const w = this.windows.get(id);
      if (!w) continue;
      w.notes.delete(s.rel);
      if (w.note === s.rel) w.note = null;
      if (w.res) this.event(s, w, { type: "live-gone", path: s.rel });
    }
    s.windows.clear();
    this.tellWho();
  }
}
