// Three windows on one note of a shared hub (every third round, a text file), typing at random while their networks come and go and the server is started
// again (malachite#557, #558, #560): the owner's, and two people's from another address, one of them in Edit source. At
// the end everything is answered and saved, and then every word typed is in the file or in a version, and the three
// windows read as the file. One round of 30 s; PB_ROUNDS=<n> plays more, PB_SEED=<n> starts from another, and PB_LOG=<dir>
// keeps each round's log (what was typed, asked, cut off, and each window's unsaved mark), which a failure prints too.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { readCode } from "../server/shareCode.ts";
import {
  checkTypingNote,
  interleaving,
  type Key,
  type Letter,
  type Sample,
  observeTyping,
  replayTyping,
} from "./typing.ts";
import { sanitizeFailureTrace, type FailureWire } from "./threeWindowsDiagnostic.ts";
import { network } from "./network.ts";
import { CTRL, END, makeHub, skip, startApp, tempDir } from "./browser.ts";

const NOTE = `# Shared\n\n${["one", "two", "three", "four", "five", "six"].map((n) => `line ${n}`).join("\n\n")}\n`;
const MOD = CTRL === "⌘" ? "Meta" : "Control";
const NAME = "hub.test";
const ROUND_MS = 30_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Win = { name: string; page: Page; net: Awaited<ReturnType<typeof network>>; n: number; typed: string[] };

async function readNote(page: Page) {
  return page.locator(".pm-doc").evaluate((root) => {
    // ProseMirror's root view description holds the document it rendered.
    const doc = (root as Element & { pmViewDesc?: { node: import("prosemirror-model").Node } }).pmViewDesc?.node;
    const model = doc?.content.content.map((n) => ({
      type: n.type.name,
      text: n.textContent,
      plain:
        (n.type.name !== "heading" || n.attrs.level === 1) &&
        n.content.content.every((c) => c.isText && !c.marks.length),
    }));
    const dom = Array.from(root.childNodes, (node) => ({
      type: node.nodeName === "P" ? "paragraph" : node.nodeName === "H1" ? "heading" : node.nodeName,
      text: node.textContent ?? "",
    }));
    return { model, dom };
  });
}

async function sourceText(page: Page) {
  // Chromium counts the placeholder <br> inside an empty CodeMirror line
  // as an extra newline. Preserve exactly the line boundaries in the DOM.
  return (await page.locator(".cm-content .cm-line").allTextContents()).join("\n");
}

test("source counts a split word across exactly one blank Markdown line", { skip }, async () => {
  const tmp = tempDir("mlc-split-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_split", name: "split" });
  const run = "owner\n\nada26;21;";
  const note = "# Shared\n\nline one " + run + " last\n";
  fs.writeFileSync(path.join(hub, "a.md"), note);
  const app = await startApp(hub, { tmp });
  try {
    const page = await app.browser.newPage();
    await page.goto(app.url + "?open=a.md&mode=source");
    await page.locator(".cm-content").getByText("ada26;21; last").waitFor({ timeout: 5000 });
    const shown = await sourceText(page);
    assert.equal(shown, note);
    assert.equal(shown.includes("owner\n\n\nada26;21;"), false);
    assert.equal(shown.split(run).length, 2);
  } finally {
    await app.close();
  }
});

