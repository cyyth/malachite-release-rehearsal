// Three windows on one note of a shared hub (every third round, a text file), typing at random while their networks come and go and the server is started
// again (malachite#557, #558, #560): the owner's, and two people's from another address, one of them in Edit source. At
// the end everything is answered and saved, and then every word typed is in the file or in a version, and the three
// windows read as the file. One round of 30 s; PB_ROUNDS=<n> plays more, PB_SEED=<n> starts from another, and PB_LOG=<dir>
// keeps each round's log (what was typed, asked, cut off, and each window's unsaved mark), which a failure prints too.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { readCode } from "../server/shareCode.ts";
import { network } from "./network.ts";
import { CTRL, END, makeHub, skip, startApp, tempDir } from "./browser.ts";

const NOTE = `# Shared\n\n${["one", "two", "three", "four", "five", "six"].map((n) => `line ${n}`).join("\n\n")}\n`;
const MOD = CTRL === "⌘" ? "Meta" : "Control";
const NAME = "hub.test";
const ROUND_MS = 30_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Win = { name: string; page: Page; net: Awaited<ReturnType<typeof network>>; n: number; typed: string[] };

type Letter = { by: string; base: number; version: number; at: number; char: string };

type Sample = { by: string; start: number; end: number };

// Only consecutive server versions inserting at the advancing edge of the same text can
// explain a split. Project that exact run onto each writer, including spaces and punctuation.
function interleaving(word: string, beforeStop: Map<string, Sample>, streams: Iterable<Letter[]>, file: string) {
  const input = beforeStop.get(word);
  if (!input) return;
  let match: string | undefined;
  for (const letters of streams) {
    // A repeated version makes even an otherwise matching run ambiguous.
    if (new Set(letters.map((l) => l.version)).size !== letters.length) return;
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
        if (!char || version !== first.version + j - i || at !== first.at + j - i) break;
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
            const other = beforeStop.get(theirs.slice(1));
            if (!other || other.by !== peer || (previous && previous.end >= other.start)) break;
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
        match = combined;
        break;
      }
    }
  }
  if (!match) return;
  // Markdown may remove indentation at a paragraph start. Inside a line the
  // leading separator is part of the proof.
  const run = match.trimStart();
  const at = file.indexOf(run);
  if (at < 0 || file.lastIndexOf(run) !== at) return;
  const left = file.slice(0, at);
  if (left && !left.endsWith("\n\n") && !file.includes(match)) return;
  return run;
}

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

async function round(seed: number) {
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
    people = app.share!.people;
  const beforeStop = new Map<string, Sample>(),
    inputOnly = new Set<string>(),
    streams = new Map<string, Letter[]>();
  let stopped = false;
  const stop = async () => {
    stopped = true;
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
    if (what === 3) {
      await w.page.keyboard.press("Enter");
      if (source(w.name)) await w.page.keyboard.press("Enter");
    }
    const word = `${w.name}${++w.n};`; // "ada1;" is in no other word
    await w.page.keyboard.type(` ${word}`, { delay: 5 + rnd(40) });
    const there = (await text(w)).includes(word),
      input = await w.page.evaluate(() => {
        const { typed, start, end } = document.documentElement.dataset;
        return { typed, start: Number(start), end: Number(end) };
      }),
      entered = input.typed?.endsWith(word),
      asked = await dialog(w);
    say(
      `${w.name} types ${word}${there ? "" : entered ? ", input only" : ", not in the editor"}${(await unsaved(w)) ? " ·" : ""}`,
    );
    if (there || entered) {
      w.typed.push(word);
      if (!stopped && input.typed?.endsWith(" " + word) && input.start < input.end)
        beforeStop.set(word, { by: w.name, start: input.start, end: input.end });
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
      // A successful POST accepts every step at the supplied base version. Ignore retries
      // rejected by the server, and leave gaps for anything except one-character insertions.
      page.on("response", (response) => {
        if (stopped || response.status() !== 200 || new URL(response.url()).pathname !== "/api/live/steps") return;
        const { session, epoch, version, steps } = response.request().postDataJSON();
        if (!session || !Number.isSafeInteger(epoch) || !Number.isSafeInteger(version)) return;
        const key = session + "/" + epoch;
        const letters = streams.get(key) ?? [];
        streams.set(key, letters);
        for (const [i, step] of steps.entries()) {
          const content = step.slice?.content;
          if (
            step.stepType === "replace" &&
            step.from === step.to &&
            content?.length === 1 &&
            content[0].text?.length === 1
          )
            letters.push({ by: who, base: version, version: version + i + 1, at: step.from, char: content[0].text });
          else letters.push({ by: who, base: version, version: version + i + 1, at: -1, char: "" });
        }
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
        document.addEventListener(
          "input",
          (event) => {
            if (!(event instanceof InputEvent) || !(event.target instanceof HTMLElement)) return;
            if (!event.target.isContentEditable || !event.target.matches(".pm-doc")) return;
            const data = document.documentElement.dataset;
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
          say("the server stops");
          await stop();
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
    for (const letters of streams.values()) letters.sort((a, b) => a.version - b.version);
    const splits = new Map<string, string>();
    for (const word of inputOnly) {
      if (now.includes(word) || versions.includes(word)) continue;
      const run = interleaving(word, beforeStop, streams.values(), now);
      if (run) {
        say(word + " interleaved as " + run);
        splits.set(word, run);
      }
    }
    log.push("the file:", now);
    const typed = wins.flatMap((w) => w.typed),
      gone = typed.filter((x) => !now.includes(x) && !versions.includes(x) && !splits.has(x)),
      inFile = typed.filter((x) => now.includes(x) || splits.has(x)).length;
    const repeated = typed.filter((word) => now.split(word).length > 2);
    assert.deepEqual(repeated, [], `seed ${seed}: repeated typing on disk`);
    assert.deepEqual(gone, [], `seed ${seed}: words in neither the file nor a version`);
    for (const w of wins) {
      const shown = await text(w);
      for (const run of splits.values()) assert.equal(shown.split(run).length, 2, w.name + " missing " + run);
      for (const word of typed)
        assert.equal(shown.split(word).length, now.split(word).length, w.name + " count of " + word);
      const other = typed.filter((x) => now.includes(x) !== shown.includes(x));
      assert.deepEqual(other, [], `seed ${seed}: ${w.name}'s window doesn't read as the file`);
      // Check the whole note too. A set of words misses stray suffixes and reordered
      // paragraphs. The fixture contains one heading and otherwise only plain text.
      if (source(w.name)) {
        const lines = await w.page.locator(".cm-content .cm-line").allTextContents();
        assert.equal(lines.join("\n"), now, w.name);
      } else {
        const blocks = await w.page.locator(".pm-doc > h1, .pm-doc > p").allTextContents();
        assert.deepEqual(
          blocks.map((s) => s.trimStart()).filter(Boolean),
          now
            .replace(/^# /, "")
            .split(/\n\n/)
            .map((s) => s.replace(/\n$/, ""))
            .filter(Boolean),
          w.name,
        );
      }
    }
    assert.deepEqual(errors, []);
    return { words: typed.length, inFile, log };
  } catch (e) {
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
    const { words, inFile } = await round(seed);
    t.diagnostic(`seed ${seed}: ${words} words, ${inFile} in the file, the others in versions`);
    assert.ok(words > 20, `${words} words`);
  });
