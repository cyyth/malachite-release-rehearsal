// Evidence for the three-window typing test. A 200 can be a duplicate receipt and
// an accepted POST can lose its response. Observe the actual commit decision instead.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { OrderedSession } from "@paperboatlab/collab/core";
import type { Node } from "prosemirror-model";
import { ReplaceStep, Step } from "prosemirror-transform";
import { Live } from "../server/live.ts";
import { blockText, parse, schema, serialize, sourceOf } from "../shared/noteDocument.ts";

export type Letter = {
  by: string;
  base: number;
  version: number;
  at: number;
  char: string;
  session?: string;
  continued?: boolean;
};
export type Sample = { by: string; start: number; end: number };
type Caret = { block: number; left: string; right: string };
export type Key = {
  by: string;
  word: string;
  char: string;
  after: number;
  block: number;
  left: string | null;
  right: string;
};

export function observeTyping(t: TestContext) {
  const submits = t.mock.method(OrderedSession.prototype, "submit");
  // Both methods are synchronous. Count all attempts, including polls and
  // rejected requests, so each join is ordered relative to every submission.
  const at: number[] = [];
  const join = Live.prototype.join;
  const joins = t.mock.method(Live.prototype, "join", function (this: Live, ...args: Parameters<typeof join>) {
    at.push(submits.mock.callCount());
    return join.apply(this, args);
  });
  let joined = 0,
    submitted = 0;
  function snapshot(disk: string) {
    const newJoins = joins.mock.calls.slice(joined);
    const calls = submits.mock.calls.slice(submitted);
    const attempts = newJoins.map(({ arguments: [body, who], result }, i) => ({
      index: joined + i,
      submitted: at[joined + i],
      window: body.window,
      path: body.path,
      actor: who?.guest ?? "",
      by: who?.name ?? "owner",
      result,
    }));
    const opened = attempts.flatMap(({ result, ...info }) => {
      if (!result || !("session" in result)) return [];
      return [{ ...info, ...result }];
    });
    const failed = attempts.filter(({ result }) => !result || !("session" in result));
    const decisions = calls.map(({ arguments: [scope, batch], result }, i) => ({
      index: submitted + i,
      scope,
      session: batch.session,
      epoch: batch.epoch,
      version: batch.version,
      batch: batch.batch,
      steps: batch.steps.length,
      kind: result?.kind,
    }));
    const batches = calls.flatMap(({ arguments: [scope, batch], result }, i) =>
      result?.kind === "accepted" ? [{ scope, batch, result, index: submitted + i }] : [],
    );
    return {
      disk,
      opened,
      failed,
      decisions,
      batches,
      joins: joins.mock.callCount(),
      submits: submits.mock.callCount(),
    };
  }
  // Take this cut only after the old server has closed, before starting its successor.
  function cut(disk: string) {
    const phase = snapshot(disk);
    joined = phase.joins;
    submitted = phase.submits;
    return phase;
  }
  return { cut, snapshot, count: () => submits.mock.callCount() };
}

type Phase = ReturnType<ReturnType<typeof observeTyping>["cut"]>;
type Marks = (Letter | undefined)[];

