// Whose edit is whose in a hub others are on too (share.ts). A version is made once the files are still for a while, so
// what two people typed by then would be one version under one name. This keeps, for each file saved since the last
// version, who wrote each line, and makes a version for each of them: the first with their lines only, the last the file
// as it is. Git then knows every line's author (`git blame`). Without `--share` there is none of this.
//
// While no version can be made (a full disk) all of this waits here. A save that only adds to someone's line goes on,
// and what the line read before stays theirs for the version to come (`By.turn`); one that takes their words away is
// refused: they would be gone if Malachite stopped before there is room.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { diff } from "../shared/diff.ts";
import { withoutBom } from "../shared/text.ts";
import { type History, type Step, TEXT_MAX } from "./history.ts";
import type { Hub } from "./hub.ts";
import { notKept } from "./kept.ts";
import { join, split } from "./note.ts";
import { type Who, whoActs } from "./who.ts";

/** Saves of one file's text, whose line is whose, with the path each route reads (fileRoutes.ts): another one in the
 *  request would have the change under someone else's name. */
export const LINES: ReadonlyMap<string, (url: URL, body: Record<string, unknown>) => Save> = new Map([
  [
    "PUT /api/note",
    (url: URL, body: Record<string, unknown>): Save => ({
      file: url.searchParams.get("path"),
      text: (was) =>
        typeof body.base === "string" && body.base !== createHash("sha256").update(withoutBom(was)).digest("hex")
          ? undefined // made on another text: the route refuses it
          : String(body.text ?? ""),
    }),
  ],
  [
    "POST /api/prop",
    (_: URL, body: Record<string, unknown>): Save => ({
      file: body.path,
      text: (was) => {
        const { props, body: rest } = split(was),
          key = String(body.key);
        if (body.value) props[key] = String(body.value);
        else delete props[key];
        return join(props, rest);
      },
    }),
  ],
  [
    "PUT /api/view",
    (url: URL, body: Record<string, unknown>): Save => ({
      file: url.searchParams.get("path"),
      text: () => String(body.text ?? ""),
    }),
  ],
]);
/** The file a save names, and the text it makes of the one that is there (undefined: none, it will be refused). */
export type Save = { file: unknown; text: (was: string) => string | undefined };
/** What someone wrote to a file in a row (live.ts): whose it is, and the file's text after it.
 *  Once queued for Versions, the snapshot must not be changed or submitted again. */
export type Part = { by: Who | null; text: string; queued?: boolean };
/** Every other change to the hub's files: a version of its own, under the name of who made it. */
export const FILES: ReadonlySet<string> = new Set([
  "POST /api/note",
  "POST /api/create",
  "POST /api/create/undo",
  "POST /api/folder",
  "POST /api/icon",
  "POST /api/move",
  "POST /api/seal",
  "POST /api/rewrite-links",
  "POST /api/upload",
  "POST /api/view/trash",
  "POST /api/view/rename",
  "POST /api/trash",
  "POST /api/trash/restore",
  "POST /api/versions/restore",
]);

/** Whose a change is (null: the hub's author). `turn`: which of their versions it goes in, when they need more than one:
 *  one for each time a line went from one person to another with no version between. */
type By = { who: Who | null; turn: number };
/** A line of a file: one it had at the last version (`gone`: who took it out since), or one written since (`by`). */
type Line = { text: string; by?: By; gone?: By };
/** `start`: the file before the first save since the last version, null: none; `now`: as it is. The last of `lines` is
 *  the file's end. `gone`: who took the file away. */
type File = {
  start: Buffer | null;
  now: Buffer;
  lines: Line[];
  gone?: By;
  versionOnly?: boolean;
  /** Versions has the live changes before the file can be written. */
  pendingWrite?: Part;
};

const BIG = 1 << 20; // a bigger text is one line: the last one who saved it has it
const linesOf = (b: Buffer | null): string[] => {
  const text = b?.toString("latin1") ?? ""; // bytes: a picture is as it was when put together again
  return [...(text.length > BIG ? [text] : text.split(/(?<=\n)/).filter(Boolean)), ""];
};
const key = (b: By) => `${b.turn}:${b.who?.guest ?? ""}`;
/** Whether a line is someone else's than `who`'s, written since the last version. */
const others = (l: Line, who: Who | null) => l.by !== undefined && l.by.who?.guest !== who?.guest;
const live = (f: File) => f.lines.filter((l) => l.gone === undefined);

