// A window's part of live editing (client/liveSession.ts) against the server's (server/live.ts), in one process: what
// one window types shows in the other, the server puts both in order and writes the file; what was missed, lost or
// typed without a connection comes in and goes out when the connection is back, and nothing is lost on the way.
import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { closeHistory } from "prosemirror-history";
import type { Node } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { Transform } from "prosemirror-transform";
import { liveKey, type LiveState } from "../client/editor/livePlugin.ts";
import { undo } from "../client/editor/ownUndo.ts";
import { type Answer, type Head, LiveSession, type LiveStatus } from "../client/liveSession.ts";
import type { Edits, Part } from "../server/edits.ts";
import { type Hub, HubError } from "../server/hub.ts";
import { Live, type LiveTimes } from "../server/live.ts";
import { Reply } from "../server/routes/context.ts";
import type { Who } from "../server/who.ts";
import { parse, schema, serialize, sourceOf } from "../shared/noteDocument.ts";
import { checkTypingNote, type Key, type Sample, observeTyping, replayTyping } from "./typing.ts";

const NOTE = "alpha\n\nbeta\n\ngamma\n";
const OTHER = "# B\n\nsecond\n";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-live-session-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
let worlds = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const turn = () => new Promise((r) => setImmediate(r));
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** Where `word` stands in `doc`, `at` characters into it. */
function place(doc: Node, word: string, at = word.length): number {
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos < 0 && n.isText && n.text!.includes(word)) pos = p + n.text!.indexOf(word) + at;
  });
  assert.ok(pos >= 0, word + " is in the note");
  return pos;
}

/** A window's event stream, as the server writes to it. */
class Stream {
  events: Record<string, any>[] = [];
  writableEnded = false;
  destroyed = false;
  write(chunk: string) {
    for (const part of chunk.split("\n\n")) if (part.startsWith("data: ")) this.events.push(JSON.parse(part.slice(6)));
    return true;
  }
  end() {
    this.writableEnded = true;
  }
}

/** A hub with one note, its live server, and the windows on it. */
class World {
  root: string;
  live: Live;
  /** What the sessions wait for; the tests run it. */
  timers: (() => void)[] = [];
  wins: Win[] = [];
  /** Each time the file was written, with the parts it was made of, in order. */
  written: { parts: (Part & { from: number })[]; text: string }[] = [];
  /** Words kept as a version of their own. */
  rescued: { text: string; by: Who | null }[] = [];
  replaced: string[] = [];
  failWrite = false;
  failKeep = false;
  liveOff = false;
  /** Events reach a window before the answer to its own request (else after it). */
  eventsFirst = false;
  /** The server's time, when the test sets it. */
  clock: number | null = null;

  constructor(times: LiveTimes = {}) {
    this.root = path.join(tmp, "hub" + ++worlds);
    fs.mkdirSync(path.join(this.root, ".paperboat"), { recursive: true });
    fs.writeFileSync(path.join(this.root, "a.md"), NOTE);
    fs.writeFileSync(path.join(this.root, "b.md"), OTHER);
    this.live = this.make(times);
  }
  /** A server for this hub: the same one, or one that started again. */
  make(times: LiveTimes = {}): Live {
    const root = this.root,
      world = this,
      hub = {
        root,
        author: "Owner",
        resolve: (rel: string) => path.join(root, rel),
        rel: (abs: string) => path.relative(root, abs),
        writable: () => {},
        write: (rel: string, text: string) => fs.writeFileSync(path.join(root, rel), text),
      } as unknown as Hub,
      edits = {
        saves: (_rel: string, parts: (Part & { from: number })[], _commit: unknown, write: (text: string) => void) => {
          if (world.failWrite) throw new Error("the disk is full");
          world.written.push({ parts: parts.map((p) => ({ ...p })), text: parts.at(-1)!.text });
          write(parts.at(-1)!.text);
        },
        asVersions: (_rel: string, parts: Part[]) => {
          world.replaced.push(...parts.map((p) => p.text));
        },
        rescue: (_rel: string, text: string, by: Who | null) => {
          if (world.failKeep) throw new Error("no version can be made");
          world.rescued.push({ text, by });
          return true;
        },
      } as unknown as Edits;
    return new Live({
      hub: () => hub,
      edits: () => edits,
      commit: () => ({}),
      now: () => world.clock ?? Date.now(),
      writeMs: 10,
      retryMs: 10,
      sweepMs: 60_000,
      ...times,
    });
  }
  get file() {
    return fs.readFileSync(path.join(this.root, "a.md"), "utf8");
  }
  get other() {
    return fs.readFileSync(path.join(this.root, "b.md"), "utf8");
  }
  /** Another program writes the file. */
  outside(text: string) {
    fs.writeFileSync(path.join(this.root, "a.md"), text);
    this.live.settle();
  }
  open(name: string, id: string, withStream = true): Win {
    const w = new Win(this, name, id);
    if (withStream) this.live.open(w.stream as unknown as http.ServerResponse, id, w.who);
    this.wins.push(w);
    w.session.start();
    return w;
  }
  /** What the windows wait for runs, and what the server said reaches them, until nothing is left to do. */
  async tick(times = 12) {
    for (let i = 0; i < times; i++) {
      for (const w of this.wins) w.deliver();
      while (this.timers.length) this.timers.shift()!();
      await turn();
    }
    for (const w of this.wins) w.deliver();
  }
  stop() {
    this.live.stop();
  }
}

/** A window: its stream, and its session on a.md; with `show()`, one on b.md under the same window. */
class Win {
  session: LiveSession;
  /** The session on b.md, when the window shows that note too. */
  second: LiveSession | undefined;
  stream = new Stream();
  /** The server doesn't answer. */
  online = true;
  /** Routes whose answer is lost after the server has taken the request. */
  drop = new Set<string>();
  /** Lose the next request before it reaches the server. */
  unreachable = false;
  /** Let the stream and typing overtake one HTTP reply. */
  delay?: { route: string; until: Promise<void> };
  asks: string[] = [];
  /** Everything the server wrote to its stream. */
  heard: Record<string, any>[] = [];
  who: Who;
  world: World;
  id: string;

  constructor(world: World, name: string, id: string) {
    this.world = world;
    this.id = id;
    this.who = { name, guest: "guest-" + name };
    this.session = this.make("a.md", world.file);
  }
  private make(path: string, text: string) {
    const world = this.world,
      who = this.who;
    return new LiveSession({
      window: this.id,
      path,
      text,
      ask: async (route, body) => {
        this.asks.push(route);
        if (this.unreachable) {
          this.unreachable = false;
          this.online = false;
        }
        if (!this.online) throw new Error("nothing answers");
        if (world.liveOff) return { status: 404, body: { id: "malachite.msg.live-off" } };
        let out: unknown;
        try {
          out = (world.live[route] as (b: unknown, w: Who) => unknown)(body, who);
        } catch (e) {
          if (e instanceof HubError) return { status: e.status, body: { error: e.message, id: e.id } };
          throw e;
        }
        if (world.eventsFirst) for (const w of world.wins) w.deliver();
        if (this.drop.delete(route)) {
          this.online = false; // the connection went with the answer
          throw new Error("the answer never came");
        }
        // as it goes over the wire: steps as JSON
        const json = JSON.parse(JSON.stringify(out instanceof Reply ? out.body : out));
        if (this.delay?.route === route) await this.delay.until;
        return out instanceof Reply
          ? { status: out.status, body: json }
          : { status: 200, body: json as Answer["body"] };
      },
      connected: () => this.online,
      later: (fn) => void world.timers.push(fn),
    });
  }
  /** The window shows b.md as well: a session of its own, under the same window. */
  show() {
    this.second = this.make("b.md", this.world.other);
    this.second.start();
    return this.second;
  }
  get text() {
    return this.session.text;
  }
  get live(): LiveState {
    return liveKey.getState(this.session.state)!;
  }
  get status(): LiveStatus {
    return this.session.status();
  }
  get head(): Head {
    return this.status.head;
  }
  deliver() {
    // nothing reaches a window without a connection; what it missed comes with its next join
    if (!this.online) return void (this.stream.events.length = 0);
    for (const e of this.stream.events.splice(0)) {
      this.heard.push(e);
      this.session.event(e);
      this.second?.event(e);
    }
  }
  /** The caret after `word` (or `into` it), and `words` typed there. */
  type(words: string, word: string, into = word.length): this {
    const doc = this.session.state.doc,
      pos = place(doc, word, into);
    this.session.apply(this.session.state.tr.setSelection(TextSelection.create(doc, pos)).insertText(words));
    return this;
  }
  /** The paragraph whose text is `word`, deleted. */
  dropParagraph(word: string): this {
    const doc = this.session.state.doc;
    let from = -1,
      size = 0;
    doc.forEach((node, offset) => {
      if (node.textContent === word) [from, size] = [offset, node.nodeSize];
    });
    assert.ok(from >= 0, word + " is a paragraph of the note");
    this.session.apply(this.session.state.tr.delete(from, from + size));
    return this;
  }
  undo(): this {
    undo(this.session.state, (tr) => this.session.apply(tr));
    return this;
  }
  offline() {
    this.online = false;
    this.session.away();
    this.second?.away();
  }
  back() {
    this.online = true;
    this.session.again();
    this.second?.again();
  }
}

/** For what waits on the server's own timers (the file being written). */
async function eventually(world: World, ok: () => boolean, what: string) {
  for (let i = 0; i < 300 && !ok(); i++) {
    await world.tick(2);
    await sleep(10);
  }
  assert.ok(ok(), "waited for " + what);
}

test("what one window types shows in the other letter by letter, and the server writes the file", async (t) => {
  // Both letters must arrive inside one debounce interval, even on a busy runner.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const world = new World({ writeMs: 10 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  assert.deepEqual([a.status.joined, b.status.joined], [true, true]);
  assert.equal(a.text, NOTE);
  assert.equal(a.head, "saved");
  const heads: Head[] = [],
    seen: string[] = [];
  a.session.subscribe((s) => heads.push(s.head));
  b.session.watch((text) => seen.push(text));
  a.type("h", "alpha");
  assert.equal(a.head, "saving");
  await world.tick();
  assert.equal(b.text, "alphah\n\nbeta\n\ngamma\n");
  assert.deepEqual(seen, ["alphah\n\nbeta\n\ngamma\n"]);
  a.type("i", "alphah");
  await world.tick();
  const text = "alphahi\n\nbeta\n\ngamma\n";
  assert.equal(b.text, text);
  assert.equal(world.written.length, 0);
  t.mock.timers.tick(10);
  t.mock.timers.reset();
  await eventually(
    world,
    () => world.file === text && a.head === "saved" && b.head === "saved",
    "the file to be written",
  );
  assert.deepEqual(heads, ["saving", "saved"]);
  assert.equal(world.written.length, 1);
  world.stop();
});

test("the server puts two windows' changes in order, and both end with the same note", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.type(" one", "alpha");
  b.type(" two", "gamma"); // made on what each window had: neither has heard the other yet
  await world.tick();
  const text = "alpha one\n\nbeta\n\ngamma two\n";
  assert.equal(a.text, text);
  assert.equal(b.text, text);
  assert.equal(a.live.unconfirmed.length + b.live.unconfirmed.length, 0);
  assert.equal(a.live.version, b.live.version);
  await eventually(world, () => world.file === text, "the file to have both");
  world.stop();
});

test("steps that come in before the answer to a window's own steps are not taken twice", async () => {
  const world = new World();
  world.eventsFirst = true;
  const a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.type(" x", "alpha");
  b.type(" y", "gamma");
  await world.tick();
  const text = "alpha x\n\nbeta\n\ngamma y\n";
  assert.equal(a.text, text);
  assert.equal(b.text, text);
  assert.equal(a.live.version, b.live.version);
  world.stop();
});

test("Ctrl Z takes back what was typed here, and nothing else", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.type(" x", "alpha");
  b.type(" y", "gamma");
  await world.tick();
  a.undo();
  assert.equal(a.text, "alpha\n\nbeta\n\ngamma y\n");
  await world.tick();
  assert.equal(b.text, "alpha\n\nbeta\n\ngamma y\n");
  await eventually(world, () => world.file === b.text, "the file to lose only x");
  world.stop();
});

test("without a connection the window goes on writing, blocks stay closed, and it is sent when the connection is back", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.offline();
  assert.equal(b.status.away, true);
  b.type(" and more", "beta");
  assert.equal(b.head, "not sent");
  // a block can't be changed meanwhile: a snippet after the first paragraph
  const end = b.session.state.doc.child(0).nodeSize;
  b.session.apply(b.session.state.tr.insert(end, schema.nodes.code_block.createAndFill()!));
  assert.equal(b.text, "alpha\n\nbeta and more\n\ngamma\n");
  assert.equal(b.live.unconfirmed.length, 1);
  await world.tick();
  assert.equal(a.text, NOTE); // nothing reached the other window
  b.back();
  await world.tick();
  const text = "alpha\n\nbeta and more\n\ngamma\n";
  assert.equal(a.text, text);
  assert.equal(b.text, text);
  assert.equal(b.status.away, false);
  await eventually(world, () => world.file === text && b.head === "saved", "the file to be written");
  world.stop();
});

test("what was missed while the connection was gone comes in, and what was typed here goes out", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.offline();
  a.type(" A1", "alpha");
  await world.tick();
  a.type(" A2", "alpha A1");
  await world.tick();
  b.type(" B1", "gamma");
  b.back();
  await world.tick();
  const text = "alpha A1 A2\n\nbeta\n\ngamma B1\n";
  assert.equal(a.text, text);
  assert.equal(b.text, text);
  assert.equal(b.live.unconfirmed.length, 0);
  assert.equal(b.live.version, a.live.version);
  world.stop();
});