// Losing the last stream flushes the writer and discards its session. A
// replacement must open the resulting file, even if it too is short-lived.
function lifetimes(phase: Phase, previous: Phase | undefined, sessions: Set<string>, windows: Map<string, string>) {
  const { opened, failed, decisions, joins, submits } = phase;
  const start = previous?.submits ?? 0;
  const firstJoin = previous?.joins ?? 0;
  assert.ok(opened.length, "missing or repeated session");
  const attempts = [...opened, ...failed].sort((a, b) => a.index - b.index);
  assert.ok(
    failed.every((j) => j.result === undefined) &&
      attempts.length + firstJoin === joins &&
      attempts.every(
        (j, i) =>
          j.index === firstJoin + i &&
          Number.isSafeInteger(j.submitted) &&
          j.submitted >= (attempts[i - 1]?.submitted ?? start) &&
          j.submitted <= submits,
      ),
    "missing or unordered join",
  );
  assert.ok(
    decisions.length + start === submits && decisions.every((d, i) => d.index === start + i && d.kind),
    "missing or unordered submission",
  );
  assert.equal(opened[0].submitted, start, "submission before first join");
  const groups: Phase["opened"][] = [];
  for (const [i, j] of opened.entries()) {
    assert.ok(typeof j.session === "string" && j.session, "missing or repeated session");
    assert.ok(j.index > (opened[i - 1]?.index ?? -1), "unordered opening");
    if (j.session !== opened[i - 1]?.session) {
      assert.ok(!sessions.has(j.session), "missing or repeated session");
      sessions.add(j.session);
      groups.push([]);
      assert.equal(j.version, 0, "wrong initial join");
    }
    assert.ok(
      j.path === "a.md" &&
        j.epoch === 1 &&
        j.sealed === false &&
        typeof j.window === "string" &&
        j.window &&
        typeof j.actor === "string" &&
        j.by,
      "wrong initial join",
    );
    // Signing in again can briefly open the note in another tab. Match
    // that guest to a tracked window. Only tracked windows may write.
    const name = windows.get(j.window);
    assert.ok(
      name === j.by ||
        (name === undefined &&
          j.actor &&
          opened.some(
            (other) =>
              other.actor === j.actor &&
              typeof other.window === "string" &&
              windows.get(other.window) === j.by &&
              other.by === j.by,
          )),
      "unknown window at join",
    );
    if (j.version === 0)
      assert.deepEqual([j.doc, j.saved, j.sequence, j.why], [undefined, true, 0, undefined], "wrong initial join");
    groups.at(-1)!.push(j);
  }

  let cursor = 0;
  return groups.map((group, i) => {
    const first = group[0],
      next = groups[i + 1]?.[0];
    const end = next?.submitted ?? submits;
    const calls = decisions.slice(first.submitted - start, end - start);
    let head = 0;
    for (const d of calls) {
      assert.ok(d.session === first.session && d.epoch === first.epoch, "mixed sessions");
      assert.ok(
        group.some(
          (j) =>
            j.submitted <= d.index &&
            j.window === d.scope.window &&
            j.actor === d.scope.actor &&
            j.path === d.scope.document,
        ),
        "unbound writer",
      );
      if (d.kind === "accepted") head += d.steps;
      else if (d.kind === "current") assert.ok(d.steps === 0 && d.version === head, "invalid poll");
      else
        assert.ok(
          d.version >= 0 && d.version < head && (d.kind === "behind" || d.kind === "duplicate" || d.kind === "resync"),
          "unexplained submission",
        );
    }
    const from = cursor;
    while (cursor < phase.batches.length && phase.batches[cursor].index < end) cursor++;
    if (!next) assert.equal(cursor, phase.batches.length, "acceptance after final submission");
    return {
      opened: group,
      decisions: calls,
      batches: phase.batches.slice(from, cursor),
      submits: end,
      // A fresh saved join reads the file. Replay must independently
      // reproduce these exact bytes before reopen can remap any positions.
      disk: next ? next.text : phase.disk,
    };
  });
}

type ViewBlock = { type: string; text: string };
function modelBlocks(doc: Node) {
  return doc.content.content.map((n, i) => {
    assert.ok(
      (n.type === schema.nodes.paragraph || (!i && n.type === schema.nodes.heading && n.attrs.level === 1)) &&
        n.content.content.every((c) => c.isText && !c.marks.length),
      "unexpected block in typing fixture",
    );
    return { type: n.type.name, text: n.textContent };
  });
}

// The only Markdown in this fixture is a possible initial heading. Check
// every byte including paragraph separators and the last LF. Live paragraph
// indentation and empty blocks can disappear when *writing* Markdown.
export function checkTypingNote(doc: Node, disk: string, shown: ViewBlock[]) {
  assert.deepEqual(shown, modelBlocks(doc), "window differs from accepted typing");
  checkMarkdown(doc, disk);
}

function checkMarkdown(doc: Node, disk: string) {
  const model = modelBlocks(doc);
  assert.equal(serialize(doc), disk, "accepted steps do not reproduce the file");
  if (model.map(({ type, text }) => (type === "heading" ? "# " + text : text)).join("\n\n") + "\n" === disk) return;
  const visible = model.flatMap(({ type, text }, i) => {
    const node = doc.child(i);
    if (type === "heading") return [{ line: "# " + text, node }];
    const line = text.startsWith(" ") ? blockText(node) : text;
    if (line !== text) assert.equal(line, text.replace(/^ +/, ""), "changed paragraph indentation");
    return line ? [{ line, node }] : [];
  });
  if (visible.map((b) => b.line).join("\n\n") + "\n" === disk) return;

  // A paragraph read from Markdown can retain one terminal space in its
  // untouched source. Re-parsing today's file alone cannot prove a reopen:
  // require that same source on the node carried forward from the actual join.
  const parsed = parse(disk);
  assert.equal(serialize(parsed), disk);
  const lines = disk.slice(0, -1).split("\n\n");
  assert.ok(
    disk.endsWith("\n") && lines.length === visible.length && parsed.childCount === visible.length,
    "changed separators",
  );
  const reopened = modelBlocks(parsed);
  const differences = visible.filter(({ line }, i) => line !== lines[i]);
  assert.equal(differences.length, 1, "unexpected Markdown differences");
  for (const [i, { line, node }] of visible.entries()) {
    // A different, newly typed paragraph may still show its final space.
    // Only consult the parser for the block that needs the source exception.
    if (line === lines[i]) continue;
    assert.deepEqual(reopened[i], { type: "paragraph", text: line });
    assert.ok(
      node.type === schema.nodes.paragraph &&
        node.textContent === line &&
        /\S$/.test(line) &&
        lines[i] === line + " " &&
        sourceOf(node) === lines[i] &&
        sourceOf(parsed.child(i)) === lines[i],
      "unproven terminal space",
    );
  }
}