const opened = (now: Buffer | null): File => ({
  start: now,
  now: now ?? Buffer.alloc(0),
  lines: linesOf(now).map((text) => ({ text })),
});
/** The file's lines as it is, and what makes them into `now`'s. */
const change = (f: File, now: Buffer) => {
  const was = live(f).map((l) => l.text);
  return { live: live(f), hunks: diff(was, linesOf(now)) };
};

/** Whether `by` made `now` by writing over a line someone else wrote since the last version. */
function over(f: File, now: Buffer, by: Who | null): boolean {
  if (now.equals(f.now)) return false;
  const { live, hunks } = change(f, now);
  return hunks.some((h) => live.slice(h.from, h.to).some((l) => others(l, by)));
}

/** A line's words, and each other sign. */
const words = (latin1: string): string[] =>
  Buffer.from(latin1, "latin1")
    .toString("utf8")
    .match(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
const inOrder = (some: string[], all: string[]) => {
  let at = 0;
  return some.every((w) => !!(at = all.indexOf(w, at) + 1));
};
/** Whether `by` making it `now` takes away words someone else wrote since the last version: their line is nowhere any
 *  more, nor its words in their order in what stands there instead. Words others added to since are theirs still. */
function loses(f: File, now: Buffer, by: Who | null): boolean {
  const { live, hunks } = change(f, now),
    added = new Set(hunks.flatMap((h) => h.with));
  return hunks.some((h) => {
    if (h.from === h.to) return false;
    const was = live.slice(h.from, h.to),
      had = words(was.map((l) => l.text).join("")),
      there = words(h.with.join(""));
    // what a line read before follows it, up to the next one that stands
    const end = live[h.to] ? f.lines.indexOf(live[h.to]) : f.lines.length;
    return f.lines.slice(f.lines.indexOf(was[0]), end).some((l) => {
      if (!others(l, by) || added.has(l.text)) return false;
      const theirs = words(l.text);
      return (l.gone === undefined || inOrder(theirs, had)) && !inOrder(theirs, there);
    });
  });
}

/** `f` is `now`: what is new in it, and what isn't there any more, is `by`'s doing. */
function take(f: File, now: Buffer, by: By) {
  if (now.equals(f.now)) return;
  const { live, hunks } = change(f, now),
    added = new Map(hunks.map((h) => [live[h.from], h.with])),
    out = new Set(hunks.flatMap((h) => live.slice(h.from, h.to)));
  f.lines = f.lines.flatMap((l) => [
    ...(added.get(l) ?? []).map((text) => ({ text, by })),
    ...(!out.has(l) ? [l] : !l.by || key(l.by) !== key(by) ? [{ ...l, gone: by }] : []),
  ]);
  f.now = now;
}

/** The order the people's versions come in: one whose line another took away comes before that other, else as they
 *  first saved since the last version. A circle (each took away a line of the other's) is left as it is. */
function versionOrder(people: Map<string, By>, files: Iterable<File>): string[] {
  const after = new Map<string, Set<string>>();
  for (const f of files)
    for (const l of f.lines) {
      if (!l.by || !l.gone || key(l.by) === key(l.gone)) continue;
      const k = key(l.by);
      if (!after.has(k)) after.set(k, new Set());
      after.get(k)!.add(key(l.gone));
    }
  const keys = [...people.keys()],
    left = new Set(keys),
    out: string[] = [];
  while (left.size) {
    const k = keys.find((x) => left.has(x) && ![...left].some((y) => after.get(y)?.has(x)));
    if (k === undefined) return [...out, ...keys.filter((x) => left.has(x))];
    out.push(k);
    left.delete(k);
  }
  return out;
}

/** The file with only these people's changes since the last version, null: not there yet; with everyone's, as it is, to
 *  the byte. */
function withChangesOf(f: File, who: ReadonlySet<string>): Buffer | null {
  const not = (b: By | undefined) => b !== undefined && !who.has(key(b));
  if (f.gone !== undefined && !not(f.gone)) return null;
  if (!f.lines.some((l) => not(l.by) || not(l.gone))) return f.now;
  const has = (l: Line) => !not(l.by) && (l.gone === undefined || not(l.gone));
  const text = f.lines
    .filter(has)
    .map((l) => l.text)
    .join("");
  return text || f.start ? Buffer.from(text, "latin1") : null;
}

/** These people's changes are a version now: the file starts with them. False: it is gone in that version. */
function settle(f: File, who: ReadonlySet<string>): boolean {
  const is = (b: By | undefined) => b !== undefined && who.has(key(b));
  f.start = withChangesOf(f, who);
  f.lines = f.lines.filter((l) => !is(l.gone)).map((l) => (is(l.by) ? { ...l, by: undefined } : l));
  return !is(f.gone);
}

export class Edits {
  private files = new Map<string, File>();
  private hub: Hub;
  /** Who saved since the last version, in that order. */
  private people = new Map<string, By>();
  /** Positioned drafts queued by this server. Another window or position can legitimately keep the same text. */
  private recoveries = new Set<string>();
  private turn = 0;
  /** A file that was just written over: its version is of the text before. */
  private held = "";
  /** Others' changes that aren't done yet (an upload). */
  private busy = 0;
  private history: History;
  /** The last version couldn't be made (a full disk). */
  private failed = false;
  private why: unknown;
  constructor(hub: Hub, history: History) {
    this.hub = hub;
    this.history = history;
  }

  private read(rel: string): Buffer | null {
    try {
      return fs.readFileSync(this.hub.resolve(rel));
    } catch {
      return null;
    }
  }

  /** Runs a route's change to the hub, kept as that of who asks for it. `commit` makes a version now (what was no one's
   *  save here is `rest`'s). `save`: what LINES has of it. */
  async change<T>(
    route: string,
    save: Save | undefined,
    commit: (rest?: Who) => unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    const who = whoActs();
    if (save) {
      const abs = this.hub.resolve(String(save.file ?? ""));
      // through a link the file that changes has another name: then it is a change as any other
      if (this.hub.real(abs) === abs) return this.save(this.hub.rel(abs), save, who ?? null, commit, run);
    } else if (!FILES.has(route)) return run();
    // what was done until now first, by the names of who did it
    if (who || this.files.size) commit();
    if (this.failed) this.keep(null);
    if (who) this.busy++;
    try {
      return await run();
    } finally {
      if (who) this.busy--;
      if (who || this.busy) commit(who);
      if (this.failed) this.keep(who ?? null);
    }
  }

  /** No version can be made now: what changed since `keep` was last here is `by`'s, for the one that can. */
  private keep(by: Who | null) {
    if (this.history.full) return; // none before it opens again
    let all: ReturnType<History["changed"]>;
    try {
      all = this.history.changed();
    } catch (e) {
      // the change itself is done: it isn't refused for this
      return console.error(`malachite: history: ${(e as Error).message}`);
    }
    const changed = all.filter(({ rel }) => {
      const st = fs.lstatSync(path.join(this.hub.root, rel), { throwIfNoEntry: false });
      return !st || (st.isFile() && st.size <= TEXT_MAX); // a link, or a file too big to hold here: the hub's author's
    });
    const now = new Map(changed.map(({ rel }) => [rel, this.read(rel)]));
    const was = (c: { rel: string; fresh: boolean }) => (c.fresh ? null : this.history.last(c.rel));
    // what went first: a file that came may be one of them, moved, with lines of others
    for (const c of changed) if (!now.get(c.rel)) this.mark(c.rel, () => was(c), null, by);
    for (const rel of this.files.keys()) if (!now.has(rel) && !this.read(rel)) this.mark(rel, () => null, null, by);
    for (const c of changed) {
      const is = now.get(c.rel);
      if (!is) continue;
      const b = this.by(by);
      const from =
        c.fresh && !this.files.has(c.rel)
          ? [...this.files.values()].find((f) => f.gone !== undefined && f.now.equals(is))
          : undefined;
      if (!from) this.mark(c.rel, () => was(c), is, by);
      else {
        const lines = live(from).map((l) => ({ text: l.text, by: l.by ?? b }));
        this.files.set(c.rel, { start: null, now: is, lines });
        this.people.set(key(b), b);
      }
    }
    // one that came and went without a version of it
    for (const [rel, f] of this.files) if (f.gone !== undefined && !f.start) this.files.delete(rel);
  }
  private by = (who: Who | null): By => ({ who, turn: this.turn });
  /** `p` is `now` (null: gone), by `who`; `was`: as it was, if nothing is known of it yet. */
  private mark(p: string, was: () => Buffer | null, now: Buffer | null, who: Who | null) {
    const by = this.by(who),
      known = this.files.get(p),
      f = known ?? opened(was());
    if (now) {
      const back = f.gone !== undefined || (!f.start && !known);
      f.gone = undefined;
      if (now.equals(f.now) && !back) return;
      take(f, now, by);
    } else if (f.gone !== undefined || (!known && !f.start)) return;
    else f.gone = by;
    this.files.set(p, f);
    this.people.set(key(by), by);
  }

  private save<T>(p: string, save: Save, by: Who | null, commit: () => unknown, run: () => Promise<T>): Promise<T> {
    // A failed rescue exists only in memory. Don't mistake the disk copy for an edit of it.
    if (this.files.get(p)?.versionOnly) this.commitVersions(p, commit);
    const was = this.read(p);
    if (was && this.files.has(p)) this.wrote(p, was, was, null, commit); // what another program wrote meanwhile
    const f = this.files.get(p),
      text = f && was ? save.text(was.toString("utf8")) : undefined;
    if (f && text !== undefined && loses(f, Buffer.from(text), by)) {
      commit();
      if (this.failed) throw notKept(p, this.history, this.why);
    }
    const done = run(); // it is written before this first waits, so no other save comes between
    const now = this.read(p);
    if (now && !was?.equals(now)) this.wrote(p, was, now, by, commit);
    return done;
  }
  private wrote(p: string, was: Buffer | null, now: Buffer, by: Who | null, commit: () => unknown) {
    const f = this.files.get(p);
    // a line has one author in a version: what the first one wrote there is a version before it is the second's
    if (f && over(f, now, by)) {
      const before = f.now;
      this.held = p;
      try {
        commit();
      } finally {
        this.held = "";
      }
      if (this.failed) this.turn++; // what stands there goes in a version before this one, once there can be any
      was = before;
    }
    this.mark(p, () => was, now, by);
  }

  /** The file `rel` as several people wrote it in a row, each part written by `write` in its turn and kept as that
   *  person's: what a live note's windows typed since its last write (live.ts). A part that takes another's words away
   *  has a version of them first, and is not written when none can be made. The last part's version is made here. */
  saves(rel: string, parts: Part[], commit: () => unknown, write: (text: string, by: Who | null) => void): void {
    if (this.files.get(rel)?.pendingWrite) {
      // The recovery and deletion belong in history only. Include any later typing
      // before writing the current document once, never an intermediate draft.
      const last = parts.at(-1)!;
      if (!last.queued || this.failed) this.asVersions(rel, parts, commit, null, last);
      write(last.text, last.by);
      this.files.delete(rel);
      return;
    }
    for (const [i, part] of parts.entries()) {
      // Without a recovery between them, consecutive edits by one person are one save.
      const next = parts[i + 1];
      if (next && next.by?.guest === part.by?.guest) continue;
      this.save(
        rel,
        { file: rel, text: () => part.text },
        part.by,
        commit,
        () => (write(part.text, part.by), Promise.resolve()), // a failure to write is thrown here, as a save's own
      );
    }
    commit();
  }

  /** A version-only snapshot must reach history before another save or a successful retry. */
  private commitVersions(rel: string, commit: () => unknown) {
    const gone = !this.read(rel);
    if (gone) this.held = rel;
    try {
      commit();
    } finally {
      if (gone) this.held = "";
    }
    if (this.failed) throw notKept(rel, this.history, this.why);
  }

  /** The file `rel` as several people wrote it in a row, in order: a version for each of them, and nothing written.
   *  `was`: the file before the first part, where nothing is recorded of it yet (else the parts follow what is).
   *  live.ts keeps this way what was typed when the file changed on disk, and words typed where somebody else deleted. */
  asVersions(rel: string, parts: Part[], commit: () => unknown, was: Buffer | null, pendingWrite?: Part): void {
    const f = this.files.get(rel) ?? opened(was);
    for (const part of parts) {
      if (part.queued) continue;
      // A checkpoint can finish a failed attempt. Each snapshot keeps its own
      // place, including two turns by the same person around a deletion.
      if (pendingWrite || f.pendingWrite) {
        part.queued = true;
        this.turn++;
      }
      const by = this.by(part.by);
      take(f, Buffer.from(part.text, "utf8"), by);
      this.people.set(key(by), by);
    }
    this.files.set(rel, f);
    f.pendingWrite = pendingWrite;
    // The disk copy follows this version unless it is waiting for the live write.
    f.versionOnly = true;
    // the file isn't on disk any more (a note's file was removed while it was open): what was typed is the version, and
    // its going the next one
    this.commitVersions(rel, commit);
  }

  /** The words `by` typed where somebody else deleted, kept as a version of their own (live.ts). What was written to
   *  the file since the last version is a version too: after the words when that is one other person's (their lines can
   *  be told from the words), else before them. Nothing is written to the file.
   *  Returns false when a live retry already has its version. */
  rescue(
    rel: string,
    text: string,
    by: Who | null,
    commit: () => unknown,
    live?: { parts?: Part[]; was: Buffer; position?: string },
  ): boolean {
    // Finish a partial commit first: Git may have reached the draft but not the deletion.
    // A checkpoint can also finish it before the window retries.
    const f = this.files.get(rel);
    if (f?.versionOnly && this.failed) this.commitVersions(rel, commit);
    // On restart there is no position: a window may be recovering another
    // author's last accepted text. In a live session only skip the same request.
    const id = live?.position && createHash("sha256").update(live.position).update(text).digest("hex");
    if (live && (!id || this.recoveries.has(id)) && this.history.hasVersion(rel, text)) return false;
    if (id) {
      this.recoveries.add(id);
      if (this.recoveries.size > 2000) this.recoveries.delete(this.recoveries.values().next().value!);
    }
    if (live?.parts) this.asVersions(rel, live.parts, commit, live.was, live.parts.at(-1));
    else if (f?.pendingWrite) {
      // Another draft arrived after the deletion was versioned, but before its write.
      const last = f.pendingWrite;
      this.asVersions(
        rel,
        [
          { by, text },
          { by: last.by, text: last.text },
        ],
        commit,
        null,
        last,
      );
    } else this.keepText(rel, text, by, commit);
    if (!this.history.hasVersion(rel, text)) throw notKept(rel, this.history);
    return true;
  }
  private keepText(rel: string, text: string, by: Who | null, commit: () => unknown) {
    const f = this.files.get(rel);
    if (f?.now.equals(Buffer.from(text, "utf8"))) {
      if (f.versionOnly) this.commitVersions(rel, commit);
      return;
    }
    const mine = key(this.by(by)),
      theirs = f
        ? [
            ...new Set(
              f.lines
                .flatMap((l) => [l.by, l.gone])
                .filter((b) => b !== undefined)
                .map(key),
            ),
          ]
        : [];
    if (f && theirs.length === 1 && theirs[0] !== mine) {
      const start = f.start,
        line = f.lines.find((l) => l.by !== undefined || l.gone !== undefined)!,
        other = (line.by ?? line.gone)!.who;
      this.files.delete(rel);
      this.asVersions(
        rel,
        [
          { by, text },
          { by: other, text: f.now.toString("utf8") },
        ],
        commit,
        start,
      );
    } else {
      if (theirs.length) {
        commit();
        if (this.failed) throw notKept(rel, this.history, this.why);
      }
      this.asVersions(rel, [{ by, text }], commit, this.read(rel));
    }
  }

  /** Versions of whatever changed, one for each person; the last one's id, or null when nothing did. `rest`: whose the
   *  changes are that were no one's save here. */
  version(rest?: Who): string | null {
    if (this.history.full) {
      this.failed = true;
      return null;
    }
    const files = new Map<string, File>(),
      people = new Map(this.people);
    let later = false;
    for (const [rel, f] of this.files) {
      const now = rel === this.held || f.pendingWrite ? f.now : this.read(rel);
      if (!now && f.gone === undefined) continue; // gone since: as any file that went
      files.set(rel, f);
      if (!now) continue;
      if (f.gone !== undefined) f.gone = undefined; // back, by another program
      if (now.equals(f.now)) continue;
      // another program's, after the last save here: the hub's author's
      if (f.versionOnly || over(f, now, null)) later = true;
      else {
        const by = this.by(null);
        people.set(key(by), by);
        take(f, now, by);
      }
    }
    const is = new Map([...files].map(([rel, f]) => [rel, f.start])),
      steps: Step[] = [{ by: rest, files: new Map(is) }],
      done = new Set<string>(),
      all = versionOrder(people, files.values());
    for (const k of all) {
      const by = people.get(k)!;
      done.add(k);
      const step: Step = { by: by.who ?? undefined, files: new Map() };
      for (const [rel, f] of files) {
        const next = withChangesOf(f, done),
          last = is.get(rel);
        if (next === last || (next && last && next.equals(last))) continue;
        is.set(rel, next);
        step.files.set(rel, next);
      }
      steps.push(step);
    }
    const made = new Set<string>();
    this.failed = true;
    let id: string | null;
    try {
      id = this.history.saveSteps(steps, (i) => i && made.add(all[i - 1]));
    } catch (e) {
      this.why = e;
      // what couldn't be saved is tried again, with its names; what could isn't
      for (const [rel, f] of files) if (!settle(f, made)) this.files.delete(rel);
      for (const k of made) people.delete(k);
      this.people = people;
      throw e;
    }
    this.files.clear();
    // History can be ahead of the file until the live write succeeds. A checkpoint
    // in between must not record the stale disk copy as another edit.
    for (const [rel, f] of files)
      if (f.pendingWrite) this.files.set(rel, { ...opened(f.now), pendingWrite: f.pendingWrite });
    this.people.clear();
    this.failed = false;
    if (!later) return id;
    if (!this.files.size) return this.history.save() || id;
    const held = new Map([...this.files].map(([rel, f]) => [rel, f.now]));
    return this.history.saveSteps([{ files: held }]) || id;
  }
}