for (const route of ["save", "leave"] as const)
  for (const reset of ["before", "during"] as const)
    test(`${route} cannot confirm an ACK from a file replaced ${reset} the writer`, async (t) => {
      const world = new World({ writeMs: 60_000 }),
        a = world.open("Ada", "win-ada-0001");
      t.after(() => world.stop());
      await world.tick();
      a.type(" draft", "alpha");
      await world.tick();
      const draft = a.text,
        replacement = NOTE.replace("beta", "replacement");
      assert.deepEqual([a.live.epoch, a.live.version, a.live.written], [1, 1, 0]);
      const stale: string[] = [];
      a.session.subscribe((s) => {
        if (s.head === "saved" && a.live.epoch === 1) stale.push(a.text);
      });
      if (reset === "before") world.outside(replacement);
      else fs.writeFileSync(path.join(world.root, "a.md"), replacement);
      a.stream.events.length = 0;
      if (route === "save") assert.equal((await a.session.save()).saved, false);
      else await a.session.part();
      a.stream.events.length = 0;
      await world.tick();
      assert.deepEqual(stale, []);
      assert.deepEqual(world.replaced, [draft]);
      assert.equal(world.file, replacement);
      assert.equal(a.text, replacement);
      assert.ok(a.asks.slice(a.asks.indexOf(route) + 1).includes("join"));
      assert.equal(world.written.length, 0);
      const fresh = world.open("Cy", "win-cy-00003");
      await world.tick();
      assert.equal(fresh.text, replacement);
      assert.equal(fresh.head, "saved");
    });

for (const mode of ["leave", "failed leave", "higher old version"] as const)
  test(`a missed reset and an unwritten peer edit require a leave flush (${mode})`, async (t) => {
    const fail = mode === "failed leave";
    const world = new World({ writeMs: 60_000, retryMs: 60_000 }),
      a = world.open("Ada", "win-ada-0001"),
      b = world.open("Bo", "win-bo-0002");
    t.after(() => world.stop());
    await world.tick();
    if (mode === "higher old version") {
      a.type(" first", "gamma");
      await world.tick();
      a.type(" second", "gamma");
      await world.tick();
      assert.equal((await a.session.save()).saved, true);
      await world.tick();
    }
    const previous = a.text,
      writes = world.written.length;
    const file = NOTE.replace("gamma", "changed");
    world.outside(file);
    a.stream.events.length = 0;
    await world.tick();
    b.type(" peer", "beta");
    a.online = false;
    await world.tick();
    a.online = true;
    assert.deepEqual(
      [a.live.epoch, a.live.version, b.live.epoch, b.live.version],
      [1, mode === "higher old version" ? 2 : 0, 2, 1],
    );
    a.type(" local", "alpha");
    const heads: Head[] = [];
    a.session.subscribe((s) => heads.push(s.head));
    await world.tick();
    assert.deepEqual(
      world.rescued.map((r) => r.text),
      [previous.replace("alpha", "alpha local")],
    );
    assert.equal(world.file, file);
    assert.deepEqual([a.live.epoch, a.live.version, a.live.written, a.head], [2, 1, 0, "saving"]);
    assert.ok(!heads.includes("saved"));
    assert.equal(a.text, b.text);
    world.failWrite = fail;
    await a.session.part();
    await world.tick();
    if (fail) {
      assert.equal(a.head, "not saved");
      assert.equal(world.file, file);
      world.failWrite = false;
      assert.equal((await a.session.save()).saved, true);
      await world.tick();
    }
    assert.equal(world.file, file.replace("beta", "beta peer"));
    assert.equal(world.written.length, writes + 1);
    const fresh = world.open("Cy", "win-cy-00003");
    await world.tick();
    assert.equal(fresh.text, world.file);
    assert.equal(fresh.head, "saved");
  });

test("an older HTTP resync cannot replace newer streamed edits or skip the leave flush", async (t) => {
  const world = new World({ writeMs: 60_000, logMax: 1 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  a.type(" first", "alpha");
  await world.tick();
  // Hold Ada's stream while the host evicts v2. Her request at v1 gets a v3 snapshot.
  world.wins = [b];
  for (const word of ["beta", "gamma"]) {
    b.type(" peer", word);
    await world.tick();
  }
  assert.deepEqual([a.live.version, b.live.version], [1, 3]);
  const reply = gate();
  a.delay = { route: "steps", until: reply.promise };
  a.type(" local", "first");
  await world.tick();
  assert.deepEqual(a.asks, ["join", "steps", "steps"]);
  b.type(" latest", "gamma peer");
  await world.tick();
  world.wins.push(a);
  a.deliver();
  const expected = "alpha first local\n\nbeta peer\n\ngamma peer latest\n";
  assert.equal(a.text, expected);
  assert.deepEqual([a.live.version, a.live.written, a.live.unconfirmed.length], [4, 0, 1]);
  const heads: Head[] = [];
  a.session.subscribe((s) => heads.push(s.head));
  reply.resolve();
  await world.tick();
  assert.deepEqual([a.live.version, a.live.written, a.head, a.text], [5, 0, "saving", expected]);
  assert.equal(b.text, expected);
  assert.equal(world.file, NOTE);
  assert.deepEqual(world.rescued, []);
  assert.ok(!heads.includes("saved"));
  await a.session.close();
  await world.tick();
  assert.equal(world.file, expected);
  assert.equal(world.written.length, 1);
  assert.equal(b.head, "saved");
  const fresh = world.open("Cy", "win-cy-00003");
  await world.tick();
  assert.equal(fresh.text, expected);
  assert.equal(fresh.head, "saved");
});

test("a quiet window uses the current session's head to recover a missing save or a gap beyond the log", async (t) => {
  const world = new World({ writeMs: 60_000, logMax: 1 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  a.type(" first", "alpha");
  await world.tick();
  assert.equal((await a.session.save()).saved, true);
  const saved = b.stream.events.splice(0).find((e) => e.type === "live-saved");
  assert.ok(saved);
  assert.equal(b.head, "saving");
  const head = { ...saved, type: "live-head", saved: true };
  b.session.event({ ...head, session: "old-session" });
  assert.equal(b.head, "saving");
  b.session.event(head);
  assert.equal(b.head, "saved");
  b.online = false; // drop events without a disconnect or a rejoin
  for (const word of ["beta", "gamma"]) {
    a.type(" more", word);
    await world.tick();
  }
  assert.equal((await a.session.save()).saved, true);
  await world.tick();
  b.online = true;
  assert.equal(b.live.version, 1);
  const latest = { ...head, version: 3, sequence: 2 };
  b.session.event({ ...latest, session: "old-session" });
  await world.tick();
  assert.deepEqual(b.asks, ["join"]);
  b.session.event(latest);
  await world.tick();
  assert.deepEqual([b.text, b.live.version, b.live.written, b.head], [world.file, 3, 3, "saved"]);
  b.session.event(head);
  b.session.event(latest);
  await world.tick();
  assert.deepEqual(b.asks, ["join", "join", "steps"]);
  assert.equal(world.written.length, 2);
  // The head can include this window's own batch before its reply arrives.
  const reply = gate();
  b.delay = { route: "steps", until: reply.promise };
  b.type(" here", "alpha");
  await world.tick();
  b.session.event({ ...latest, version: 4, saved: false });
  await world.tick();
  assert.deepEqual(b.asks, ["join", "join", "steps", "steps"]);
  reply.resolve();
  await world.tick();
  assert.equal(b.live.version, 4);
  assert.equal(b.text, a.text);
});

test("steps the server took without saying so are not sent twice", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.drop.add("steps");
  b.type(" q", "beta");
  await world.tick();
  const text = "alpha\n\nbeta q\n\ngamma\n";
  assert.equal(a.text, text); // the server took them
  assert.equal(b.live.unconfirmed.length, 1); // but the answer never came
  assert.equal(b.live.version, 0);
  assert.equal(b.status.away, true);
  b.back();
  await world.tick();
  assert.deepEqual(b.asks.slice(-2), ["join", "steps"]);
  assert.equal(b.live.unconfirmed.length, 0);
  assert.equal(b.live.version, 1);
  assert.equal(b.text, text);
  world.stop();
});

test("steps too far behind are given as the note's text, with what was typed here on top", async () => {
  const world = new World({ logMax: 2 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.offline();
  for (const add of [" A1", " A2", " A3", " A4"]) {
    a.type(add, a.session.state.doc.child(0).textContent);
    await world.tick();
  }
  assert.equal(a.text, "alpha A1 A2 A3 A4\n\nbeta\n\ngamma\n");
  b.type(" B1", "gamma");
  b.back();
  await world.tick();
  const text = "alpha A1 A2 A3 A4\n\nbeta\n\ngamma B1\n";
  assert.equal(b.text, text);
  assert.equal(a.text, text);
  assert.equal(b.live.unconfirmed.length, 0);
  assert.equal(b.live.version, a.live.version);
  world.stop();
});

test("words typed where somebody else deleted the paragraph are kept as a version before the deletion", async () => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.offline();
  b.type(" lost words", "beta");
  a.dropParagraph("beta");
  await world.tick();
  assert.equal(a.text, "alpha\n\ngamma\n");
  b.back();
  await world.tick();
  const text = "alpha\n\ngamma\n";
  assert.equal(b.text, text); // the deletion won
  assert.equal(a.text, text);
  world.live.close(); // nobody has it open: what was typed is written
  assert.equal(world.file, text);
  const parts = world.written.at(-1)!.parts;
  assert.deepEqual(
    parts.map((p) => p.by?.name),
    ["Bo", "Ada"],
  );
  assert.equal(parts[0].text, "alpha\n\nbeta lost words\n\ngamma\n");
  assert.equal(parts[1].text, text);
  world.stop();
});

test("a failed keep before a pending deletion blocks saved and leave through the peer's save", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  b.offline();
  b.type(" lost words", "beta");
  const draft = b.text;
  a.dropParagraph("beta");
  await world.tick();
  world.failKeep = true;
  b.back();
  await world.tick();
  assert.equal((await b.session.save()).saved, false);
  await b.session.part();
  await a.session.save();
  await world.tick();
  assert.equal(world.file, "alpha\n\ngamma\n");
  assert.deepEqual([b.head, b.session.pending, b.asks.includes("leave")], ["not saved", true, false]);
  world.failKeep = false;
  await world.tick();
  assert.deepEqual(world.rescued, [{ text: draft, by: b.who }]);
  assert.equal(b.asks.at(-1), "leave");
  assert.equal(b.session.pending, false);
});

test("words that can't be kept as a version wait, and nothing is sent until they are", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  world.failKeep = true;
  b.offline();
  b.type(" lost words", "beta");
  a.dropParagraph("beta");
  await world.tick();
  await eventually(world, () => world.file === "alpha\n\ngamma\n", "the deletion to be written");
  b.back();
  await world.tick();
  assert.equal(b.head, "not saved");
  assert.equal(b.text, "alpha\n\ngamma\n");
  b.type(" more", "alpha");
  await world.tick();
  assert.equal(a.text, "alpha\n\ngamma\n"); // nothing else is sent meanwhile
  world.failKeep = false;
  await world.tick();
  assert.equal(world.rescued.length, 1);
  assert.equal(world.rescued[0].text, "alpha\n\nbeta lost words\n\ngamma\n");
  assert.equal(a.text, "alpha more\n\ngamma\n");
  assert.equal(b.head !== "not saved", true);
  world.stop();
});

test("the file changes on disk: what was typed is a version of its own, and the note is what the file says", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.type(" mine", "alpha"); // not sent yet
  b.offline();
  b.type(" yours", "gamma");
  const other = "# Other\n\nfrom another program\n";
  world.outside(other);
  await world.tick();
  assert.equal(a.text, other);
  assert.deepEqual(
    world.rescued.map((r) => r.by?.name),
    ["Ada"],
  );
  assert.equal(world.rescued[0].text, "alpha mine\n\nbeta\n\ngamma\n");
  b.back();
  await world.tick();
  assert.equal(b.text, other);
  assert.equal(world.rescued.length, 2);
  assert.equal(world.rescued[1].text, "alpha\n\nbeta\n\ngamma yours\n");
  await eventually(world, () => world.file === other, "the file to stay as the other program wrote it");
  world.stop();
});

test("a peer insertion between a sent prefix and its offline ending keeps the intact word in a version", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  a.type(" ow", "alpha");
  await world.tick();
  await a.session.save();
  a.offline();
  a.type("ner5;", " ow");
  const intact = a.text;
  b.type(" peer", " ow");
  await world.tick();
  a.back();
  await world.tick();
  await a.session.save();
  assert.equal(world.file, "alpha ow peerner5;\n\nbeta\n\ngamma\n");
  assert.equal(b.text, world.file);
  assert.ok(world.written.flatMap((w) => w.parts).some((p) => p.text === intact));
});

test("when the server starts again with the same file, unsent words go onto the saved text", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  a.type(" saved", "alpha");
  await world.tick();
  await eventually(world, () => world.file === "alpha saved\n\nbeta\n\ngamma\n", "the file to be written");
  a.type(" unsent", "beta"); // typed while the server was down
  world.live.stop();
  world.live = world.make();
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.back();
  await world.tick();
  assert.equal(a.text, "alpha saved\n\nbeta unsent\n\ngamma\n");
  await eventually(
    world,
    () => world.file === a.text && a.head === "saved",
    "the unsent words to reach the new server",
  );
  assert.equal(world.rescued.length, 0);
  world.stop();
});

