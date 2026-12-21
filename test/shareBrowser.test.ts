// A shared hub in the browsers of two people on other computers (malachite <hub> --share): they come through a second
// address of this one by a name of its own over plain http, so the browser keeps from the page what it keeps there
// (crypto.subtle, the clipboard, the capture of the tab). One note typed in by both; what isn't theirs to do is hidden
// or says why. Needs the built page (npm run build) and a Chrome.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { parse } from "../shared/noteDocument.ts";
import { observeTyping } from "./typing.ts";
import { Control } from "../server/control.ts";
import type { LiveTimes } from "../server/live.ts";
import { serve } from "../server/main.ts";
import { newCode, readCode, spoken } from "../server/shareCode.ts";
import { CTRL, END, makeHub, skip, startApp, tempDir, waitForFile } from "./browser.ts";

const NOTE = "# Shared\n\nalpha line\n\nmiddle line\n\nbeta line\n\n```julia\n1 + 1\n```\n\n![[fit.jl]]\n";
const MOD = CTRL === "⌘" ? "Meta" : "Control";
const NAME = "hub.test";
const here = skip || (process.platform !== "linux" && "only Linux has 127.0.0.2 without being asked for it");

async function setup(cells = false, live: LiveTimes = {}, httpOnly = false) {
  const tmp = tempDir("mlc-shared-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_shared", name: "lab" });
  const file = path.join(hub, "a.md");
  fs.writeFileSync(file, NOTE);
  fs.writeFileSync(path.join(hub, "Lab notes.md"), "# Lab notes\n\n- first sample\n- second sample\n");
  fs.writeFileSync(path.join(hub, "fit.jl"), "fit = 2\n");
  fs.writeFileSync(path.join(hub, "page.html"), "<p>hi</p>\n");
  const app = await startApp(hub, {
    tmp,
    live,
    share: { at: [{ ip: "127.0.0.2", name: NAME }], cells },
    args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.2`],
  });
  const errors: string[] = [],
    refused: string[] = [],
    url = app.share!.urls()[0];
  /** Someone's browser, signed in, with the note open. */
  const person = async (name: string, at = "?open=a.md") => {
    const page = await (await app.browser.newContext()).newPage();
    // Tests that delay individual fetches or suppress SSE events also exercise the fallback.
    if (httpOnly) await page.addInitScript(() => Object.defineProperty(window, "WebSocket", { value: undefined }));
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("response", (r) => {
      if (r.status() >= 400 && r.status() !== 409) refused.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    await page.goto(url);
    refused.length = 0; // the sign-in page is one
    await page.getByLabel("Your name").fill(name);
    await page.getByLabel("Code").fill(spoken(readCode(hub)!));
    await page.getByRole("button", { name: "Open the hub" }).click();
    await page.locator("header.bar").waitFor();
    await page.goto(`${url}${at}`);
    await page.locator(".pm-doc").getByText("beta line").waitFor();
    return page;
  };
  return { ...app, hub, file, errors, refused, person, shared: url };
}
const httpShare = () => setup(false, undefined, true);

async function at(page: Page, line: string) {
  await page.locator(".pm-doc").getByText(line).click();
  await page.keyboard.press(END);
}
const type = (page: Page, text: string) => page.keyboard.type(text, { delay: 10 });
const shows = (page: Page, text: string, ms = 10_000) =>
  page.locator(".pm-doc").getByText(text).waitFor({ timeout: ms });
const question = (page: Page) => page.getByRole("dialog", { name: "a.md changed on disk" });

test("a successful flush clears the hidden draft of a reader after switching notes", {
  skip: here,
  timeout: 45_000,
}, async () => {
  const t = await setup(false, { writeMs: 60_000, retryMs: 60_000 });
  try {
    const a = await t.person("Ada"),
      b = await t.person("Bo");
    await b.addInitScript(() => {
      const request = window.fetch;
      window.fetch = async (...args) => {
        const reply = await request(...args);
        if (String(args[0]) === "/api/live/leave" && reply.ok && (await reply.clone().json()).saved === true) {
          document.documentElement.dataset.flushed = "true";
          await new Promise<void>((done) => window.addEventListener("release", () => done(), { once: true }));
        }
        return reply;
      };
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          const data = document.documentElement.dataset;
          this.addEventListener("message", (e) => {
            const notice = JSON.parse(e.data);
            if (notice.path !== "a.md" || !["live-held", "live-saved"].includes(notice.type) || !e.isTrusted) return;
            e.stopImmediatePropagation();
            data[notice.type === "live-held" ? "held" : "saved"] = String(notice.sequence);
            window.addEventListener(
              notice.type,
              () => this.dispatchEvent(new MessageEvent("message", { data: e.data })),
              { once: true },
            );
          });
        }
      };
    });
    await b.reload();
    await shows(b, "alpha line");
    const dirty = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    await at(a, "alpha line");
    await a.keyboard.insertText(" first");
    await shows(b, "alpha line first");
    fs.chmodSync(t.file, 0o444);
    await a.keyboard.press(MOD + "+s");
    await b.locator('html[data-held="1"]').waitFor({ timeout: 5000 });
    assert.equal(await b.evaluate(dirty), false);
    fs.chmodSync(t.file, 0o644);
    await b.locator('.file-row[data-path="Lab notes.md"]').click();
    await shows(b, "first sample");
    await b.locator('html[data-saved="2"]').waitFor({ timeout: 5000 });
    await b.evaluate(() => window.dispatchEvent(new Event("live-held")));
    await b.waitForFunction(dirty, undefined, { timeout: 5000 });
    await b.locator('html[data-flushed="true"]').waitFor({ timeout: 5000 });
    await b.evaluate(() => window.dispatchEvent(new Event("release")));
    await b.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })), undefined, {
      timeout: 5000,
    });
    await b.evaluate(() => window.dispatchEvent(new Event("live-saved")));
    assert.equal(await b.evaluate(dirty), false);
    assert.equal(fs.readFileSync(t.file, "utf8"), NOTE.replace("alpha line", "alpha line first"));
    await b.locator('.file-row[data-path="a.md"]').click();
    await shows(b, "alpha line first");
    await b.locator(".crumb").getByText("saved", { exact: true }).waitFor();
    assert.equal(await b.evaluate(dirty), false);
    assert.deepEqual(t.errors, []);
  } finally {
    if (fs.existsSync(t.file)) fs.chmodSync(t.file, 0o644);
    await t.close();
  }
});

test("socket edits in both directions cannot mask a stalled write notification stream", {
  skip: here,
  timeout: 65000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Bo");
    await a.addInitScript(() => {
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          const data = document.documentElement.dataset;
          const stream = String(Number(data.streams ?? 0) + 1);
          data.streams = stream;
          this.addEventListener("message", (e) => {
            if (data.stall === stream) {
              e.stopImmediatePropagation();
              if (JSON.parse(e.data).type === "live-held") data.held = "missed";
            }
          });
        }
      };
    });
    const steps = new Map<Page, number>();
    const fallback: string[] = [];
    for (const p of [a, b]) {
      p.on("websocket", (s) =>
        s.on("framesent", ({ payload }) => {
          if (typeof payload === "string" && JSON.parse(payload).route === "steps")
            steps.set(p, (steps.get(p) ?? 0) + 1);
        }),
      );
      p.on("request", (r) => {
        if (r.url().endsWith("/api/live/steps")) fallback.push(r.url());
      });
      const connected = p.waitForEvent("websocket");
      await p.reload();
      await connected;
      await shows(p, "alpha line");
    }
    await at(a, "alpha line");
    await at(b, "beta line");
    for (const p of [a, b]) await p.locator(".peer-caret").waitFor({ timeout: 5000 });
    fs.chmodSync(t.file, 0o444);
    const stalled = await a.evaluate(() => {
      const data = document.documentElement.dataset;
      data.stall = data.streams;
      return Number(data.stall);
    });
    const held = (p: Page) => p.locator(".crumb").getByText("not saved", { exact: true });
    let alpha = "alpha line",
      beta = "beta line";
    // Continue sending in both directions past the silent-stream threshold.
    // The writer still sees the window's requests, so it cannot detect the loss.
    for (let i = 0; i < 11; i++) {
      await a.keyboard.insertText(" a");
      alpha += " a";
      await shows(b, alpha);
      await b.keyboard.insertText(" b");
      beta += " b";
      await shows(a, beta);
      if (!i) {
        await a.locator('html[data-held="missed"]').waitFor({ timeout: 4000 });
        await held(b).waitFor({ timeout: 4000 });
        assert.equal(steps.size, 2);
        assert.deepEqual(fallback, []);
      }
      if (await held(a).count()) break;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    await held(a).waitFor({ timeout: 4000 });
    assert.ok(Number(await a.locator("html").getAttribute("data-streams")) > stalled);
    for (const p of [a, b]) assert.ok((steps.get(p) ?? 0) > 1);
    assert.match((await held(a).getAttribute("title")) ?? "", /read-only/);
    assert.equal(fs.readFileSync(t.file, "utf8"), NOTE);
    fs.chmodSync(t.file, 0o644);
    await a.keyboard.press(MOD + "+s");
    const expected = NOTE.replace("alpha line", alpha).replace("beta line", beta);
    await waitForFile(t.file, expected);
    for (const p of [a, b]) {
      await p.locator(".crumb").getByText("saved", { exact: true }).waitFor({ timeout: 6000 });
      await p.reload();
      await shows(p, alpha);
      await shows(p, beta);
    }
    assert.equal(fs.readFileSync(t.file, "utf8"), expected);
    assert.deepEqual(t.errors, []);
  } finally {
    if (fs.existsSync(t.file)) fs.chmodSync(t.file, 0o644);
    await t.close();
  }
});

test("carets and selection clears reach peers while an edit reply is pending", {
  skip: here,
  timeout: 35000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Bo");
    await a.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, options?: string | string[]) {
          super(url, options);
          const data = document.documentElement.dataset;
          this.addEventListener("open", () => {
            data.connected = "yes";
          });
          this.addEventListener("message", (e) => {
            if (data.hold && JSON.parse(e.data).type === "response") {
              e.stopImmediatePropagation();
              data.delayed = "yes";
              window.addEventListener(
                "release-edit",
                () => {
                  delete data.hold;
                  this.dispatchEvent(new MessageEvent("message", { data: e.data }));
                },
                { once: true },
              );
            }
          });
        }
      };
    });
    await a.reload();
    await a.locator("html[data-connected]").waitFor({ timeout: 5000 });
    await at(a, "alpha line");
    await b.locator(".peer-caret").waitFor({ timeout: 4000 });
    await a.evaluate(() => {
      document.documentElement.dataset.hold = "yes";
    });
    await a.keyboard.insertText(" one");
    await a.locator("html[data-delayed]").waitFor({ timeout: 3000 });
    await shows(b, "alpha line one");
    await a.keyboard.insertText(" two");
    // Only the first insertion has reached the server. The remaining
    // positions must refer to the document Bo can actually see.
    await at(a, "beta line");
    await b.waitForFunction(
      () => {
        const p = Array.from(document.querySelectorAll(".pm-doc p")).find((p) => p.textContent === "beta line");
        const c = document.querySelector(".peer-caret")?.getBoundingClientRect();
        if (!p || !c) return false;
        const r = document.createRange();
        r.selectNodeContents(p);
        const rect = r.getBoundingClientRect();
        return Math.abs(c.left - rect.right) < 3 && Math.abs(c.top - rect.top) < 4;
      },
      undefined,
      { timeout: 2500 },
    );
    await a.keyboard.press("Shift+ArrowLeft");
    await b.locator(".peer-selection").first().waitFor({ timeout: 1500 });
    await a.keyboard.press("ArrowRight");
    await b.locator(".peer-selection").waitFor({ state: "detached", timeout: 1500 });
    await a.mouse.move(0, 0);
    await a.locator(".pm-doc").blur();
    await b.locator(".peer-layer > *").first().waitFor({ state: "detached", timeout: 1500 });
    assert.equal(await a.locator("html").getAttribute("data-hold"), "yes");
    await a.evaluate(() => window.dispatchEvent(new Event("release-edit")));
    await shows(b, "alpha line one two");
    await waitForFile(t.file, NOTE.replace("alpha line", "alpha line one two"));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("signed-in peers see independent pointers, carets and selections in their own layout", {
  skip: here,
  timeout: 65000,
}, async () => {
  const t = await setup();
  try {
    const middle = "A paragraph about a shared experiment with enough words to wrap across the narrower page.";
    const note = NOTE.replace("middle line", middle);
    fs.writeFileSync(t.file, note);
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    const frames: string[] = [];
    for (const p of [a, b]) {
      p.setDefaultTimeout(7000);
      p.on("websocket", (s) =>
        s.on("framesent", ({ payload }) => {
          if (typeof payload === "string" && JSON.parse(payload).type === "presence") frames.push(payload);
        }),
      );
      await p.addInitScript(() => {
        window.WebSocket = class extends WebSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            this.addEventListener("open", () => {
              const data = document.documentElement.dataset;
              data.online = String(Number(data.online ?? 0) + 1);
            });
            window.addEventListener("break-link", () => this.close(), { once: true });
          }
          override send(data: Parameters<WebSocket["send"]>[0]) {
            if (
              document.documentElement.dataset.quiet &&
              typeof data === "string" &&
              JSON.parse(data).type === "presence"
            )
              return;
            super.send(data);
          }
        };
      });
      await p.reload();
      await p.locator("html[data-online]").waitFor();
      await shows(p, "alpha line");
    }
    await a.setViewportSize({ width: 1100, height: 840 });
    await b.setViewportSize({ width: 750, height: 640 });
    await b.locator(".livecol").evaluate((el) => ((el as HTMLElement).style.zoom = "1.2"));
    const endAt = async (p: Page, line: string) => {
      await p.waitForFunction((text) => {
        const el = Array.from(document.querySelectorAll(".pm-doc p,.pm-code-src code")).find(
          (e) => e.textContent === text,
        );
        const cursor = document.querySelector(".peer-caret");
        if (!el || !cursor) return false;
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = Array.from(range.getClientRects()).at(-1)!,
          c = cursor.getBoundingClientRect();
        return Math.abs(c.left - r.right) < 3 && Math.abs(c.top - r.top) < 4;
      }, line);
    };
    const select = async (from: Page, to: Page) => {
      await from.keyboard.press("Shift+ArrowLeft");
      await to.locator(".peer-selection").first().waitFor();
      const colors = await to
        .locator(".peer-caret,.peer-selection")
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
      assert.equal(new Set(colors).size, 1);
      await from.keyboard.press("ArrowRight");
      await to.locator(".peer-selection").waitFor({ state: "detached" });
    };
    await at(a, "alpha line");
    await endAt(b, "alpha line");
    await select(a, b);
    await b.locator(".pm-code-src").click();
    await b.keyboard.press(END);
    await endAt(a, "1 + 1");
    await select(b, a);
    await endAt(a, "1 + 1");
    const focus = () =>
      b.evaluate(() => [
        document.activeElement?.className,
        getSelection()?.anchorOffset,
        getSelection()?.focusOffset,
        document.querySelector(".edit")?.scrollTop,
      ]);
    await b.locator(".edit").evaluate((el) => {
      (el as HTMLElement).style.maxHeight = "190px";
      el.scrollTop = 70;
    });
    const before = await focus();
    assert.ok(Number(before[3]) > 0);
    const card = a.locator(".pm-embed");
    await card.hover();
    await b.waitForFunction(() => {
      const target = document.querySelector(".pm-embed")?.getBoundingClientRect(),
        arrow = document.querySelector('.peer-pointer[data-name="Ada"]')?.getBoundingClientRect();
      return (
        target &&
        arrow &&
        Math.abs(arrow.left - target.left - target.width / 2) < 4 &&
        Math.abs(arrow.top - target.top - target.height / 2) < 4
      );
    });
    await endAt(b, "alpha line");
    assert.deepEqual(await focus(), before);
    await b.locator(".edit").evaluate((el) => {
      (el as HTMLElement).style.maxHeight = "";
      el.scrollTop = 0;
    });
    await endAt(b, "alpha line");
    await b.locator(".pm-doc").getByText(middle).hover();
    await a.locator('.peer-pointer[data-name="Grace"]').waitFor({ state: "attached" });
    await a.waitForFunction(() => {
      const dot = document.querySelector(".pb-text-pointer");
      const label = document.querySelector(".pb-pointer-name");
      if (!dot || !label || label.textContent !== "Grace" || getComputedStyle(dot).pointerEvents !== "none")
        return false;
      const r = dot.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".pm-doc")!);
      return Array.from(range.getClientRects()).some(
        (line) => line.left <= r.right && line.right >= r.left && Math.abs(line.bottom - r.top) < 2,
      );
    });
    await endAt(a, "1 + 1");
    assert.equal(fs.readFileSync(t.file, "utf8"), note);
    assert.ok(frames.length > 0 && frames.every((f) => f.length < 512 && !f.includes("alpha line")));
    for (const p of [a, b]) assert.equal(await p.locator(".editor-tab-dirty").count(), 0);
    await Promise.all([a.keyboard.insertText(" prose"), b.keyboard.insertText(" + 7")]);
    await waitForFile(t.file, note.replace("alpha line", "alpha line prose").replace("1 + 1", "1 + 1 + 7"));
    await endAt(a, "1 + 1 + 7");
    await endAt(b, "alpha line prose");
    await a.keyboard.press(MOD + "+z");
    await waitForFile(t.file, note.replace("1 + 1", "1 + 1 + 7"));
    await endAt(a, "1 + 1 + 7");
    await a.evaluate(() => window.dispatchEvent(new Event("break-link")));
    await a.locator('html[data-online="2"]').waitFor();
    await at(a, "beta line");
    await endAt(b, "beta line");
    await select(a, b);
    await a.evaluate(() => {
      document.documentElement.dataset.quiet = "yes";
    });
    await b.locator(".peer-caret").waitFor({ state: "detached", timeout: 10000 });
    await a.evaluate(() => {
      delete document.documentElement.dataset.quiet;
    });
    await at(a, middle);
    await a
      .locator(".pm-doc")
      .getByText(middle)
      .evaluate((el) => {
        const text = el.firstChild!;
        getSelection()!.setBaseAndExtent(text, 0, text, text.textContent!.length);
      });
    const checkRange = () =>
      b.waitForFunction((text) => {
        const paragraph = Array.from(document.querySelectorAll(".pm-doc p")).find((p) => p.textContent === text);
        if (!paragraph) return false;
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        const rects = Array.from(range.getClientRects());
        const spans = document.querySelectorAll(".peer-selection");
        return (
          rects.length >= 2 &&
          spans.length === rects.length &&
          rects.every((r, i) => {
            const mark = spans[i].getBoundingClientRect();
            return (
              Math.abs(mark.left - r.left) < 3 && Math.abs(mark.top - r.top) < 3 && Math.abs(mark.right - r.right) < 3
            );
          })
        );
      }, middle);
    await checkRange();
    // Suppress fresh positions so the receiver must map the range through its own edit.
    await a.evaluate(() => {
      document.documentElement.dataset.quiet = "yes";
    });
    await at(b, "alpha line");
    await b.keyboard.insertText(" first");
    await shows(a, "alpha line first");
    await checkRange();
    await b.keyboard.press(MOD + "+z");
    await waitForFile(t.file, note.replace("1 + 1", "1 + 1 + 7"));
    await checkRange();
    await a.evaluate(() => {
      delete document.documentElement.dataset.quiet;
    });
    await a.keyboard.press("ArrowRight");
    await endAt(b, middle);
    await a.goto(t.shared + "?open=Lab%20notes.md");
    await b.locator(".peer-layer > *").first().waitFor({ state: "detached", timeout: 3000 });
    await a.goto(t.shared + "?open=a.md");
    await at(a, "alpha line");
    await endAt(b, "alpha line");
    newCode(t.hub);
    await b.locator(".peer-layer > *").first().waitFor({ state: "detached", timeout: 5000 });
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("two socket editors converge on prose, fenced code and an embedded card after a lost reply and reopen", {
  skip: here,
  timeout: 75000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    const http: string[] = [];
    for (const p of [a, b]) {
      p.on("request", (r) => {
        if (r.url().endsWith("/api/live/steps")) http.push(r.url());
      });
      await p.addInitScript(() => {
        window.WebSocket = class extends WebSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            const data = document.documentElement.dataset;
            this.addEventListener("open", () => {
              data.opens = String(Number(data.opens ?? 0) + 1);
            });
            this.addEventListener("message", (e) => {
              const msg = JSON.parse(e.data);
              if (msg.type === "event" && msg.event.type === "live-steps") data.push = "yes";
              if (msg.type === "response" && msg.status === 200) {
                data.accepted = "yes";
                if (data.lose) {
                  delete data.lose;
                  e.stopImmediatePropagation();
                  this.close();
                }
              }
            });
          }
        };
      });
      await p.reload();
      await p.locator("html[data-opens]").waitFor({ timeout: 5000 });
      await shows(p, "alpha line");
    }
    await at(a, "alpha line");
    const code = async (p: Page) => {
      await p.locator(".pm-code-src").click();
      await p.keyboard.press(END);
    };
    await code(b);
    await Promise.all([a.keyboard.insertText(" prose"), b.keyboard.insertText(" + 7")]);
    for (const p of [a, b]) {
      await shows(p, "alpha line prose");
      await p.locator(".pm-code-src").getByText("1 + 1 + 7").waitFor();
      await p.locator("html[data-accepted]").waitFor({ timeout: 5000 });
    }
    await b.keyboard.press(MOD + "+z");
    const prose = NOTE.replace("alpha line", "alpha line prose");
    await waitForFile(t.file, prose);
    await code(a);
    await code(b);
    await Promise.all([a.keyboard.insertText(" + 4"), b.keyboard.insertText(" + 8")]);
    await waitForFile(t.file, (s) => /1 \+ 1 (\+ 4 \+ 8|\+ 8 \+ 4)\n/.test(s));
    const both = fs.readFileSync(t.file, "utf8");
    for (const p of [a, b]) {
      await p.locator(".pm-code-src").getByText(both.split("\n")[9]).waitFor({ timeout: 5000 });
      await p.locator("html[data-push]").waitFor({ timeout: 5000 });
    }
    await b.keyboard.press(MOD + "+z");
    const one = prose.replace("1 + 1", "1 + 1 + 4");
    await waitForFile(t.file, one);
    await a.locator(".pm-embed .runcard").click({ position: { x: 4, y: 4 } });
    await a.locator(".search.line").waitFor({ timeout: 3000 });
    await a.keyboard.type("lab notes");
    await at(b, "beta line");
    await Promise.all([
      a
        .locator(".search.line")
        .getByRole("option", { name: /^Lab notes/ })
        .first()
        .click(),
      b.keyboard.insertText(" tail"),
    ]);
    const card = one.replace("fit.jl", "Lab notes").replace("beta line", "beta line tail");
    await waitForFile(t.file, card);
    await b.locator(".pm-embed .notebody").waitFor({ timeout: 5000 });
    assert.deepEqual(http, []);
    await at(a, "middle line");
    await a.evaluate(() => (document.documentElement.dataset.lose = "yes"));
    await a.keyboard.insertText(" once");
    await a.locator('html[data-opens="2"]').waitFor({ timeout: 6000 });
    await shows(b, "middle line once");
    await at(b, "beta line tail");
    await b.keyboard.insertText(" later");
    const final = card.replace("middle line", "middle line once").replace("tail", "tail later");
    await waitForFile(t.file, final);
    for (const p of [a, b]) {
      await shows(p, "beta line tail later");
      await p.reload();
      await shows(p, "middle line once");
      await p.locator(".pm-code-src").getByText("1 + 1 + 4").waitFor();
      await p.locator(".pm-embed .notebody").waitFor({ timeout: 5000 });
    }
    assert.equal(fs.readFileSync(t.file, "utf8"), final);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("two people on one note: the other's edit shows as they type, the caret and undo stay one's own", {
  skip: here,
  timeout: 120_000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    assert.equal(await a.evaluate(() => isSecureContext || "subtle" in crypto), false, "as over plain http");
    assert.deepEqual(
      t.share!.people.connected().map((p) => p.name),
      ["Ada", "Grace"],
    );
    // B's caret is in a line of B's own while A types in another
    await at(b, "beta line");
    await type(b, " from B");
    await shows(a, "beta line from B");
    await at(a, "alpha line");
    await type(a, " from A");
    const stopped = Date.now();
    await shows(b, "alpha line from A");
    const took = Date.now() - stopped;
    assert.ok(took < 1500, `A's words showed to B ${took} ms after the last key`);
    await type(b, " on"); // B never clicked again
    await waitForFile(t.file, (s) => s.includes("alpha line from A\n") && s.includes("beta line from B on\n"), 10_000);
    await shows(a, "beta line from B on");
    // both at once
    await Promise.all([type(a, " one"), type(b, " two")]);
    await waitForFile(t.file, (s) => s.includes("from A one\n") && s.includes("from B on two\n"), 10_000);
    for (const p of [a, b]) {
      await shows(p, "alpha line from A one");
      await shows(p, "beta line from B on two");
      assert.equal(await question(p).count(), 0);
    }
    // B's undo takes back B's words, never A's
    for (let i = 0; i < 12; i++) await b.keyboard.press(`${MOD}+z`);
    await waitForFile(t.file, (s) => s.includes("alpha line from A one\n") && s.includes("beta line\n"), 10_000);
    // the window of the computer that shares it, beside them, the same
    const own = await (await t.browser.newContext()).newPage();
    await own.goto(`${t.url}?open=a.md`);
    await at(own, "middle line");
    await type(own, " from home");
    await shows(a, "middle line from home");
    await type(a, " three");
    await shows(own, "alpha line from A one three");
    for (let i = 0; i < 6; i++) await own.keyboard.press(`${MOD}+z`);
    await waitForFile(t.file, (s) => s.includes("from A one three\n") && s.includes("middle line\n"), 10_000);
    assert.equal(await own.locator(".nocell").count(), 0, "its cells run");
    assert.deepEqual([t.errors, t.refused], [[], []]);
  } finally {
    await t.close();
  }
});