test("only an exact peer insertion before restart can split a typed word", () => {
  const words = new Map<string, Sample>([
    ["owner9;", { by: "owner", start: 1, end: 4 }],
    ["ada11;", { by: "ada", start: 2, end: 3 }],
  ]);
  const run = (parts: string[]) =>
    parts
      .flatMap((part, i) => [...part].map((char) => ({ by: i % 2 ? "ada" : "owner", char })))
      .map((letter, i) => ({ ...letter, base: 131 + i, version: 132 + i, at: 116 + i }));
  const parts = [" ow", " ada11;", "ner9;"];
  const file = parts.join("");
  const letters = run(parts);
  const proof = (steps: Letter[], disk = file) => interleaving("owner9;", words, [steps], disk);
  assert.equal(proof(letters), file.trim());
  // Neither end may omit part of a submission, even when the file
  // contains exactly one copy of the shorter run.
  assert.equal(proof(letters.with(0, { ...letters[0], base: letters[0].base - 1 })), undefined);
  const last = letters.at(-1)!;
  assert.equal(
    proof([...letters, { ...last, at: last.at + 1, version: last.version + 1, char: " " }], file + " "),
    undefined,
  );
  const alternating = [" ow", " ad", "ne", "a11;", "r9;"];
  assert.equal(proof(run(alternating), alternating.join("")), alternating.join("").trim());
  for (const bad of [file.replace("ner", "nr"), file.replace("ner", "enr"), file.replace("ada", "aa"), file + file])
    assert.equal(proof(letters, bad), undefined);
  for (const change of [{ by: "owner" }, { at: 42 }, { version: 999 }, { char: "x" }])
    assert.equal(proof(letters.map((l, i) => (i === 4 ? { ...l, ...change } : l))), undefined);
  assert.equal(proof(letters, "word" + file), file.trim());
  assert.equal(proof(letters, "word\n\n" + file.trim()), file.trim());
  assert.equal(proof(letters, "word" + file.trim()), undefined);
  assert.equal(proof(letters, "word\n" + file.trim()), undefined);
  const duplicate = letters.map((l) => ({ ...l, version: l.version + 40, at: l.at + 20 }));
  assert.equal(proof(letters.concat(duplicate)), undefined);
  assert.equal(interleaving("owner9;", words, [letters, duplicate], file), undefined);
  assert.equal(proof([letters[0], ...letters]), undefined);
  assert.equal(proof([{ ...letters[0], by: "ada" }, ...letters]), undefined);
  const peer = words.get("ada11;")!;
  words.set("ada11;", { ...peer, start: 5, end: 6 });
  assert.equal(proof(letters), undefined);
  words.delete("ada11;");
  assert.equal(proof(letters), undefined);
  words.set("ada11;", peer);
  // A word completed across the restart has no pre-stop sample, even with matching fragments.
  words.delete("owner9;");
  assert.equal(proof(letters), undefined);
});

test("an accepted batch can join two peer words while the first writer still has pending edits", () => {
  const words = new Map<string, Sample>([
    ["owner14;", { by: "owner", start: 10631.4, end: 11156.1 }],
    ["ada16;", { by: "ada", start: 10702.6, end: 10961.9 }],
    ["ada17;", { by: "ada", start: 11201.3, end: 11477.6 }],
  ]);
  const batches: [string, number, string][] = [
    ["owner", 209, " ow"],
    ["ada", 212, " ada"],
    ["owner", 216, "ner1"],
    ["ada", 220, "16; "],
    ["owner", 224, "4;"],
    ["ada", 226, "ada1"],
    ["ada", 230, "7;"],
  ];
  const letters = batches.flatMap(([by, base, text]) =>
    [...text].map((char, i) => ({ by, base, char, version: base + i + 1, at: 138 + base - 209 + i })),
  );
  const file = " ow adaner116; 4;ada17;";
  const proof = (steps: Letter[], disk = file) => interleaving("owner14;", words, [steps], disk);
  assert.equal(proof(letters), file.trim());
  // A separate POST for the space cannot establish that the earlier peer edits were pending.
  assert.equal(proof(letters.map((l) => (l.version === 224 ? { ...l, base: 223 } : l))), undefined);
  // If the owner finished before the second space was accepted, that space
  // cannot account for the split on disk.
  const finished = letters
    .toSpliced(14, 3, letters[15], letters[16], letters[14])
    .map((l, i) => ({ ...l, version: 210 + i, at: 138 + i, base: 209 + i }));
  assert.equal(proof(finished), undefined);
  const sequential = new Map(words);
  sequential.set("ada16;", { by: "ada", start: 11160, end: 11200 });
  assert.equal(interleaving("owner14;", sequential, [letters], file), undefined);
  assert.equal(proof([...letters, ...letters]), undefined);
  assert.equal(proof([...letters, { ...letters[14], char: "x" }]), undefined);
  assert.equal(proof(letters.filter((l) => l.version !== 225)), undefined);
  assert.equal(proof(letters.toSpliced(14, 2, letters[15], letters[14])), undefined);
  assert.equal(proof(letters, file.replace("; ", ";")), undefined);
  assert.equal(proof(letters, file + file), undefined);
  assert.equal(interleaving("owner14;", words, [letters.slice(0, 15), letters.slice(15)], file), undefined);
  words.delete("ada17;");
  assert.equal(proof(letters), undefined);
});