test("after a failed write and restart, a peer's queued change cannot mask a failed recovery", async (t) => {
  const world = new World({ writeMs: 60_000, retryMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  a.type(" owner35;", "beta");
  await world.tick();
  world.failWrite = true;
  assert.equal((await a.session.save()).saved, false);
  assert.deepEqual([a.live.version, a.live.written, a.live.unconfirmed.length], [1, 0, 0]);
  const draft = a.text;
  a.offline();
  world.stop();
  world.live = world.make({ writeMs: 60_000 });
  world.failWrite = false;
  const b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.type(" peer", "gamma");
  await world.tick();
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  world.failKeep = true;
  const heads: Head[] = [];
  a.session.subscribe((s) => heads.push(s.head));
  a.back();
  await world.tick();
  assert.equal(a.text, NOTE.replace("gamma", "gamma peer"));
  assert.deepEqual([a.head, a.session.pending, world.file], ["not saved", true, NOTE]);
  assert.equal((await a.session.save()).saved, false);
  assert.ok(!heads.includes("saved"));
  world.failKeep = false;
  await world.tick();
  assert.deepEqual(world.rescued, [{ text: draft, by: a.who }]);
  assert.deepEqual([world.file, a.head], [NOTE, "saving"]);
  await b.session.save();
  await world.tick();
  assert.deepEqual([world.file, a.text, a.head], [b.text, b.text, "saved"]);
  assert.equal(a.asks.filter((route) => route === "steps").length, 1);
});

test("the server can't write the file: nothing is lost, the status says so, and it is saved when it can", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  world.failWrite = true;
  a.type(" held", "alpha");
  await world.tick();
  await eventually(world, () => a.head === "not saved", "the status to say the file isn't written");
  assert.equal(a.text, "alpha held\n\nbeta\n\ngamma\n");
  assert.equal(world.written.length, 0);
  const b = world.open("Bo", "win-bo-0002");
  const heads: Head[] = [];
  b.session.subscribe((s) => heads.push(s.head));
  await world.tick();
  assert.deepEqual(heads, ["not saved"]);
  assert.equal(b.status.why, "the disk is full");
  assert.equal(b.text, a.text);
  assert.deepEqual(await b.session.save(), { saved: false, why: b.status.why });
  await a.session.part(); // the failed note stays subscribed until the retry writes it
  assert.equal(a.head, "not saved");
  world.failWrite = false;
  await eventually(
    world,
    () => a.head === "saved" && b.head === "saved" && world.file === a.text,
    "the file to be written when it can",
  );
  assert.equal(b.status.why, undefined);
  assert.equal(world.written.length, 1);
  assert.equal(a.asks.at(-1), "leave");
  world.stop();
});

for (const outcome of ["retry", "new failure", "new success", "restart after failure"] as const)
  test(`rejoin supersedes the delayed Save after a peer's ${outcome}`, async (t) => {
    const world = new World({ writeMs: 60_000, retryMs: 60_000 });
    t.after(() => world.stop());
    const a = world.open("Ada", "win-ada-0001"),
      b = world.open("Bo", "win-bo-0002");
    await world.tick();
    a.type(" first", "alpha");
    await world.tick();
    const first = a.text,
      response = gate();
    world.failWrite = outcome === "retry";
    a.delay = { route: "save", until: response.promise };
    const old = a.session.save();
    await turn();
    assert.equal(world.file, world.failWrite ? NOTE : first);
    a.offline();
    await world.tick();
    if (outcome !== "retry") {
      b.type(" second", "beta");
      await world.tick();
    }
    const version = outcome === "retry" ? 1 : 2,
      held = outcome === "new failure" || outcome === "restart after failure";
    world.failWrite = held;
    assert.equal((await b.session.save()).saved, !held);
    await world.tick();
    assert.equal(a.live.written, 0);
    a.back();
    await world.tick();
    assert.equal(a.text, b.text);
    assert.deepEqual(
      [a.live.version, a.live.written, a.head],
      [version, held ? 0 : version, held ? "not saved" : "saved"],
    );
    const latest = a.status;
    assert.equal(latest.why, held ? "the disk is full" : undefined);
    const changes: LiveStatus[] = [];
    const unsubscribe = a.session.subscribe((status) => changes.push(status));
    response.resolve();
    const result = await old;
    await world.tick();
    unsubscribe();
    assert.deepEqual(changes, [], "the old reply cannot mark a draft dirty or clear a newer failure");
    assert.equal(result.why, latest.why);
    assert.equal(result.saved, outcome === "retry");
    assert.deepEqual(a.status, latest);
    assert.equal(a.live.written, held ? 0 : version);
    assert.equal(world.file, held ? first : b.text);
    await a.session.part();
    if (held) assert.ok(!a.asks.includes("leave"));
    if (outcome === "restart after failure") {
      const draft = a.text;
      a.offline();
      b.offline();
      world.stop();
      world.live = world.make({ writeMs: 60_000, retryMs: 60_000 });
      world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
      world.failKeep = true;
      a.back();
      await world.tick();
      assert.deepEqual([a.head, a.session.pending, world.file], ["not saved", true, first]);
      assert.ok(!a.asks.includes("leave"));
      world.failKeep = false;
      await world.tick();
      assert.deepEqual(world.rescued, [{ text: draft, by: a.who }]);
      assert.equal(a.asks.at(-1), "leave");
      const fresh = world.open("Cy", "win-cy-00003");
      await world.tick();
      assert.deepEqual([fresh.text, fresh.head, world.file], [first, "saved", first]);
      return;
    }
    if (held) {
      world.failWrite = false;
      assert.equal((await b.session.save()).saved, true);
      await world.tick();
    }
    assert.equal(a.asks.at(-1), "leave");
    assert.equal(a.live.written, version);
    assert.equal(world.file, b.text);
    assert.deepEqual(
      world.written.map((w) => w.text),
      outcome === "retry" ? [first] : [first, b.text],
    );
    assert.deepEqual(world.rescued, []);
    const fresh = world.open("Cy", "win-cy-00003");
    await world.tick();
    assert.equal(fresh.text, world.file);
    assert.equal(fresh.head, "saved");
  });

test("a write on the event stream overtakes an older join or Save answer", async () => {
  const path = "a.md";
  const position = { session: "one", epoch: 1, version: 1 };
  const session = new LiveSession({
    window: "win-ada-0001",
    path,
    text: NOTE,
    connected: () => true,
    ask: async (route) => {
      if (route === "join") {
        session.event({ type: "live-held", path, ...position, why: "the disk is full" });
        return { status: 200, body: { ...position, text: NOTE, saved: false } };
      }
      assert.equal(route, "save");
      session.event({ type: "live-saved", path, ...position });
      return { status: 200, body: { ...position, saved: false, why: "the disk is full" } };
    },
  });
  session.start();
  await turn();
  assert.equal(session.status().why, "the disk is full");
  await session.save();
  assert.equal(session.status().head, "saved");
  assert.equal(session.status().why, undefined);
});

test("the server has heard too much from a window: it waits, then goes on", async () => {
  const world = new World({ perWindow: 3 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick(); // the join is one of the three
  a.type("1", "alpha");
  await world.tick();
  a.type("2", "alpha1");
  await world.tick();
  a.type("3", "alpha12");
  await world.tick();
  assert.equal(a.text, "alpha123\n\nbeta\n\ngamma\n");
  assert.equal(b.text, "alpha12\n\nbeta\n\ngamma\n");
  assert.equal(a.head, "saving");
  world.clock = Date.now() + 11_000;
  await world.tick();
  assert.equal(b.text, "alpha123\n\nbeta\n\ngamma\n");
  world.stop();
});

test("Ctrl S writes what was typed now", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  a.type(" now", "alpha");
  assert.deepEqual(await a.session.save(), { saved: true });
  assert.equal(world.file, "alpha now\n\nbeta\n\ngamma\n");
  assert.equal(a.live.unconfirmed.length, 0);
  world.stop();
});

test("the note's source edited in a window goes through the live path", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.session.source("alpha\n\nbeta changed\n\ngamma\n");
  await world.tick();
  assert.equal(b.text, "alpha\n\nbeta changed\n\ngamma\n");
  assert.equal(a.live.unconfirmed.length, 0);
  world.stop();
});

test("closing the note sends what was typed and leaves", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.type(" bye", "alpha");
  await a.session.close();
  assert.equal(a.live.unconfirmed.length, 0);
  await world.tick();
  assert.equal(b.text, "alpha bye\n\nbeta\n\ngamma\n");
  await eventually(world, () => world.file === b.text, "the file to be written");
  assert.throws(
    () => world.live.steps({ window: a.id, path: "a.md", epoch: 1, version: 1, steps: [] }, a.who),
    (e: unknown) => e instanceof HubError && e.status === 409,
  );
  world.stop();
});

test("a window the server has no stream of yet joins when it has one; without one it gives up", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001", false);
  await world.tick(3);
  assert.deepEqual([a.status.joined, a.status.off], [false, false]);
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  await world.tick();
  assert.equal(a.status.joined, true);
  const c = world.open("Cy", "win-cy-0003", false);
  await world.tick(40);
  assert.equal(c.status.off, true);
  world.stop();
});

test("repeated stream refusals after joining keep live edits out of the whole-file merge", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  const shared = Array.from({ length: 22 }, (_, i) => " word" + i + ";").join("");
  b.type(shared, "alpha");
  await world.tick();
  const heads: Head[] = [];
  a.session.subscribe((s) => heads.push(s.head));
  world.live.closed(a.stream as unknown as http.ServerResponse);
  a.type(" again", "beta");
  await world.tick(60);
  assert.ok(a.asks.filter((route) => route === "join").length > 9);
  assert.equal(a.status.off, false);
  assert.equal(a.session.pending, true);
  assert.equal(heads.includes("saved"), false);
  b.type(" peer", "gamma");
  await world.tick();
  a.type(" again", "beta again");
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.back();
  await world.tick();
  await a.session.save();
  await world.tick();
  const expected = "alpha" + shared + "\n\nbeta again again\n\ngamma peer\n";
  assert.deepEqual([a.text, b.text, world.file, a.head], [expected, expected, expected, "saved"]);
});

for (const delayed of [true, false])
  test(`an intentional repeat survives a ${delayed ? "delayed" : "lost"} acknowledgement and rejoin`, async (t) => {
    const world = new World({ writeMs: 60_000 }),
      a = world.open("Ada", "win-ada-0001"),
      b = world.open("Bo", "win-bo-0002"),
      reply = gate();
    t.after(() => world.stop());
    await world.tick();
    if (delayed) a.delay = { route: "steps", until: reply.promise };
    else a.drop.add("steps");
    const heads: Head[] = [];
    a.session.subscribe((s) => heads.push(s.head));
    a.type(" again", "beta");
    await world.tick();
    assert.equal(b.text, NOTE.replace("beta", "beta again"));
    a.offline();
    b.type(" peer", "alpha");
    a.type(" again", "beta again");
    await world.tick();
    a.back();
    await world.tick();
    reply.resolve();
    await world.tick();
    assert.equal(heads.includes("saved"), false);
    await a.session.save();
    await world.tick();
    const expected = "alpha peer\n\nbeta again again\n\ngamma\n";
    assert.deepEqual([a.text, b.text, world.file, a.live.version, a.head], [expected, expected, expected, 3, "saved"]);
    assert.deepEqual(world.rescued, []);
  });

test("a hub that isn't shared: the session says so and does nothing", async () => {
  const world = new World();
  world.liveOff = true;
  const a = world.open("Ada", "win-ada-0001");
  await world.tick();
  assert.deepEqual([a.status.off, a.status.joined], [true, false]);
  assert.deepEqual(a.asks, ["join"]);
  world.stop();
});

test("a sealed note is only looked at", async () => {
  const world = new World(),
    sealed = "---\nsealed: 2026-01-01T00:00:00Z\n---\n\nalpha\n";
  fs.writeFileSync(path.join(world.root, "a.md"), sealed);
  const a = world.open("Ada", "win-ada-0001");
  await world.tick();
  assert.deepEqual([a.status.joined, a.status.sealed], [true, true]);
  a.type(" no", "alpha");
  await world.tick();
  assert.deepEqual(a.asks, ["join"]);
  assert.equal(world.file, sealed);
  world.stop();
});

test("a note that is sealed while it is open lets its windows go", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  world.outside("---\nsealed: 2026-01-01T00:00:00Z\n---\n\nalpha\n");
  await world.tick();
  assert.equal(a.status.gone, true);
  world.stop();
});

/** Whom a window was last told is here, by name. */
const told = (w: Win, name: string) =>
  (w.heard.filter((e) => e.type === "who").at(-1)?.people as { name: string; state: string }[] | undefined)?.find(
    (p) => p.name === name,
  )?.state;

test("another note shows: what was typed goes to the server, the window leaves the note, and joins it again when it shows", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.type(" one", "alpha");
  a.session.part();
  await world.tick();
  assert.deepEqual(a.asks, ["join", "steps", "leave"]);
  assert.equal(b.text, "alpha one\n\nbeta\n\ngamma\n");
  assert.equal(told(b, "Ada"), "away");
  // the session keeps the note and its history: showing it again joins it once more
  a.session.show();
  await world.tick();
  assert.deepEqual(a.asks, ["join", "steps", "leave", "join"]);
  assert.equal(told(b, "Ada"), "here");
  // what Bo typed meanwhile comes in, and Ctrl Z still takes back what Ada typed, and only that
  b.type(" two", "beta");
  await world.tick();
  assert.equal(a.text, "alpha one\n\nbeta two\n\ngamma\n");
  a.undo();
  assert.equal(a.text, "alpha\n\nbeta two\n\ngamma\n");
  world.stop();
});