test("Ctrl Z and Ctrl Shift Z never take another person's words, whatever came in between, in a file shown again too", {
  skip: here,
  timeout: 120_000,
}, async () => {
  const t = await httpShare();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    const has = (...all: string[]) => waitForFile(t.file, (s) => all.every((x) => s.includes(x)), 10_000);
    // B types without a pause, B's saves held: Ada's paragraph is saved first, and comes in between
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    await b.route("**/api/live/steps", async (r) => {
      if (r.request().method() === "POST") await held;
      await r.continue();
    });
    await at(b, "middle line");
    await type(b, " one");
    await at(b, "alpha line");
    await type(b, " two");
    await b.keyboard.press("Enter");
    await type(b, "Grace's paragraph");
    await at(a, "alpha line");
    await a.keyboard.press("Enter");
    await type(a, "Ada's paragraph");
    await has("Ada's paragraph");
    go();
    await has("Ada's paragraph", "Grace's paragraph", " two", "middle line one");
    await shows(b, "Ada's paragraph");
    const all = fs.readFileSync(t.file, "utf8");
    const keys = async (key: string, until: (s: string) => boolean) => {
      for (let i = 0; i < 8; i++) {
        await b.keyboard.press(key);
        assert.equal(await b.locator(".pm-doc").getByText("Ada's paragraph").count(), 1, `${key} ${i + 1}`);
      }
      await waitForFile(t.file, (s) => until(s) && s.includes("Ada's paragraph"), 10_000);
    };
    await keys(`${MOD}+z`, (s) => !/Grace|two|one/.test(s));
    await keys(`${MOD}+Shift+z`, (s) => s === all);

    // another file shown, the note and a text file changed by Ada meanwhile: shown again, B's undo is B's alone
    const open = (p: Page, name: string) => p.getByRole("treeitem", { name: new RegExp(`^${name}`) }).click();
    const code = path.join(t.hub, "fit.jl");
    await open(b, "fit\\.jl");
    await b.locator(".cm-content").click();
    await b.keyboard.press("ControlOrMeta+End");
    await type(b, "grace = 1");
    await waitForFile(code, (s) => s.includes("grace = 1"), 10_000);
    await a.reload();
    await shows(a, "beta line");
    await at(a, "beta line");
    await type(a, " while away");
    await has("beta line while away");
    await open(b, "a\\.md");
    await shows(b, "beta line while away");
    await at(b, "middle line one");
    for (let i = 0; i < 8; i++) await b.keyboard.press(`${MOD}+z`);
    await waitForFile(t.file, (s) => !/Grace|two|one/.test(s), 10_000);
    await has("Ada's paragraph", "beta line while away");
    fs.writeFileSync(code, `ada = 2\n${fs.readFileSync(code, "utf8")}`);
    await open(b, "fit\\.jl");
    await b.locator(".cm-content").getByText("ada = 2").click();
    for (let i = 0; i < 4; i++) await b.keyboard.press(`${MOD}+z`);
    await waitForFile(code, (s) => !s.includes("grace") && s.includes("ada = 2"), 10_000);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("two people on one line see both insertions, then undo their own", { skip: here, timeout: 60000 }, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    await at(a, "middle line");
    await at(b, "middle line");
    await Promise.all([a.keyboard.insertText(" from A"), b.keyboard.insertText(" from B")]);
    for (const p of [a, b]) {
      await shows(p, "from A");
      await shows(p, "from B");
      assert.equal(await question(p).count(), 0);
    }
    await b.keyboard.press(MOD + "+z");
    for (const p of [a, b]) await shows(p, "middle line from A");
    await waitForFile(t.file, (s) => s.includes("middle line from A\n"));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

// Let the server answer the join, but hold the response while the stream runs ahead.
async function holdJoin(page: Page) {
  await page.addInitScript(() => {
    const request = window.fetch;
    window.fetch = async (...args) => {
      const reply = await request(...args);
      if (String(args[0]) === "/api/live/join" && reply.ok) {
        document.documentElement.dataset.joinVersion = String((await reply.clone().json()).version);
        await new Promise<void>((done) => window.addEventListener("release", () => done(), { once: true }));
      }
      return reply;
    };
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        this.addEventListener("message", (e) => {
          const event = JSON.parse(e.data);
          if (event.type === "live-saved" && event.path === "a.md")
            document.documentElement.dataset.savedVersion = String(event.version);
        });
      }
    };
  });
  await page.reload();
}

test("Grace never sees saved on stale text while the first join waits behind a save", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await setup();
  try {
    fs.writeFileSync(t.file, NOTE.replace("middle line", "gamma"));
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    await b.addInitScript(() => {
      new MutationObserver(() => {
        const text = document.querySelector<HTMLElement>(".pm-doc")?.innerText;
        const status = document.querySelector<HTMLElement>(".crumb .row-end > span")?.innerText;
        if (text?.includes("beta line") && !text.includes("gamma peer") && status === "saved")
          document.documentElement.dataset.staleSaved = "yes";
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await holdJoin(b);
    await b.locator('html[data-join-version="0"]').waitFor();
    await shows(b, "beta line");
    await at(a, "gamma");
    await a.keyboard.insertText(" peer");
    await b.locator('html[data-saved-version="1"]').waitFor();
    await b.waitForTimeout(2500);
    assert.doesNotMatch(await b.locator(".pm-doc").innerText(), /gamma peer/);
    const saved = b.locator(".crumb").getByText("saved", { exact: true });
    assert.equal(await saved.isVisible(), false);
    await b.evaluate(() => window.dispatchEvent(new Event("release")));
    await shows(b, "gamma peer");
    await saved.waitFor();
    assert.equal(await b.locator("html[data-stale-saved]").count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a late join gets empty lines and overtaking edits, and a pending undo goes around a peer's letter", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await httpShare();
  try {
    const a = await t.person("Ada");
    await at(a, "alpha line");
    const split = a.waitForResponse("**/api/live/steps");
    await a.keyboard.press("Enter");
    await split;
    await a.locator(".crumb").getByText("saved", { exact: true }).waitFor();
    const b = await t.person("Grace");
    await holdJoin(b);
    await b.locator("html[data-join-version]").waitFor();
    await at(a, "middle line");
    await a.keyboard.insertText(" peer");
    await b.locator("html[data-saved-version]").waitFor();
    await b.evaluate(() => window.dispatchEvent(new Event("release")));
    await shows(b, "middle line peer");
    await b.locator(".crumb").getByText("saved", { exact: true }).waitFor();
    await at(b, "beta line");
    await b.keyboard.insertText("!");
    await shows(a, "beta line!");
    await at(a, "beta line!");
    await a.keyboard.insertText("abc");
    await shows(b, "beta line!abc");
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    await a.route("**/api/live/steps", async (r) => {
      await held;
      await r.continue();
    });
    await a.keyboard.press(MOD + "+z");
    await at(b, "beta line!abc");
    await b.keyboard.press("ArrowLeft");
    await b.keyboard.press("ArrowLeft");
    await b.keyboard.insertText("X");
    await shows(a, "beta line!X");
    release();
    await shows(b, "beta line!X");
    await waitForFile(t.file, (s) => s.includes("beta line!X\n") && s.includes("middle line peer\n"));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("undoing a replacement around a peer's letter restores the original once", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await httpShare();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    await at(a, "beta line");
    await a.keyboard.press("Shift+Home");
    await a.keyboard.insertText("abc");
    await shows(b, "abc");
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    await a.route("**/api/live/steps", async (r) => {
      await held;
      await r.continue();
    });
    await a.keyboard.press(MOD + "+z");
    await at(b, "abc");
    await b.keyboard.press("ArrowLeft");
    await b.keyboard.press("ArrowLeft");
    await b.keyboard.insertText("X");
    await shows(a, "beta lineX");
    release();
    await shows(b, "beta lineX");
    await waitForFile(t.file, NOTE.replace("beta line", "beta lineX"));
    await a.keyboard.press(MOD + "+Shift+z");
    await shows(b, "aXbc");
    await waitForFile(t.file, NOTE.replace("beta line", "aXbc"));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("typing while an older version is being kept reaches the peer and disk", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await httpShare();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    await a.route("**/api/live/{steps,keep}", async (r) => {
      await held;
      await r.continue();
    });
    const sending = a.waitForRequest("**/api/live/steps"),
      keeping = a.waitForRequest("**/api/live/keep");
    await at(a, "alpha line");
    await a.keyboard.insertText(" old");
    await sending;
    fs.writeFileSync(t.file, NOTE.replace("alpha line", "other line"));
    await keeping;
    await at(a, "beta line");
    await a.keyboard.insertText(" new");
    release();
    for (const p of [a, b]) {
      await shows(p, "beta line new");
      await shows(p, "other line");
    }
    await waitForFile(t.file, (s) => s.includes("beta line new\n") && s.includes("other line\n"));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("the replacement waits for a second keep before showing saved", { skip: here, timeout: 60_000 }, async () => {
  const t = await httpShare();
  try {
    let releaseFirst!: () => void, releaseSecond!: () => void;
    const a = await t.person("Ada"),
      b = await t.person("Grace"),
      first = new Promise<void>((done) => (releaseFirst = done)),
      second = new Promise<void>((done) => (releaseSecond = done));
    await a.route("**/api/live/{steps,keep}", async (r) => {
      const { text } = r.request().postDataJSON();
      await (text?.includes("beta line new") ? second : first);
      await r.continue();
    });
    const sending = a.waitForRequest("**/api/live/steps"),
      keeping = a.waitForRequest("**/api/live/keep");
    await at(a, "alpha line");
    await a.keyboard.insertText(" old");
    await sending;
    fs.writeFileSync(t.file, "# Elsewhere\n");
    await keeping;
    await shows(b, "Elsewhere");
    await at(a, "beta line");
    await a.keyboard.insertText(" new");
    const again = a.waitForRequest("**/api/live/keep");
    releaseFirst();
    assert.match((await again).postDataJSON().text, /beta line new/);
    await shows(a, "Elsewhere");
    await a.locator(".crumb").getByText("not saved", { exact: true }).waitFor();
    releaseSecond();
    await a.locator(".crumb").getByText("saved", { exact: true }).waitFor();
    assert.equal(fs.readFileSync(t.file, "utf8"), "# Elsewhere\n");
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

for (const restart of [true, false])
  test(`an accepted edit survives a lost reply and a peer edit across ${restart ? "restart" : "log truncation"}`, {
    skip: here,
    timeout: 90_000,
  }, async () => {
    const t = await setup(false, { logMax: 1 });
    let next: ReturnType<typeof serve> | undefined;
    try {
      const a = await t.browser.newPage();
      a.on("pageerror", (e) => t.errors.push(String(e)));
      await a.addInitScript(() => {
        // A browser can leave the old stream open briefly after going offline. Start the
        // delayed join on the replacement stream so that it hears the next edit and save.
        let listening!: () => void;
        const reconnected = new Promise<void>((done) => (listening = done));
        const request = window.fetch,
          data = () => document.documentElement.dataset;
        window.fetch = async (...args) => {
          if (String(args[0]) === "/api/live/join" && data().accepted) await reconnected;
          const reply = await request(...args);
          if (String(args[0]) === "/api/live/steps" && reply.ok && !data().accepted) {
            data().accepted = String(JSON.parse(String(args[1]?.body)).epoch);
            await new Promise<void>((done) => window.addEventListener("lose", () => done(), { once: true }));
            throw new TypeError("lost reply");
          }
          if (String(args[0]) === "/api/live/join" && reply.ok && data().accepted && !data().joinedAgain) {
            data().joinedAgain = String((await reply.clone().json()).epoch);
            await new Promise<void>((done) => window.addEventListener("release", () => done(), { once: true }));
          }
          return reply;
        };
        window.EventSource = class extends EventSource {
          constructor(url: string | URL, options?: EventSourceInit) {
            super(url, options);
            window.addEventListener("lose", () => this.close(), { once: true });
            this.addEventListener("message", (e) => {
              const event = JSON.parse(e.data);
              if (data().accepted && event.type === "joined") listening();
              if (data().joinedAgain && event.type === "live-saved" && event.path === "a.md")
                data().savedVersion = String(event.version);
            });
          }
        };
      });
      await a.goto(t.url + "?open=a.md");
      const saved = a.locator(".crumb").getByText("saved", { exact: true });
      await saved.waitFor();
      const changed = NOTE.replace("middle line", "replacement paragraph");
      fs.writeFileSync(t.file, changed);
      await shows(a, "replacement paragraph");
      let b = restart ? undefined : await t.person("Grace");
      await at(a, "alpha line");
      await a.keyboard.insertText(" arrived");
      await a.locator('html[data-accepted="2"]').waitFor();
      const arrived = changed.replace("alpha line", "alpha line arrived");
      await waitForFile(t.file, arrived);
      await a.context().setOffline(true);
      await a.evaluate(() => window.dispatchEvent(new Event("lose")));
      await a.locator(".crumb").getByText("not sent").waitFor();
      await a.locator(".live-offline").waitFor();
      if (!b) {
        const port = Number(new URL(t.url).port),
          closed = new Promise((r) => t.server.close(r));
        t.server.closeAllConnections();
        await closed;
        next = serve(t.hub, port, new Control(path.join(path.dirname(t.hub), "none.sock"), false), undefined, {
          share: t.share!.to,
        });
        await new Promise((r) => next!.server.once("listening", r));
        await next.share!.listen(port);
        b = await t.person("Grace");
      }
      await at(b, "beta line");
      await b.keyboard.insertText(" peer");
      const peer = arrived.replace("beta line", "beta line peer");
      await waitForFile(t.file, peer);
      await a.context().setOffline(false);
      await a.locator(`html[data-joined-again="${restart ? 1 : 2}"]`).waitFor();
      await at(b, "replacement paragraph");
      await b.keyboard.insertText(" later");
      await a.locator(`html[data-saved-version="${restart ? 2 : 3}"]`).waitFor();
      assert.equal(await saved.isVisible(), false);
      await a.evaluate(() => window.dispatchEvent(new Event("release")));
      await shows(a, "replacement paragraph later");
      await shows(a, "beta line peer");
      await saved.waitFor();
      await waitForFile(t.file, peer.replace("replacement paragraph", "replacement paragraph later"));
      for (const p of [a, b]) assert.doesNotMatch(await p.locator(".pm-doc").innerText(), /arrived arrived/);
      assert.deepEqual(t.errors, []);
    } finally {
      if (next) {
        await t.browser.close();
        const closed = new Promise((r) => next!.server.close(r));
        next.server.closeAllConnections();
        await closed;
      }
      await t.close();
    }
  });

test("an accepted request with a lost reply stays on disk once after the last window leaves and a peer edits", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await httpShare();
  try {
    const a = await t.person("Ada");
    await a.evaluate(() => {
      const request = window.fetch;
      window.fetch = async (...args) => {
        const reply = await request(...args);
        if (String(args[0]) === "/api/live/steps" && reply.ok) {
          window.fetch = request;
          const { window: id, path } = JSON.parse(String(args[1]?.body));
          await request("/api/live/leave", { ...args[1], body: JSON.stringify({ window: id, path }) });
          await new Promise<void>((done) => window.addEventListener("lose", () => done(), { once: true }));
          throw new TypeError("lost reply");
        }
        return reply;
      };
    });
    await at(a, "alpha line");
    const left = a.waitForResponse("**/api/live/leave");
    await a.keyboard.insertText(" arrived");
    await left;
    await a.context().setOffline(true);
    await a.evaluate(() => window.dispatchEvent(new Event("lose")));
    await a.locator(".crumb").getByText("not sent").waitFor();
    const b = await t.person("Grace");
    await at(b, "beta line");
    await b.keyboard.insertText(" peer");
    await waitForFile(t.file, (s) => s.includes("beta line peer\n"));
    await a.context().setOffline(false);
    await shows(a, "beta line peer");
    await a.locator(".crumb").getByText("saved", { exact: true }).waitFor();
    assert.equal(
      fs.readFileSync(t.file, "utf8"),
      NOTE.replace("alpha line", "alpha line arrived").replace("beta line", "beta line peer"),
    );
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("people in the bar and Files, Edit source alone and together, follow to another note", {
  skip: here,
  timeout: 75000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    await a.locator(".bar .pb-person.here", { hasText: "G" }).waitFor();
    await a.locator('[data-path="a.md"] .file-people .here', { hasText: "G" }).waitFor();
    await a.keyboard.press("ControlOrMeta+k");
    await a.keyboard.type("Edit source");
    await a.keyboard.press("Enter");
    await a.locator(".crumb").getByText(/Grace/).waitFor();
    await a.locator('.note .cm-content[aria-readonly="true"]').waitFor();
    await at(b, "alpha line");
    await type(b, " together");
    await a.locator(".note .cm-content").getByText("alpha line together").waitFor();
    await b.locator('.file-row[data-path="Lab notes.md"]').click();
    await shows(b, "first sample");
    await a.locator(".bar .pb-person.away", { hasText: "G" }).waitFor();
    await a.locator('[data-path="Lab notes.md"] .file-people .away').waitFor();
    await a.locator('.note .cm-content:not([aria-readonly="true"])').click();
    await a.keyboard.press("ControlOrMeta+End");
    await a.keyboard.insertText("\nAlone\n");
    await waitForFile(t.file, (s) => s.includes("Alone"));
    // A second window of the same signed-in person loses its stream before opening a note.
    await b.evaluate(
      () =>
        new Promise<void>((done) => {
          const stream = new EventSource("/events?window=grace-window-2");
          stream.onmessage = (e) => {
            if (JSON.parse(e.data).type === "joined") {
              stream.close();
              done();
            }
          };
        }),
    );
    await a.getByRole("button", { name: "People" }).click();
    const people = a.getByRole("menu", { name: "People" });
    assert.equal(await people.locator(".menu-head").count(), 0);
    await people.getByRole("menuitem", { name: /Grace.*Disconnected.*In the hub/, disabled: true }).waitFor();
    await people.getByRole("menuitem", { name: /Grace · Lab notes\.md/, disabled: false }).click();
    await shows(a, "first sample");
    await at(a, "first sample");
    await type(a, " A");
    await shows(b, "first sample A");
    await at(b, "Lab notes");
    await type(b, " B");
    await shows(a, "Lab notes B");
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("desktop and gateway people menus keep same-name identities, multi-window locations, overflow, and disconnected time", {
  skip: here,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    const [graceA, graceB, graceC] = await Promise.all([t.person("Grace"), t.person("Grace"), t.person("Grace")]);
    await Promise.all([t.person("Ada"), t.person("Bo")]);
    // Keep a real second window on the original note. A navigation in
    // a single tab need not retain the old note in the presence list.
    const otherA = await graceA.context().newPage();
    otherA.on("pageerror", (error) => t.errors.push(String(error)));
    await otherA.goto(t.shared + "?open=a.md");
    await shows(otherA, "beta line");
    const owner = await (await t.browser.newContext()).newPage();
    owner.on("pageerror", (error) => t.errors.push(String(error)));
    await owner.goto(`${t.url}?open=a.md`);
    await owner.locator(".pm-doc").getByText("beta line").waitFor();

    const peopleButton = (page: Page) => page.getByRole("button", { name: /People/ });
    const overflow = async (page: Page) => {
      await page.waitForFunction(() => /\+\d+/.test(document.querySelector<HTMLElement>(".bar")?.innerText ?? ""));
      return (await page.locator(".bar").innerText()).match(/\+\d+/)?.[0] ?? "";
    };
    const topbarGraces = (page: Page) =>
      page
        .locator(".bar .pb-person")
        .evaluateAll((discs) => discs.filter((disc) => disc.getAttribute("aria-label")?.startsWith("Grace")).length);
    assert.equal(t.share!.people.connected().filter((person) => person.name === "Grace").length, 3);
    const overflowBeforeMove = await overflow(owner),
      gracesBeforeMove = await topbarGraces(owner);
    assert.equal(await owner.locator(".bar .pb-person").count(), 4);
    assert.ok(gracesBeforeMove >= 2, "same-name signed-in actors remain separate top-bar people");
    await peopleButton(owner).click();
    let menu = owner.getByRole("menu", { name: "People" });
    await menu.waitFor();
    assert.ok((await menu.getByRole("menuitem").count()) >= 5, "all signed-in people remain in the menu");
    assert.ok((await menu.getByRole("menuitem", { name: /Grace/ }).count()) >= 3);

    await owner.keyboard.press("Escape");
    await graceA.locator('.file-row[data-path="Lab notes.md"]').click();
    await graceA.locator(".pm-doc").getByText("first sample").waitFor();
    await owner.locator('[data-path="Lab notes.md"] .file-people .away').first().waitFor();
    await peopleButton(owner).click();
    menu = owner.getByRole("menu", { name: "People" });
    await menu.getByRole("menuitem", { name: /Grace.*Lab notes\.md/ }).waitFor();
    assert.equal(await overflow(owner), overflowBeforeMove, "one actor across notes remains one top-bar person");
    assert.equal(await topbarGraces(owner), gracesBeforeMove, "opening another note does not add another person");
    const original = menu.getByRole("menuitem", { name: /Grace.*a\.md/, disabled: false });
    await original.nth(2).waitFor();
    assert.equal(await original.count(), 3);
    assert.ok((await menu.getByRole("menuitem", { name: /Grace/ }).count()) >= 4);
    await menu.getByRole("menuitem", { name: /Grace.*Lab notes\.md/ }).click();
    await owner.locator(".pm-doc").getByText("first sample").waitFor();

    await peopleButton(graceB).click();
    const gatewayMenu = graceB.getByRole("menu", { name: "People" });
    await gatewayMenu.getByRole("menuitem", { name: /Grace.*Lab notes\.md/ }).waitFor();
    await graceB.locator('[data-path="Lab notes.md"] .file-people .away').first().waitFor();
    await gatewayMenu.getByRole("menuitem", { name: /Grace.*Lab notes\.md/ }).click();
    await graceB.locator(".pm-doc").getByText("first sample").waitFor();

    // Presence groups windows by actor and document. Both other Graces
    // lose a hub-only stream, even if a sign-in tab already left one.
    for (const [i, page] of [graceA, graceC].entries()) {
      await page.evaluate(
        (id) =>
          new Promise<void>((done) => {
            const stream = new EventSource("/events?window=grace-window-disconnected-" + id);
            stream.onmessage = (event) => {
              if (JSON.parse(event.data).type === "joined") {
                stream.close();
                done();
              }
            };
          }),
        i,
      );
    }
    await peopleButton(graceB).click();
    const disconnected = gatewayMenu.getByRole("menuitem", {
      name: /Grace.*Disconnected since .*In the hub/,
      disabled: true,
    });
    await disconnected.nth(1).waitFor();
    assert.equal(await disconnected.count(), 2);
    assert.equal(await disconnected.nth(0).isVisible(), true);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("the desktop example offer retries open without reinstalling, while a gateway guest has no install command", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await setup();
  let installs = 0,
    opens = 0;
  try {
    const page = await (await t.browser.newContext()).newPage();
    page.on("pageerror", (error) => t.errors.push(String(error)));
    const offered = {
      app: "malachite",
      id: "malachite/tank-lab",
      kind: "malachite",
      name: "Tank Lab",
      description: "A sample project",
      path: null,
      source: "index",
      package: "tank-tools",
      version: "0.4.0",
      index: "paperboatlab",
      install: "paperboat package install tank-tools",
    };
    await page.route("**/api/examples", (route) => route.fulfill({ json: [offered] }));
    await page.route("**/api/examples/plan", (route) => route.fulfill({ json: { addons: [] } }));
    await page.route("**/api/examples/install", async (route) => {
      installs++;
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.fulfill({ json: [{ ...offered, path: "/tmp/tank-lab", source: "package" }] });
    });
    await page.route("**/api/examples/open", async (route) => {
      opens++;
      if (opens === 1) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: '{"error":"temporary open refusal"}',
        });
      } else await route.fulfill({ json: {} });
    });
    await page.goto(`${t.url}?open=a.md`);
    await page.locator(".pm-doc").getByText("beta line").waitFor();
    const choose = async () => {
      await page.keyboard.press("ControlOrMeta+k");
      const option = page.getByRole("option", { name: /Open example: Tank Lab/ });
      await option.waitFor();
      await option.click();
      const offer = page.locator(".example-offer");
      await offer.waitFor();
      return offer;
    };

    let offer = await choose();
    await offer.getByRole("button", { name: "Cancel" }).click();
    await offer.waitFor({ state: "detached" });
    assert.deepEqual([installs, opens], [0, 0], "cancel before acceptance does not install or open");

    offer = await choose();
    await offer.getByRole("button", { name: "Install and open" }).click();
    await offer.getByRole("button", { name: "Installing…" }).waitFor();
    await offer
      .getByRole("alert")
      .getByText(/Installed, but the example could not open: temporary open refusal/)
      .waitFor();
    await offer.getByRole("button", { name: "Open example" }).click();
    await offer.waitFor({ state: "detached" });
    assert.deepEqual([installs, opens], [1, 2], "retrying a failed open does not reinstall");

    const guest = await t.person("Eve");
    await guest.keyboard.press("ControlOrMeta+k");
    await guest.keyboard.type("Tank Lab");
    await guest.waitForTimeout(100);
    assert.equal(await guest.getByRole("option", { name: /Open example: Tank Lab/ }).count(), 0);
    assert.equal(installs, 1, "the gateway guest cannot start the install path");
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("a Source keystroke made alone can reach Blocks after a peer returns", {
  skip: here,
  timeout: 45000,
}, async (context) => {
  const capture = observeTyping(context);
  const t = await httpShare();
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const ada = await t.person("Ada"),
      grace = await t.person("Grace");
    await grace.goto(t.shared + "?open=a.md&mode=source");
    const locked = grace.locator('.cm-content[aria-readonly="true"]');
    await locked.waitFor();
    await grace.locator(".cm-line").nth(3).click();
    await grace.keyboard.press(END);
    const source = async () => (await grace.locator(".cm-line").allTextContents()).join("\n");
    await type(grace, " ");
    assert.equal(await source(), NOTE);

    // One word attempted over a lock transition. Only g can change the
    // blank line. Delay its submission until both people share the note again.
    await ada.locator('.file-row[data-path="Lab notes.md"]').click();
    await shows(ada, "first sample");
    await grace.locator('.cm-content:not([aria-readonly="true"])').waitFor();
    await grace.route("**/api/live/steps", async (r) => {
      await wait;
      await r.continue();
    });
    const sending = grace.waitForRequest("**/api/live/steps");
    await type(grace, "g");
    const request = await sending;
    const expected = NOTE.replace("alpha line\n\nmiddle line", "alpha line\ng\nmiddle line");
    assert.equal(await source(), expected);
    await ada.locator('.file-row[data-path="a.md"]').click();
    await shows(ada, "middle line");
    await locked.waitFor();
    await type(grace, "race1;");
    assert.equal(await source(), expected);
    assert.equal(fs.readFileSync(t.file, "utf8"), NOTE);
    release();
    await waitForFile(t.file, expected);
    await ada
      .locator(".pm-doc")
      .getByText(/alpha line\s*g\s*middle line/)
      .waitFor();
    const model = await ada
      .locator(".pm-doc")
      .evaluate((root) =>
        (root as Element & { pmViewDesc?: { node: import("prosemirror-model").Node } }).pmViewDesc?.node.toJSON(),
      );
    assert.deepEqual(model, JSON.parse(JSON.stringify(parse(expected).toJSON())));
    const { batches } = capture.snapshot(expected);
    assert.equal(batches.length, 1);
    const [{ scope, batch, result }] = batches;
    assert.equal(scope.window, request.postDataJSON().window);
    assert.deepEqual([batch.version, result.version], [0, 3]);
    assert.deepEqual(batch.steps, request.postDataJSON().steps);
    assert.equal(await source(), expected);
    await grace.reload();
    await locked.waitFor();
    assert.equal(await source(), expected);
    assert.deepEqual(t.errors, []);
  } finally {
    release();
    await t.close();
  }
});

test("a read-only source window catches up after losing the final steps and save on an open stream", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await httpShare();
  try {
    const ada = await t.person("Ada"),
      grace = await t.person("Grace");
    await grace.addInitScript(() => {
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          this.addEventListener("message", (e) => {
            const event = JSON.parse(e.data),
              data = document.documentElement.dataset;
            if (event.type === "joined") data.joins = String(Number(data.joins ?? 0) + 1);
            if (data.drop && event.path === "a.md") {
              if (event.type === "live-steps") data.missed = "steps";
              if (event.type === "live-saved" && data.missed) data.missed = "saved";
              e.stopImmediatePropagation();
            }
          });
        }
      };
    });
    await grace.goto(t.shared + "?open=a.md&mode=source");
    const source = grace.locator('.note .cm-content[aria-readonly="true"]');
    await source.getByText("beta line").waitFor();
    await grace.evaluate(() => (document.documentElement.dataset.drop = "yes"));
    await at(ada, "alpha line");
    await ada.keyboard.insertText(" final");
    await grace.locator('html[data-missed="saved"]').waitFor({ timeout: 5000 });
    assert.equal(await source.getByText("alpha line final").count(), 0);
    await grace.evaluate(() => delete document.documentElement.dataset.drop);
    await source.getByText("alpha line final").waitFor({ timeout: 5000 });
    assert.equal((await source.locator(".cm-line").allTextContents()).join("\n"), fs.readFileSync(t.file, "utf8"));
    assert.equal(await grace.locator("html").getAttribute("data-joins"), "1");
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("offline typing stays in the note while blocks are closed, then rejoins the other window", {
  skip: here,
  timeout: 60000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada"),
      b = await t.person("Grace");
    await a.locator(".bar .pb-person.here", { hasText: "G" }).waitFor();
    await at(b, "beta line");
    await b.context().setOffline(true);
    await b.locator(".pm-code.pm-closed .pm-lang[readonly]").waitFor();
    await b.locator(".live-offline").waitFor();
    await type(b, " offline");
    await b.locator(".crumb").getByText("not sent").waitFor();
    await shows(b, "beta line offline");
    await at(a, "alpha line");
    await type(a, " online");
    await b.context().setOffline(false);
    for (const p of [a, b]) {
      await shows(p, "beta line offline");
      await shows(p, "alpha line online");
    }
    await b.locator(".crumb").getByText("saved", { exact: true }).waitFor();
    assert.equal(await b.locator(".pm-closed").count(), 0);
    await waitForFile(t.file, (s) => s.includes("offline") && s.includes("online"));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("what isn't theirs to do is hidden or says why, at the cell too; copying works over plain http", {
  skip: here,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  try {
    const a = await t.person("Ada");
    // the cells
    const cells = a.locator(".nocell");
    await cells.nth(1).waitFor();
    assert.equal(await cells.count(), 2, "the snippet's and the run card's");
    assert.match((await cells.first().textContent())!, /doesn't run from this computer/);
    assert.match((await cells.first().getAttribute("title"))!, /only on the computer that shares this hub/);
    assert.equal(await a.getByRole("button", { name: /^(Run|Rerun)\b/ }).count(), 0);
    // the bar: the hub by its name, no other hub, no runtimes
    const bar = a.locator("header.bar");
    assert.match((await bar.textContent())!, /lab/);
    const well = bar.locator(".ws-well");
    assert.equal(await well.count(), 1, "a shared guest has the Files control for its current hub");
    assert.equal(await well.getAttribute("aria-label"), "Files");
    assert.equal(await well.getAttribute("aria-haspopup"), null, "it does not open the host workspace menu");
    assert.equal(await bar.getByRole("button", { name: /Runtimes/ }).count(), 0);
    // Ctrl K: nothing that is refused; a command that can't run says why
    await a.keyboard.press(`${MOD}+k`);
    const list = a.locator("#pb-search-list");
    await list.waitFor();
    const all = (await list.locator("[id^=pb-search-]").allTextContents()).join("\n");
    for (const no of [
      /Open file…/,
      /Open folder/,
      /Open a hub/,
      /Close hub/,
      /Save as/,
      /template/,
      /Make a package/,
      /Manage runtimes/,
      /as a site/,
      /Switch app/,
    ])
      assert.doesNotMatch(all, no);
    for (const yes of [/New note/, /Export note as HTML/, /Show the trash/]) assert.match(all, yes);
    await a.keyboard.type("Run all cells");
    await list.getByText("Run all cells").waitFor();
    await list.locator('[title*="only on the computer that shares this hub"]').waitFor();
    await a.keyboard.press("Escape");
    // a file's menu
    await a.getByRole("treeitem", { name: /^page\.html/ }).click({ button: "right" });
    const menu = a.getByRole("menu").last();
    await menu.getByText("Copy path").waitFor();
    const items = (await menu.textContent())!;
    assert.doesNotMatch(items, /Reveal|Open in|package/);
    // copying, with no navigator.clipboard of the browser's
    await menu.getByText("Copy path").click();
    await a.getByText("Path copied").waitFor();
    await a.locator(".pm-doc").getByText("alpha line").click();
    await a.keyboard.press(END);
    await a.keyboard.press(`${MOD}+v`);
    await waitForFile(t.file, (s) => s.includes("alpha linepage.html"), 10_000);
    // the theme is theirs, kept in their browser and not in the computer's settings
    await a.keyboard.press(`${MOD}+,`);
    const settings = a.getByRole("dialog", { name: /Settings/ });
    await settings.waitFor();
    assert.equal(
      await settings
        .getByRole("tab", { name: "Hub" })
        .or(settings.getByText("Hub", { exact: true }))
        .count(),
      0,
    );
    await a.keyboard.press("Escape");
    const before = await a.evaluate(() => document.documentElement.dataset.theme);
    await a.evaluate(() => localStorage.setItem("malachite.guest.settings", '{"theme":"dark","rev":9}'));
    await a.reload();
    await a.locator('html[data-theme="dark"]').waitFor({ state: "attached" });
    assert.notEqual(before, "dark");
    assert.deepEqual([t.errors, t.refused], [[], []], "the page asks for nothing it is refused");
    // Malachite reader too
    await a.goto(`${t.shared}reader/?page=a`);
    await a.getByText("alpha linepage.html").first().waitFor();
    assert.deepEqual([t.errors, t.refused], [[], []]);
  } finally {
    await t.close();
  }
});

test("who edited shows in Versions and in History, and a name is only text there", {
  skip: here,
  timeout: 60_000,
}, async () => {
  const t = await setup();
  try {
    const odd = 'Ada &lt;img src=x onerror="alert(1)"&gt; B';
    const a = await t.person(odd),
      b = await t.person("Grace");
    await at(a, "alpha line");
    await type(a, " from A");
    await shows(b, "alpha line from A");
    await at(b, "beta line");
    await type(b, " from B");
    await shows(a, "beta line from B");
    for (const url of [t.shared, t.url]) {
      const page = await (url === t.url ? await t.browser.newContext() : a.context()).newPage();
      await page.goto(`${url}?open=a.md`);
      await page.locator(".pm-doc").waitFor();
      const status = await page.evaluate(
        async () => (await fetch("/api/versions/checkpoint", { method: "POST", body: "{}" })).status,
      );
      assert.equal(status, 200);
      await page.reload();
      const panel = page.locator('.panel[aria-label="Links"]');
      await panel.locator(".ver em").nth(2).waitFor();
      assert.deepEqual((await panel.locator(".ver em").allTextContents()).slice(0, 2), ["Grace", odd]);
      assert.deepEqual([...new Set(await panel.locator(".lev em").allTextContents())], ["Grace", odd]);
      assert.equal(await panel.locator("img").count(), 0);
      // the whole hub is restored only on the computer that shares it, and others read why
      await panel.getByRole("radio", { name: "Whole hub" }).click();
      const restore = panel.locator(".ver").getByRole("button", { name: "Restore" }).first(),
        why = panel.getByText("The whole hub is restored only on the computer that shares it.");
      await (url === t.url ? restore : why).waitFor();
      assert.equal(await restore.isDisabled(), url !== t.url);
      assert.equal(await why.count(), url === t.url ? 0 : 1);
      await panel.getByRole("radio", { name: "This note" }).click();
      await why.waitFor({ state: "detached" });
      assert.equal(await restore.isDisabled(), false);
      await page.close();
    }
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

for (const fault of ["file", "folder", "full disk"]) {
  test(`a failed live save survives joining and reloading, then clears in both windows: ${fault}`, {
    skip: here || (fault === "folder" && process.getuid?.() === 0 && "root can still write the folder"),
    timeout: 60_000,
  }, async () => {
    const t = await setup();
    const rename = fs.renameSync;
    const repair = () => {
      fs.renameSync = rename;
      fs.chmodSync(t.hub, 0o755);
      if (fs.existsSync(t.file)) fs.chmodSync(t.file, 0o644);
    };
    try {
      const a = await t.person("Ada");
      const old = NOTE.replace("middle line", "middle line OLD");
      await at(a, "middle line");
      await type(a, " OLD");
      await waitForFile(t.file, old);
      await a.reload(); // Versions now has a restore target
      await shows(a, "middle line OLD");
      if (fault === "file") fs.chmodSync(t.file, 0o444);
      else if (fault === "folder") fs.chmodSync(t.hub, 0o555);
      else
        fs.renameSync = (from, to) => {
          if (to === t.file)
            throw Object.assign(new Error("No space left on device"), { code: "ENOSPC", syscall: "rename" });
          rename(from, to);
        };
      const held = async (page: Page) => {
        await shows(page, "alpha line PENDING");
        const head = page.locator(".crumb").getByText("not saved", { exact: true });
        await head.waitFor({ timeout: 8000 });
        const why = (await head.getAttribute("title")) ?? "";
        assert.match(why, fault === "file" ? /read-only/ : fault === "folder" ? /permission/ : /disk is full/);
        assert.equal(fs.readFileSync(t.file, "utf8"), old);
        return why;
      };
      await at(a, "alpha line");
      await type(a, " PENDING");
      const why = await held(a);
      const b = await t.person("Grace");
      assert.equal(await held(b), why);
      await b.reload();
      assert.equal(await held(b), why);
      // Grace didn't type anything. Her Save and Delete must still check the pending text.
      const refused = async (page: Page, act: () => Promise<void>) => {
        const answer = page.waitForResponse("**/api/live/save", { timeout: 5000 });
        await act();
        const response = await answer;
        const { session, epoch, version } = response.request().postDataJSON();
        assert.ok(typeof session === "string" && session.length > 0);
        assert.ok(Number.isInteger(epoch) && epoch > 0);
        assert.ok(Number.isInteger(version) && version > 0);
        assert.deepEqual(await response.json(), { session, epoch, version, saved: false, why });
        assert.equal(await held(page), why);
        assert.equal(await page.locator(".toast.failed").count(), 1);
      };
      await refused(b, () => b.keyboard.press(`${MOD}+s`));
      await refused(a, () => a.getByRole("button", { name: "Close a", exact: true }).click());
      const file = b.locator('.file-row[data-path="a.md"]');
      await file.click();
      await refused(b, () => file.press("Delete"));
      await a.locator(".panel .ver").getByRole("button", { name: "Restore" }).first().click({ timeout: 3000 });
      const dialog = a.getByRole("dialog", { name: /^Restore a.md/ });
      await refused(a, () => dialog.getByRole("button", { name: "Restore this version" }).click());
      await a.locator(".toast.failed", { hasText: "Nothing was restored" }).waitFor();
      await dialog.getByRole("button", { name: "Cancel" }).click({ timeout: 3000 });
      await dialog.waitFor({ state: "detached" });
      // Persistence in another window also ends a pending Save changes question, without closing the note.
      await a.getByRole("menubar").getByRole("menuitem", { name: "File", exact: true }).click();
      await a.getByRole("menuitem", { name: /^Close file/ }).click();
      const question = a.getByRole("dialog", { name: /^Save changes to/ });
      await question.waitFor({ timeout: 3000 });
      repair();
      if (fault !== "folder") await b.keyboard.press(`${MOD}+s`); // otherwise the server retries on its timer
      await waitForFile(t.file, old.replace("alpha line", "alpha line PENDING"));
      await question.waitFor({ state: "detached", timeout: 3000 });
      for (const page of [a, b]) {
        await page.locator(".crumb").getByText("saved", { exact: true }).waitFor();
        await page.locator(".toast").getByText("Saved", { exact: true }).waitFor({ timeout: 3000 });
        assert.equal(await page.locator(".toast.failed").count(), 0);
        await shows(page, "alpha line PENDING");
      }
      assert.deepEqual(t.errors, []);
    } finally {
      repair();
      await t.close();
    }
  });
}

test("a restore that can't be done says why, and what is typed stays: a full disk, a read-only file", {
  skip: here,
  timeout: 90_000,
}, async () => {
  const t = await setup(),
    bin = tempDir("mlc-fullgit-"),
    full = path.join(bin, "full"),
    git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(),
    was = process.env.PATH;
  // a git that finds no room once `full` is there, as settingsFull.test.ts has it
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\nif [ -e '${full}' ]; then case "$1" in init|add|commit)\n  echo "fatal: unable to write: No space left on device" >&2; exit 128;; esac; fi\nexec '${git}' "$@"\n`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  try {
    const a = await t.person("Ada");
    await at(a, "alpha line");
    await type(a, " one");
    await waitForFile(t.file, (s) => s.includes("alpha line one"), 10_000);
    // The live write already made its version.
    const first = await a.evaluate(async () => (await fetch("/api/versions?path=a.md")).json());
    assert.equal(first.versions[0].author, "Ada");
    await a.reload();
    const restore = async () => {
      await a.locator(".panel .ver").getByRole("button", { name: "Restore" }).first().click();
      await a.getByRole("button", { name: "Restore this version" }).click();
    };
    const left = async (text: string) => {
      await shows(a, text);
      assert.match(fs.readFileSync(t.file, "utf8"), new RegExp(`^${text}$`, "m"));
      await a.keyboard.press("Escape");
      await a.getByRole("dialog").waitFor({ state: "detached" });
    };
    fs.writeFileSync(full, "");
    await at(a, "alpha line one");
    await type(a, " two");
    await restore(); // what is typed is saved first, and nothing is written over it
    await a
      .getByText(/disk is full|No space left/i)
      .first()
      .waitFor();
    await left("alpha line one two");
    fs.rmSync(full);
    // a read-only file is refused by name
    fs.chmodSync(t.file, 0o444);
    await restore();
    await a.getByText("a.md is read-only").first().waitFor();
    fs.chmodSync(t.file, 0o644);
    await left("alpha line one two");
    // and with room again it is done, and the version made meanwhile is Ada's
    await restore();
    await a.locator(".pm-doc").getByText("alpha line one").waitFor({ state: "detached" });
    const versions = await a.evaluate(async () => (await fetch("/api/versions?path=a.md")).json());
    assert.deepEqual(
      versions.versions.slice(0, 3).map((v: { author: string }) => v.author),
      ["Ada", "Ada", "Ada"],
    );
    assert.deepEqual(t.errors, []);
  } finally {
    process.env.PATH = was;
    await t.close();
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("with --share-cells the cells have their Run", { skip: here, timeout: 60_000 }, async () => {
  const t = await setup(true);
  try {
    const a = await t.person("Ada");
    await a
      .getByRole("button", { name: /^Run\b/ })
      .first()
      .waitFor();
    assert.equal(await a.locator(".nocell").count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test("Malachite started again on the computer that shares the hub: sign in again, with what was typed saved then", {
  skip: here,
  timeout: 90_000,
}, async () => {
  const t = await setup();
  let next: ReturnType<typeof serve> | undefined;
  try {
    const a = await t.person("Ada"),
      port = Number(new URL(t.url).port);
    await at(a, "alpha line");
    await a.keyboard.insertText(" typed late");
    const closed = new Promise((r) => t.server.close(r));
    t.server.closeAllConnections();
    await closed;
    await a.locator(".live-offline").waitFor({ timeout: 10_000 });
    assert.ok(!fs.readFileSync(t.file, "utf8").includes("typed late"));
    next = serve(t.hub, port, new Control(path.join(path.dirname(t.hub), "none.sock"), false), undefined, {
      share: t.share!.to,
    });
    await new Promise((r) => next!.server.once("listening", r));
    await next.share!.listen(port);
    const gone = a.getByRole("dialog", { name: "Sign in again" });
    await gone.waitFor({ timeout: 10_000 });
    assert.match(await gone.getByRole("textbox").inputValue(), /alpha line typed late/);
    const [tab] = await Promise.all([
      a.context().waitForEvent("page"),
      gone.getByRole("button", { name: /new tab/ }).click(),
    ]);
    await tab.getByLabel("Your name").fill("Ada");
    await tab.getByLabel("Code").fill(readCode(t.hub)!);
    await tab.getByRole("button", { name: "Open the hub" }).click();
    await gone.waitFor({ state: "detached", timeout: 10_000 });
    await waitForFile(t.file, (s) => s.includes("alpha line typed late"), 10_000);
    await tab.close();
    await type(a, " and on"); // without a click, after one dialog and another
    await waitForFile(t.file, (s) => s.includes("typed late and on"), 10_000);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.browser.close();
    if (next) {
      const closed = new Promise((r) => next!.server.close(r));
      next.server.closeAllConnections();
      await closed;
    }
    await t.close();
  }
});

test("a new code signs everybody out: what is typed stays, and is saved once signed in again", {
  skip: here,
  timeout: 90_000,
}, async () => {
  const t = await httpShare();
  try {
    // Without an event stream Grace learns of the sign-out on joining the note.
    // Hold that request until she has typed so the dialog can't interrupt her keystrokes.
    const deaf = await t.person("Grace");
    await deaf.route("**/events?*", (r) => r.fulfill({ status: 401, json: { error: "sign in first" } }));
    let allowJoin = () => {};
    const join = new Promise<void>((done) => (allowJoin = done));
    await deaf.route("**/api/live/join", async (r) => {
      await join;
      await r.continue();
    });
    await deaf.reload();
    await shows(deaf, "alpha line");
    const a = await t.person("Ada");
    // Ada's save is on its way when the new code comes
    let coded = () => {};
    const code = new Promise<void>((done) => (coded = done));
    await a.route("**/api/live/steps", async (r) => {
      if (r.request().method() === "POST") await code;
      await r.continue();
    });
    await at(a, "alpha line");
    await type(a, " typed late");
    newCode(t.hub);
    coded();
    const again = { name: "Sign in again" };
    await at(deaf, "middle line");
    await type(deaf, " unheard");
    allowJoin();
    await deaf.getByRole("dialog", again).waitFor({ timeout: 10_000 });
    await shows(deaf, "middle line unheard");
    const gone = a.getByRole("dialog", again);
    await gone.waitFor({ timeout: 10_000 });
    await gone.getByRole("button", { name: "Try now" }).click();
    await gone.getByRole("alert").waitFor();
    assert.match(await gone.getByRole("textbox").inputValue(), /alpha line typed late/);
    assert.ok(!fs.readFileSync(t.file, "utf8").includes("typed late"));
    const [tab] = await Promise.all([
      a.context().waitForEvent("page"),
      gone.getByRole("button", { name: /new tab/ }).click(),
    ]);
    await tab.getByLabel("Your name").fill("Ada");
    await tab.getByLabel("Code").fill(readCode(t.hub)!);
    await tab.getByRole("button", { name: "Open the hub" }).click();
    await tab.locator("header.bar").waitFor();
    // the page that waited goes on by itself
    await gone.waitFor({ state: "detached", timeout: 10_000 });
    await waitForFile(t.file, (s) => s.includes("alpha line typed late"), 10_000);
    await tab.close();
    fs.writeFileSync(t.file, fs.readFileSync(t.file, "utf8").replace("beta line", "beta line since"));
    await shows(a, "beta line since");
    await at(a, "alpha line typed late");
    await type(a, " and on");
    await waitForFile(t.file, (s) => s.includes("typed late and on"), 10_000);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});