async function round(t: TestContext, seed: number) {
  let s = (seed * 7919) % 2147483647;
  const rnd = (n: number) => (s = (s * 48271) % 2147483647) % n;
  const tmp = tempDir("mlc-three-"),
    hub = makeHub(path.join(tmp, "hub"), { id: "h_three", name: "lab" }),
    plain = seed % 3 === 0, // a text file, in the code editor
    name = plain ? "a.txt" : "a.md",
    file = path.join(hub, name),
    began = Date.now(),
    log: string[] = [];
  const say = (what: string) => void log.push(`${((Date.now() - began) / 1000).toFixed(2).padStart(6)} ${what}`);
  fs.writeFileSync(file, NOTE);
  const share = { at: [{ ip: "127.0.0.2", name: NAME }], cells: false };
  const app = await startApp(hub, { tmp, share, args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.2`] });
  const port = Number(new URL(app.url).port),
    shared = app.share!.urls()[0],
    errors: string[] = [];
  let server = app.server,
    people = app.share!.people,
    versionsText = "",
    versionsCaptured = false;
  const samples = new Map<string, Sample>(),
    keys: Key[] = [],
    windows = new Map<string, string>(),
    inputOnly = new Set<string>(),
    splits = new Map<string, string>(),
    capture = observeTyping(t),
    phases: ReturnType<typeof capture.cut>[] = [],
    requests: FailureWire[] = [],
    acknowledgements: FailureWire[] = [],
    responseTasks: Promise<void>[] = [],
    pendingHttp = new Map<unknown, FailureWire>(),
    pendingWebSockets = new Map<string, FailureWire>(),
    diagnosticSalt = randomUUID();
  let socketSequence = 0;
  const stop = async () => {
    const closed = new Promise((r) => server.close(r));
    server.closeAllConnections();
    await closed;
  };
  const signIn = async (page: Page, name: string) => {
    await page.getByLabel("Your name").fill(name);
    await page.getByLabel("Code").fill(readCode(hub)!);
    await page.getByRole("button", { name: "Open the hub" }).click();
    await page.locator("header.bar").waitFor();
  };
  const wins: Win[] = [];
  const source = (who: string) => plain || who === "grace";
  const views = new Map<string, Awaited<ReturnType<typeof readNote>>>();
  const lines = new Map<string, string[]>();
  let recorded = false,
    diagnosticText = "";
  const record = async (disk: string, history = [...phases, capture.snapshot(disk)]) => {
    await Promise.resolve();
    let responseTask = 0;
    while (responseTask < responseTasks.length) {
      const pending = responseTasks.slice(responseTask);
      responseTask = responseTasks.length;
      await Promise.allSettled(pending);
    }
    for (const request of pendingHttp.values()) acknowledgements.push({ ...request, pending: true });
    pendingHttp.clear();
    for (const request of pendingWebSockets.values()) acknowledgements.push({ ...request, pending: true });
    pendingWebSockets.clear();
    const sanitized = sanitizeFailureTrace({
      seed,
      salt: diagnosticSalt,
      keys,
      typed: wins.flatMap((w) => w.typed.map((word) => ({ by: w.name, word }))),
      samples,
      inputOnly,
      splits,
      windows,
      phases: history,
      requests,
      acknowledgements,
      views: [...views].map(([by, view]) => ({ by, model: view.model ?? [], dom: view.dom ?? [] })),
      lines: [...lines].map(([by, text]) => ({ by, lines: text })),
      disk,
      versions: versionsText,
      versionsCaptured,
      errors,
    });
    diagnosticText = JSON.stringify(sanitized);
    recorded = true;
    return history;
  };
  const text = (w: Win) =>
    w.page.locator(source(w.name) ? ".cm-content" : ".pm-doc").evaluate((e) => (e as HTMLElement).innerText);
  const unsaved = (w: Win) => w.page.locator(".editor-tab-dirty").count();
  const dialog = (w: Win) =>
    w.page.evaluate(() => [...document.querySelectorAll("[role=dialog]")].map((d) => d.ariaLabel ?? "").at(-1) ?? null);

  /** Whatever the window asks, answered; false: it asks nothing. `keep`: never Not now. */
  const answer = async (w: Win, keep: boolean) => {
    const asked = await dialog(w);
    if (asked === null) return false;
    const pick = keep || rnd(2) ? "Keep mine" : "Not now";
    if (asked.endsWith("changed on disk")) {
      say(`${w.name} is asked: ${pick}`);
      const key = w.page.getByRole("dialog").getByRole("button", { name: new RegExp(`^${pick}`) });
      await key.click({ timeout: 2000 }).catch(() => say(`${w.name}: the question went`));
    } else if (asked === "Sign in again") {
      const tab = await w.page.context().newPage();
      await tab
        .goto(shared, { timeout: 4000 })
        .then(() => tab.getByLabel("Your name").count())
        .then((out) => (out ? signIn(tab, w.name) : undefined))
        .then(
          () => say(`${w.name} signed in again`),
          (e) => say(`${w.name} couldn't sign in: ${String(e).split("\n")[0]}`),
        );
      await tab.close();
      await sleep(300);
    } else await sleep(300);
    return true;
  };
  // Grace probes the read-only editor. Alone, Source can legitimately change
  // Markdown structure, which is outside the insertion-only replay below.
  let probe: Promise<number> | undefined;
  let restarting = false;
  const step = async (w: Win) => {
    if (await answer(w, false)) return;
    const what = rnd(10);
    if (what < 3) {
      const lines = w.page.locator(source(w.name) ? ".cm-line" : ".pm-doc p");
      const at = rnd(Math.max(1, await lines.count()));
      await lines
        .nth(at)
        .click({ timeout: 500 })
        .catch(() => {});
      await w.page.keyboard.press(END);
      return;
    }
    const reader = !plain && w.name === "grace";
    if (reader) {
      // A stale People list can survive a restart until the next stream opens.
      // Keep navigation and sign-in running while the reader rejoins.
      if (restarting && phases.length && capture.snapshot("").opened.some((j) => j.by === w.name)) restarting = false;
      const shared = await w.page.evaluate(
        () =>
          !!document.querySelector(".bar .pb-person.here") &&
          !!document.querySelector('.cm-content[aria-readonly="true"]'),
      );
      if (restarting || !shared) {
        say("grace waits for shared Source");
        await sleep(rnd(700));
        return;
      }
    }
    const word = `${w.name}${++w.n};`; // "ada1;" is in no other word
    const type = async () => {
      if (what === 3) {
        await w.page.keyboard.press("Enter");
        if (source(w.name)) await w.page.keyboard.press("Enter");
      }
      const after = capture.count();
      await w.page.keyboard.type(` ${word}`, { delay: 5 + rnd(40) });
      return after;
    };
    const typing = type();
    if (reader) probe = typing;
    const after = await typing;
    const there = (await text(w)).includes(word),
      input = await w.page.evaluate(() => {
        const { typed, start, end } = document.documentElement.dataset;
        const strokes = JSON.parse(document.documentElement.dataset.strokes ?? "[]") as Pick<
          Key,
          "char" | "left" | "block" | "right"
        >[];
        delete document.documentElement.dataset.strokes;
        return { typed, start: Number(start), end: Number(end), strokes };
      }),
      entered = input.typed?.endsWith(word),
      asked = await dialog(w);
    say(
      `${w.name} types ${word}${there ? "" : entered ? ", input only" : ", not in the editor"}${(await unsaved(w)) ? " ·" : ""}`,
    );
    for (const stroke of input.strokes) keys.push({ ...stroke, by: w.name, word, after });
    if (there || entered) {
      w.typed.push(word);
      if (input.typed?.endsWith(" " + word) && input.start < input.end)
        samples.set(word, { by: w.name, start: input.start, end: input.end });
      if (!there) inputOnly.add(word);
    } else if (asked === null) say(`${w.name}: nothing took the keys`);
    await sleep(rnd(700));
  };

  try {
    for (const [who, host, url] of [
      ["owner", "127.0.0.1", app.url],
      ["ada", "127.0.0.2", shared],
      ["grace", "127.0.0.2", shared],
    ]) {
      const way = await network(port, host),
        context = await app.browser.newContext({ proxy: { server: way.url } }),
        page = await context.newPage();
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/live/steps" && request.method() === "POST") {
          let body: Record<string, unknown> = {};
          try {
            body = request.postDataJSON();
          } catch {
            /* The response trace records malformed requests by status only. */
          }
          const trace: FailureWire = {
            by: who,
            window: typeof body.window === "string" ? body.window : "",
            route: "steps/http",
            ...(typeof body.session === "string" && { session: body.session }),
            ...(typeof body.epoch === "number" && { epoch: body.epoch }),
            ...(typeof body.version === "number" && { version: body.version }),
            ...(typeof body.batch === "string" && { batch: body.batch }),
            stepCount: Array.isArray(body.steps) ? body.steps.length : 0,
            payload: request.postData() ?? "",
          };
          requests.push(trace);
          pendingHttp.set(request, trace);
          return;
        }
        if (url.pathname !== "/api/live/join" || request.method() !== "POST") return;
        const { window, path } = request.postDataJSON();
        if (path !== name || typeof window !== "string") return;
        if (windows.has(window) && windows.get(window) !== who) errors.push(who + " reused another window");
        windows.set(window, who);
      });
      page.on("response", (response) => {
        const request = response.request(),
          url = new URL(request.url());
        if (url.pathname !== "/api/live/steps" || request.method() !== "POST") return;
        let body: Record<string, unknown> = {};
        try {
          body = request.postDataJSON();
        } catch {
          /* The request event already captured a payload fingerprint. */
        }
        const base: FailureWire = {
          by: who,
          window: typeof body.window === "string" ? body.window : "",
          route: "steps/http",
          ...(typeof body.session === "string" && { session: body.session }),
          ...(typeof body.epoch === "number" && { epoch: body.epoch }),
          ...(typeof body.version === "number" && { version: body.version }),
          ...(typeof body.batch === "string" && { batch: body.batch }),
          stepCount: Array.isArray(body.steps) ? body.steps.length : 0,
          payload: request.postData() ?? "",
        };
        pendingHttp.delete(request);
        responseTasks.push(
          response
            .json()
            .then((value: unknown) => {
              const reply = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
              acknowledgements.push({
                ...base,
                status: response.status(),
                ...(typeof reply.version === "number" && { replyVersion: reply.version }),
                ...(reply.join === true && { replyJoin: true }),
                ...(reply.busy === true && { replyBusy: true }),
                ...(reply.resync === true && { replyResync: true }),
              });
            })
            .catch(() => {
              acknowledgements.push({ ...base, status: response.status(), failed: true });
            }),
        );
      });
      page.on("requestfailed", (request) => {
        const url = new URL(request.url());
        if (url.pathname !== "/api/live/steps" || request.method() !== "POST") return;
        let body: Record<string, unknown> = {};
        try {
          body = request.postDataJSON();
        } catch {
          /* The failure record contains no request text. */
        }
        const trace =
          pendingHttp.get(request) ??
          ({
            by: who,
            window: typeof body.window === "string" ? body.window : "",
            route: "steps/http",
            ...(typeof body.session === "string" && { session: body.session }),
            ...(typeof body.epoch === "number" && { epoch: body.epoch }),
            ...(typeof body.version === "number" && { version: body.version }),
            ...(typeof body.batch === "string" && { batch: body.batch }),
            stepCount: Array.isArray(body.steps) ? body.steps.length : 0,
            payload: request.postData() ?? "",
          } satisfies FailureWire);
        pendingHttp.delete(request);
        acknowledgements.push({ ...trace, failed: true });
      });
      page.on("websocket", (socket) => {
        const socketId = "socket-" + socketSequence++,
          pending = new Map<string, FailureWire>();
        const frame = (payload: string | Buffer) => {
          try {
            return JSON.parse(typeof payload === "string" ? payload : payload.toString()) as Record<string, unknown>;
          } catch {
            return undefined;
          }
        };
        socket.on("framesent", ({ payload }) => {
          const message = frame(payload);
          if (!message || message.type !== "request" || message.route !== "steps" || typeof message.id !== "string")
            return;
          const body =
            message.body && typeof message.body === "object" ? (message.body as Record<string, unknown>) : {};
          const trace: FailureWire = {
            by: who,
            window: typeof body.window === "string" ? body.window : "",
            route: "steps/websocket",
            ...(typeof body.session === "string" && { session: body.session }),
            ...(typeof body.epoch === "number" && { epoch: body.epoch }),
            ...(typeof body.version === "number" && { version: body.version }),
            ...(typeof body.batch === "string" && { batch: body.batch }),
            stepCount: Array.isArray(body.steps) ? body.steps.length : 0,
            payload: typeof payload === "string" ? payload : payload.toString(),
          };
          const key = socketId + "/" + message.id;
          pending.set(key, trace);
          pendingWebSockets.set(key, trace);
          requests.push(trace);
        });
        socket.on("framereceived", ({ payload }) => {
          const message = frame(payload);
          if (!message || message.type !== "response" || typeof message.id !== "string") return;
          const key = socketId + "/" + message.id,
            trace = pending.get(key);
          if (!trace) return;
          const body =
            message.body && typeof message.body === "object" ? (message.body as Record<string, unknown>) : {};
          acknowledgements.push({
            ...trace,
            status: typeof message.status === "number" ? message.status : undefined,
            ...(typeof body.version === "number" && { replyVersion: body.version }),
            ...(body.join === true && { replyJoin: true }),
            ...(body.busy === true && { replyBusy: true }),
            ...(body.resync === true && { replyResync: true }),
          });
          pending.delete(key);
          pendingWebSockets.delete(key);
        });
        socket.on("close", () => {
          for (const trace of pending.values()) acknowledgements.push({ ...trace, failed: true });
          for (const key of pending.keys()) pendingWebSockets.delete(key);
          pending.clear();
        });
      });
      page.on("pageerror", (e) => errors.push(`${who}: ${e}`));
      if (who !== "owner") {
        await page.goto(url);
        await signIn(page, who);
      }
      await page.goto(`${url}?open=${name}${who === "grace" && !plain ? "&mode=source" : ""}`);
      // The caret can move during keyboard.type. Count a whole word delivered to the
      // editor even if its halves are already apart when we sample the document.
      await page.evaluate(() => {
        let context: Pick<Key, "block" | "left" | "right"> | undefined;
        document.addEventListener(
          "beforeinput",
          () => {
            context = undefined;
            const sel = document.getSelection();
            const node = sel?.anchorNode;
            const block = (node instanceof Element ? node : node?.parentElement)?.closest(".pm-doc > p");
            if (!sel?.isCollapsed || !node || !block?.parentElement) return;
            const range = document.createRange();
            range.selectNodeContents(block);
            range.setEnd(node, sel.anchorOffset);
            const left = range.toString();
            context = {
              block: Array.from(block.parentElement.children).indexOf(block),
              left,
              right: block.textContent?.slice(left.length) ?? "",
            };
          },
          true,
        );
        document.addEventListener(
          "input",
          (event) => {
            if (!(event instanceof InputEvent) || !(event.target instanceof HTMLElement)) return;
            if (!event.target.isContentEditable || !event.target.matches(".pm-doc")) return;
            const data = document.documentElement.dataset;
            if (event.data) {
              const strokes = JSON.parse(data.strokes ?? "[]");
              strokes.push({ char: event.data, ...(context ?? { block: -1, left: null, right: "" }) });
              data.strokes = JSON.stringify(strokes);
            }
            context = undefined;
            data.end = String(performance.timeOrigin + event.timeStamp);
            if (event.data === " ") data.start = data.end;
            data.typed = ((data.typed ?? "") + (event.data ?? "")).slice(-32);
          },
          true,
        );
      });
      await page
        .locator(source(who) ? ".cm-content" : ".pm-doc")
        .getByText("line six")
        .click();
      wins.push({ name: who, page, net: way, n: 0, typed: [] });
    }
    const until = Date.now() + ROUND_MS;
    const faults = (async () => {
      const half = Date.now() + ROUND_MS / 3 + rnd(5000);
      let again = true;
      while (Date.now() < until) {
        await sleep(1000 + rnd(3000));
        if (again && Date.now() > half) {
          again = false;
          // Never split a read-only probe across two memberships. The Blocks
          // writers and plain text rounds still type through the entire outage.
          if (!plain) {
            restarting = true;
            await probe;
          }
          say("the server stops");
          await stop();
          phases.push(capture.cut(fs.readFileSync(file, "utf8")));
          await sleep(rnd(3000));
          const next = serve(hub, port, new Control(path.join(tmp, "none.sock"), false), undefined, { share });
          server = next.server;
          await new Promise((r) => server.once("listening", r));
          await next.share!.listen(port);
          people = next.share!.people;
          say("the server is back");
          continue;
        }
        const w = wins[rnd(3)],
          to = (["held", "lost", "refused"] as const)[rnd(3)],
          ms = [500, 2500, 8000, 14_000][rnd(4)];
        say(`${w.name}'s network: ${to} for ${ms} ms`);
        w.net.set(to);
        await sleep(Math.min(ms, Math.max(0, until - Date.now())));
        w.net.set("up");
        say(`${w.name}'s network: up`);
      }
    })();
    await Promise.all([
      faults,
      ...wins.map(async (w) => {
        while (Date.now() < until) await step(w);
      }),
    ]);
    // everything answered and saved
    say("the end");
    const end = Date.now() + 60_000;
    for (let quiet = 0; quiet < 3; ) {
      assert.ok(Date.now() < end, `seed ${seed}: something stays unsaved or unanswered`);
      let busy = false;
      for (const w of wins) {
        const asked = await dialog(w);
        if (asked !== null || (await unsaved(w))) say(`${w.name}: ${asked ?? "unsaved"}`);
        if (await answer(w, true)) busy = true;
        else if (await unsaved(w)) {
          busy = true;
          await w.page.keyboard.press(`${MOD}+s`);
        }
      }
      // A read-only source window has no dirty mark. After a restart it may still be
      // waiting for the sign-in dialog, especially if its network dropped the reply.
      const connected = people.connected().map((p) => p.name);
      for (const w of wins)
        if (w.name !== "owner" && !connected.includes(w.name)) {
          say(`${w.name}: waiting for the event stream`);
          busy = true;
        }
      quiet = busy ? 0 : quiet + 1;
      await sleep(600);
    }
    for (const w of wins) {
      const dirty = await unsaved(w);
      say(`${w.name}: ${dirty ? "unsaved" : "all saved"}`);
      assert.equal(dirty, 0, w.name + " is still saving");
      assert.equal(await dialog(w), null, w.name + " is still waiting for an answer");
      const status = await w.page.locator(".crumb .row-end > span").first().innerText();
      assert.match(status, source(w.name) ? /^(saved|[Rr]ead-only\b.*)$/ : /^saved$/, w.name);
    }
    await wins[0].page.evaluate(() =>
      fetch("/api/versions/checkpoint", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const now = fs.readFileSync(file, "utf8"),
      git = path.join(tmp, "home", "hubs", "h_three", "git"),
      versions = execFileSync("git", ["--git-dir", git, "log", "--all", "-p", "--format=%an", "--", name], {
        encoding: "utf8",
        maxBuffer: 1 << 28,
      });
    versionsText = versions;
    versionsCaptured = true;
    for (const w of wins) {
      if (source(w.name)) lines.set(w.name, await w.page.locator(".cm-content .cm-line").allTextContents());
      else views.set(w.name, await readNote(w.page));
    }
    const history = [...phases, capture.snapshot(now)];
    if (!plain) {
      assert.ok(probe, "never probed read-only Source");
      for (const phase of history)
        for (const { scope } of phase.batches)
          assert.notEqual(windows.get(scope.window), "grace", "read-only Source submitted an edit");
    }
    const missing = [...inputOnly].filter((word) => !now.includes(word) && !versions.includes(word));
    let replay: ReturnType<typeof replayTyping> | undefined;
    if (missing.length) {
      for (const word of missing) say(word + " inputs " + JSON.stringify(keys.filter((k) => k.word === word)));
      try {
        const prove = replayTyping(hub, NOTE, history, keys, windows, say);
        replay = prove;
        for (const word of missing) {
          const run = prove(word, samples);
          if (run) {
            say(word + " interleaved as " + run);
            splits.set(word, run);
          } else say(word + " has no unique advancing peer insertion");
        }
      } catch (e) {
        say("Cannot prove peer typing: " + String(e));
      }
    }
    await record(now, history);
    log.push("the file:", now);
    const typed = wins.flatMap((w) => w.typed),
      gone = typed.filter((x) => !now.includes(x) && !versions.includes(x) && !splits.has(x)),
      inFile = typed.filter((x) => now.includes(x) || splits.has(x)).length;
    const repeated = typed.filter((word) => now.split(word).length > 2);
    assert.deepEqual(repeated, [], `seed ${seed}: repeated typing on disk`);
    assert.deepEqual(gone, [], `seed ${seed}: words in neither the file nor a version`);
    for (const w of wins) {
      const shown = await text(w);
      const paragraphs = source(w.name) ? await sourceText(w.page) : shown;
      for (const run of splits.values()) assert.equal(paragraphs.split(run).length, 2, w.name + " missing " + run);
      for (const word of typed)
        assert.equal(shown.split(word).length, now.split(word).length, w.name + " count of " + word);
      const other = typed.filter((x) => now.includes(x) !== shown.includes(x));
      assert.deepEqual(other, [], `seed ${seed}: ${w.name}'s window doesn't read as the file`);
      // Check the whole note too. A set of words misses stray suffixes and reordered
      // paragraphs. The fixture contains one heading and otherwise only plain text.
      if (source(w.name)) {
        assert.equal(lines.get(w.name)!.join("\n"), now, w.name);
      } else {
        const { model, dom } = views.get(w.name)!;
        assert.deepEqual(
          model,
          dom.map((b) => ({ ...b, plain: true })),
          w.name,
        );
        replay ??= replayTyping(hub, NOTE, history, keys, windows, () => {});
        checkTypingNote(replay.doc, now, dom);
      }
    }
    assert.equal(fs.readFileSync(file, "utf8"), now, "file changed during comparison");
    assert.deepEqual(errors, []);
    return { words: typed.length, inFile, log };
  } catch (e) {
    if (!recorded) {
      const disk = fs.readFileSync(file, "utf8");
      for (const w of wins) {
        try {
          if (source(w.name)) lines.set(w.name, await w.page.locator(".cm-content .cm-line").allTextContents());
          else views.set(w.name, await readNote(w.page));
        } catch {
          /* An unavailable window remains visibly absent from the sanitized trace. */
        }
      }
      try {
        const git = path.join(tmp, "home", "hubs", "h_three", "git");
        versionsText = execFileSync("git", ["--git-dir", git, "log", "--all", "-p", "--format=%an", "--", name], {
          encoding: "utf8",
          maxBuffer: 1 << 28,
        });
        versionsCaptured = true;
      } catch {
        /* The durable history may not exist yet. */
      }
      await record(disk);
    }
    t.diagnostic(`sanitized failure trace seed ${seed}: ${diagnosticText}`);
    if (process.env.PB_LOG) {
      try {
        fs.mkdirSync(process.env.PB_LOG, { recursive: true });
        fs.writeFileSync(path.join(process.env.PB_LOG, "three-" + seed + ".diagnostic.json"), diagnosticText + "\n");
      } catch {
        /* The same sanitized trace is in the test diagnostics. */
      }
    }
    (e as Error).message += `\n${log.join("\n")}`;
    throw e;
  } finally {
    if (process.env.PB_LOG) {
      fs.mkdirSync(process.env.PB_LOG, { recursive: true });
      fs.writeFileSync(path.join(process.env.PB_LOG, `three-${seed}.log`), `${log.join("\n")}\n`);
    }
    await app.browser.close();
    for (const w of wins) w.net.close();
    if (server !== app.server) await stop();
    await app.close();
  }
}

const rounds = Number(process.env.PB_ROUNDS ?? 1),
  first = Number(process.env.PB_SEED ?? 1);
for (let seed = first; seed < first + rounds; seed++)
  test(`three windows type at random through lost networks and a start again: no word is gone (${seed})`, {
    skip: skip || (process.platform !== "linux" && "only Linux has 127.0.0.2 without being asked for it"),
    timeout: 180_000,
  }, async (t) => {
    const { words, inFile } = await round(t, seed);
    t.diagnostic(`seed ${seed}: ${words} words, ${inFile} in the file, the others in versions`);
    assert.ok(words > 20, `${words} words`);
  });