test("words typed without a connection in a note that no longer shows: sent when the connection is back, and the window leaves then", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.offline();
  a.type(" lost", "alpha");
  assert.equal(a.head, "not sent");
  a.session.part();
  await world.tick();
  // nothing went out, and the window is still in the note: the words keep it there
  assert.deepEqual(a.asks, ["join"]);
  a.back();
  await world.tick();
  assert.deepEqual(a.asks, ["join", "join", "steps", "leave"]);
  assert.equal(b.text, "alpha lost\n\nbeta\n\ngamma\n");
  assert.equal(a.head, "saved");
  assert.equal(told(b, "Ada"), "away");
  world.stop();
});

test("a window that shows another note sends what waits in the one before, and stays in the note it shows", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  // Bo's window shows b.md
  b.session.part();
  const second = b.show();
  await world.tick();
  a.offline();
  a.type(" mine", "alpha");
  // Ada's window shows b.md too, with words still to send in a.md
  await a.session.part();
  const shown = a.show();
  await world.tick();
  a.back();
  await world.tick();
  assert.equal(a.text, "alpha mine\n\nbeta\n\ngamma\n");
  assert.equal(world.file, "alpha mine\n\nbeta\n\ngamma\n");
  // Both notes rejoin, a.md only to send the pending words and leave.
  assert.deepEqual(a.asks, ["join", "join", "join", "steps", "leave"]);
  // b.md was joined once, and stayed joined: the window never left the note it shows
  assert.deepEqual(b.asks, ["join", "leave", "join"]);
  assert.equal(second.status().joined, true);
  assert.equal(shown.status().joined, true);
  assert.deepEqual(
    b.heard
      .filter((e) => e.type === "who")
      .at(-1)
      ?.people.map((p: { name: string; state: string; note?: string }) => [p.name, p.state, p.note]),
    [["Ada", "here", "b.md"]],
  );
  world.stop();
});

test("the note shows again while the window is leaving it: it stays, and is joined once", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  const leaving = a.session.part();
  a.session.show();
  await leaving;
  await world.tick();
  assert.deepEqual(a.asks, ["join", "join"]);
  assert.equal(told(b, "Ada"), "here");
  // and when the leave was already on its way: it comes first, the join after it
  a.session.part();
  await turn();
  a.session.show();
  await world.tick();
  assert.deepEqual(a.asks, ["join", "join", "leave", "join"]);
  assert.equal(told(b, "Ada"), "here");
  world.stop();
});

test("a note that no longer shows isn't joined again when the connection comes back", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  a.session.part();
  await world.tick();
  a.offline();
  a.back();
  await world.tick();
  assert.deepEqual(a.asks, ["join", "leave"]);
  world.stop();
});

test("what was typed without a connection is given up: the note is what the server has, and the window leaves", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  await world.tick();
  a.offline();
  a.type(" mine", "alpha");
  a.session.drop();
  await world.tick();
  assert.equal(a.text, NOTE);
  assert.equal(b.text, NOTE);
  assert.deepEqual(a.live.unconfirmed, []);
  assert.deepEqual(a.asks, ["join", "leave"]);
  // nothing of it is left to take back
  a.undo();
  assert.equal(a.text, NOTE);
  world.stop();
});

test("the last window loses an answer and the stream, then types more before rejoining", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  a.drop.add("steps");
  a.type(" arrived", "alpha");
  await world.tick();
  world.live.closed(a.stream as unknown as http.ServerResponse);
  assert.match(world.file, /alpha arrived/);
  a.type(" offline", "beta");
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.back();
  await world.tick();
  assert.equal(a.text, "alpha arrived\n\nbeta offline\n\ngamma\n");
  await eventually(world, () => world.file === a.text && a.head === "saved", "a single copy on disk");
  world.stop();
});

test("a late join after Enter counts the empty paragraph when typing after beta", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  a.session.apply(a.session.state.tr.split(place(a.session.state.doc, "alpha")));
  await world.tick();
  const b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.type("!", "beta");
  await world.tick();
  await b.session.save();
  assert.equal(world.file, NOTE.replace("beta", "beta!"));
  assert.ok(a.session.state.doc.eq(b.session.state.doc));
});

test("a snapshot beyond the step log counts a peer's empty paragraph before offline typing", async (t) => {
  const world = new World({ writeMs: 60_000, logMax: 1 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  b.offline();
  b.type("!", "beta");
  a.session.apply(a.session.state.tr.split(place(a.session.state.doc, "alpha")));
  a.type(" peer", "gamma");
  await world.tick();
  b.back();
  await world.tick();
  await b.session.save();
  assert.equal(world.file, "alpha\n\nbeta!\n\ngamma peer\n");
  assert.ok(a.session.state.doc.eq(b.session.state.doc));
});

test("reopening a written paragraph preserves undo across changes to its Markdown spacing attributes", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  const end = place(a.session.state.doc, "alpha");
  a.session.apply(a.session.state.tr.split(end, 1, [{ type: schema.nodes.paragraph }]));
  await world.tick();
  a.session.apply(a.session.state.tr.insertText("mine", end + 2));
  await world.tick();
  await a.session.part();
  assert.match(world.file, /mine/);
  a.session.show();
  await world.tick();
  a.undo();
  assert.doesNotMatch(a.text, /mine/);
});

test("an undo waiting to be sent leaves a peer's insertion inside the confirmed words", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  a.type("abc", "alpha");
  await world.tick();
  assert.equal(a.session.pending, false);
  b.type("X", "abc", 1);
  a.undo();
  await world.tick();
  await a.session.save();
  assert.equal(world.file, NOTE.replace("alpha", "alphaX"));
  assert.equal(a.text, b.text);
});

test("typing during keep survives the replacement of the note", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    delay = gate();
  t.after(() => world.stop());
  await world.tick();
  a.delay = { route: "keep", until: delay.promise };
  a.type(" old", "alpha");
  const replacement = NOTE.replace("alpha", "other");
  world.outside(replacement);
  await world.tick();
  assert.equal(world.rescued[0].text, NOTE.replace("alpha", "alpha old"));
  a.type(" new", "beta");
  delay.resolve();
  await world.tick();
  await a.session.save();
  assert.equal(world.file, replacement.replace("beta", "beta new"));
  assert.equal(a.text, world.file);
  assert.equal(a.session.pending, false);
  a.undo();
  assert.equal(a.text, replacement);
  assert.equal(undo(a.session.state), false);
  await world.tick();
  await a.session.save();
});

test("typing during keep in a paragraph the replacement removes gets a version of its own", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    delay = gate();
  t.after(() => world.stop());
  await world.tick();
  a.delay = { route: "keep", until: delay.promise };
  a.type(" old", "alpha");
  world.outside("# Elsewhere\n");
  await world.tick();
  a.type(" new", "beta");
  delay.resolve();
  await world.tick();
  assert.equal(world.rescued.length, 2);
  assert.equal(world.rescued[1].text, "alpha old\n\nbeta new\n\ngamma\n");
  assert.equal(a.text, world.file);
});

test("the second keep blocks saved and leave until the missing paragraph is safe", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    first = gate(),
    second = gate();
  t.after(() => world.stop());
  await world.tick();
  a.delay = { route: "keep", until: first.promise };
  a.type(" old", "alpha");
  world.outside("# Elsewhere\n");
  await world.tick();
  a.type(" new", "beta");
  const heads: Head[] = [];
  a.session.subscribe((s) => heads.push(s.head));
  a.delay = { route: "keep", until: second.promise };
  first.resolve();
  await world.tick();
  assert.equal(world.rescued[1].text, "alpha old\n\nbeta new\n\ngamma\n");
  assert.equal(a.text, world.file);
  assert.ok(!heads.includes("saved"));
  assert.equal(a.session.pending, true);
  assert.equal((await a.session.save()).saved, false);
  await a.session.part();
  assert.ok(!a.asks.includes("leave"));
  second.resolve();
  await world.tick();
  assert.equal(a.session.pending, false);
  assert.equal(a.head, "saved");
  assert.equal(a.asks.at(-1), "leave");
});

test("a delayed restart join buffers the new server's steps and save even from a higher old epoch", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    delay = gate();
  t.after(() => world.stop());
  await world.tick();
  world.outside(NOTE.replace("alpha", "changed"));
  await world.tick();
  assert.equal(a.live.epoch, 2);
  a.offline();
  world.stop();
  world.live = world.make({ writeMs: 60_000 });
  const b = world.open("Bo", "win-bo-0002");
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.delay = { route: "join", until: delay.promise };
  const saved: string[] = [];
  a.session.subscribe((s) => {
    if (!s.away && s.head === "saved") saved.push(a.text);
  });
  a.back();
  await world.tick();
  b.type(" peer", "gamma");
  await world.tick();
  await b.session.save();
  await world.tick();
  assert.equal(a.heard.at(-1)?.type, "live-saved");
  const waiting = a.head;
  delay.resolve();
  await world.tick();
  assert.deepEqual([a.text, a.live.epoch, a.live.version, a.live.written, a.head], [world.file, 1, 1, 1, "saved"]);
  assert.equal(waiting, "saving");
  assert.deepEqual(saved, [world.file]);
});

for (const restart of [true, false])
  test(`a lost reply and peer edit after ${restart ? "server restart" : "log truncation"} never duplicate a batch`, async (t) => {
    const world = new World({ writeMs: 60_000, logMax: 1 }),
      a = world.open("Ada", "win-ada-0001");
    t.after(() => world.stop());
    await world.tick();
    a.drop.add("steps");
    a.type(" arrived", "alpha");
    await world.tick();
    if (restart) {
      world.live.closed(a.stream as unknown as http.ServerResponse);
      world.stop();
      world.live = world.make({ writeMs: 60_000 });
      world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
    }
    const b = world.open("Bo", "win-bo-0002");
    await world.tick();
    b.type(" peer", "gamma");
    await world.tick();
    await b.session.save();
    await world.tick();
    a.type(" offline", "beta");
    a.back();
    await world.tick();
    await a.session.save();
    assert.equal(world.file, "alpha arrived\n\nbeta offline\n\ngamma peer\n");
    assert.equal(a.text, b.text);
    assert.equal(a.head, "saved");
    if (!restart) assert.equal(world.rescued.length, 0);
  });

for (const target of [22, 35])
  test(`restart mid-word in a saved empty paragraph keeps owner${target}; at the caret`, async (t) => {
    const world = new World({ writeMs: 60_000 }),
      a = world.open("Ada", "win-ada-0001");
    t.after(() => world.stop());
    await world.tick();
    const end = place(a.session.state.doc, "gamma");
    a.session.apply(a.session.state.tr.split(end, 1, [{ type: schema.nodes.paragraph }]));
    await world.tick();
    await a.session.save();
    assert.equal(world.file, NOTE); // Enter is in the live tree only
    a.offline();
    world.stop();
    const type = (keys: string) => {
      for (const key of keys) a.session.apply(a.session.state.tr.insertText(key));
    };
    a.session.apply(a.session.state.tr.setSelection(TextSelection.create(a.session.state.doc, end + 2)));
    const prefix = `owner${target - 2}; owner${target - 1}; owne`;
    type(" " + prefix);
    world.live = world.make({ writeMs: 60_000 });
    const b = world.open("Bo", "win-bo-0002");
    await world.tick();
    if (target === 35) {
      b.type(" peer", "alpha");
      await world.tick();
      await b.session.save();
    }
    const base = world.file,
      heads: Head[] = [];
    world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
    a.session.subscribe((s) => heads.push(s.head));
    a.back();
    await world.tick();
    const caret = a.session.state.selection.$head,
      before = caret.parent.textBetween(0, caret.parentOffset);
    // Continue at the real selection, without finding the prefix or clicking again.
    const suffix = `r${target}; owner${target + 1};`;
    type(suffix);
    await world.tick();
    const waiting = [world.file, heads.includes("saved")];
    await a.session.save();
    await world.tick();
    const expected = `${base}\n${prefix}${suffix}\n`;
    assert.deepEqual([world.file, a.text, b.text, world.rescued], [expected, expected, expected, []]);
    assert.equal(before, " " + prefix);
    assert.deepEqual(waiting, [base, false]);
    assert.equal(a.head, "saved");
  });

for (const peer of ["", " peer"])
  test(`a restart that trims paragraph starts keeps the next key with the pending word${peer ? " after a peer edit" : ""}`, async (t) => {
    const world = new World({ writeMs: 60_000 }),
      a = world.open("Ada", "win-ada-0001");
    t.after(() => world.stop());
    await world.tick();
    for (const [after, words] of [
      ["beta", " owner37;"],
      ["owner37;", " owner38;"],
    ]) {
      const end = place(a.session.state.doc, after);
      a.session.apply(a.session.state.tr.split(end, 1, [{ type: schema.nodes.paragraph }]).insertText(words, end + 2));
    }
    await world.tick();
    await a.session.save();
    const base = NOTE.replace("beta", "beta\n\nowner37;\n\nowner38;");
    assert.equal(world.file, base);
    a.offline();
    world.stop();
    const doc = a.session.state.doc;
    assert.equal(doc.child(3).textContent, " owner38;");
    a.session.apply(closeHistory(a.session.state.tr.setSelection(TextSelection.create(doc, place(doc, "owner38;")))));
    for (const key of " owner39") a.session.apply(a.session.state.tr.insertText(key));
    const head = a.session.state.selection.head,
      heads: Head[] = [];
    world.live = world.make({ writeMs: 60_000 });
    const b = world.open("Bo", "win-bo-0002");
    await world.tick();
    if (peer) {
      b.type(peer, "alpha");
      await world.tick();
      await b.session.save();
    }
    const saved = base.replace("alpha", "alpha" + peer);
    world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
    a.session.subscribe((s) => heads.push(s.head));
    a.back();
    await world.tick();
    const caret = a.session.state.selection.head;
    a.session.apply(closeHistory(a.session.state.tr).insertText(";"));
    await world.tick();
    const waiting = [world.file, heads.includes("saved")];
    await a.session.save();
    await world.tick();
    const expected = saved.replace("owner38;", "owner38; owner39;");
    assert.deepEqual([world.file, a.text, b.text, world.rescued], [expected, expected, expected, []]);
    assert.equal(caret, head - 2 + peer.length);
    assert.deepEqual(waiting, [saved, false]);
    assert.ok(a.session.state.doc.eq(b.session.state.doc));
    assert.equal(a.head, "saved");
    a.undo();
    assert.equal(a.text, expected.replace("owner39;", "owner39"));
    a.undo();
    await world.tick();
    await a.session.save();
    assert.deepEqual([world.file, a.text, b.text], [saved, saved, saved]);
  });

