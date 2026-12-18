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

// A stream can disappear between a join and the first edit. Live discards
// that session. Only an unedited lifetime before the active session can be
// ignored, and its complete opening must match the preceding disk cut.
function activeSession(phase: Phase, previous: Phase | undefined, sessions: Set<string>, expected: string) {
  const { opened, failed, decisions, joins, submits } = phase;
  const start = previous?.submits ?? 0;
  const firstJoin = previous?.joins ?? 0;
  const active = opened.at(-1)?.session;
  assert.ok(active, "missing or repeated session");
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
  let session = "",
    cursor = start;
  for (const [i, j] of opened.entries()) {
    assert.ok(typeof j.session === "string" && j.session, "missing or repeated session");
    assert.ok(j.index > (opened[i - 1]?.index ?? -1), "unordered opening");
    while (cursor < j.submitted) {
      const d = decisions[cursor++ - start];
      assert.ok(
        d.session === session && (session === active || (d.steps === 0 && d.kind === "current" && d.epoch === 1)),
        "edit or mixed session before join",
      );
    }
    if (j.session !== session) {
      assert.ok(!sessions.has(j.session), "missing or repeated session");
      sessions.add(j.session);
      session = j.session;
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
    if (session !== active || !j.version) {
      assert.deepEqual(
        [j.version, j.text, j.doc, j.saved, j.sequence],
        [0, expected, undefined, true, 0],
        "wrong initial join",
      );
    }
  }
  assert.ok(
    decisions.slice(cursor - start).every((d) => d.session === active),
    "mixed sessions",
  );
  return opened.filter((j) => j.session === active);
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
    assert.deepEqual(reopened[i], {
      type: node.type.name,
      text: node.type === schema.nodes.heading ? node.textContent : line,
    });
    if (line === lines[i]) continue;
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
  const sessions = new Set<string>();
  const authors = new Map<string, string>();
  const before = new Map<Letter, Caret>(),
    offline = new Map<Letter, Caret>(),
    index = new Map<Letter, number>();
  assert.ok(phases.length === 1 || phases.length === 2, "unexpected server history");
  let expected = original;
  let previous = -1;
  let lastCaret: Caret | undefined;
  for (const [p, phase] of phases.entries()) {
    const { batches, disk } = phase;
    const opened = activeSession(phase, phases[p - 1], sessions, expected);
    const first = opened[0];
    expected = disk;
    const seen = new Set<string>();
    let version = 0,
      opening = 0;
    function checkJoins(until: number) {
      while (opening < opened.length && opened[opening].submitted <= until) {
        const j = opened[opening++];
        assert.deepEqual([j.version, j.text], [version, serialize(doc)], "join differs from accepted steps");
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
    if (p + 1 < phases.length) {
      const last = letters.at(-1);
      if (last?.char) lastCaret = caret(doc, last.at + 1);
      ({ doc, marks } = reopen(doc, marks, disk));
    }
  }

  const input = identify(letters, keys, index);
  const used = new Map<string, Letter[]>();
  function verify(run: Letter[]) {
    const base = before.get(run[0])!.left;
    const projected = new Map<string, string>();
    const visible = new Map<string, number>();
    // Enumerate only whole batch boundaries. The same boundary can have
    // two views when a restart changes indentation or removes empty blocks.
    const views = run.flatMap((l, start) => {
      if (start && index.get(run[start - 1]) === index.get(l)) return [];
      const old = offline.get(l);
      const current = { start, context: before.get(l)! };
      return old ? [{ start, context: old }, current] : [current];
    });
    const first = /^ *$/.test(base) ? run.findIndex((l) => l.char !== " ") : 0;
    const start = marks.indexOf(run[first]);
    assert.ok(
      start >= 0 && run.slice(first).every((l, i) => marks[start + i] === l),
      "split moved or disappeared on disk",
    );
    for (const [i, l] of run.entries()) {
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
      // The visible peer batches cannot go backwards. Add only this
      // writer's subsequent local keys to each possible server view.
      let cut = visible.get(l.by) ?? 0;
      for (; ; cut++) {
        assert.ok(views[cut]?.start <= i, where + " caret left the typing position for " + key.word);
        const { start, context } = views[cut];
        if (!start && run[0].version !== run[0].base + 1 && l.by !== run[0].by) continue;
        if (context.block !== key.block || context.right !== key.right) continue;
        const own = run
          .slice(start, i)
          .filter((k) => k.by === l.by)
          .map((k) => k.char)
          .join("");
        if (context.left + own === key.left) break;
      }
      visible.set(l.by, cut);
    }
    for (const [word, text] of projected) {
      const raw = keys.filter((k) => k.word === word);
      assert.equal(raw.map((k) => k.char).join(""), " " + word, "incomplete input " + word);
      assert.equal(text, " " + word, "incomplete acceptance " + word);
      used.set(word, run);
    }
  }
  const prove = (word: string, samples: Map<string, Sample>) =>
    interleaving(word, samples, [letters], expected, verify);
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
        if (match) return;
        match = letters.slice(i, j + 1);
        break;
      }
    }
  }
  if (!match) return;
  // Markdown may remove indentation at a paragraph start. Inside a line the
  // leading separator is part of the proof.
  const combined = match.map((l) => l.char).join("");
  const run = combined.trimStart();
  const at = file.indexOf(run);
  if (at < 0 || file.lastIndexOf(run) !== at) return;
  const left = file.slice(0, at);
  if (left && !left.endsWith("\n\n") && !file.includes(combined)) return;
  verify?.(match);
  return run;
}
