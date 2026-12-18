// A window's part of live editing (server/live.ts): the session of one note. It owns the note's state
// (editor/livePlugin.ts) and the talk with the server: it joins the note, sends what was typed here step by step, takes
// in what the others typed, and follows the server on what was saved, what is held and when the note is gone. Without a
// connection nothing is thrown away: the steps wait, blocks are closed, and they go when the connection is back.
import { EditorState, type Plugin, type Transaction } from "prosemirror-state";
import { Step } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";
import { parse, schema, serialize } from "../shared/noteDocument.ts";
import {
  type LiveMeta,
  type LiveState,
  type Theirs,
  giveUp,
  liveKey,
  livePlugin,
  receive,
  resync,
  whole,
} from "./editor/livePlugin.ts";
import { mergeStep } from "./editor/mergeDoc.ts";
import { ownHistory } from "./editor/ownUndo.ts";

/** The routes of server/routes/liveRoutes.ts. */
export type LiveRoute = "join" | "steps" | "here" | "leave" | "keep" | "save";
export type Answer = { status: number; body: any };
type Receipt = { session: string; epoch: number; version: number };
/** A request to the server; it throws when nothing answers (connection.ts NoAnswer). `keepalive`: the page is going
 *  away, and the request has to outlive it. */
export type Ask = (route: LiveRoute, body: Record<string, unknown>, keepalive?: boolean) => Promise<Answer>;

/** What the note's crumb says. */
export type Head = "saved" | "saving" | "not sent" | "not saved";
export type LiveStatus = {
  joined: boolean;
  /** A sealed note is only looked at: the session says who is here and sends nothing. */
  sealed: boolean;
  head: Head;
  /** Why the file isn't written, when the server said. */
  why?: string;
  /** Nothing answers: blocks are closed, what was typed waits. */
  away: boolean;
  /** The note is gone, or was sealed: the app reads it again. */
  gone: boolean;
  /** The hub isn't shared (any more): the note is saved the way it always was. */
  off: boolean;
};

export type LiveOptions = {
  /** The page's name for this window (connection.ts); the server answers only the window that opened its stream. */
  window: string;
  path: string;
  /** The note's text as the page read it. */
  text: string;
  ask: Ask;
  /** Whether the server answers now. */
  connected: () => boolean;
  /** Later; the tests run it themselves. */
  later?: (fn: () => void, ms: number) => void;
  /** How long typing is gathered before it is sent. */
  debounceMs?: number;
  /** How long to wait when the server is busy writing the hub's files. */
  busyMs?: number;
  /** How long to wait before the server is asked again after it refused, or sent too much. */
  slowMs?: number;
  /** How long to wait before words that couldn't be kept are offered again. */
  keepMs?: number;
};

/** Typing is gathered this long before it is sent: a burst of letters is one request, and what one person types shows
 *  in the other windows letter by letter all the same. */
const DEBOUNCE_MS = 100;
/** The server takes 5000 steps in one request at most (live.ts STEPS_MAX); fewer at a time keeps an answer small. */
const STEPS = 1000;
/** How often an initial join may fail before the note is saved without live editing. */
const REFUSALS = 8;

export class LiveSession {
  readonly path: string;
  /** The history and the live plugin: a view of the note mounts its own plugins on a state that has these. */
  readonly plugins: Plugin[];
  /** The note's state: the view's while one shows the note, so that its plugins take part in every change. */
  state: EditorState;
  private readonly window: string;
  private readonly ask: Ask;
  private readonly connected: () => boolean;
  private readonly later: (fn: () => void, ms: number) => void;
  private readonly debounceMs: number;
  private readonly busyMs: number;
  private readonly slowMs: number;
  private readonly keepMs: number;
  private view: EditorView | undefined;
  private joined = false;
  private session?: string;
  // Only the last request in flight could have reached disk without an answer.
  private sending?: { first: Step; count: number; epoch: number; version: number };
  /** Events can arrive on the stream before the HTTP reply that gives us their starting document. */
  private early: Record<string, any>[] = [];
  private sealed = false;
  private ended = false;
  private gone = false;
  private off = false;
  /** Why the server can't write the file, while it can't. */
  private held: string | undefined;
  /** A write may finish on the stream before the join or Save response arrives. */
  private writeEvent = 0;
  /** Words that have no place in the note any more and couldn't be kept as a version yet: nothing is sent until they are. */
  private keeping: { version: number; text: string }[] = [];
  private keepingNow = false;
  private queued = false;
  private running: Promise<void> | undefined;
  private settling: Promise<void> | undefined;
  private restarting: Promise<boolean> | undefined;
  private refusals = 0;
  private closing: Promise<void> | undefined;
  /** The window shows another note: it leaves this one as soon as nothing waits here. */
  private parked = false;
  /** The server has this window in the note. */
  private here = false;
  private leaving: Promise<void> | undefined;
  private readonly heard = new Set<(status: LiveStatus) => void>();
  private readonly watched = new Set<(text: string) => void>();
  private last: LiveStatus | undefined;