test("a restart mid-word follows the new paragraph even when an earlier edit needs recovery", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    delay = gate();
  t.after(() => world.stop());
  await world.tick();
  const after = (word: string) => {
    const doc = a.session.state.doc;
    a.session.apply(a.session.state.tr.setSelection(TextSelection.create(doc, place(doc, word))));
  };
  const enter = () => {
    const pos = a.session.state.selection.head;
    a.session.apply(a.session.state.tr.split(pos, 1, [{ type: schema.nodes.paragraph }]));
    a.session.apply(a.session.state.tr.setSelection(TextSelection.create(a.session.state.doc, pos + 2)));
  };
  const type = (keys: string) => {
    for (const key of keys) a.session.apply(a.session.state.tr.insertText(key));
  };
  after("beta");
  enter();
  type(" ad owner");
  enter();
  type(" ada19;");
  await world.tick();
  await a.session.save();
  a.offline();
  world.stop();
  after("owner");
  type("a30; ada31;");
  after("ada19;");
  type(" ada32;");
  after("ada31;");
  enter();
  type(" ada33; a");
  const intact = a.text;
  assert.equal(a.live.unconfirmed.length, 28);
  world.live = world.make({ writeMs: 60_000 });
  const b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.type("30; owner31; owner32;", "owner");
  await world.tick();
  await b.session.save();
  const saved = world.file,
    heads: Head[] = [];
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.session.subscribe((s) => heads.push(s.head));
  a.delay = { route: "keep", until: delay.promise };
  a.back();
  await world.tick();
  const caret = a.session.state.selection.$head;
  type("da34;");
  await world.tick();
  const waiting = [world.file, a.head, heads.includes("saved"), (await a.session.save()).saved];
  delay.resolve();
  await world.tick();
  await a.session.save();
  await world.tick();
  const expected = saved.replace("owner32;", "owner32; ada31;\n\nada33; ada34;").replace("ada19;", "ada19; ada32;");
  assert.deepEqual([caret.parent.textContent, caret.parentOffset], [" ada33; a", 9]);
  assert.deepEqual(waiting, [saved, "not saved", false, false]);
  assert.deepEqual(
    world.rescued.map((r) => r.text),
    [intact],
  );
  assert.deepEqual([world.file, a.text, b.text, a.head], [expected, expected, expected, "saved"]);
});

test("a peer edit preserves an interior caret between pending letters", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  a.offline();
  a.type(" ", "beta");
  for (const key of "ada34;") a.session.apply(a.session.state.tr.insertText(key));
  const doc = a.session.state.doc;
  a.session.apply(a.session.state.tr.setSelection(TextSelection.create(doc, place(doc, "ada34;", 1))));
  b.type(" peer", "alpha");
  await world.tick();
  a.back();
  await world.tick();
  a.session.apply(a.session.state.tr.insertText("X"));
  await world.tick();
  await a.session.save();
  const expected = "alpha peer\n\nbeta aXda34;\n\ngamma\n";
  assert.deepEqual([world.file, a.text, b.text, world.rescued], [expected, expected, expected, []]);
});

test("a peer deletion of an empty paragraph still wins beyond the step log", async (t) => {
  const world = new World({ writeMs: 60_000, logMax: 1 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  const end = place(a.session.state.doc, "gamma");
  a.session.apply(a.session.state.tr.split(end, 1, [{ type: schema.nodes.paragraph }]));
  await world.tick();
  await a.session.save();
  a.offline();
  a.session.apply(
    a.session.state.tr.setSelection(TextSelection.create(a.session.state.doc, end + 2)).insertText("mine"),
  );
  const intact = a.text;
  b.dropParagraph("").type(" peer", "alpha");
  await world.tick();
  await b.session.save();
  a.back();
  await world.tick();
  await a.session.save();
  assert.equal(world.file, NOTE.replace("alpha", "alpha peer"));
  assert.equal(a.text, world.file);
  assert.deepEqual(
    world.rescued.map((r) => r.text),
    [intact],
  );
});

test("a word completed offline stays intact when the restart snapshot lacks the uncertain prefix", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  a.unreachable = true;
  a.type(" owner41", "gamma");
  await world.tick();
  a.type(";", "owner41");
  const intact = a.text;
  world.stop();
  world.live = world.make({ writeMs: 60_000 });
  world.outside(NOTE.replace("alpha", "alpha peer"));
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.back();
  await world.tick();
  await a.session.save();
  assert.ok(
    world.rescued.some((r) => r.text === intact),
    JSON.stringify({ file: world.file, versions: world.rescued }),
  );
  assert.equal(world.file, NOTE.replace("alpha", "alpha peer"));
});

for (const acknowledged of [false, true])
  test(`restart without the ${acknowledged ? "acknowledged" : "uncertain"} word keeps its offline punctuation with it`, async (t) => {
    const world = new World({ writeMs: 60_000 }),
      a = world.open("Ada", "win-ada-0001"),
      delay = gate();
    t.after(() => world.stop());
    await world.tick();
    a.unreachable = !acknowledged;
    a.type(" owner41", "gamma");
    await world.tick();
    assert.deepEqual([a.live.version, a.live.written], [acknowledged ? 1 : 0, 0]);
    assert.equal(world.file, NOTE);
    a.offline();
    a.type(";", "owner41");
    const intact = a.text,
      file = acknowledged ? NOTE : NOTE.replace("gamma", "gamma peer41");
    world.stop();
    world.live = world.make({ writeMs: 60_000 });
    world.outside(file);
    world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
    const heads: Head[] = [];
    a.session.subscribe((s) => heads.push(s.head));
    a.delay = { route: "keep", until: delay.promise };
    a.back();
    await world.tick();
    const waiting = [a.head, a.session.pending, (await a.session.save()).saved, heads.includes("saved")];
    delay.resolve();
    await world.tick();
    await a.session.save();
    assert.deepEqual([world.file, a.text, world.rescued.map((r) => r.text)], [file, file, [intact]]);
    assert.deepEqual(waiting, ["not saved", true, false, false]);
    assert.equal(a.head, "saved");
    assert.equal(a.session.pending, false);
  });

test("a restart that still has the full word prefix replays its offline ending once", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  a.type(" owner41", "gamma");
  await world.tick();
  await a.session.save();
  a.offline();
  a.type("2", "owner41").type(";", "owner412");
  world.stop();
  world.live = world.make({ writeMs: 60_000 });
  world.outside(NOTE.replace("gamma", "gamma peer41 owner41"));
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.back();
  await world.tick();
  await a.session.save();
  assert.equal(world.file, NOTE.replace("gamma", "gamma peer41 owner412;"));
  assert.equal(a.text, world.file);
  assert.equal(a.head, "saved");
  assert.equal(world.rescued.length, 0);
});

test("when a request never reached the old server, a changed file leaves the uncertain prefix in Versions", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  // The request starts, but no server takes it. The window sees the same failure as a lost reply.
  a.unreachable = true;
  a.type(" uncertain", "alpha");
  await world.tick();
  assert.equal(a.status.away, true);
  world.stop();
  world.live = world.make({ writeMs: 60_000 });
  world.outside(NOTE.replace("gamma", "gamma peer"));
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.type(" offline", "beta");
  world.failKeep = true;
  a.back();
  await world.tick();
  assert.equal(a.head, "not saved");
  assert.equal(a.session.pending, true);
  world.failKeep = false;
  await world.tick();
  await a.session.save();
  assert.deepEqual(
    world.rescued.map((r) => r.text),
    [NOTE.replace("alpha", "alpha uncertain")],
  );
  assert.equal(world.file, "alpha\n\nbeta offline\n\ngamma peer\n");
  assert.equal(a.head, "saved");
});

test("a lost answer followed by a new session and a peer edit does not duplicate typing", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  a.drop.add("steps");
  a.type(" arrived", "alpha");
  await world.tick();
  world.live.closed(a.stream as unknown as http.ServerResponse);
  const b = world.open("Bo", "win-bo-0002");
  await world.tick();
  b.type(" peer", "gamma");
  await world.tick();
  a.type(" offline", "beta");
  world.live.open(a.stream as unknown as http.ServerResponse, a.id, a.who);
  a.back();
  await world.tick();
  await a.session.save();
  assert.equal(world.file, "alpha arrived\n\nbeta offline\n\ngamma peer\n");
  assert.equal(a.text, b.text);
});

test("peer steps and a save overtake the first join reply", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001");
  t.after(() => world.stop());
  await world.tick();
  const delay = gate(),
    b = world.open("Bo", "win-bo-0002");
  b.delay = { route: "join", until: delay.promise };
  const saved: string[] = [];
  b.session.subscribe((s) => {
    if (s.joined && s.head === "saved") saved.push(b.text);
  });
  await world.tick();
  a.type(" peer", "gamma");
  await world.tick();
  await a.session.save();
  await world.tick();
  assert.equal(b.status.joined, false);
  assert.equal(b.text, NOTE);
  assert.equal(b.head, "saving");
  delay.resolve();
  await world.tick();
  assert.deepEqual([b.text, b.live.version, b.live.written, b.head], [world.file, 1, 1, "saved"]);
  assert.deepEqual(saved, [world.file]);
});

test("a write refused when the last window leaves is retried", async () => {
  const world = new World(),
    a = world.open("Ada", "win-ada-0001");
  await world.tick();
  world.failWrite = true;
  a.type(" retained", "alpha");
  await world.tick();
  await a.session.part();
  assert.equal(world.file, NOTE);
  world.failWrite = false;
  await eventually(world, () => world.file === a.text, "the pending server write after the last window left");
  world.stop();
});

for (const timing of ["after receipt", "before receipt", "missing", "both late", "new failure"] as const)
  test(`a reader leaving across a writer retry clears the protected draft: ${timing}`, async (t) => {
    const world = new World({ writeMs: 60_000, retryMs: 60_000 });
    t.after(() => world.stop());
    const a = world.open("Ada", "win-ada-0001"),
      b = world.open("Bo", "win-bo-0002");
    await world.tick();
    a.type(" first", "alpha");
    await world.tick();
    assert.deepEqual([b.live.version, b.live.written, b.asks.includes("steps")], [1, 0, false]);
    const statuses: Head[] = [];
    const drafts = new Map<string, string>();
    b.session.subscribe((status) => {
      statuses.push(status.head);
      if (status.head === "saved") drafts.delete("a.md");
      else if (status.why) drafts.set("a.md", b.text);
    });
    world.failWrite = true;
    assert.equal((await a.session.save()).saved, false);
    const held = b.stream.events.splice(0).find((e) => e.type === "live-held");
    assert.equal(held?.sequence, 1);
    assert.ok(held);
    const response = gate();
    world.failWrite = false;
    b.delay = { route: "leave", until: response.promise };
    const leaving = b.session.part();
    await turn();
    const saved = b.stream.events.splice(0).find((e) => e.type === "live-saved");
    assert.ok(saved);
    assert.equal(saved.sequence, 2);
    assert.equal(world.file, b.text);
    const first = b.text;
    if (timing !== "both late") {
      b.session.event(held);
      assert.equal(drafts.get("a.md"), first);
    }
    if (timing === "before receipt") b.session.event(saved);
    if (timing === "new failure") {
      await world.tick();
      a.type(" second", "beta");
      await world.tick();
      world.failWrite = true;
      assert.equal((await a.session.save()).saved, false);
    }
    response.resolve();
    await leaving;
    if (timing === "both late") b.session.event(held);
    if (timing !== "missing" && timing !== "before receipt") b.session.event(saved);
    await world.tick();
    if (timing === "new failure") {
      assert.equal(world.file, first);
      assert.deepEqual([b.head, b.live.version, b.text], ["not saved", 2, a.text]);
      assert.ok(!statuses.includes("saved"));
      world.failWrite = false;
      assert.equal((await a.session.save()).saved, true);
      await world.tick();
    }
    assert.equal(b.head, "saved");
    assert.equal(b.status.why, undefined);
    assert.equal(b.live.written, b.live.version);
    assert.equal(statuses.at(-1), "saved");
    assert.equal(drafts.size, 0);
    assert.equal(b.asks.at(-1), "leave");
    assert.equal(world.file, a.text);
    assert.deepEqual(
      world.written.map((w) => w.text),
      timing === "new failure" ? [first, a.text] : [first],
    );
    assert.deepEqual(world.rescued, []);
    const fresh = world.open("Cy", "win-cy-00003");
    await world.tick();
    assert.deepEqual([fresh.text, fresh.head], [world.file, "saved"]);
  });

