import { createHmac } from "node:crypto";
import type { Key, Sample, observeTyping } from "./typing.ts";

export type FailurePhase = ReturnType<ReturnType<typeof observeTyping>["cut"]>;
export type FailureWire = {
  by: string;
  window: string;
  route: string;
  session?: string;
  epoch?: number;
  version?: number;
  batch?: string;
  stepCount: number;
  payload?: string;
  status?: number;
  replyVersion?: number;
  replyJoin?: boolean;
  replyBusy?: boolean;
  replyResync?: boolean;
  failed?: boolean;
  pending?: boolean;
};
export type FailureView = {
  by: string;
  model?: { type: string; text: string; plain?: boolean }[];
  dom?: { type: string; text: string }[];
};
export type FailureLines = { by: string; lines: string[] };
export type FailureTrace = {
  seed: number;
  salt: string;
  keys: Key[];
  typed: { by: string; word: string }[];
  samples: Map<string, Sample>;
  inputOnly: Set<string>;
  splits: Map<string, string>;
  windows: Map<string, string>;
  phases: FailurePhase[];
  requests: FailureWire[];
  acknowledgements: FailureWire[];
  views: FailureView[];
  lines: FailureLines[];
  disk: string;
  versions: string;
  versionsCaptured?: boolean;
  errors: string[];
};

const hash = (salt: string, value: string) => createHmac("sha256", salt).update(value).digest("hex").slice(0, 20);

type WordEvent = { id: string; by: string; word: string; keys: Key[]; typed: boolean };