  constructor(o: LiveOptions) {
    this.path = o.path;
    this.window = o.window;
    this.ask = o.ask;
    this.connected = o.connected;
    this.later = o.later ?? ((fn, ms) => void setTimeout(fn, ms));
    this.debounceMs = o.debounceMs ?? DEBOUNCE_MS;
    this.busyMs = o.busyMs ?? 250;
    this.slowMs = o.slowMs ?? 1000;
    this.keepMs = o.keepMs ?? 5000;
    this.plugins = [...ownHistory(200), livePlugin()];
    this.state = EditorState.create({ doc: parse(o.text), plugins: this.plugins });
  }

  /** The note's text as it is here. */
  get text(): string {
    return serialize(this.state.doc);
  }
  private get live(): LiveState {
    return liveKey.getState(this.state)!;
  }

  /** Joins the note: the window shows it. */
  start() {
    if (this.parked) return;
    void this.settle();
  }

  /** The window shows the note again: it joins it once more. */
  show() {
    if (this.ended) return;
    this.parked = false;
    this.start();
  }

  /**
   * The window shows another note: what was typed goes to the server, and the window leaves the note. The session
   * stays, with its note and history, for when the note shows again. Words that can't be sent keep the window in the
   * note until they are (`again`).
   */
  part(): Promise<void> {
    if (this.ended || this.closing) return Promise.resolve();
    this.parked = true;
    return this.leave();
  }
  private leave(): Promise<void> {
    if (!this.leaving) this.leaving = this.go().finally(() => void (this.leaving = undefined));
    return this.leaving;
  }
  private async go() {
    await this.settling; // a join on its way: this window's way into the note
    if (this.ended || !this.here) return;
    if (this.wanted()) await Promise.race([this.pump(), this.wait(this.slowMs)]);
    // shown again while it was leaving: it stays
    if (this.ended || !this.here || !this.parked) return;
    // words that couldn't be sent keep the window in the note until they are (after())
    if (this.pending || this.held) return; // still need to hear when a failed write succeeds
    try {
      await this.ask("leave", { window: this.window, path: this.path });
    } catch {
      /* nothing answers: the server lets the window go when its stream closes */
    }
    this.here = false;
    // all of it is the server's now, and it writes the file: nothing of this note waits here any more
    this.set({ written: this.live.version });
  }

  /** The state a view of the note starts from: the session's, with the view's own plugins on it. */
  mounted(plugins: Plugin[]): EditorState {
    this.state = this.state.reconfigure({ plugins: [...plugins, ...this.plugins] });
    return this.state;
  }
  /** The view that shows the note; its changes come through `apply`. */
  attach(view: EditorView) {
    this.view = view;
  }
  detach() {
    this.view = undefined;
    this.state = this.state.reconfigure({ plugins: this.plugins });
  }

  /** A change of the note: from the view that shows it, or made here. `outside`: it is not this window's typing, and
   *  whoever else shows the text hears of it. */
  apply(tr: Transaction, outside = false) {
    const was = this.state.doc;
    this.state = this.state.apply(tr);
    if (this.view && !this.view.isDestroyed) this.view.updateState(this.state);
    if (outside && this.state.doc !== was) for (const f of [...this.watched]) f(serialize(this.state.doc));
    this.after();
  }
  private put(tr: Transaction) {
    this.apply(tr, true);
  }
  private set(meta: LiveMeta) {
    this.apply(this.state.tr.setMeta(liveKey, meta));
  }

  /** The note's text was edited as source: the difference comes in as a change made here, one step of its own. */
  source(text: string) {
    const tr = mergeStep(this.state, serialize(this.state.doc), text, true);
    // a live note is never reloaded from disk (livePlugin.ts): the change is this window's typing
    if (tr) this.apply(tr.setMeta("reload", false));
  }