test("a failed leave flush stays subscribed and a late failure cannot undo the retry", async (t) => {
  const world = new World({ writeMs: 60_000 }),
    a = world.open("Ada", "win-ada-0001"),
    b = world.open("Bo", "win-bo-0002");
  t.after(() => world.stop());
  await world.tick();
  world.failWrite = true;
  a.type(" hold", "alpha");
  await world.tick();
  await a.session.part();
  await world.tick();
  assert.deepEqual([a.head, b.head, world.file], ["not saved", "not saved", NOTE]);
  const failure = b.heard.find((e) => e.type === "live-held");
  assert.ok(failure);
  world.failWrite = false;
  assert.equal((await b.session.save()).saved, true);
  await world.tick();
  b.session.event(failure);
  for (const type of ["live-held", "live-resync", "live-gone"])
    b.session.event({ ...failure, type, session: "old-session", epoch: 2, sequence: 99, text: NOTE });
  assert.deepEqual(
    [a.head, b.head, b.status.gone, world.file, world.written.length],
    ["saved", "saved", false, a.text, 1],
  );
  assert.equal(a.asks.at(-1), "leave");
});

// Both samples can already be split when keyboard.type returns. Stop after
// Ada's semicolon, with the owner's caret still at that advancing edge.
for (const when of ["mid-word", "after restart"]) {
  test("accepted peer typing " + when + " accounts for both inputs exactly once", async (t) => {
    const capture = observeTyping(t),
      world = new World({ writeMs: 60_000 });
    t.after(() => world.stop());
    const ada = world.open("ada", "win-ada-0001"),
      owner = world.open("owner", "win-owner-002");
    world.open("grace", "win-grace-003");
    await world.tick();
    const windows = new Map(world.wins.map((w) => [w.id, w.who.name]));
    const keys: Key[] = [],
      samples = new Map<string, Sample>();
    const phases: ReturnType<typeof capture.cut>[] = [];
    const disk = NOTE.replace("alpha", "alpha\n\nada35 owner30;; ad owa36;ner31;");
    const stop = () => {
      for (const w of world.wins) w.offline();
      world.live.close();
      world.stop();
      phases.push(capture.cut(world.file));
    };
    const restart = async () => {
      world.live = world.make({ writeMs: 60_000 });
      for (const w of world.wins) {
        w.stream = new Stream();
        world.live.open(w.stream as unknown as http.ServerResponse, w.id, w.who);
        w.back();
      }
      await world.tick();
    };
    const type = async (w: Win, n: number, part: string, after?: string) => {
      if (after) {
        const { doc, tr } = w.session.state;
        w.session.apply(tr.setSelection(TextSelection.create(doc, place(doc, after))));
      }
      const by = w.who.name,
        word = by + n + ";";
      const start = samples.get(word)?.start ?? keys.length;
      for (const char of part) {
        const head = w.session.state.selection.$head;
        keys.push({
          by,
          word,
          char,
          block: head.index(0),
          left: head.parent.textContent.slice(0, head.parentOffset),
          right: head.parent.textContent.slice(head.parentOffset),
          after: capture.count(),
        });
        w.session.apply(w.session.state.tr.insertText(char));
      }
      samples.set(word, { by, start, end: keys.length });
      await world.tick();
    };
    // The leading space will disappear on disk, so the same position
    // after restart has a different ProseMirror offset.
    const end = place(ada.session.state.doc, "alpha");
    ada.session.apply(ada.session.state.tr.split(end, 1, [{ type: schema.nodes.paragraph }]));
    await world.tick();
    ada.session.apply(ada.session.state.tr.setSelection(TextSelection.create(ada.session.state.doc, end + 2)));
    await type(ada, 35, " ada35");
    await type(owner, 30, " owner30;", "ada35");
    await type(ada, 35, ";");
    if (when === "after restart") {
      stop();
      await restart();
    }
    await type(ada, 36, " ad");
    await type(owner, 31, " ow");
    await type(ada, 36, "a36;");
    assert.ok(!ada.text.includes("ada36;"));
    if (when === "mid-word") stop();
    await type(owner, 31, "ner31;");
    assert.ok(!owner.text.includes("owner31;"));
    if (when === "mid-word") await restart();
    assert.equal((await owner.session.save()).saved, true);
    await world.tick();
    phases.push(capture.cut(world.file));
    assert.equal(world.file, disk);
    assert.deepEqual(world.rescued, []);
    for (const w of world.wins) assert.deepEqual([w.text, w.head], [disk, "saved"]);

    const prove = (history = phases, input = keys) => {
      const proof = replayTyping(world.root, NOTE, history, input, windows, () => {});
      return ["ada36;", "owner31;"].map((word) => proof(word, samples));
    };
    const run = "ad owa36;ner31;";
    assert.deepEqual(prove(), [run, run]);
    if (when !== "mid-word") return;
    // Keep the final file unchanged. It alone cannot prove any of these.
    const refuse = (change: (trace: typeof phases) => void, reason: RegExp) => {
      const trace = structuredClone(phases);
      change(trace);
      assert.throws(() => prove(trace), reason);
    };
    refuse(([a]) => {
      a.disk = a.disk.replace(";; ad", ";;ad");
    }, /reproduce the file/);
    refuse(([, b]) => {
      b.opened[0].text = NOTE;
    }, /wrong initial join/);
    refuse(([, b]) => {
      b.opened = [];
    }, /missing or repeated session/);
    refuse(([, b]) => {
      b.batches[0].batch.session = "unrelated";
    }, /discontinuous/);
    refuse(([, b]) => {
      b.batches[0].batch.epoch++;
    }, /discontinuous/);
    refuse(([, b]) => {
      const step = b.batches[0].batch.steps[0] as { from: number; to: number };
      step.from--;
      step.to--;
    }, /reproduce the file/);
    refuse(([a]) => {
      a.batches[1].batch.batch = a.batches[0].batch.batch;
    }, /duplicate or empty/);
    refuse(([, b]) => {
      b.batches[0].scope.actor = ada.who.guest;
    }, /unbound writer/);
    refuse(([, b]) => {
      b.batches[0].scope.window = ada.id;
    }, /unbound writer/);
    refuse(([a]) => {
      a.batches.pop();
    }, /reproduce the file/);
    refuse(([a]) => {
      a.batches.push(a.batches.at(-1)!);
    }, /discontinuous/);
    refuse(([a]) => {
      a.batches.reverse();
    }, /discontinuous/);
    refuse(([, b]) => {
      b.batches[0].result.from++;
    }, /discontinuous/);
    const n = keys.length - 6,
      first = keys.findIndex((k) => k.word === "owner31;");
    const key = keys[n];
    assert.equal(key.left, " ada35 owner30;; ad owa36;");
    // The full peer batch may already be visible or still in flight. A
    // post-restart view can lose exactly the opening indent of this block.
    const reopened = keys.map((k, i) => (i < n ? k : { ...k, left: k.left!.slice(1) }));
    assert.deepEqual(prove(phases, reopened), [run, run]);
    assert.deepEqual(prove(phases, keys.with(n, { ...key, left: key.left.slice(0, -4) })), [run, run]);
    // A later retained draft cannot supply Ada's earlier semicolon.
    const extra = { ...keys[n - 1], word: "ada37;", after: capture.count() };
    assert.deepEqual(prove(phases, [...keys, extra]), [run, run]);
    assert.throws(() => prove(phases, [...keys, { ...extra, after: keys[n - 1].after }]), /ambiguous key/);
    assert.throws(() => prove(phases, [...keys, { ...extra, after: 0 }]), /inconsistent submission order/);
    for (const input of [
      keys.toSpliced(first, 1),
      keys.toSpliced(n, 1),
      keys.toSpliced(n, 0, key),
      keys.toSpliced(n, 2, keys[n + 1], key),
      keys.with(n, { ...key, by: "ada" }),
      keys.with(n, { ...key, left: "beta" }),
      keys.with(n, { ...key, left: " " + key.left }),
      keys.with(n, { ...key, left: key.left.slice(0, -3) }),
      keys.with(n, { ...key, right: "tail" }),
      keys.with(n, { ...key, block: key.block + 1 }),
      keys.with(n, reopened[n]),
      keys.with(n, { ...key, left: null }),
      keys.with(n, { ...key, word: "owner32;" }),
    ])
      assert.throws(() => prove(phases, input), /accepted more|ambiguous key|caret left|incomplete/);
  });
}

test("an edit-free rejoin preserves a completed split and a live space stays visible until reopen", (t) => {
  const capture = observeTyping(t),
    world = new World({ writeMs: 60_000 });
  t.after(() => world.stop());
  const initial = "# Shared\n\nline one\n\nline two\n\nline three\n\nline four\n\nline five\n\nline six\n";
  world.outside(initial);
  const windows = new Map([
    ["win-ada-0001", "ada"],
    ["win-owner-002", "owner"],
  ]);
  function join(window: string, who: Who | null) {
    const res = new Stream() as unknown as http.ServerResponse;
    world.live.open(res, window, who);
    const result = world.live.join({ window, path: "a.md", scoped: true }, who);
    assert.ok("session" in result && result.version === 0);
    return { window, who, res, session: result.session };
  }
  const ada = join("win-ada-0001", { name: "ada", guest: "guest-ada" });
  const owner = join("win-owner-002", null);
  const keys: Key[] = [];
  let version = 0;
  const send = (w: typeof ada, word: string, text: string, left: string, at: number, block = 6) => {
    const after = keys.find((k) => k.word === word)?.after ?? capture.count();
    const steps = [...text].map((char, i) => {
      keys.push({ by: windows.get(w.window)!, word, char, left, block, right: "", after });
      left += char;
      return { stepType: "replace", from: at + i, to: at + i, slice: { content: [{ type: "text", text: char }] } };
    });
    const body = {
      window: w.window,
      path: "a.md",
      session: w.session,
      epoch: 1,
      version,
      steps,
      batch: "batch-" + version,
    };
    const result = world.live.steps(body, w.who);
    version += steps.length;
    assert.deepEqual(result, { version });
    return body;
  };
  // Match the observed v15–28 at positions 85–98, including keys made
  // before the other writer's batch became visible.
  send(ada, "ada1;", " ada1;", "line six", 71);
  send(owner, "owner1;", " ow", "line six ada1;", 77);
  send(owner, "owner1;", "ner", "line six ada1; ow", 80);
  send(owner, "owner1;", "1;", "line six ada1; owner", 83);
  const base = "line six ada1; owner1;";
  send(ada, "ada2;", " ad", base, 85);
  send(owner, "owner2;", " ow", base, 88);
  const request = send(ada, "ada2;", "a2;", base + " ad ow", 91);
  send(owner, "owner2;", "ner2;", base + " ad ow", 94);
  // Both words started after call 3. Ada's final batch reached the
  // owner between 'r' and '2', while the owner's suffix was still local.
  for (const k of keys) if (k.word === "owner2;") k.after = 4;
  keys.at(-2)!.left = base + " ad owa2;ner";
  keys.at(-1)!.left = base + " ad owa2;ner2";
  // Retries and rejected edits must contribute no accepted keys.
  assert.ok(world.live.steps({ ...request, batch: "stale" }, ada.who) instanceof Reply);
  assert.deepEqual(world.live.steps(request, ada.who), { version: 23 });
  world.live.close();
  world.stop();
  const first = capture.cut(world.file);
  assert.equal(first.disk, initial.replace("line six", base + " ad owa2;ner2;"));
  world.live = world.make({ writeMs: 60_000 });
  const idle = join(ada.window, ada.who);
  world.live.closed(idle.res);
  const next = join(owner.window, null);
  join(ada.window, ada.who);
  const samples = new Map<string, Sample>([
    ["ada2;", { by: "ada", start: 1, end: 3 }],
    ["owner2;", { by: "owner", start: 2, end: 4 }],
  ]);
  const run = "ad owa2;ner2;";
  const prove = (last: typeof first, input = keys) => {
    const check = replayTyping(world.root, initial, [first, last], input, windows, () => {});
    assert.deepEqual(
      [...samples.keys()].map((word) => check(word, samples)),
      [run, run],
    );
    return check.doc;
  };
  const empty = capture.snapshot(world.file);
  assert.notEqual(idle.session, next.session);
  assert.deepEqual(
    empty.opened.map((j) => [j.index, j.submitted, j.version]),
    [
      [2, 10, 0],
      [3, 10, 0],
      [4, 10, 0],
    ],
  );
  prove(empty);
  version = 0;
  send(next, "owner3;", " ", "line two", place(parse(world.file), "line two"), 2);
  world.live.close();
  const live = capture.cut(world.file);
  const doc = prove(live);
  // The next word is outside the split and accepted in a new session.
  // The owner already saw Ada's call 6 while typing owner2.
  const nextWord = (after: number) => prove(live, keys.with(-1, { ...keys.at(-1)!, after }));
  assert.throws(() => nextWord(6), /owner2; saw call 6/);
  assert.ok(nextWord(7).eq(doc));
  assert.equal(doc.child(2).textContent, "line two ");
  const shown = doc.content.content.map((n) => ({ type: n.type.name, text: n.textContent }));
  checkTypingNote(doc, live.disk, shown);
  const missing = shown.with(2, { type: "paragraph", text: "line two" });
  assert.throws(() => checkTypingNote(doc, live.disk, missing));
  checkTypingNote(parse(live.disk), live.disk, missing);
  assert.throws(() => checkTypingNote(parse(live.disk), live.disk, shown));
  for (const change of [
    (p: typeof first) => p.opened.shift(),
    (p: typeof first) => p.opened[0].version++,
    (p: typeof first) => p.opened[1].epoch++,
    (p: typeof first) => (p.opened[0].text += " "),
    (p: typeof first) => (p.opened[0].doc = parse("other\n").toJSON()),
    (p: typeof first) => (p.opened[2].text += " "),
    (p: typeof first) => p.opened[1].index--,
    (p: typeof first) => (p.opened[2].session = idle.session),
    (p: typeof first) => (p.opened[0].session = ada.session),
    (p: typeof first) => p.opened[1].submitted++,
    (p: typeof first) => p.decisions.pop(),
    (p: typeof first) => (p.decisions[0].session = idle.session),
    (p: typeof first) => (p.batches[0].batch.session = idle.session),
    (p: typeof first) => {
      p.opened[1].submitted++;
      p.opened[2].submitted++;
      p.decisions[0].session = idle.session;
    },
  ]) {
    const trace = structuredClone(live);
    change(trace);
    assert.throws(() => prove(trace));
  }
});