export function sanitizeFailureTrace(trace: FailureTrace) {
  const writers = new Map<string, string>(),
    windows = new Map<string, string>(),
    sessions = new Map<string, string>(),
    batches = new Map<string, string>(),
    wordForKey = new Map<Key, string>(),
    wordEvents: WordEvent[] = [];
  const writer = (name: string) => {
    let id = writers.get(name);
    if (!id) {
      id = "actor-" + writers.size;
      writers.set(name, id);
    }
    return id;
  };
  const window = (id: string) => {
    let alias = windows.get(id);
    if (!alias) {
      alias = "window-" + windows.size;
      windows.set(id, alias);
    }
    return alias;
  };
  const session = (id: string) => {
    let alias = sessions.get(id);
    if (!alias) {
      alias = "session-" + sessions.size;
      sessions.set(id, alias);
    }
    return alias;
  };
  const batch = (id: string) => {
    let alias = batches.get(id);
    if (!alias) {
      alias = "batch-" + batches.size;
      batches.set(id, alias);
    }
    return alias;
  };

  const active = new Map<string, WordEvent>();
  for (const key of trace.keys) {
    let event = active.get(key.by);
    if (!event || event.word !== key.word) {
      event = { id: "word-" + wordEvents.length, by: key.by, word: key.word, keys: [], typed: false };
      active.set(key.by, event);
      wordEvents.push(event);
    }
    event.keys.push(key);
    wordForKey.set(key, event.id);
  }
  for (const typed of trace.typed) {
    const event = wordEvents.find((e) => e.by === typed.by && e.word === typed.word && !e.typed);
    if (event) event.typed = true;
    else wordEvents.push({ id: "word-" + wordEvents.length, by: typed.by, word: typed.word, keys: [], typed: true });
  }

  const words = wordEvents.map((event) => {
    const sample = trace.samples.get(event.word),
      renderedAtFailure = [
        ...trace.views
          .filter(
            (view) =>
              view.by === event.by &&
              [...(view.model ?? []).map((block) => block.text), ...(view.dom ?? []).map((block) => block.text)].some(
                (text) => text.includes(event.word),
              ),
          )
          .map((view) => writer(view.by)),
        ...trace.lines
          .filter((view) => view.by === event.by && view.lines.join("\n").includes(event.word))
          .map((view) => writer(view.by)),
      ];
    return {
      id: event.id,
      writer: writer(event.by),
      inputKeyCount: event.keys.length,
      inputCharFingerprints: event.keys.map((k) => hash(trace.salt, k.char)),
      typed: event.typed,
      renderedImmediately: event.typed && !trace.inputOnly.has(event.word),
      renderedAtFailure: [...new Set(renderedAtFailure)],
      inputOnly: trace.inputOnly.has(event.word),
      sampleSpan: sample ? Math.max(0, sample.end - sample.start) : null,
      exactInDisk: trace.disk.includes(event.word),
      exactInVersions: trace.versions.includes(event.word),
      splitProof: trace.splits.has(event.word),
      wordFingerprint: hash(trace.salt, event.word),
    };
  });

  const inputs = trace.keys.map((key) => ({
    writer: writer(key.by),
    word: wordForKey.get(key),
    charFingerprint: hash(trace.salt, key.char),
    afterCall: key.after,
    block: key.block,
    leftBytes: key.left?.length ?? null,
    leftFingerprint: key.left === null ? null : hash(trace.salt, key.left),
    rightBytes: key.right.length,
    rightFingerprint: hash(trace.salt, key.right),
  }));

  const accepted: {
    call: number;
    writer: string;
    session: string;
    batch?: string;
    epoch: number;
    from: number;
    to: number;
    count: number;
    steps: { version: number; at?: number; kind: string; valueFingerprint: string; stepFingerprint: string }[];
  }[] = [];
  const decisions: {
    call: number;
    writer: string;
    session: string;
    epoch: number;
    base: number;
    stepCount: number;
    outcome?: string;
    batch?: string;
  }[] = [];
  const joins: {
    index: number;
    submittedAt: number;
    writer: string;
    window: string;
    session: string;
    epoch: number;
    version: number;
    sequence?: number;
    saved?: boolean;
    textBytes: number;
    textFingerprint: string;
  }[] = [];
  let failedJoins = 0;

  for (const phase of trace.phases) {
    failedJoins += phase.failed.length;
    for (const j of phase.opened) {
      joins.push({
        index: j.index,
        submittedAt: j.submitted,
        writer: writer(j.by),
        window: window(j.window),
        session: session(j.session),
        epoch: j.epoch,
        version: j.version,
        sequence: j.sequence,
        saved: j.saved,
        textBytes: Buffer.byteLength(j.text),
        textFingerprint: hash(trace.salt, j.text),
      });
    }
    for (const d of phase.decisions) {
      decisions.push({
        call: d.index,
        writer: writer(trace.windows.get(d.scope.window) ?? "unknown"),
        session: session(d.session),
        epoch: d.epoch,
        base: d.version,
        stepCount: d.steps,
        outcome: d.kind,
        ...(d.batch ? { batch: batch(d.batch) } : {}),
      });
    }
    for (const b of phase.batches) {
      const sessionId = session(b.batch.session);
      accepted.push({
        call: b.index,
        writer: writer(trace.windows.get(b.scope.window) ?? "unknown"),
        session: sessionId,
        ...(b.batch.batch && { batch: batch(b.batch.batch) }),
        epoch: b.batch.epoch,
        from: b.result.from ?? b.batch.version + 1,
        to: b.result.version,
        count: b.batch.steps.length,
        steps: b.batch.steps.map((raw, i) => {
          const step = raw as {
            stepType?: string;
            from?: number;
            to?: number;
            slice?: { openStart?: number; openEnd?: number; content?: { type?: string; text?: string }[] };
          };
          const value = (step.slice?.content ?? []).map((part) => part.text ?? "").join("");
          return {
            version: b.batch.version + i + 1,
            at: step.from,
            kind: step.slice?.openStart === 1 && step.slice?.openEnd === 1 ? "paragraph-split" : "insert",
            valueFingerprint: hash(trace.salt, value),
            stepFingerprint: hash(trace.salt, JSON.stringify(step)),
          };
        }),
      });
    }
  }

  const wire = (records: FailureWire[]) =>
    records.map((r) => ({
      writer: writer(r.by),
      window: window(r.window),
      route: r.route,
      ...(r.session ? { session: session(r.session) } : {}),
      ...(r.epoch !== undefined && { epoch: r.epoch }),
      ...(r.version !== undefined && { version: r.version }),
      ...(r.batch && { batch: batch(r.batch) }),
      stepCount: r.stepCount,
      ...(r.payload !== undefined && {
        payloadBytes: Buffer.byteLength(r.payload),
        payloadFingerprint: hash(trace.salt, r.payload),
      }),
      ...(r.status !== undefined && { status: r.status }),
      ...(r.replyVersion !== undefined && { replyVersion: r.replyVersion }),
      ...(r.replyJoin !== undefined && { replyJoin: r.replyJoin }),
      ...(r.replyBusy !== undefined && { replyBusy: r.replyBusy }),
      ...(r.replyResync !== undefined && { replyResync: r.replyResync }),
      ...(r.failed !== undefined && { failed: r.failed }),
      ...(r.pending !== undefined && { pending: r.pending }),
    }));

  const rendered = trace.views.map((v) => {
    const model = v.model ?? [],
      dom = v.dom ?? [],
      plainModel = model.map(({ type, text }) => ({ type, text }));
    return {
      writer: writer(v.by),
      modelBlocks: model.length,
      domBlocks: dom.length,
      modelDomEqual: JSON.stringify(plainModel) === JSON.stringify(dom),
      modelFingerprint: hash(trace.salt, JSON.stringify(plainModel)),
      domFingerprint: hash(trace.salt, JSON.stringify(dom)),
    };
  });
  const source = trace.lines.map((l) => ({
    writer: writer(l.by),
    lineCount: l.lines.length,
    textBytes: Buffer.byteLength(l.lines.join("\n")),
    textFingerprint: hash(trace.salt, l.lines.join("\n")),
  }));

  return {
    schema: "three-windows-failure-v1",
    seed: trace.seed,
    wordEvents: words,
    inputEvents: inputs,
    submissions: decisions,
    acceptedSteps: accepted,
    requests: wire(trace.requests),
    acknowledgements: wire(trace.acknowledgements),
    joins,
    failedJoins,
    rendered,
    source,
    durable: {
      diskBytes: Buffer.byteLength(trace.disk),
      diskFingerprint: hash(trace.salt, trace.disk),
      versionsCaptured: trace.versionsCaptured ?? trace.versions.length > 0,
      versionsBytes: Buffer.byteLength(trace.versions),
      versionsFingerprint: hash(trace.salt, trace.versions),
    },
    errors: {
      count: trace.errors.length,
      fingerprints: trace.errors.map((error) => hash(trace.salt, error)),
    },
  };
}