  subscribe(f: (status: LiveStatus) => void) {
    this.heard.add(f);
    return () => void this.heard.delete(f);
  }
  /** Called with the note's text when it changes by something other than this window's own editing. */
  watch(f: (text: string) => void) {
    this.watched.add(f);
    return () => void this.watched.delete(f);
  }

  status(): LiveStatus {
    const live = this.live;
    const head: Head =
      live.closed && live.unconfirmed.length
        ? "not sent"
        : this.held || this.keeping.length
          ? "not saved"
          : !this.joined ||
              this.settling ||
              this.early.length ||
              live.unconfirmed.length ||
              live.written !== live.version
            ? "saving"
            : "saved";
    return {
      joined: this.joined,
      sealed: this.sealed,
      head,
      ...(this.held ? { why: this.held } : {}),
      away: live.closed,
      gone: this.gone,
      off: this.off,
    };
  }

  /** Nothing answers any more: blocks are closed, what was typed waits. */
  away() {
    if (!this.ended) this.set({ closed: true });
  }
  /** The server answers again, or the page's stream opened again: make sure the note is joined and nothing was missed. */
  again() {
    if (this.ended || this.closing) return;
    if (!this.connected()) return this.away();
    // a note that no longer shows is joined again only for the words that wait in it
    if (this.parked && !this.pending && !this.held) return this.set({ closed: false });
    void this.settle();
    this.set({ closed: false });
    void this.keepAgain();
  }

  /** What the server says of this note (live-steps, live-resync, live-saved, live-held, live-gone). */
  event(e: Record<string, any>) {
    if (this.ended || e.path !== this.path) return;
    // A restart can reuse epoch and version numbers. Only the join identifies the new session.
    if (this.settling || this.restarting) return void this.early.push(e);
    if (!this.here) return;
    if (e.type === "live-steps") this.came(e as { epoch: number; from: number; version: number; steps: unknown[] });
    else if (e.type === "live-resync") {
      void this.restart(e as Theirs).then(() => this.after());
    } else if (e.type === "live-saved") {
      if (this.here && e.epoch !== this.live.epoch) return;
      this.writeEvent++;
      this.held = undefined;
      this.set({ written: e.version });
    } else if (e.type === "live-held") {
      this.writeEvent++;
      this.held = typeof e.why === "string" ? e.why : "held";
      this.after();
    } else if (e.type === "live-gone") this.stop("gone");
  }
  private replay() {
    while (this.here && !this.settling && !this.restarting && this.early.length) this.event(this.early.shift()!);
  }
  /** The others' steps, made on the version this window has. */
  private came(e: { epoch: number; from: number; version: number; steps: unknown[] }) {
    const live = this.live;
    if (e.epoch !== live.epoch || e.from !== live.version + 1) {
      // a gap, or the note was read from the file again: what was missed comes with the next join
      if (e.version > live.version) void this.settle();
      return;
    }
    let theirs: Step[];
    try {
      theirs = e.steps.map((s) => Step.fromJSON(schema, s));
    } catch {
      return void this.settle();
    }
    const got = receive(this.state, theirs);
    if (!got) return void this.settle();
    this.rebased(live.version, got);
  }

  /** Words typed here that the server hasn't taken yet. */
  get pending(): boolean {
    return this.live.unconfirmed.length > 0 || this.keeping.length > 0;
  }

  /** What was typed here and not sent is given up: the note is what the server has, and the session ends. */
  drop() {
    if (this.ended) return;
    const got = giveUp(this.state);
    if (got) this.put(got);
    void this.close();
  }

  /** Ctrl S: what was typed is written to the file now. */
  async save(): Promise<{ saved: boolean; why?: string }> {
    if (this.ended) return { saved: false };
    if (!this.joined) await this.settle();
    for (let i = 0; i < 5 && this.live.unconfirmed.length && !this.ended; i++) {
      if (!this.wanted()) return { saved: false };
      await this.pump();
    }
    if (this.ended || this.pending || this.settling || this.restarting) return { saved: false };
    const before = this.writeEvent,
      { epoch, version } = this.live;
    try {
      const r = await this.ask("save", { window: this.window, path: this.path });
      const saved = r.status === 200 && r.body?.saved === true,
        why = typeof r.body?.why === "string" ? r.body.why : undefined;
      if (before === this.writeEvent && this.live.epoch === epoch) {
        if (saved) {
          this.held = undefined;
          this.set({ written: version });
        } else if (why) {
          this.held = why;
          this.after();
        }
      }
      return { saved, ...(why ? { why } : {}) };
    } catch {
      this.away();
      return { saved: false };
    }
  }