// Keep each inserted character's identity at its ProseMirror position. Reopening
// can remove empty paragraphs and indentation. Match *all* visible blocks in
// order before carrying any identity into the new session.
function blocks(doc: Node) {
  const out: { text: string; start: number }[] = [];
  doc.forEach((node, pos) => {
    const text = node.textContent.replace(/^ +/, "");
    assert.ok(node.isTextblock && node.content.size === node.textContent.length, "unexpected block in typing fixture");
    if (text) out.push({ text, start: pos + 1 + node.content.size - text.length });
  });
  return out;
}

function reopen(doc: Node, marks: Marks, disk: string) {
  const next = parse(disk);
  checkMarkdown(doc, disk);
  checkMarkdown(next, disk);
  const old = blocks(doc),
    now = blocks(next);
  const mapped: Marks = new Array(next.content.size);
  assert.equal(old.length, now.length, "restart changed visible text");
  for (const [i, { start, text }] of old.entries()) {
    assert.ok(text === now[i].text || text === now[i].text + " ", "restart changed visible text");
    for (let j = 0; j < now[i].text.length; j++) mapped[now[i].start + j] = marks[start + j];
  }
  return { doc: next, marks: mapped };
}

// Recovery may have kept some keys only in Versions. The earliest and latest
// order-preserving assignments must agree on every key claimed by a split.
function identify(letters: Letter[], keys: Key[], index: Map<Letter, number>) {
  const found = new Map<Letter, Key>();
  for (const by of new Set(letters.map((l) => l.by))) {
    const typed = keys.filter((k) => k.by === by);
    const accepted = letters.filter((l) => l.by === by && l.char);
    let first = 0,
      last = typed.length - 1;
    // A word cannot supply any part of a submission made before we began
    // typing it. This order needs no clock shared with Chromium.
    const possible = (key: Key, l: Letter) =>
      Number.isSafeInteger(key.after) && key.after >= 0 && key.after <= index.get(l)! && key.char === l.char;
    for (const l of accepted) {
      while (first < typed.length && !possible(typed[first], l)) first++;
      assert.ok(first < typed.length, by + " accepted more or different text at v" + l.version);
      found.set(l, typed[first++]);
    }
    for (const l of accepted.reverse()) {
      while (last >= 0 && !possible(typed[last], l)) last--;
      if (found.get(l) !== typed[last--]) found.delete(l);
    }
  }
  return found;
}

function caret(doc: Node, pos: number): Caret {
  const at = doc.resolve(pos);
  const text = at.parent.textContent;
  return { block: at.index(0), left: text.slice(0, at.parentOffset), right: text.slice(at.parentOffset) };
}

// Check both sides of each recorded input caret against
// a whole server prefix plus the writer's pending local transactions.
type Row = { base: string; enter?: Letter; chars: Letter[] };
function atCaret(rows: Row[], block: number, version: number, key: Key, right: string) {
  const seen = (p: Letter) => p.by === key.by || p.version <= version;
  // An append at this edge would map across a peer's unseen split.
  const split = rows[block + 1]?.enter;
  if (split && !seen(split)) return false;
  let paragraph = -1,
    left = "";
  for (const row of rows.slice(0, block + 1)) {
    // Until Enter arrives its paragraph is still part of the old one.
    if (!row.enter || seen(row.enter)) {
      paragraph++;
      left = row.base;
    }
    for (const p of row.chars) if (seen(p)) left += p.char;
  }
  return key.block === paragraph && key.left !== null && key.right === right && key.left + right === left;
}

