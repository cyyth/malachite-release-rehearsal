import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeFailureTrace, type FailurePhase, type FailureTrace } from "./threeWindowsDiagnostic.ts";
import type { Key } from "./typing.ts";

const keys = (by: string, word: string, block: number, left: string, after: number): Key[] =>
  [...(" " + word)].map((char, index) => ({
    by,
    word,
    char,
    after,
    block,
    left: left + " " + (" " + word).slice(0, index),
    right: "",
  }));

function phase(disk: string, steps: { by: string; window: string; base: number; steps: unknown[] }[]): FailurePhase {
  const session = "private-session-uuid",
    windows = new Map(steps.map((step) => [step.window, step.by]));
  const opened = [...windows].map(([window, by], index) => ({
    index,
    submitted: 0,
    window,
    path: "a.md",
    actor: by === "owner" ? "" : "guest-" + by,
    by,
    session,
    epoch: 1,
    version: 0,
    sequence: 0,
    saved: true,
    text: disk,
    sealed: false,
  }));
  const decisions = steps.map(({ by, window, base, steps: body }, index) => ({
    index,
    scope: { workspace: "/private/hub", document: "a.md", window, actor: by === "owner" ? "" : "guest-" + by },
    session,
    epoch: 1,
    version: base,
    batch: "private-batch-" + index,
    steps: body.length,
    kind: "accepted",
  }));
  const batches = steps.map(({ by, window, base, steps: body }, index) => ({
    index,
    scope: { workspace: "/private/hub", document: "a.md", window, actor: by === "owner" ? "" : "guest-" + by },
    batch: {
      session,
      epoch: 1,
      version: base,
      batch: "private-batch-" + index,
      steps: body,
    },
    result: { kind: "accepted", from: base + 1, version: base + body.length },
  }));
  return {
    disk,
    opened,
    failed: [],
    decisions,
    batches,
    joins: opened.length,
    submits: steps.length,
  } as unknown as FailurePhase;
}

const textStep = (at: number, text: string) => ({
  stepType: "replace",
  from: at,
  to: at,
  slice: { content: [{ type: "text", text }] },
});
const enterStep = (at: number) => ({
  stepType: "replace",
  from: at,
  to: at,
  slice: { openStart: 1, openEnd: 1, content: [{ type: "paragraph" }, { type: "paragraph" }] },
});

function fixture(
  trace: Partial<FailureTrace> & Pick<FailureTrace, "keys" | "typed" | "inputOnly" | "disk" | "versions">,
): FailureTrace {
  return {
    seed: 1,
    salt: "test-only-private-diagnostic-salt",
    samples: new Map(),
    splits: new Map(),
    windows: new Map([
      ["window-owner-secret", "owner"],
      ["window-ada-secret", "ada"],
    ]),
    phases: [],
    requests: [],
    acknowledgements: [],
    views: [],
    lines: [],
    errors: [],
    ...trace,
  } as FailureTrace;
}

test("pre-stop input-only fixture does not invent an applied or acknowledged step", () => {
  const preStop = fixture({
    keys: [
      ...keys("ada", "ada27;", 9, "line six ", 84),
      ...keys("ada", "ada29;", 9, "line six ada27; ", 85),
      ...keys("owner", "owner28;", 9, "line four owner27; ", 86),
    ],
    typed: [
      { by: "ada", word: "ada27;" },
      { by: "ada", word: "ada29;" },
      { by: "owner", word: "owner28;" },
    ],
    inputOnly: new Set(["ada27;", "ada29;", "owner28;"]),
    disk: "private initial note before stop\n",
    versions: "private prior history without target words\n",
    phases: [],
    requests: [],
    acknowledgements: [],
  });
  const result = sanitizeFailureTrace(preStop);
  const json = JSON.stringify(result);
  for (const raw of [
    "ada27;",
    "ada29;",
    "owner28;",
    "private initial note",
    "private prior history",
    "window-owner-secret",
    "private-session-uuid",
  ])
    assert.equal(json.includes(raw), false, "diagnostic leaked raw fixture content");
  assert.equal(result.wordEvents.length, 3);
  assert.ok(result.wordEvents.every((word) => word.inputOnly && !word.exactInDisk && !word.exactInVersions));
  assert.ok(result.wordEvents.every((word) => word.renderedAtFailure.length === 0));
  assert.equal(result.acceptedSteps.length, 0);
  assert.equal(result.requests.length, 0);
  assert.equal(result.acknowledgements.length, 0);
  assert.equal(result.durable.versionsCaptured, true);
});