  /** The window shows another note, or goes away (`closing`). What was typed goes to the server first. */
  close(closing = false): Promise<void> {
    if (!this.closing)
      this.closing = (async () => {
        if (!closing && !this.ended) {
          // a note that no longer shows isn't joined again just to leave it
          if (!this.joined && !this.parked) await this.settle();
          await Promise.race([this.pump(), this.wait(this.slowMs)]);
        }
        this.ended = true;
        if (!this.here) return;
        try {
          await this.ask("leave", { window: this.window, path: this.path, closing }, closing);
        } catch {
          /* nothing answers: the server lets the window go when its stream closes */
        }
        this.here = false;
      })();
    return this.closing;
  }

  // ── joining, and what was missed meanwhile ──

  private settle(): Promise<void> {
    if (this.ended) return Promise.resolve();
    if (!this.settling)
      this.settling = this.join().finally(() => {
        this.settling = undefined;
        if (!this.here) this.early = [];
        this.replay();
        this.after();
      });
    return this.settling;
  }
  private async join() {
    // shown again while it was leaving: one after the other, so that the leave doesn't come after the join
    await this.leaving;
    if (this.ended) return;
    if (!this.connected()) return this.away();
    let j: Answer;
    const before = this.writeEvent;
    try {
      // a note that no longer shows is joined only to send what waits in it: the window still shows its own note
      j = await this.ask("join", {
        window: this.window,
        path: this.path,
        shown: !this.parked,
        receipt: !!this.sending,
      });
    } catch {
      return this.away();
    }
    if (j.status !== 200) return this.refused(j);
    this.refusals = 0;
    if (this.live.closed && this.connected()) this.set({ closed: false });
    const b = j.body ?? {},
      first = !this.joined;
    this.joined = this.here = true;
    if (b.sealed) {
      this.sealed = true;
      return;
    }
    const live = this.live;
    if (before === this.writeEvent) this.held = !b.saved && typeof b.why === "string" ? b.why : undefined;
    const previous = this.session,
      reopened = !first && b.session !== previous;
    this.session = b.session;
    if (first || reopened) {
      this.snapshot(b, previous, b.receipt);
    } else if (b.epoch !== live.epoch || b.version < live.version) {
      if (!(await this.restart(b))) return;
    } else if (b.version > live.version) {
      // what was missed, if anything: asked for as steps, so that the history and the words typed here stay
      let r: Answer;
      try {
        r = await this.ask("steps", {
          window: this.window,
          path: this.path,
          session: this.session,
          epoch: live.epoch,
          version: live.version,
          steps: [],
        });
      } catch {
        return this.away();
      }
      const s = r.body ?? {};
      if (r.status === 409 && Array.isArray(s.steps)) {
        if (!this.missed(s)) return;
      } else if (r.status === 409 && s.resync) {
        if (!(await this.given(s, b.receipt))) return;
      } else if (r.status === 409 && s.busy) this.later(() => void this.settle(), this.busyMs);
      else if (r.status !== 200) this.refused(r);
    }
    if (before === this.writeEvent && this.live.epoch === b.epoch && this.live.version === b.version) {
      this.set({ written: b.saved ? b.version : Math.min(b.version - 1, this.live.written) });
    }
  }

  /** The server wouldn't take the join: it has no stream of this window (yet), the hub isn't shared, the note is gone. */
  private refused(r: Answer) {
    const id = r.body?.id;
    if (id === "malachite.msg.live-off" || r.status === 413) return this.stop("off");
    if (id === "malachite.msg.file-not-found") return this.stop("gone");
    if (this.ended) return;
    // A stream can take longer to reopen than the first join. Once live, this draft
    // includes peer steps absent from the original disk base. Falling back to a
    // whole-file merge would insert those changes a second time.
    if (this.joined) {
      this.here = false;
      this.away();
    } else if (++this.refusals > REFUSALS) return this.stop("off");
    this.later(() => void this.settle(), r.status >= 500 || r.status === 429 ? this.keepMs : this.slowMs);
  }
  private stop(how: "gone" | "off") {
    if (this.ended) return;
    this.ended = true;
    this.gone = how === "gone";
    this.off = how === "off";
    this.after();
  }

