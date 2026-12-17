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

type Letter = { by: string; version: number; at: number; char: string };

// Only consecutive server versions inserting at the advancing edge of the same text can
// explain a split. Project that exact run onto each writer, including spaces and punctuation.
function interleaving(word: string, beforeStop: Map<string, string>, letters: Letter[], file: string) {
  const author = beforeStop.get(word);
  if (!author) return;
  for (let i = 0; i < letters.length; i++) {
    const first = letters[i];
    if (first.char !== " ") continue;
    let mine = "",
      theirs = "",
      combined = "",
      peer = "";
    for (let j = i; j < letters.length; j++) {
      const { by, version, at, char } = letters[j];
      if (version !== first.version + j - i || at !== first.at + j - i) break;
      combined += char;
      if (by === author) mine += char;
      else {
        if (peer && by !== peer) break;
        peer = by;
        theirs += char;
      }
      if (!(" " + word).startsWith(mine) || (theirs && !theirs.startsWith(" "))) break;
      if (
        mine === " " + word &&
        theirs.endsWith(";") &&
        beforeStop.get(theirs.slice(1)) === peer &&
        !combined.includes(word) &&
        file.split(combined.trimStart()).length === 2
      )
        return combined.trimStart();
    }
  }
}

test("only an exact peer insertion before restart can split a typed word", () => {
  const words = new Map([
    ["owner9;", "owner"],
    ["ada11;", "ada"],
  ]);
  const run = (parts: string[]) =>
    parts
      .flatMap((part, i) => [...part].map((char) => ({ by: i % 2 ? "ada" : "owner", char })))
      .map((letter, i) => ({ ...letter, version: 132 + i, at: 116 + i }));
  const parts = [" ow", " ada11;", "ner9;"];
  const file = parts.join("");
  const letters = run(parts);
  const proof = (steps: Letter[], disk = file) => interleaving("owner9;", words, steps, disk);
  assert.equal(proof(letters), file.trim());
  const alternating = [" ow", " ad", "ne", "a11;", "r9;"];
  assert.equal(proof(run(alternating), alternating.join("")), alternating.join("").trim());
  for (const bad of [file.replace("ner", "nr"), file.replace("ner", "enr"), file.replace("ada", "aa"), file + file])
    assert.equal(proof(letters, bad), undefined);
  for (const change of [{ by: "owner" }, { at: 42 }, { version: 999 }, { char: "x" }])
    assert.equal(proof(letters.map((l, i) => (i === 4 ? { ...l, ...change } : l))), undefined);
  // A word completed across the restart has no pre-stop sample, even with matching fragments.
  words.delete("owner9;");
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
  const beforeStop = new Map<string, string>(),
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
      entered = await w.page.evaluate((word) => document.documentElement.dataset.typed?.endsWith(word), word),
      asked = await dialog(w);
    say(
      `${w.name} types ${word}${there ? "" : entered ? ", input only" : ", not in the editor"}${(await unsaved(w)) ? " ·" : ""}`,
    );
    if (there || entered) {
      w.typed.push(word);
      if (!stopped && entered) beforeStop.set(word, w.name);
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
            letters.push({ by: who, version: version + i + 1, at: step.from, char: content[0].text });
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
    for (const w of wins) say(`${w.name}: ${(await unsaved(w)) ? "unsaved" : "all saved"}`);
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
      const run = [...streams.values()].map((letters) => interleaving(word, beforeStop, letters, now)).find(Boolean);
      if (run) {
        say(word + " interleaved as " + run);
        splits.set(word, run);
      }
    }
    log.push("the file:", now);
    const typed = wins.flatMap((w) => w.typed),
      gone = typed.filter((x) => !now.includes(x) && !versions.includes(x) && !splits.has(x)),
      inFile = typed.filter((x) => now.includes(x) || splits.has(x)).length;
    assert.deepEqual(gone, [], `seed ${seed}: words in neither the file nor a version`);
    for (const w of wins) {
      const shown = await text(w);
      for (const run of splits.values()) assert.equal(shown.split(run).length, 2, w.name + " missing " + run);
      const other = typed.filter((x) => now.includes(x) !== shown.includes(x));
      assert.deepEqual(other, [], `seed ${seed}: ${w.name}'s window doesn't read as the file`);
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