// Drive the two live sessions one POST at a time, keeping the input
// caret before each transaction and checking it again on peer delivery.
async function typingPair(t: TestContext) {
  const capture = observeTyping(t),
    world = new World({ writeMs: 60_000 });
  t.after(() => world.stop());
  const initial = "# Shared\n\nline one\n\nline two\n\nline three\n\nline four\n\nline five\n\nline six\n";
  world.outside(initial);
  const ada = world.open("ada", "win-ada-0001"),
    owner = world.open("owner", "win-owner-002");
  await world.tick();
  const windows = new Map(world.wins.map((w) => [w.id, w.who.name]));
  const keys: Key[] = [],
    samples = new Map<string, Sample>();
  function move(w: Win, after: string) {
    const { doc, tr } = w.session.state;
    w.session.apply(tr.setSelection(TextSelection.create(doc, place(doc, after))));
  }
  function type(w: Win, n: number, part: string) {
    const by = w.who.name,
      word = by + n + ";";
    // Give each key distinct start and end times, even for adjacent words.
    const start = samples.get(word)?.start ?? keys.length * 2;
    const after = keys.find((k) => k.word === word)?.after ?? capture.count();
    for (const char of part) {
      const head = w.session.state.selection.$head;
      keys.push({
        by,
        word,
        char,
        after,
        block: head.index(0),
        left: head.parent.textContent.slice(0, head.parentOffset),
        right: head.parent.textContent.slice(head.parentOffset),
      });
      w.session.apply(w.session.state.tr.insertText(char));
    }
    samples.set(word, { by, start, end: keys.length * 2 - 1 });
  }
  async function send(w: Win, n: number, part: string) {
    type(w, n, part);
    await world.tick();
  }
  move(ada, "line six");
  move(owner, "line six");
  async function post(latest = false) {
    const next = latest ? world.timers.pop() : world.timers.shift();
    assert.ok(next);
    next();
    await turn();
  }
  function deliver(w: Win, version: number, pos: number, pending: number) {
    w.deliver();
    assert.deepEqual(
      [w.live.version, w.session.state.selection.head, w.live.unconfirmed.length],
      [version, pos, pending],
    );
  }
  return { world, ada, owner, initial, capture, keys, samples, windows, type, move, send, post, deliver };
}

test("replay verifies edited lifetimes and an empty rejoin between two writers after restart", async (t) => {
  const { world, initial, capture, keys, windows, owner, ada, send, move } = await typingPair(t);
  await send(owner, 1, " owner1;");
  for (const w of world.wins) w.offline();
  world.live.close();
  world.stop();
  const first = capture.cut(world.file);
  world.live = world.make({ writeMs: 60_000 });
  const reconnect = async (w: Win) => {
    w.stream = new Stream();
    world.live.open(w.stream as unknown as http.ServerResponse, w.id, w.who);
    w.back();
    await world.tick();
  };
  await reconnect(owner);
  move(owner, "owner1;");
  for (const part of [" ow", "ne", "r", "2", ";"]) await send(owner, 2, part);
  assert.equal(world.file, first.disk);
  owner.offline();
  world.live.closed(owner.stream as unknown as http.ServerResponse);
  const written = first.disk.replace("owner1;", "owner1; owner2;");
  assert.equal(world.file, written);

  // The next stream drops after reading the saved file, before any edit.
  const short = new Stream() as unknown as http.ServerResponse;
  const tab = "win-ada-signin";
  world.live.open(short, tab, ada.who);
  world.live.join({ window: tab, path: "a.md", scoped: true }, ada.who);
  world.live.closed(short);
  await reconnect(ada);
  move(ada, "owner2;");
  await send(ada, 1, " ada1;");
  world.live.join({ window: ada.id, path: "a.md", scoped: true }, ada.who);
  await ada.session.save();
  world.live.join({ window: ada.id, path: "a.md", scoped: true }, ada.who);
  const last = capture.cut(world.file);
  assert.deepEqual(
    last.opened.map((j) => [j.submitted, j.version, j.saved, j.sequence]),
    [
      [1, 0, true, 0],
      [6, 0, true, 0],
      [6, 0, true, 0],
      [7, 6, false, 0],
      [7, 6, true, 1],
    ],
  );
  assert.equal(last.disk, written.replace("owner2;", "owner2; ada1;"));
  const prove = (trace: typeof last) => replayTyping(world.root, initial, [first, trace], keys, windows, () => {}).doc;
  assert.equal(serialize(prove(last)), last.disk);
  // Keep the final file intact. Each of these breaks the intervening proof.
  const reject = (change: (trace: typeof last) => void, reason: RegExp) => {
    const trace = structuredClone(last);
    change(trace);
    assert.throws(() => prove(trace), reason);
  };
  reject((p) => p.opened.splice(1, 1), /missing or unordered join/);
  reject((p) => {
    p.opened[1].text = first.disk;
  }, /reproduce the file/);
  reject((p) => {
    p.opened[2].text += " ";
  }, /reproduce the file/);
  reject((p) => {
    p.opened[1].saved = false;
  }, /wrong initial join/);
  reject((p) => {
    p.opened[1].sequence = 1;
  }, /wrong initial join/);
  reject((p) => {
    p.opened[1].version = 1;
  }, /wrong initial join/);
  reject((p) => {
    p.opened[2].session = p.opened[0].session;
  }, /repeated session/);
  reject((p) => {
    p.opened[1].submitted--;
  }, /mixed sessions/);
  reject((p) => {
    p.opened[1].actor = "other-guest";
  }, /unknown window/);
  reject((p) => {
    p.opened[1].by = "owner";
  }, /unknown window/);
  reject((p) => {
    p.opened[3].version--;
  }, /join differs/);
  reject((p) => {
    p.opened[4].sequence = 0;
  }, /inconsistent saved state/);
  reject((p) => {
    p.decisions[0].session = p.opened[2].session;
  }, /mixed sessions/);
  reject((p) => {
    p.decisions[0].kind = "duplicate";
  }, /unexplained submission/);
  reject((p) => {
    p.decisions.splice(2, 1);
  }, /missing or unordered submission/);
  reject((p) => {
    p.batches[0].batch.session = p.opened[2].session;
  }, /discontinuous/);
  reject((p) => {
    p.batches[2].batch.version--;
  }, /discontinuous/);
  reject((p) => {
    p.batches.splice(2, 1);
  }, /discontinuous/);
  reject((p) => {
    p.batches.splice(2, 0, p.batches[1]);
  }, /discontinuous/);
  reject((p) => {
    p.batches[4].batch.batch = p.batches[0].batch.batch;
  }, /duplicate or empty/);
});

test("a whole peer batch can move pending typing over Enter and into the new paragraph", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, type, post, deliver } = await typingPair(t);
  owner.session.apply(owner.session.state.tr.split(71, 1, [{ type: schema.nodes.paragraph }]));
  type(ada, 1, " ad");
  type(owner, 1, " o");
  type(ada, 1, "a1;");
  await post();
  deliver(ada, 3, 81, 6);
  type(owner, 1, "w");
  await post();
  deliver(owner, 9, 82, 1);
  await turn(); // Keep the draft before sending the rebased suffix.
  type(ada, 2, " ");
  type(owner, 1, "ner");
  await post();
  deliver(ada, 13, 86, 1);
  type(ada, 2, "ad");
  type(owner, 1, "1;");
  await post();
  type(ada, 2, "a2;");
  deliver(owner, 16, 90, 2);
  await turn();
  await world.tick();
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const run = "o ada1;wner ad1;a2;",
    disk = initial + "\n" + run + "\n";
  assert.deepEqual([world.file, ada.text, owner.text, ada.head, owner.head], [disk, disk, disk, "saved", "saved"]);
  const phase = capture.cut(disk);
  assert.deepEqual(
    phase.batches.map((b) => b.result.version),
    [3, 9, 13, 16, 18, 21],
  );
  const prove = (input = keys) =>
    replayTyping(world.root, initial, [phase], input, windows, () => {})("owner1;", samples);
  assert.equal(prove(), run);
  // Ada saw the original paragraph. She cannot see just the Enter,
  // or switch back to that paragraph after the rest of the POST.
  for (const change of [{ block: 7, left: "" }, { block: 7, left: " " }, { block: 5 }, { right: "x" }])
    assert.throws(() => prove(keys.with(0, { ...keys[0], ...change })), /caret left/);
  const first = keys.findIndex((k) => k.word === "ada2;");
  assert.throws(() => prove(keys.with(first, { ...keys[first], block: 6, left: "line six ada1;" })), /caret left/);
});

test("a pending suffix crosses complete peer words and a batch that splits another paragraph", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, type, move, send, post, deliver } =
    await typingPair(t);
  await send(ada, 1, " ada1;");
  await send(owner, 1, " ow");
  await send(owner, 1, "ner");
  await send(owner, 1, "1;");
  await send(ada, 2, " ad");
  await send(owner, 2, " ow");
  await send(ada, 2, "a2;");
  await send(owner, 2, "ner2;");
  const base = "line six ada1; owner1; ad owa2;ner2;";
  type(ada, 3, " ad");
  type(owner, 3, " o");
  await post();
  deliver(owner, 31, 104, 2);
  type(ada, 3, "a");
  await post();
  deliver(ada, 33, 105, 1);
  type(ada, 3, "3;");
  type(owner, 3, "wne");
  await post(true); // The owner's next POST overtakes Ada's queued suffix.
  deliver(ada, 36, 110, 3);
  assert.equal(ada.session.state.selection.$head.parent.textContent, base + " ad ownea3;");
  ada.offline();
  await send(owner, 3, "r");
  await send(owner, 3, "3");
  type(owner, 3, ";");
  type(ada, 4, " ada4;");
  await send(owner, 4, " ");
  await send(owner, 4, "o");
  await send(owner, 4, "wne");
  await send(owner, 4, "r4;");
  move(ada, "line four");
  ada.session.apply(ada.session.state.tr.split(50, 1, [{ type: schema.nodes.paragraph }]));
  type(ada, 5, " ada5;");
  await send(owner, 5, " ow");
  await send(owner, 5, "n");
  await send(owner, 5, "er");
  type(ada, 6, " ada6;");
  ada.back();
  await turn();
  assert.equal(ada.live.version, 53);
  assert.equal(ada.live.unconfirmed.length, 22);
  type(owner, 5, "5;");
  await post();
  deliver(owner, 75, 149, 2);
  await send(owner, 6, " owner6");
  await send(owner, 6, ";");
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const disk = initial
    .replace("line four", "line four\n\nada5; ada6;")
    .replace("line six", base + " ad owner3; owner4; ownera3; ada4;5; owner6;");
  assert.deepEqual([world.file, ada.text, owner.text, ada.head, owner.head], [disk, disk, disk, "saved", "saved"]);
  const phase = capture.cut(disk);
  assert.deepEqual(
    phase.batches.slice(8).map((b) => b.result.version),
    [31, 33, 36, 37, 38, 40, 41, 44, 47, 50, 51, 53, 75, 84, 85],
  );
  const prove = (input = keys, history = phase, spans = samples) =>
    replayTyping(world.root, initial, [history], input, windows, () => {})("ada3;", spans);
  const run = "ad owner3; owner4; ownera3; ada4;5; owner6;";
  assert.equal(prove(), run);
  // Ada saw call 9 inside ada3. Call 10 can arrive between the count
  // at the start of ada4 and its first recorded input.
  const count = (word: string, after: number) => keys.map((k) => (k.word === word ? { ...k, after } : k));
  assert.throws(() => prove(count("ada4;", 9)), /ada3; saw call 9/);
  assert.equal(prove(count("ada4;", 10)), run);
  assert.throws(() => prove(count("ada5;", 12)), /inconsistent submission order/);
  // Keep the final bytes identical. The space and 'o' arrive together.
  const n = keys.findIndex((k) => k.word === "ada3;" && k.char === "3");
  assert.equal(keys[n].left, base + " ad oa");
  // Move both peer batches to the semicolon without changing any accepted text.
  const jump = (after: number) =>
    count("ada4;", after)
      .with(n, { ...keys[n], left: base + " ada" })
      .with(n + 1, { ...keys[n + 1], left: base + " ad ownea3" });
  assert.throws(() => prove(jump(10)), /ada3; saw call 10/);
  assert.equal(prove(jump(11)), run);
  assert.throws(() => prove(keys.with(n, { ...keys[n], left: base + " ad owner3; owner4; ownera" })), /future typing/);
  assert.throws(() => prove(keys.with(n, { ...keys[n], left: base + " ad a" })), /caret left/);
  assert.throws(
    () =>
      prove(
        keys.map((k) =>
          k.word === "ada3;" && k.left?.includes(" ad oa") ? { ...k, left: k.left.replace(" ad oa", " ada") } : k,
        ),
      ),
    /no peer delivery/,
  );
  // A complete proof also needs the other paragraph, both parts of the
  // crossing word and the rest of each writer's final batch.
  for (const word of ["owner3;", "owner4;", "owner5;", "ada4;", "ada5;", "ada6;", "owner6;"]) {
    const i = keys.findLastIndex((k) => k.word === word);
    const k = keys[i];
    assert.throws(() => prove(keys.with(i, { ...k, block: k.block + 1 })), /caret left/);
    assert.throws(() => prove(keys.toSpliced(i, 1)), /accepted more/);
    assert.equal(prove(keys.toSpliced(i - 1, 0, { ...keys[i - 1] })), undefined);
    const missing = new Map(samples);
    missing.delete(word);
    assert.equal(prove(keys, phase, missing), undefined);
  }
  const partial = structuredClone(phase);
  const suffix = partial.batches.find((b) => b.result.version === 75)!;
  suffix.batch.steps = suffix.batch.steps.slice(0, -1);
  assert.throws(() => prove(keys, partial), /discontinuous/);
  const other = structuredClone(phase);
  other.batches.find((b) => b.result.version === 75)!.batch.session = "other";
  assert.throws(() => prove(keys, other), /discontinuous/);
});