  /** The steps this window missed, each with the window that made it: its own among them are what the server took
   *  without saying so. Whether the pump goes on. */
  private missed(b: { steps: { version: number; step: unknown; by: string }[] }): boolean {
    const all = b.steps.filter((s) => s.version > this.live.version);
    if (!all.length) return true; // nothing new: the answer to an older ask
    // the server's list was cut short, or something else is wrong: the note is read from it again
    if (all[0].version !== this.live.version + 1) return (void this.settle(), false);
    for (let at = 0; at < all.length; ) {
      const own = at;
      while (at < all.length && all[at].by === this.window) at++;
      if (at > own) {
        this.sending = undefined;
        this.set({ ack: at - own, version: all[at - 1].version });
      }
      const from = at;
      while (at < all.length && all[at].by !== this.window) at++;
      if (at === from) continue;
      let theirs: Step[];
      try {
        theirs = all.slice(from, at).map((s) => Step.fromJSON(schema, s.step));
      } catch {
        return (void this.settle(), false);
      }
      const before = this.live.version,
        got = receive(this.state, theirs);
      if (!got) return (void this.settle(), false);
      this.rebased(before, got);
    }
    return true;
  }

  /** The server gives the note as it has it: its steps didn't fit, or it was read from the file again. */
  private async given(b: Theirs, receipt?: Receipt): Promise<boolean> {
    const live = this.live;
    if (b.epoch !== live.epoch || b.version < live.version) return this.restart(b);
    this.snapshot(b, this.session, receipt);
    return true;
  }

  /** After a restart or a truncated log, only a receipt can identify a batch in a changed note.
   *  Keep an uncertain prefix in Versions and rebase just the later typing on the server's note. */
  private snapshot(theirs: Theirs, previous?: string, receipt?: Receipt) {
    const sent = this.sending,
      live = this.live;
    this.sending = undefined;
    const version = previous === this.session ? live.version : 0,
      replay = () =>
        this.rebased(
          version,
          resync(this.state, theirs, undefined, previous !== undefined && previous !== this.session),
        );
    if (!sent || live.unconfirmed[0]?.step !== sent.first) return replay();

    const accepted =
      receipt && receipt.session === previous && receipt.epoch === sent.epoch && receipt.version === sent.version;
    if (!accepted) {
      // Reconstruct both ends of the request. An unchanged base still needs the entire batch.
      let doc = this.state.doc;
      for (let i = live.unconfirmed.length - 1; i >= sent.count; i--)
        doc = live.unconfirmed[i].inverted.apply(doc).doc!;
      const prefix = serialize(doc);
      if (prefix !== theirs.text) {
        for (let i = sent.count - 1; i >= 0; i--) doc = live.unconfirmed[i].inverted.apply(doc).doc!;
        if (serialize(doc) === theirs.text) return replay();
        const got = resync(this.state, theirs, sent.count);
        return this.rebased(0, { tr: got.tr, lost: got.lost ?? prefix });
      }
    }
    this.set({ ack: sent.count, version: live.version });
    replay();
  }

  /** The server's note is another one than this window's (the file changed on disk, the server started again): what
   *  was typed here is a version of its own first, as what the server had is when the file changes under it. */
  private restart(theirs: Theirs): Promise<boolean> {
    // one at a time: the pump may meet the same change while the note is being begun again
    if (!this.restarting)
      this.restarting = this.rebegin(theirs).finally(() => {
        this.restarting = undefined;
        this.replay();
      });
    return this.restarting;
  }
  private async rebegin(theirs: Theirs): Promise<boolean> {
    const live = this.live;
    this.held = "why" in theirs && typeof theirs.why === "string" ? theirs.why : undefined;
    if (!live.unconfirmed.length) {
      this.put(resync(this.state, theirs).tr);
      return true;
    }
    const text = serialize(this.state.doc);
    if (await this.keep(0, text)) {
      // Only the prefix existed in the version just kept. Later typing is based on that version.
      // A steps reply may also have acknowledged part of that prefix during the wait.
      const last = live.unconfirmed.at(-1)!,
        kept = this.live.unconfirmed.indexOf(last) + 1;
      if (this.live.unconfirmed.length === kept) this.put(whole(this.state, theirs));
      else {
        const got = resync(this.state, theirs, kept);
        this.rebased(0, got);
      }
      return true;
    }
    // no version can be made of them now: they go on top of the server's note where they still fit, and wait for
    // another try when some have no place there
    const got = resync(this.state, theirs);
    if (got.lost) {
      this.hold(0, got.lost);
      return false;
    }
    this.put(got.tr);
    return true;
  }

  // ── words that have no place in the note any more ──