export function replayTyping(
  root: string,
  original: string,
  phases: Phase[],
  keys: Key[],
  windows: Map<string, string>,
  say: (message: string) => void,
) {
  let doc = parse(original),
    marks: Marks = new Array(doc.content.size);
  const letters: Letter[] = [];
  const documents = new Map<number, Node>();
  const sessions = new Set<string>();
  const authors = new Map<string, string>();
  const before = new Map<Letter, Caret>(),
    offline = new Map<Letter, Caret>(),
    index = new Map<Letter, number>();
  assert.ok(phases.length === 1 || phases.length === 2, "unexpected server history");
  let expected = original;
  let previous = -1;
  let lastCaret: Caret | undefined;
  const history = phases.flatMap((phase, i) => lifetimes(phase, phases[i - 1], sessions, windows));
  for (const [p, phase] of history.entries()) {
    const { batches, disk, opened } = phase;
    const first = opened[0];
    assert.equal(first.text, expected, "wrong initial join");
    expected = disk;
    const seen = new Set<string>();
    let version = 0,
      opening = 0;
    function checkJoins(until: number) {
      while (opening < opened.length && opened[opening].submitted <= until) {
        const prior = opened[opening - 1];
        const j = opened[opening++];
        assert.deepEqual([j.version, j.text], [version, serialize(doc)], "join differs from accepted steps");
        assert.ok(
          typeof j.sequence === "number" &&
            Number.isSafeInteger(j.sequence) &&
            j.sequence >= (prior?.sequence ?? 0) &&
            typeof j.saved === "boolean" &&
            (!j.saved || j.why === undefined) &&
            (!prior || j.sequence !== prior.sequence || j.saved === (prior.saved && prior.version === version)),
          "inconsistent saved state",
        );
        if (j.doc)
          assert.equal(JSON.stringify(j.doc), JSON.stringify(doc.toJSON()), "join differs from accepted model");
        else assert.deepEqual(modelBlocks(parse(j.text)), modelBlocks(doc), "join differs from accepted model");
      }
    }
    for (const { scope, batch, result, index: call } of batches) {
      checkJoins(call);
      const { window, actor } = scope;
      const by = windows.get(window);
      const { session, epoch, steps, version: base } = batch;
      const id = session + "/" + epoch + " v" + (base + 1) + "-" + result.version;
      assert.deepEqual(
        [scope.workspace, scope.document, session, epoch, base, result.kind, result.from, result.version],
        [root, "a.md", first.session, first.epoch, version, "accepted", version + 1, version + steps.length],
        id + " discontinuous acceptance",
      );
      assert.ok(
        call > previous && batch.batch && !seen.has(batch.batch) && steps.length,
        id + " duplicate or empty batch",
      );
      previous = call;
      seen.add(batch.batch);
      assert.ok(
        by &&
          (!authors.has(by) || authors.get(by) === window) &&
          opened.some(
            (join) =>
              join.path === scope.document &&
              join.window === window &&
              join.actor === actor &&
              join.by === by &&
              join.submitted <= call &&
              join.version <= base,
          ),
        id + " unbound writer " + by,
      );
      authors.set(by, window);
      documents.set(call, doc);
      for (const json of steps) {
        const step = Step.fromJSON(schema, json);
        assert.ok(step instanceof ReplaceStep && step.from === step.to, id + " unexpected replacement");
        const { from: at, slice } = step;
        const char = slice.content.firstChild?.text ?? "";
        const enter =
          slice.openStart === 1 &&
          slice.openEnd === 1 &&
          slice.size === 2 &&
          slice.content.childCount === 2 &&
          slice.content.firstChild?.isTextblock &&
          slice.content.lastChild?.isTextblock;
        assert.ok(
          enter || (char.length === 1 && slice.size === 1 && !slice.openStart && !slice.openEnd),
          id + " unexpected insertion",
        );
        const letter: Letter = { by, base, version: ++version, at, char, session };
        index.set(letter, call);
        before.set(letter, caret(doc, at));
        // Only the very first insertion into the verified reopened snapshot
        // can continue the last accepted insertion, at its mapped right edge.
        if (version === 1 && lastCaret && marks[at - 1] === letters.at(-1)) {
          letter.continued = true;
          offline.set(letter, lastCaret);
        }
        const next = step.apply(doc);
        assert.ok(next.doc, id + " invalid step at " + at);
        doc = next.doc;
        if (enter) marks.splice(at, 0, undefined, undefined);
        else marks.splice(at, 0, letter);
        letters.push(letter);
      }
      say(
        id +
          " " +
          by +
          " " +
          letters
            .slice(-steps.length)
            .map((l) => l.at + ":" + JSON.stringify(l.char))
            .join(" "),
      );
    }
    assert.equal(serialize(doc), disk, "accepted steps do not reproduce the file");
    checkJoins(phase.submits);
    assert.deepEqual(
      phase.decisions.filter((d) => d.kind === "accepted"),
      batches.map(({ batch, index, scope }) => ({
        index,
        scope,
        session: batch.session,
        epoch: batch.epoch,
        version: batch.version,
        batch: batch.batch,
        steps: batch.steps.length,
        kind: "accepted",
      })),
      "missing or inconsistent acceptance",
    );
    if (p + 1 < history.length) {
      // An empty lifetime has no new edge. The previous caret was
      // recorded in the live model before Markdown dropped indentation.
      if (version) {
        const last = letters.at(-1)!;
        lastCaret = last.char ? caret(doc, last.at + 1) : undefined;
      }
      ({ doc, marks } = reopen(doc, marks, disk));
    }
  }

  // Each window types serially. Its next word bounds what it could have
  // seen, even outside the split or across a restart. Counts exclude the
  // call at that index, which may arrive before the next word's first key.
  const lastKey = new Map<string, Key>();
  const nextWord = new Map<string, Key>();
  for (const key of keys) {
    const prev = lastKey.get(key.by);
    assert.ok(
      Number.isSafeInteger(key.after) && key.after >= (prev?.after ?? 0),
      "inconsistent submission order for " + key.word,
    );
    if (prev && prev.word !== key.word) nextWord.set(prev.word, key);
    lastKey.set(key.by, key);
  }
  function checkDelivery(key: Key, peer: Letter) {
    const next = nextWord.get(key.word);
    if (!next || peer.by === key.by) return;
    const call = index.get(peer)!;
    assert.ok(call < next.after, key.word + " saw call " + call + " before " + next.word + " count " + next.after);
  }

  const input = identify(letters, keys, index);
  const used = new Map<string, Letter[]>();
  function checkPositions(run: Letter[]) {
    const base = before.get(run[0])!.left;
    const first = /^ *$/.test(base) && !marks.includes(run[0]) ? run.findIndex((l) => l.char !== " ") : 0;
    const start = marks.indexOf(run[first]);
    assert.ok(
      start >= 0 && run.slice(first).every((l, i) => marks[start + i] === l),
      "split moved or disappeared on disk",
    );
  }
  function account(run: Letter[]) {
    const projected = new Map<string, string>();
    for (const l of run) {
      const key = input.get(l);
      const where = l.by + " " + l.session + " v" + l.version + " at " + l.at;
      assert.ok(key && key.left !== null, where + " missing or ambiguous key");
      // Both writers can be split by one run. Each must own a disjoint
      // projection and neither word may also explain a different run.
      const previous = used.get(key.word);
      assert.ok(
        !previous || (previous[0] === run[0] && previous.at(-1) === run.at(-1)),
        where + " reused input " + key.word,
      );
      projected.set(key.word, (projected.get(key.word) ?? "") + l.char);
    }
    for (const [word, text] of projected) {
      const raw = keys.filter((k) => k.word === word);
      assert.equal(raw.map((k) => k.char).join(""), " " + word, "incomplete input " + word);
      assert.equal(text, " " + word, "incomplete acceptance " + word);
      used.set(word, run);
    }
  }

  function verify(run: Letter[]) {
    checkPositions(run);
    account(run);
    const visible = new Map<string, number>();
    // Enumerate only whole batch boundaries. The same boundary can have
    // two views when a restart changes indentation or removes empty blocks.
    const views = run.flatMap((l, start) => {
      if (start && index.get(run[start - 1]) === index.get(l)) return [];
      const old = offline.get(l);
      const current = { start, context: before.get(l)! };
      return old ? [{ start, context: old }, current] : [current];
    });
    for (const [i, l] of run.entries()) {
      const key = input.get(l)!;
      const where = l.by + " " + l.session + " v" + l.version + " at " + l.at;
      // The visible peer batches cannot go backwards. Add only this
      // writer's subsequent local keys to each possible server view.
      const prior = visible.get(l.by);
      // A previous POST by this writer already used its entire base.
      // No subsequent word can still be on an earlier peer prefix.
      const submitted = views.findLastIndex(
        ({ start }) => run[start].by === l.by && index.get(run[start])! < key.after,
      );
      let cut = Math.max(prior ?? 0, submitted);
      for (; ; cut++) {
        assert.ok(views[cut]?.start <= i, where + " caret left the typing position for " + key.word);
        const { start, context } = views[cut];
        if (context.block !== key.block || context.right !== key.right) continue;
        const own = run
          .slice(start, i)
          .filter((k) => k.by === l.by)
          .map((k) => k.char)
          .join("");
        if (context.left + own === key.left) break;
      }
      for (const p of run.slice(views[prior ?? 0].start, views[cut].start)) checkDelivery(key, p);
      visible.set(l.by, cut);
    }
  }

  const bounds = new Map<string, [number, number]>();
  for (const [i, l] of letters.entries()) {
    const k = input.get(l);
    if (k) bounds.set(k.word, [bounds.get(k.word)?.[0] ?? i, i]);
  }
  // A suffix can share a POST with more typing. Include every step of
  // every touched batch, and both ends of every word those batches touch.
  function complete(word: string) {
    const span = bounds.get(word);
    if (!span) return;
    let [a, b] = span;
    for (;;) {
      const start = a,
        end = b;
      while (a && index.get(letters[a - 1]) === index.get(letters[a])) a--;
      while (b + 1 < letters.length && index.get(letters[b]) === index.get(letters[b + 1])) b++;
      for (let i = a; i <= b; i++) {
        const l = letters[i];
        if (!l.char) continue;
        const key = input.get(l);
        if (!key) return;
        const [from, to] = bounds.get(key.word)!;
        a = Math.min(a, from);
        // A queued key can precede peer edits already in its POST's base.
        while (a && index.get(letters[a - 1])! >= key.after) a--;
        b = Math.max(b, to);
      }
      if (start === a && end === b) return letters.slice(a, b + 1);
    }
  }

  // A held batch may contain words in several paragraphs. Keep the
  // accepted characters in document order, including edits made inside
  // a word that the same writer has yet to submit.
  function delayed(word: string, samples: Map<string, Sample>) {
    const all = complete(word);
    if (!all || all.some((l) => l.session !== all[0].session)) return;
    const rows: Row[] = documents
      .get(index.get(all[0])!)!
      .content.content.map((n) => ({ base: n.textContent, chars: [] }));
    const last = new Map<string, Sample>();
    let previous: Key | undefined;
    const visible = new Map<string, number>();
    const [first, end] = bounds.get(word)!;
    let delivered = false;
    const divided = new Set<Row>();
    const interior = new Set<Row>();
    for (const [i, l] of all.entries()) {
      const { block, right } = before.get(l)!;
      const row = rows[block];
      const offset = row.chars.length - right.length;
      // Only a suffix from this very POST is guaranteed visible locally.
      // Never infer a caret through a peer's text or a previous submission.
      if (right) {
        interior.add(row);
        const suffix = row.chars.slice(offset);
        if (
          offset < 0 ||
          suffix.some((p) => index.get(p) !== index.get(l)) ||
          suffix.map((p) => p.char).join("") !== right
        )
          return;
      }
      if (!l.char) {
        const next = all[i + 1];
        if (!next || next.char !== " " || next.at !== l.at + 2 || index.get(l) !== index.get(next)) return;
        if (right) divided.add(row);
        rows.splice(block + 1, 0, { base: "", enter: l, chars: row.chars.splice(offset) });
        continue;
      }
      const key = input.get(l)!;
      const sample = samples.get(key.word);
      if (!sample || sample.by !== l.by || !(sample.start < sample.end)) return;
      const prev = last.get(l.by);
      if (l.char === " ") {
        if (prev && prev.end >= sample.start) return;
        last.set(l.by, sample);
      } else if (prev !== sample) return;
      // Start at the last observed or submitted base. Choose the earliest
      // compatible whole prefix so invisible changes never prove delivery.
      const prior = visible.get(l.by) ?? 0;
      const submitted = all.findLastIndex(
        (p) => p.by === l.by && index.get(p)! < key.after && p.version === p.base + 1,
      );
      let cut = Math.max(prior, submitted);
      for (; cut <= i; cut++) {
        const { base, version } = all[cut];
        if (version === base + 1 && atCaret(rows, block, base, key, right)) break;
      }
      const where = l.by + " v" + l.version;
      assert.ok(cut <= i, where + " caret left the typing position for " + key.word);
      for (const p of all.slice(prior, cut)) {
        if (!p.char || p.by === l.by) continue;
        const peer = samples.get(input.get(p)!.word)!;
        assert.ok(
          (p.char === ";" ? peer.end : peer.start) < (l.char === " " ? sample.start : sample.end),
          where + " saw future typing",
        );
        checkDelivery(key, p);
        // Require an observed change between two of the missing word's
        // input carets that contains a newly delivered peer insertion.
        if (
          key.word === word &&
          previous &&
          key.left !== previous.left! + previous.char &&
          row.chars.includes(p) &&
          p.version > letters[first].version &&
          p.version < letters[end].version
        )
          delivered = true;
      }
      if (key.word === word) previous = key;
      visible.set(l.by, cut);
      row.chars.splice(offset, 0, l);
    }
    if (last.size !== 2) return;
    const head = rows.find((row) => row.chars.includes(letters[first]))!;
    const tail = rows.find((row) => row.chars.includes(letters[end]))!;
    const pieces = [head.chars];
    // Our Enter can also bisect the peer's word. Include its prefix so
    // account verifies the whole peer input, never just the trailing key.
    if (head === tail && head.enter?.by === letters[first].by) {
      const prior = rows[rows.indexOf(head) - 1].chars;
      const prefix = prior.at(-1);
      if (prefix && prefix.char !== ";" && prefix.by !== head.enter.by) {
        const peer = input.get(prefix)!;
        const suffix = head.chars.find((l) => input.get(l)?.word === peer.word);
        if (
          !suffix ||
          suffix.version >= letters[end].version ||
          head.enter.version !== prefix.version + 1 ||
          head.enter.at !== prefix.at + 1
        )
          return;
        checkDelivery(peer, head.enter);
        pieces.unshift(prior);
      }
    }
    if (tail !== head) {
      // A peer can press Enter at the exact edge between two keys. Require
      // the accepted split and its paragraph to survive on disk together.
      const enter = tail.enter;
      const left = head.chars.at(-1)!;
      const split = head.chars.findLastIndex((l) => input.get(l)?.word === word);
      // The same peer can append complete words before pressing Enter.
      // Keep those letters in the projection and require Enter right after them.
      if (
        !enter ||
        rows.indexOf(tail) !== rows.indexOf(head) + 1 ||
        enter.by === letters[first].by ||
        head.chars.slice(split + 1).some((l) => l.by !== enter.by) ||
        enter.version !== left.version + 1 ||
        enter.at !== left.at + 1 ||
        enter.version >= letters[end].version
      )
        return;
      checkDelivery(input.get(head.chars[split])!, enter);
      const right = tail.chars.find((l) => marks.includes(l));
      if (!right) return;
      const start = marks.indexOf(left) + 1;
      const boundary = marks.indexOf(right) - 2;
      if (!start || boundary < start || marks[boundary] || marks[boundary + 1]) return;
      // Later typing can extend the first paragraph, even after restart.
      // Only count whole, uniquely attributed appends at the observed caret.
      // checkPositions and account below include these letters as well.
      let previousCall = index.get(letters[end])!;
      for (let pos = start; pos < boundary; pos++) {
        let extra = marks[pos];
        if (!extra) {
          // A later Enter can add a paragraph before the original suffix.
          // Require its two boundary positions, the accepted Enter and the
          // space from the same submission, even if reopen trimmed it.
          const visible = marks[pos + 2];
          if (marks[pos + 1] || !visible || pos + 2 >= boundary) return;
          const i = letters.indexOf(visible) - (visible.char === " " ? 0 : 1);
          const enter = letters[i - 1],
            space = letters[i];
          if (
            !enter ||
            enter.char ||
            space.char !== " " ||
            index.get(enter) !== index.get(space) ||
            index.get(enter)! <= previousCall ||
            before.get(enter)!.right ||
            space.at !== enter.at + 2 ||
            (space !== visible && (marks.includes(space) || visible.by !== space.by || visible.at !== space.at + 1))
          )
            return;
          pieces.push([]);
          extra = space;
          pos += space === visible ? 2 : 1;
        }
        if (index.get(extra)! < previousCall) return;
        const key = input.get(extra);
        const edge = before.get(extra)!;
        if (!key || key.block !== edge.block || key.left !== edge.left || key.right !== "" || edge.right) return;
        if (pos === start && (extra.char !== " " || index.get(extra)! === previousCall)) return;
        previousCall = index.get(extra)!;
        pieces.at(-1)!.push(extra);
      }
      pieces.push(tail.chars);
    }
    // Include both sides of any later split in the same position and
    // input checks. A partial paragraph cannot stand in for the suffix.
    for (const [i, row] of rows.entries()) {
      if (!divided.has(row)) continue;
      if (pieces.at(-1) !== row.chars) return;
      pieces.push(rows[i + 1].chars);
    }
    const combined = pieces
      .map((part) => {
        const raw = part.map((l) => l.char).join("");
        return part === pieces[0] ? raw : raw.trimStart();
      })
      .join("\n\n");
    if (combined.includes(word)) return;
    const text = onDisk(combined, expected);
    if (!text) return;
    assert.ok(delivered, "no peer delivery during typing");
    for (const part of pieces) checkPositions(part);
    account(pieces.flat());
    // Earlier context can receive later edits. Check its identities in
    // order, and require contiguous positions for every intervening word.
    for (const row of rows) {
      const { chars } = row;
      if (pieces.includes(chars)) continue;
      // A delimiter inside a queued word belongs to the inserted word.
      // Verify this entire row in position order before projecting its keys.
      if (interior.has(row)) {
        checkPositions(chars);
        account(chars);
        continue;
      }
      let start = 0;
      for (let i = 0; i < chars.length; i++)
        if (chars[i].char === ";") {
          const other = chars.slice(start, i + 1);
          account(other);
          if (index.get(chars[i])! >= index.get(letters[first])!) checkPositions(other);
          else {
            // A later edit may separate an earlier word from its space.
            const at = marks.indexOf(other[0]);
            assert.ok(
              (at >= 0 || !before.get(other[0])!.left) && at < marks.indexOf(other[1]),
              "lost or reordered context",
            );
            checkPositions(other.slice(1));
          }
          start = i + 1;
        }
      assert.equal(start, chars.length, "incomplete intervening input");
    }
    return text;
  }
  function prove(word: string, samples: Map<string, Sample>) {
    return interleaving(word, samples, [letters], expected, verify) ?? delayed(word, samples);
  }
  return Object.assign(prove, { doc });
}