test("sanitizes captured interleaving with accepted Enter and durable mixed text", () => {
  const keysForOwner = keys("owner", "owner30;", 11, "line four owner29;", 88);
  keysForOwner[3] = { ...keysForOwner[3], block: 12, left: "ada35; ada36;w" };
  keysForOwner[4] = { ...keysForOwner[4], block: 12, left: "ada35; ada36;wn" };
  const accepted = [
    textStep(319, " "),
    textStep(320, "o"),
    ...[..." ada33; ada34;"].map((char, i) => textStep(321 + i, char)),
    enterStep(335),
    ...[..." ada35; ada36;"].map((char, i) => textStep(337 + i, char)),
    ...[..."wner30;"].map((char, i) => textStep(351 + i, char)),
  ];
  const disk =
    "# Shared\n\nline four owner29; o ada33; ada34;\n\nowner35; ada43;\n\nowner36; ada44; owner37; ada45; owner38; ada46;\n\nada35; ada36;wner30;\n";
  const captured = fixture({
    keys: keysForOwner,
    typed: [{ by: "owner", word: "owner30;" }],
    inputOnly: new Set(["owner30;"]),
    disk,
    versions: "versioned mixed note with o and wner30; across peer paragraphs",
    phases: [
      phase(disk, [
        { by: "owner", window: "window-owner-secret", base: 51, steps: accepted.slice(0, 2) },
        { by: "ada", window: "window-ada-secret", base: 53, steps: accepted.slice(2, 31) },
        { by: "owner", window: "window-owner-secret", base: 82, steps: accepted.slice(31) },
      ]),
    ],
    requests: [
      {
        by: "owner",
        window: "window-owner-secret",
        route: "steps",
        session: "private-session-uuid",
        epoch: 1,
        version: 51,
        batch: "private-batch-0",
        stepCount: 2,
        payload: "private step payload",
        status: 200,
        replyVersion: 53,
      },
      {
        by: "owner",
        window: "window-owner-secret",
        route: "steps",
        session: "private-session-uuid",
        epoch: 1,
        version: 82,
        batch: "private-batch-2",
        stepCount: accepted.length - 31,
        payload: "private suffix payload",
        status: 200,
        replyVersion: 89,
      },
    ],
    acknowledgements: [
      {
        by: "owner",
        window: "window-owner-secret",
        route: "steps",
        session: "private-session-uuid",
        epoch: 1,
        version: 51,
        batch: "private-batch-0",
        stepCount: 2,
        status: 200,
        replyVersion: 53,
      },
      {
        by: "owner",
        window: "window-owner-secret",
        route: "steps",
        session: "private-session-uuid",
        epoch: 1,
        version: 82,
        batch: "private-batch-2",
        stepCount: accepted.length - 31,
        status: 200,
        replyVersion: 89,
      },
    ],
    views: [
      {
        by: "owner",
        model: [{ type: "paragraph", text: "private owner rendered text", plain: true }],
        dom: [{ type: "paragraph", text: "private owner rendered text" }],
      },
    ],
  });
  const result = sanitizeFailureTrace(captured);
  const json = JSON.stringify(result);
  for (const raw of [
    "owner30;",
    "owner29;",
    "ada35;",
    "private owner rendered text",
    "versioned mixed note",
    "window-owner-secret",
    "private-session-uuid",
  ])
    assert.equal(json.includes(raw), false, "diagnostic leaked raw fixture content");
  assert.equal(result.wordEvents.length, 1);
  assert.equal(result.wordEvents[0].inputOnly, true);
  assert.equal(result.wordEvents[0].exactInDisk, false);
  assert.equal(result.wordEvents[0].exactInVersions, false);
  assert.ok(result.acceptedSteps.some((batch) => batch.steps.some((step) => step.kind === "paragraph-split")));
  assert.deepEqual(
    result.acceptedSteps.map(({ from, to }) => [from, to]),
    [
      [52, 53],
      [54, 82],
      [83, 89],
    ],
  );
  assert.equal(result.requests.length, 2);
  assert.equal(result.acknowledgements.length, 2);
  assert.equal(result.requests[0].batch, result.acceptedSteps[0].batch);
  assert.equal(result.acknowledgements[1].batch, result.acceptedSteps[2].batch);
  assert.equal(result.rendered[0].modelDomEqual, true);
  const renderedAfter = sanitizeFailureTrace({
    ...captured,
    views: [{ by: "owner", model: [{ type: "paragraph", text: "private owner30; rendered text", plain: true }] }],
  });
  assert.deepEqual(renderedAfter.wordEvents[0].renderedAtFailure, ["actor-0"]);
  assert.equal(JSON.stringify(renderedAfter).includes("owner30;"), false);
});

test("distinguishes an unanswered step request from a failed response", () => {
  const pending = fixture({
    keys: [],
    typed: [],
    inputOnly: new Set(),
    disk: "private note",
    versions: "private history",
    requests: [
      {
        by: "ada",
        window: "window-ada-secret",
        route: "steps/websocket",
        session: "private-session-uuid",
        epoch: 2,
        version: 19,
        batch: "private-batch-pending",
        stepCount: 3,
        payload: "private step payload",
      },
    ],
    acknowledgements: [
      {
        by: "ada",
        window: "window-ada-secret",
        route: "steps/websocket",
        session: "private-session-uuid",
        epoch: 2,
        version: 19,
        batch: "private-batch-pending",
        stepCount: 3,
        payload: "private step payload",
        pending: true,
      },
    ],
  });
  const result = sanitizeFailureTrace(pending),
    json = JSON.stringify(result);
  for (const raw of [
    "private note",
    "private history",
    "window-ada-secret",
    "private-session-uuid",
    "private step payload",
  ])
    assert.equal(json.includes(raw), false, "diagnostic leaked raw fixture content");
  assert.equal(result.acknowledgements[0].pending, true);
  assert.equal(result.acknowledgements[0].failed, undefined);
});
