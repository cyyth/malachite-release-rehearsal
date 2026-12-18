// Evidence for the three-window typing test. A 200 can be a duplicate receipt and
// an accepted POST can lose its response. Observe the actual commit decision instead.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { OrderedSession } from "@paperboatlab/collab/core";
import type { Node } from "prosemirror-model";
import { ReplaceStep, Step } from "prosemirror-transform";
import { Live } from "../server/live.ts";
import { parse, schema, serialize } from "../shared/noteDocument.ts";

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
export type Key = { by: string; word: string; char: string; left: string | null; after: number };

export function observeTyping(t: TestContext) {
  const joins = t.mock.method(Live.prototype, "join");
  const submits = t.mock.method(OrderedSession.prototype, "submit");
  let joined = 0,
    submitted = 0;
  // Take this cut only after the old server has closed, before starting its successor.
  function cut(disk: string) {
    const newJoins = joins.mock.calls.slice(joined);
    const calls = submits.mock.calls.slice(submitted);
    const offset = submitted;
    joined += newJoins.length;
    submitted += calls.length;
    const opened = newJoins.flatMap(({ arguments: [body, who], result }) => {
      if (!result || !("session" in result)) return [];
      const { session, epoch, version, text } = result;
      return [
        {
          window: body.window,
          path: body.path,
          actor: who?.guest ?? "",
          by: who?.name ?? "owner",
          session,
          epoch,
          version,
          text,
        },
      ];
    });
    const batches = calls.flatMap(({ arguments: [scope, batch], result }, i) =>
      result?.kind === "accepted" ? [{ scope, batch, result, index: offset + i }] : [],
    );
    return { disk, opened, batches };
  }
  return { cut, count: () => submits.mock.callCount() };
}

type Phase = ReturnType<ReturnType<typeof observeTyping>["cut"]>;
type Marks = (Letter | undefined)[];

// Keep each inserted character's identity at its ProseMirror position. Reopening
// can remove empty paragraphs and indentation. Match *all* visible blocks in
// order before carrying any identity into the new session.
function blocks(doc: Node) {
  const out: { text: string; start: number }[] = [];
  doc.forEach((node, pos) => {
    const text = node.textContent.trimStart();
    assert.ok(node.isTextblock && node.content.size === node.textContent.length, "unexpected block in typing fixture");
    if (text) out.push({ text, start: pos + 1 + node.content.size - text.length });
  });
  return out;
}

function reopen(doc: Node, marks: Marks, disk: string) {
  assert.equal(serialize(doc), disk, "accepted steps do not reproduce the file");
  const next = parse(disk);
  const old = blocks(doc),
    now = blocks(next);
  assert.deepEqual(
    old.map((b) => b.text),
    now.map((b) => b.text),
    "restart changed visible text",
  );
  const mapped: Marks = new Array(next.content.size);
  for (const [i, { start, text }] of old.entries())
    for (let j = 0; j < text.length; j++) mapped[now[i].start + j] = marks[start + j];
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
    const possible = (key: Key, l: Letter) => key.after <= index.get(l)! && key.char === l.char;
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
  const prefix = new Map<Letter, string>(),
    index = new Map<Letter, number>();
  assert.ok(phases.length === 1 || phases.length === 2, "unexpected server history");
  let expected = original;
  let previous = -1;
  for (const { opened, batches, disk } of phases) {
    const first = opened[0];
    assert.ok(
      first?.session &&
        !sessions.has(first.session) &&
        opened.every((j) => j.session === first.session && j.epoch === first.epoch),
      "missing or repeated session",
    );
    sessions.add(first.session);
    assert.deepEqual(
      [first.path, first.epoch, first.version, first.text],
      ["a.md", 1, 0, expected],
      "wrong initial join",
    );
    expected = disk;
    const seen = new Set<string>();
    let version = 0;
    for (const { scope, batch, result, index: call } of batches) {
      const { window, actor } = scope;
      const by = windows.get(window);
      const { session, epoch, steps, version: base } = batch;
      const id = session + "/" + epoch + " v" + (base + 1) + "-" + result.version;
      assert.deepEqual(
        [scope.workspace, scope.document, session, epoch, base, result.from, result.version],
        [root, "a.md", first.session, first.epoch, version, version + 1, version + steps.length],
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
        const before = doc.resolve(at);
        prefix.set(letter, before.parent.textContent.slice(0, before.parentOffset));
        // Only the very first insertion into the verified reopened snapshot
        // can continue the last accepted insertion, at its mapped right edge.
        if (version === 1 && letters.length && marks[at - 1] === letters.at(-1)) letter.continued = true;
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
    ({ doc, marks } = reopen(doc, marks, disk));
  }

  const input = identify(letters, keys, index);
  const used = new Map<string, Letter[]>();
  function verify(run: Letter[]) {
    const base = prefix.get(run[0])!;
    const projected = new Map<string, string>();
    const visible = new Map<string, number>();
    const first = base.trimStart() ? 0 : run.findIndex((l) => l.char !== " ");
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
      // The window may still be waiting for some peer steps. At each key
      // its caret must follow the same prefix, its own keys and a nondecreasing
      // prefix of those peer insertions, in the server's order.
      let count = visible.get(l.by) ?? 0;
      for (; ; count++) {
        assert.ok(count <= i, where + " caret left the typing position for " + key.word);
        const left =
          base +
          run
            .slice(0, i)
            .filter((other, j) => j < count || other.by === l.by)
            .map((k) => k.char)
            .join("");
        if (left.trimStart() === key.left.trimStart()) break;
      }
      visible.set(l.by, count);
    }
    for (const [word, text] of projected) {
      const raw = keys.filter((k) => k.word === word);
      assert.equal(raw.map((k) => k.char).join(""), " " + word, "incomplete input " + word);
      assert.equal(text, " " + word, "incomplete acceptance " + word);
      used.set(word, run);
    }
  }
  return (word: string, samples: Map<string, Sample>) => interleaving(word, samples, [letters], expected, verify);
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