// Only consecutive server versions inserting at the advancing edge of the same text can
// explain a split. Project that exact run onto each writer, including spaces and punctuation.
export function interleaving(
  word: string,
  samples: Map<string, Sample>,
  streams: Iterable<Letter[]>,
  file: string,
  verify?: (run: Letter[]) => void,
) {
  const input = samples.get(word);
  if (!input || !(input.start < input.end)) return;
  let match: Letter[] | undefined;
  let partial = false;
  for (const letters of streams) {
    // A repeated version makes even an otherwise matching run ambiguous.
    if (new Set(letters.map((l) => l.session + "/" + l.version)).size !== letters.length) return;
    for (let i = 0; i < letters.length; i++) {
      const first = letters[i];
      if (first.char !== " ") continue;
      let mine = "",
        theirs = "",
        combined = "",
        peer = "";
      let previous: Sample | undefined;
      let separator = i;
      for (let j = i; j < letters.length; j++) {
        const { by, version, at, char } = letters[j];
        const prev = letters[j - 1];
        if (!char) break;
        if (j > i) {
          if (prev.session === letters[j].session) {
            if (version !== prev.version + 1 || at !== prev.at + 1) break;
          } else if (!verify || !letters[j].continued || version !== 1) break;
        }
        combined += char;
        if (by === input.by) mine += char;
        else {
          if (peer && by !== peer) break;
          peer = by;
          if (!theirs) {
            if (char !== " ") break;
            if (previous && (mine === " " + word || letters[j - 1].by !== peer || letters[j - 1].char !== ";")) break;
            separator = j;
          }
          theirs += char;
          if (char === ";") {
            const other = samples.get(theirs.slice(1));
            if (!other || !(other.start < other.end) || other.by !== peer || (previous && previous.end >= other.start))
              break;
            if (input.start >= other.end) break;
            if (other.start >= input.end) {
              // The next space and the previous semicolon were accepted in one POST.
              // The space came after our last key but before our final accepted step,
              // so our edit was still outstanding when the peer started this word.
              const space = letters[separator];
              if (
                !previous ||
                other.start === input.end ||
                !Number.isSafeInteger(space.base) ||
                space.session !== letters[separator - 1].session ||
                space.base !== letters[separator - 1].base ||
                space.base >= space.version - 1
              )
                break;
            }
            previous = other;
            theirs = "";
          }
        }
        if (!(" " + word).startsWith(mine)) break;
        // Never extend a complete run with unrelated words, or start with a whole peer word.
        if (previous && !mine) break;
        if (mine !== " " + word || !previous || theirs) continue;
        if (combined.includes(word)) break;
        // A partial POST needs evidence for the rest of the batch.
        const next = letters[j + 1];
        if (match) return;
        partial =
          first.version !== first.base + 1 || (next?.session === letters[j].session && next?.base === letters[j].base);
        match = letters.slice(i, j + 1);
        break;
      }
    }
  }
  if (!match || partial) return;
  const run = onDisk(match.map((l) => l.char).join(""), file);
  if (run) verify?.(match);
  return run;
}

function onDisk(combined: string, file: string) {
  // Markdown may remove indentation at a paragraph start. Inside a line the
  // leading separator is part of the proof.
  const run = combined.trimStart();
  const at = file.indexOf(run);
  if (at < 0 || file.lastIndexOf(run) !== at) return;
  const left = file.slice(0, at);
  if (left && !left.endsWith("\n\n") && !file.includes(combined)) return;
  return run;
}