  /** Kept as a version of their own, before the change that took their place. */
  private async keep(version: number, text: string): Promise<boolean> {
    try {
      const r = await this.ask("keep", { window: this.window, path: this.path, version, text });
      return r.status === 200 && r.body?.kept === true;
    } catch {
      return false;
    }
  }
  /** Register the recovery before the transaction can announce Saved or let a parked window leave. */
  private rebased(version: number, got: { tr: Transaction; lost: string | null }) {
    if (got.lost) this.keeping.push({ version, text: got.lost });
    // The target was removed. Wait for the writer to choose a place instead of
    // letting the next key go to the nearest surviving paragraph.
    if (got.tr.getMeta("liveLostCaret")) this.view?.dom.blur();
    this.put(got.tr);
    if (got.lost) void this.keepAgain();
  }
  private hold(version: number, text: string) {
    this.keeping.push({ version, text });
    this.after();
    this.later(() => void this.keepAgain(), this.keepMs);
  }
  private async keepAgain() {
    if (this.keepingNow || this.ended) return;
    this.keepingNow = true;
    try {
      while (this.keeping.length) {
        const k = this.keeping[0];
        if (!(await this.keep(k.version, k.text))) break;
        this.keeping.shift();
      }
      if (this.keeping.length) this.later(() => void this.keepAgain(), this.keepMs);
    } finally {
      this.keepingNow = false;
      this.after();
    }
  }

  // ── sending what was typed here ──

  private wanted(): boolean {
    return (
      this.here &&
      !this.live.closed &&
      !this.sealed &&
      !this.ended &&
      !this.settling &&
      !this.restarting &&
      !this.keeping.length &&
      this.connected() &&
      this.live.unconfirmed.length > 0
    );
  }
  private after() {
    if (this.early.length) return;
    this.kick();
    // a note that no longer shows, with nothing left to send: the window leaves it
    if (
      this.parked &&
      this.here &&
      this.connected() &&
      !this.settling &&
      !this.restarting &&
      !this.leaving &&
      !this.held &&
      !this.pending
    )
      void this.leave();
    const s = this.status(),
      l = this.last;
    if (
      l &&
      l.joined === s.joined &&
      l.sealed === s.sealed &&
      l.head === s.head &&
      l.why === s.why &&
      l.away === s.away &&
      l.gone === s.gone &&
      l.off === s.off
    )
      return;
    this.last = s;
    for (const f of [...this.heard]) f(s);
  }
  /** Typing is gathered for a moment, then sent: one request at a time, each on the version the server has. */
  private kick() {
    if (this.queued || this.running || !this.wanted()) return;
    this.queued = true;
    this.later(() => void ((this.queued = false), this.pump()), this.debounceMs);
  }
  private pump(): Promise<void> {
    if (!this.running) this.running = this.run().finally(() => void ((this.running = undefined), this.after()));
    return this.running;
  }
  private async run() {
    while (this.wanted() && (await this.once())) {
      /* what was typed meanwhile goes too */
    }
  }
  /** One request with what waits here. Whether to go on. */
  private async once(): Promise<boolean> {
    const live = this.live,
      mine = live.unconfirmed.slice(0, STEPS).map((u) => u.step.toJSON());
    let r: Answer;
    const session = this.session;
    this.sending = { first: live.unconfirmed[0].step, count: mine.length, epoch: live.epoch, version: live.version };
    try {
      r = await this.ask("steps", {
        session,
        window: this.window,
        path: this.path,
        epoch: live.epoch,
        version: live.version,
        steps: mine,
      });
    } catch {
      this.away();
      return false;
    }
    if (session !== this.session) return false;
    this.sending = undefined;
    const b = r.body ?? {};
    if (r.status === 200) {
      // A reconnect may already have confirmed these steps from the log.
      if (this.live.version === live.version && this.live.epoch === live.epoch)
        this.set({ ack: mine.length, version: typeof b.version === "number" ? b.version : live.version + mine.length });
      return true;
    }
    // a route is writing the hub's files, or this window has sent more than a person could type: wait, then go on
    if ((r.status === 409 && b.busy) || r.status === 429) {
      await this.wait(r.status === 429 ? this.slowMs : this.busyMs);
      return true;
    }
    if (r.status === 409 && Array.isArray(b.steps)) return this.missed(b);
    if (r.status === 409 && b.resync) return this.given(b);
    // the window's stream is closed on the server, or it isn't in the note any more: it joins again
    if (r.status === 409) return (void this.settle(), false);
    this.refused(r);
    return false;
  }
  private wait(ms: number): Promise<void> {
    return new Promise((done) => this.later(done, ms));
  }
}