test("a delayed POST spans two paragraphs and the final POST also includes the next word", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, type, move, send } = await typingPair(t);
  ada.offline();
  type(ada, 1, " ada1;");
  move(ada, "line four");
  type(ada, 2, " ada2;");
  await send(owner, 1, " owner1;");
  owner.session.apply(owner.session.state.tr.split(owner.session.state.selection.head));
  await send(owner, 2, " ow");
  ada.back();
  await world.tick();
  assert.equal(owner.session.state.selection.$head.parent.textContent, " ow ada1;");
  type(owner, 2, "ner2;");
  await send(owner, 3, " owner3;");
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const run = "ow ada1;ner2; owner3;";
  const disk = initial.replace("line four", "line four ada2;").replace("line six", "line six owner1;\n\n" + run);
  assert.deepEqual([world.file, ada.text, owner.text], [disk, disk, disk]);
  const phase = capture.cut(disk);
  assert.deepEqual(
    phase.batches.map((b) => b.result.version),
    [8, 12, 24, 37],
  );
  const prove = (input = keys) =>
    replayTyping(world.root, initial, [phase], input, windows, () => {})("owner2;", samples);
  assert.equal(prove(), run);
  for (const word of ["owner1;", "ada2;", "owner3;"]) {
    const i = keys.findIndex((k) => k.word === word);
    assert.throws(() => prove(keys.with(i, { ...keys[i], left: "unseen" })), /caret left/);
    assert.throws(() => prove(keys.toSpliced(i, 1)), /accepted more/);
  }
});

for (const size of [41, 788])
  test(`one terminal space in an untouched reopened paragraph (${size} bytes)`, () => {
    const prefix =
      size === 41
        ? ""
        : "# Shared\n\n" +
          Array.from({ length: 16 }, (_, i) => ("line " + i).padEnd(i ? 44 : 45, "x") + "\n\n").join("");
    const disk = prefix + "owner18; owner19; \n\nada46; ada47; ada48;\n";
    assert.equal(Buffer.byteLength(disk), size);
    const doc = parse(disk);
    const lines = prefix ? prefix.slice(0, -2).replace(/^# /, "").split("\n\n") : [];
    const shown = [...lines, "owner18; owner19;", "ada46; ada47; ada48;"].map((text, i) => ({
      type: prefix && !i ? "heading" : "paragraph",
      text,
    }));
    checkTypingNote(doc, disk, shown);
    const i = lines.length;
    const edited = new Transform(doc).insert(place(doc, "ada48;"), schema.text(" ")).doc;
    const saved = disk.replace("48;", "48; ");
    const next = shown.with(i + 1, { type: "paragraph", text: "ada46; ada47; ada48; " });
    assert.equal(sourceOf(edited.child(i)), "owner18; owner19; ");
    assert.equal(sourceOf(edited.child(i + 1)), null);
    assert.equal(serialize(edited), saved);
    assert.equal(serialize(parse(saved)), saved);
    checkTypingNote(edited, saved, next);
    // The serializer can recover the same bytes from an equal-shaped
    // block after undo. That alone cannot prove this node was reopened.
    const copy = schema.nodeFromJSON(edited.child(i).toJSON());
    const replaced = edited.copy(edited.content.replaceChild(i, copy));
    assert.equal(sourceOf(copy), null);
    assert.equal(serialize(replaced), saved);
    assert.throws(() => checkTypingNote(replaced, saved, next), /unproven terminal space/);
    assert.throws(() => checkTypingNote(edited, saved, shown));
    assert.throws(() => checkTypingNote(parse(saved), saved, next));
    assert.throws(() => checkTypingNote(edited, saved, next.toReversed()));
    assert.throws(() => checkTypingNote(edited, saved, next.with(i, { ...next[i], text: next[i].text + " " })));
    for (const change of ["48", "48;  ", "48;\t", "48;\u00a0", "48;\n"]) {
      assert.throws(() => checkTypingNote(edited, saved.replace("48; ", change), next));
      assert.throws(() =>
        checkTypingNote(edited, saved, next.with(i + 1, { ...next[i + 1], text: "ada46; ada47; ada" + change })),
      );
    }
    for (const text of [
      "owner18; owner19",
      "owner18;  owner19;",
      " owner18; owner19;",
      "owner18; owner19; ",
      "owner18; owner19;\t",
      "owner18; owner19;\u00a0",
    ]) {
      assert.throws(() => checkTypingNote(doc, disk, shown.with(i, { type: "paragraph", text })));
    }
    assert.throws(() => checkTypingNote(doc, disk, shown.toReversed()));
    assert.throws(() => checkTypingNote(doc, disk, shown.with(i, { ...shown[i], type: "heading" })));
    for (const changed of [
      disk.replace("19; ", "19;  "),
      disk.replace("19; ", "19;\t"),
      disk.replace("19; ", "19;\u00a0"),
      disk.replace("19; ", "19; \n"),
      disk.replace("19; ", "19 "),
      disk.replace("19; ", "19;\\"),
      disk.replace("48;", "48; "),
      disk.replace("48;", "48"),
      disk.slice(0, -1),
    ]) {
      assert.throws(() => checkTypingNote(doc, changed, shown));
      assert.throws(() => checkTypingNote(parse(changed), changed, shown));
    }
  });

test("a peer paragraph between two keys must start at the writer's exact edge", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, move, send } = await typingPair(t);
  await send(owner, 1, " ow");
  move(ada, " ow");
  ada.session.apply(ada.session.state.tr.split(ada.session.state.selection.head));
  await send(ada, 1, " ada1;");
  await send(owner, 1, "ner1;");
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const run = "ow\n\nada1;ner1;";
  const disk = initial.replace("line six", "line six " + run);
  assert.deepEqual([world.file, ada.text, owner.text], [disk, disk, disk]);
  const phase = capture.cut(disk);
  const prove = (input = keys) =>
    replayTyping(world.root, initial, [phase], input, windows, () => {})("owner1;", samples);
  assert.equal(prove(), run);
  const i = keys.findIndex((k) => k.by === "owner" && k.char === "n");
  assert.throws(() => prove(keys.with(i, { ...keys[i], block: keys[i].block - 1 })), /caret left/);
  assert.throws(() => prove(keys.toSpliced(i, 1)), /accepted more/);
});

test("a peer appends before Enter and later typing extends the first paragraph", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, move, send } = await typingPair(t);
  await send(owner, 1, " ow");
  move(ada, " ow");
  await send(ada, 1, " ada1;");
  ada.session.apply(ada.session.state.tr.split(ada.session.state.selection.head));
  await send(ada, 2, " ada2;");
  await send(owner, 1, "ner1;");
  move(owner, "ada1;");
  await send(owner, 2, " owner2;");
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const run = "ow ada1; owner2;\n\nada2;ner1;";
  const disk = initial.replace("line six", "line six " + run);
  assert.deepEqual([world.file, ada.text, owner.text], [disk, disk, disk]);
  const phase = capture.cut(disk);
  const prove = (input = keys) =>
    replayTyping(world.root, initial, [phase], input, windows, () => {})("owner1;", samples);
  assert.equal(prove(), run);
  const last = keys.at(-1)!;
  assert.equal(prove(keys.with(-1, { ...last, block: last.block + 1 })), undefined);
  assert.equal(prove(keys.with(-1, { ...last, left: "" })), undefined);
  assert.throws(() => prove(keys.slice(0, -1)), /accepted more/);
});

async function restartTyping(world: World, capture: ReturnType<typeof observeTyping>, disk: string) {
  for (const w of world.wins) w.offline();
  world.live.close();
  world.stop();
  assert.equal(world.file, disk);
  const first = capture.cut(world.file);
  world.live = world.make({ writeMs: 60_000 });
  for (const w of world.wins) {
    w.stream = new Stream();
    world.live.open(w.stream as unknown as http.ServerResponse, w.id, w.who);
    w.back();
    await world.tick();
    assert.equal(w.text, disk);
  }
  return [first, capture.cut(world.file)];
}

test("a peer's last key crosses the other writer's paragraph break", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, send } = await typingPair(t);
  await send(ada, 35, " ada35");
  owner.session.apply(owner.session.state.tr.split(owner.session.state.selection.head));
  await send(owner, 31, " ow");
  await send(ada, 35, ";");
  await send(owner, 31, "ner31;");
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const run = "ada35\n\now;ner31;";
  const disk = initial.replace("line six", "line six " + run);
  assert.deepEqual([world.file, ada.text, owner.text], [disk, disk, disk]);
  const history = await restartTyping(world, capture, disk);
  const prove = (input = keys) =>
    replayTyping(world.root, initial, history, input, windows, () => {})("owner31;", samples);
  assert.equal(replayTyping(world.root, initial, [history[0]], keys, windows, () => {})("owner31;", samples), run);
  assert.equal(prove(), run);
  const i = keys.findIndex((k) => k.word === "ada35;" && k.char === ";");
  assert.throws(() => prove(keys.toSpliced(i, 1)), /accepted more/);
  assert.throws(() => prove(keys.with(i, { ...keys[i], left: "wrong" })), /caret left/);
});

test("a later paragraph separates the two surviving halves of a word", async (t) => {
  const { world, ada, owner, initial, capture, keys, samples, windows, send, move } = await typingPair(t);
  await send(owner, 23, " owner");
  move(ada, " owner");
  ada.session.apply(ada.session.state.tr.split(ada.session.state.selection.head));
  await send(ada, 22, " ada22;");
  await send(owner, 23, "23;");
  move(ada, " owner");
  await send(ada, 33, " ada33;");
  ada.session.apply(ada.session.state.tr.split(ada.session.state.selection.head));
  await send(ada, 34, " ada34;");
  assert.equal((await owner.session.save()).saved, true);
  await world.tick();
  const run = "owner ada33;\n\nada34;\n\nada22;23;";
  const disk = initial.replace("line six", "line six " + run);
  assert.deepEqual([world.file, ada.text, owner.text], [disk, disk, disk]);
  const history = await restartTyping(world, capture, disk);
  const prove = (input = keys) =>
    replayTyping(world.root, initial, history, input, windows, () => {})("owner23;", samples);
  assert.equal(replayTyping(world.root, initial, [history[0]], keys, windows, () => {})("owner23;", samples), run);
  assert.equal(prove(), run);
  const last = keys.at(-1)!;
  assert.equal(prove(keys.with(-1, { ...last, block: last.block + 1 })), undefined);
  assert.throws(() => prove(keys.slice(0, -1)), /accepted more/);
});

for (const paragraph of [false, true]) {
  test(`a queued writer returns inside a later pending word (paragraph ${paragraph})`, async (t) => {
    const { world, ada, owner, initial, capture, keys, samples, windows, type, move, send } = await typingPair(t);
    await send(ada, 20, " ad");
    await send(owner, 17, " owner1");
    owner.offline();
    type(owner, 17, "7;");
    await send(ada, 20, "a20;");
    await send(ada, 21, " ada21;");
    type(owner, 18, " owner18;");
    type(owner, 19, " owner19;");
    type(owner, 20, " owner20;");
    move(owner, "line four");
    type(owner, 21, " owner21;");
    move(owner, "owner19; ");
    type(owner, 22, " owner22;");
    if (paragraph) {
      owner.session.apply(owner.session.state.tr.split(owner.session.state.selection.head));
      type(owner, 23, " owner23;");
    }
    move(owner, "line four ");
    type(owner, 24, " owner24;");
    owner.back();
    await world.tick();
    assert.equal((await owner.session.save()).saved, true);
    await world.tick();
    const run = "ad owner1a20; ada21;7; owner18; owner19;  owner22;" + (paragraph ? "\n\nowner23;" : "") + "owner20;";
    const disk = initial.replace("line four", "line four  owner24;owner21;").replace("line six", "line six " + run);
    assert.deepEqual([world.file, ada.text, owner.text], [disk, disk, disk]);
    const history = await restartTyping(world, capture, disk);
    const prove = (input = keys) =>
      replayTyping(world.root, initial, history, input, windows, () => {})("ada20;", samples);
    assert.equal(prove(), run);
    const i = keys.findIndex((k) => k.word === "owner22;");
    assert.equal(keys[i].right, "owner20;");
    assert.throws(() => prove(keys.with(i, { ...keys[i], right: "" })), /caret left/);
    assert.throws(() => prove(keys.toSpliced(i, 1)), /accepted more/);
  });
}
