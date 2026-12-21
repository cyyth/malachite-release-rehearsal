// Live editing of a note in a hub shared with others (server/live.ts, server/routes/liveRoutes.ts, server/edits.ts):
// what one window types shows in the others as it is typed, the server puts the changes in order and is the only one
// that writes the file, each person's words are a version of their own, and who is here. The other computers are
// 127.0.0.2, another address of this one; 127.0.0.1 is the computer that shares the hub.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { once } from "node:events";
import WebSocket from "ws";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { Fragment, type Node, Slice } from "prosemirror-model";
import { ReplaceStep, Step } from "prosemirror-transform";
import { Control } from "../server/control.ts";
import { Edits } from "../server/edits.ts";
import type { Version } from "../server/history.ts";
import { History } from "../server/history.ts";
import { Hub } from "../server/hub.ts";
import { Live, type LiveTimes } from "../server/live.ts";
import { serve } from "../server/main.ts";
import { cliIdle } from "../server/paperboatCli.ts";
import { newCode, readCode } from "../server/shareCode.ts";
import type { Who } from "../server/who.ts";
import { parse, schema, serialize } from "../shared/noteDocument.ts";
import type { Presence } from "../shared/types.ts";
import { makeHub, tempDir } from "./browser.ts";
import { fullGit, standInCli } from "./standIn.ts";

const THERE = "127.0.0.2";
const skip = process.platform !== "linux" && "only Linux has 127.0.0.2 without being asked for it";
const tmp = tempDir("mlc-live-"),
  home = path.join(tmp, "home");
const was = { ...process.env };
before(() => {
  Object.assign(process.env, {
    PAPERBOAT_HOME: home,
    XDG_CONFIG_HOME: path.join(tmp, "config"),
    PAPERBOAT_BIN: standInCli(tmp, [], home),
  });
});
after(async () => {
  await cliIdle();
  process.env = was;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const NOTE = "# Pump\n\none\n\ntwo\n\nthree\n";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 6000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await sleep(25);
  assert.ok(ok(), "waited for something that didn't come");
};
const withoutActor = (person: Presence) => {
  const copy = { ...person };
  delete copy.actor;
  return copy;
};

// ── the changes a window makes, as the page sends them ──

const place = (doc: Node, word: string, after: boolean) => {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at >= 0 || !node.isText || !node.text!.includes(word)) return;
    at = pos + node.text!.indexOf(word) + (after ? word.length : 0);
  });
  assert.ok(at >= 0, `"${word}" is in the note`);
  return at;
};
/** The step that types `add` right after `word` (`after` false: right before it), in the note `text`. */
const type = (text: string, word: string, add: string, after = true) => {
  const at = place(parse(text), word, after);
  return new ReplaceStep(at, at, new Slice(Fragment.from(schema.text(add)), 0, 0)).toJSON();
};
/** The step that deletes the whole block whose text is `word`. */
const drop = (text: string, word: string) => {
  const doc = parse(text);
  let from = -1,
    to = -1;
  doc.forEach((node, offset) => {
    if (node.textContent === word) [from, to] = [offset, offset + node.nodeSize];
  });
  assert.ok(from >= 0, `the block "${word}" is in the note`);
  return new ReplaceStep(from, to, Slice.empty).toJSON();
};
/** The note as it is once `steps` are made on `text`. */
const withSteps = (text: string, steps: unknown[]) => {
  let doc = parse(text);
  for (const s of steps) doc = Step.fromJSON(schema, s).apply(doc).doc!;
  return serialize(doc);
};

// ── a shared hub, and windows of it ──

type Heard = Record<string, any>;
let n = 0;
async function shared(live: LiveTimes = {}, people?: string[]) {
  const id = `h_live${++n}`,
    root = makeHub(path.join(tmp, `hub${n}`), { id, name: `lab ${n}` });
  fs.appendFileSync(path.join(root, ".paperboat/hub.toml"), 'author = "Owner"\n');
  if (people) fs.writeFileSync(path.join(root, ".paperboat", "people.json"), JSON.stringify(people));
  for (const [f, text] of [
    ["a.md", NOTE],
    ["b.md", "# B\n\nsecond\n"],
    ["s.jl", "x = 1\n"],
  ] as const)
    fs.writeFileSync(path.join(root, f), text);
  const times = { writeMs: 30, ...live },
    timers: (NodeJS.Timeout | undefined)[] = [];
  const app = serve(root, 0, new Control(path.join(tmp, "none.sock"), false), undefined, {
    historyIdleMs: 3600_000,
    share: { at: [{ ip: THERE, name: THERE }], cells: false },
    live: times,
  });
  await new Promise((r) => app.server.once("listening", r));
  const port = (app.server.address() as { port: number }).port;
  await app.share!.listen(port);
  const raw = (origin: string, cookie: string | undefined, method: string, url: string, body?: unknown) =>
    fetch(origin + url, {
      method,
      headers: { origin, ...(cookie ? { cookie } : {}) },
      ...(method === "GET" ? {} : { body: body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body ?? {}) }),
    });
  const signIn = async (name: string) => {
    const origin = `http://${THERE}:${port}`,
      r = await fetch(`${origin}/share/sign-in`, {
        method: "POST",
        headers: { origin },
        body: new URLSearchParams({ name, code: readCode(root)! }),
        redirect: "manual",
      });
    assert.equal(r.status, 303);
    return r.headers.get("set-cookie")!.split(";")[0];
  };
  /** A window: its own event stream (`/events?window=`), and the live requests it makes. `own`: the hub's author's. */
  const window = async (name: string, id: string, o: { own?: boolean; cookie?: string; beat?: boolean } = {}) => {
    const host = o.own ? "127.0.0.1" : THERE,
      origin = `http://${host}:${port}`,
      cookie = o.own ? undefined : (o.cookie ?? (await signIn(name)));
    const heard: Heard[] = [];
    let ended = false,
      rest = "",
      req: http.ClientRequest | undefined;
    await new Promise<void>((ok, no) => {
      req = http.get(
        {
          host,
          port,
          path: `/events?window=${id}`,
          headers: { host: `${host}:${port}`, ...(cookie ? { cookie } : {}) },
          agent: false,
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.setEncoding("utf8").on("data", (d: string) => {
            rest += d;
            for (let cut = rest.indexOf("\n\n"); cut >= 0; cut = rest.indexOf("\n\n")) {
              for (const line of rest.slice(0, cut).split("\n"))
                if (line.startsWith("data: ")) heard.push(JSON.parse(line.slice(6)));
              rest = rest.slice(cut + 2);
            }
            ok();
          });
          res.on("close", () => (ended = true));
          res.on("error", () => {});
        },
      );
      req.on("error", no);
    });
    const post = async (route: string, body: Record<string, unknown> = {}) => {
      const r = await raw(origin, cookie, "POST", `/api/live/${route}`, { window: id, ...body });
      return { status: r.status, json: (await r.json().catch(() => null)) as any };
    };
    // it answers the server's alive for as long as the test wants it there
    const timer =
      o.beat === false
        ? undefined
        : setInterval(() => void post("here").catch(() => {}), Math.max(50, (times.lostMs ?? 30_000) / 4)).unref();
    timers.push(timer);
    return {
      id,
      cookie,
      post,
      ended: () => ended,
      of: (type: string) => heard.filter((e) => e.type === type),
      who: () => (heard.filter((e) => e.type === "who").at(-1)?.people ?? []) as Presence[],
      join: (p: string) => post("join", { path: p }),
      steps: (p: string, epoch: number, version: number, steps: unknown[]) =>
        post("steps", { path: p, epoch, version, steps }),
      close: () => {
        clearInterval(timer);
        req?.destroy();
      },
    };
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GIT_DIR: path.join(home, "hubs", id, "git"), GIT_WORK_TREE: root },
    });
  return {
    root,
    port,
    app,
    git,
    raw,
    signIn,
    window,
    there: `http://${THERE}:${port}`,
    /** A request from the computer that shares the hub. */
    own: (method: string, url: string, body?: unknown) => raw(`http://127.0.0.1:${port}`, undefined, method, url, body),
    text: (p = "a.md") => fs.readFileSync(path.join(root, p), "utf8"),
    /** The note's versions, oldest first. */
    versions: async () =>
      (
        (await (await raw(`http://127.0.0.1:${port}`, undefined, "GET", "/api/versions?path=a.md")).json())
          .versions as Version[]
      ).reverse(),
    at: (v: Version) => git("show", `${v.id}:a.md`),
    /** Each line of the note with its author, as Git says. */
    blame: () =>
      [...git("blame", "--line-porcelain", "HEAD", "--", "a.md").matchAll(/^author (.*)\n(?:[^\t].*\n)*\t(.*)$/gm)]
        .filter((m) => m[2])
        .map((m) => `${m[1]}: ${m[2]}`),
    close: async () => {
      for (const t of timers) clearInterval(t);
      app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    },
  };
}

test("presence is ephemeral and scoped to the signed-in window's current note and version", {
  skip,
  timeout: 15000,
}, async () => {
  const t = await shared();
  const links: WebSocket[] = [];
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    const join = { path: "a.md", scoped: true };
    const { session } = (await ada.post("join", join)).json;
    await bo.post("join", join);
    const before = await t.versions();
    for (const w of [ada, bo]) {
      const ws = new WebSocket(t.there.replace("http:", "ws:") + "/api/live/socket?window=" + w.id, {
        headers: { cookie: w.cookie!, origin: t.there },
      });
      links.push(ws);
      await once(ws, "open");
    }
    const [sender, recipient] = links;
    const events: Heard[] = [];
    recipient.on("message", (raw) => {
      const { event } = JSON.parse(String(raw));
      if (event?.type === "live-presence") events.push(event);
    });
    const data = { selection: { head: 4, anchor: 2 }, pointer: { pos: 6 } };
    const send = (changes: Heard = {}) =>
      sender.send(
        JSON.stringify({
          type: "presence",
          body: { ...data, path: "a.md", session, epoch: 1, version: 0, ...changes },
        }),
      );
    for (const invalid of [
      { path: "b.md" },
      { session: "stale" },
      { epoch: 2 },
      { version: 1 },
      { pointer: { pos: 5000 } },
    ])
      send(invalid);
    send({ name: "Bo", by: bo.id, color: 999, pointer: { pos: 6, secret: "extra" } });
    await until(() => events.length > 0);
    assert.deepEqual(
      events.map((e) => e.value),
      [data],
    );
    assert.equal(events[0].by, ada.id);
    assert.equal(events[0].name, "Ada");
    assert.notEqual(events[0].color, 999);
    await ada.post("join", { path: "b.md", scoped: true });
    await until(() => events.length === 2);
    assert.equal(events[1].value, null);
    // Keep the old note joined for pending edits. It can no longer publish.
    send({ pointer: { pos: 1 } });
    // A reply on this same socket is a barrier for the previous frame.
    const response = once(sender, "message");
    sender.send(JSON.stringify({ type: "request", id: "1", route: "steps", body: { window: bo.id, path: "a.md" } }));
    assert.equal(JSON.parse(String((await response)[0])).status, 403);
    await ada.post("join", join);
    send();
    await until(() => events.length >= 3);
    sender.terminate();
    await until(() => events.at(-1)?.value === null);
    assert.deepEqual(
      events.map((e) => e.value),
      [data, null, data, null],
    );
    assert.deepEqual(bo.of("live-presence"), []);
    assert.equal(t.text(), NOTE);
    assert.deepEqual(await t.versions(), before);
  } finally {
    for (const ws of links) ws.terminate();
    await t.close();
  }
});

test("socket edits require the signed-in stream, writable note and current session for each batch", {
  skip,
  timeout: 15000,
}, async () => {
  const t = await shared();
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    const url = t.there.replace("http:", "ws:") + "/api/live/socket?window=" + ada.id;
    const connect = (cookie: string, origin = t.there) => new WebSocket(url, { headers: { cookie, origin } });
    await assert.rejects(once(connect(""), "open"));
    await assert.rejects(once(connect(bo.cookie!), "open"));
    await assert.rejects(once(connect(ada.cookie!, "http://other.invalid"), "open"));
    const { session } = (await ada.post("join", { path: "a.md", scoped: true })).json;
    const ws = connect(ada.cookie!);
    await once(ws, "open");
    const batch = {
      window: ada.id,
      path: "a.md",
      session,
      epoch: 1,
      version: 0,
      batch: "one",
      steps: [type(NOTE, "one", " edited")],
    };
    const send = async (changes: Record<string, unknown>) => {
      const response = once(ws, "message");
      ws.send(JSON.stringify({ type: "request", id: "1", route: "steps", body: { ...batch, ...changes } }));
      return JSON.parse(String((await response)[0]));
    };
    assert.equal((await send({ window: bo.id })).status, 403);
    assert.equal((await send({ path: ".hidden.md" })).status, 403);
    assert.equal((await send({ path: "b.md" })).status, 409);
    assert.equal((await send({ session: "old" })).status, 409);
    assert.equal(t.text(), NOTE);
    assert.deepEqual((await send({})).body, { version: 1 });
    assert.deepEqual((await send({})).body, { version: 1 });
    await until(() => t.text() === NOTE.replace("one", "one edited"));
    newCode(t.root);
    const closed = once(ws, "close");
    ws.send(JSON.stringify({ type: "request", id: "2", route: "steps", body: { ...batch, version: 1, batch: "two" } }));
    await closed;
    assert.equal(t.text(), NOTE.replace("one", "one edited"));
  } finally {
    await t.close();
  }
});

test("two windows in one note: each change is taken once, in the order the server took it; the others hear it; the server writes the file", {
  skip,
}, async () => {
  const t = await shared();
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      cy = await t.window("Cy", "cy-window-1");
    const a = await ada.join("a.md"),
      b = await bo.join("a.md");
    assert.ok(a.json.session);
    assert.deepEqual(a, {
      status: 200,
      json: { session: a.json.session, saved: true, epoch: 1, version: 0, text: NOTE, sealed: false },
    });
    assert.deepEqual(b, a);
    const s1 = type(NOTE, "one", " by Ada");
    assert.deepEqual(await ada.steps("a.md", 1, 0, [s1]), { status: 200, json: { version: 1 } });
    await until(() => bo.of("live-steps").length === 1);
    assert.deepEqual(bo.of("live-steps")[0], {
      type: "live-steps",
      path: "a.md",
      epoch: 1,
      from: 1,
      version: 1,
      steps: [s1],
      by: ada.id,
    });
    // Bo's change, made before Ada's came: it isn't taken. He is told what he missed, the same each time.
    const s2 = type(NOTE, "two", " by Bo"),
      behind = { status: 409, json: { version: 1, steps: [{ version: 1, step: s1, by: ada.id }] } };
    assert.deepEqual(await bo.steps("a.md", 1, 0, [s2]), behind);
    assert.deepEqual(await bo.steps("a.md", 1, 0, [s2]), behind);
    // made on what the server has: taken, after Ada's
    assert.deepEqual(await bo.steps("a.md", 1, 1, [type(withSteps(NOTE, [s1]), "two", " by Bo")]), {
      status: 200,
      json: { version: 2 },
    });
    await until(
      () =>
        ada.of("live-steps").length === 1 &&
        ada.of("live-saved").at(-1)?.version === 2 &&
        bo.of("live-saved").at(-1)?.version === 2,
    );
    assert.equal(ada.of("live-steps")[0].by, bo.id);
    const saved = { type: "live-saved", path: "a.md", epoch: 1, version: 2 };
    assert.deepEqual([ada.of("live-saved").at(-1), bo.of("live-saved").at(-1)], [saved, saved]);
    assert.equal(t.text(), "# Pump\n\none by Ada\n\ntwo by Bo\n\nthree\n");
    // a window that hasn't the note open hears nothing of it
    await sleep(100);
    assert.deepEqual([cy.of("live-steps"), cy.of("live-saved")], [[], []]);
    // a version each, with only their lines
    const [first, ...rest] = await t.versions();
    assert.equal(t.at(first), NOTE);
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [
        ["Ada", "# Pump\n\none by Ada\n\ntwo\n\nthree\n"],
        ["Bo", "# Pump\n\none by Ada\n\ntwo by Bo\n\nthree\n"],
      ],
    );
    assert.deepEqual(t.blame(), ["Owner: # Pump", "Ada: one by Ada", "Bo: two by Bo", "Owner: three"]);
  } finally {
    await t.close();
  }
});

test("two changes made on the same version at once: the one the server took first comes first, the other is told what it missed", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " by Ada"),
      s2 = type(NOTE, "one", " by Bo");
    const [x, y] = await Promise.all([ada.steps("a.md", 1, 0, [s1]), bo.steps("a.md", 1, 0, [s2])]);
    const first = x.status === 200 ? x : y,
      second = x.status === 200 ? y : x;
    assert.equal(first.status, 200);
    assert.deepEqual(second, { status: 409, json: { version: 1, steps: [{ version: 1, step: s1, by: ada.id }] } });
    // no step with nothing in it: nothing is taken, and the version stays
    assert.deepEqual(await bo.steps("a.md", 1, 1, []), { status: 200, json: { version: 1 } });
    assert.deepEqual(await bo.steps("a.md", 1, 2, []), {
      status: 400,
      json: { error: "the steps", id: "malachite.msg.bad-request" },
    });
  } finally {
    await t.close();
  }
});

test("two people in one line: the first one's words are a version before the second's", { skip }, async () => {
  const t = await shared();
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " Ada");
    await ada.steps("a.md", 1, 0, [s1]);
    await bo.steps("a.md", 1, 1, [type(withSteps(NOTE, [s1]), "Ada", " Bo")]);
    await until(() => ada.of("live-saved").length === 1);
    assert.equal(t.text(), "# Pump\n\none Ada Bo\n\ntwo\n\nthree\n");
    const [, ...rest] = await t.versions();
    assert.deepEqual(
      rest.map((v) => [v.author, /one.*/.exec(t.at(v))![0]]),
      [
        ["Ada", "one Ada"],
        ["Bo", "one Ada Bo"],
      ],
    );
    assert.deepEqual(t.blame().slice(0, 2), ["Owner: # Pump", "Bo: one Ada Bo"]);
  } finally {
    await t.close();
  }
});

test("a paragraph one person deletes while another types in it goes, with their words; the version before keeps them", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    // Bo types in "two", Ada deletes the paragraph: both changes are made on the same version
    const typed = type(NOTE, "two", " hello"),
      mine = withSteps(NOTE, [typed]),
      gone = drop(NOTE, "two");
    assert.deepEqual((await ada.steps("a.md", 1, 0, [gone])).json, { version: 1 });
    assert.deepEqual((await bo.steps("a.md", 1, 0, [typed])).json.steps, [{ version: 1, step: gone, by: ada.id }]);
    // Bo's words can't be put on the note any more: he keeps them, and they wait before Ada's part
    assert.deepEqual((await bo.post("keep", { path: "a.md", version: 0, text: mine })).json, { kept: true });
    // nobody may keep words for a note they haven't open
    const cy = await t.window("Cy", "cy-window-1");
    assert.equal((await cy.post("keep", { path: "a.md", version: 0, text: mine })).status, 409);
    await ada.post("leave", { path: "a.md" });
    await bo.post("leave", { path: "a.md" });
    assert.equal(t.text(), "# Pump\n\none\n\nthree\n");
    const [first, ...rest] = await t.versions();
    assert.equal(t.at(first), NOTE);
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [
        ["Bo", mine],
        ["Ada", "# Pump\n\none\n\nthree\n"],
      ],
    );
  } finally {
    await t.close();
  }
});

test("a keep before a pending deletion is retrievable at the reply, even when the note cannot be written", {
  skip: skip || (process.getuid?.() === 0 && "root can still write the folder"),
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const owner = await t.window("Owner", "owner-window-1", { own: true }),
      peer = await t.window("Ada", "ada-window-1"),
      path = "a.md",
      { session } = (await owner.post("join", { path, scoped: true })).json,
      typed = type(NOTE, "two", " draft"),
      text = withSteps(NOTE, [typed]),
      keep = () => owner.post("keep", { path, session, version: 0, text });
    await peer.join(path);
    fs.chmodSync(t.root, 0o555);
    assert.deepEqual((await peer.steps(path, 1, 0, [drop(NOTE, "two")])).json, { version: 1 });
    assert.equal((await owner.post("steps", { path, session, epoch: 1, version: 0, steps: [typed] })).status, 409);
    assert.deepEqual(await keep(), { status: 200, json: { kept: true } });
    const recovery = (await t.versions()).find((v) => t.at(v) === text);
    assert.ok(recovery);
    assert.equal(recovery.author, "Owner");
    const diff = await t.own("GET", `/api/version-diff?path=a.md&id=${recovery.id}`);
    assert.equal((await diff.json()).before, text);
    assert.equal((await owner.post("save", { path, session, epoch: 1, version: 1 })).json.saved, false);
    assert.equal((await owner.post("leave", { path, session, epoch: 1, version: 1, flush: true })).json.saved, false);
    assert.equal(t.text(), NOTE);
    fs.chmodSync(t.root, 0o755);
    await t.own("POST", "/api/versions/checkpoint", {});
    assert.equal((await keep()).json.kept, true);
    assert.equal((await owner.post("save", { path, session, epoch: 1, version: 1 })).json.saved, true);
    assert.equal(t.text(), "# Pump\n\none\n\nthree\n");
    assert.deepEqual(
      (await t.versions()).map((v) => [v.author, t.at(v)]),
      [
        ["Owner", NOTE],
        ["Owner", text],
        ["Ada", t.text()],
      ],
    );
  } finally {
    fs.chmodSync(t.root, 0o755);
    await t.close();
  }
});

test("a failed keep, checkpoint and retry preserve the turns around a deletion and later typing once", {
  skip,
}, async () => {
  const disk = fullGit(tmp),
    t = await shared({ writeMs: 60_000, retryMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      path = "a.md",
      { session } = (await bo.join(path)).json,
      first = NOTE.replace("one", "one by Ada"),
      second = first.replace("three", "three by Bo"),
      text = second.replace("two", "two café"),
      deleted = second.replace("two\n\n", ""),
      after = deleted.replace("three", "three later"),
      last = after.replace("three", "three again"),
      keep = async () => (await bo.post("keep", { path, session, version: 2, text })).json.kept,
      checkpoint = () => t.own("POST", "/api/versions/checkpoint", {}),
      story = async () => (await t.versions()).map((v) => [v.author, t.at(v)]);
    await ada.join(path);
    await ada.steps(path, 1, 0, [type(NOTE, "one", " by Ada")]);
    await bo.steps(path, 1, 1, [type(first, "three", " by Bo")]);
    await ada.steps(path, 1, 2, [drop(second, "two")]);
    await bo.steps(path, 1, 3, [type(deleted, "three", " later")]);
    disk.fill();
    assert.equal(await keep(), false);
    assert.equal(await keep(), false);
    assert.equal((await (await checkpoint()).json()).id, null);
    assert.equal((await bo.post("save", { path, session })).json.saved, false);
    assert.equal((await bo.post("leave", { path, session, flush: true })).json.saved, false);
    assert.deepEqual(await story(), [["Owner", NOTE]]);
    // The last author continues editing while the earlier snapshots wait for Git.
    await bo.steps(path, 1, 4, [type(after, "three", " again")]);
    disk.room();
    await checkpoint();
    const ordered = [
      ["Owner", NOTE],
      ["Ada", first],
      ["Bo", second],
      ["Bo", text],
      ["Ada", deleted],
      ["Bo", after],
    ];
    assert.deepEqual(await story(), ordered);
    assert.equal(await keep(), true);
    await checkpoint();
    assert.equal(t.text(), NOTE);
    assert.equal((await bo.post("save", { path, session })).json.saved, true);
    assert.equal(t.text(), last);
    assert.equal(await keep(), true);
    await checkpoint();
    assert.deepEqual(await story(), [...ordered, ["Bo", last]]);
  } finally {
    disk.close();
    await t.close();
  }
});

test("the person deleting a paragraph can have pending edits on both sides of the draft", { skip }, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      path = "a.md",
      before = NOTE.replace("one", "one first"),
      text = before.replace("two", "two draft"),
      after = before.replace("two\n\n", "");
    await ada.join(path);
    await bo.join(path);
    await ada.steps(path, 1, 0, [type(NOTE, "one", " first")]);
    await ada.steps(path, 1, 1, [drop(before, "two")]);
    assert.equal((await bo.post("keep", { path, version: 1, text })).json.kept, true);
    assert.equal((await ada.post("save", { path })).json.saved, true);
    assert.equal(t.text(), after);
    assert.deepEqual(
      (await t.versions()).map((v) => [v.author, t.at(v)]),
      [
        ["Owner", NOTE],
        ["Ada", before],
        ["Bo", text],
        ["Ada", after],
      ],
    );
  } finally {
    await t.close();
  }
});

for (const mixed of [false, true])
  test(`a draft splits pending edits before a ${mixed ? "delete and insert batch" : "same-size replacement"}`, {
    skip: skip || (process.getuid?.() === 0 && "root can still write the folder"),
  }, async () => {
    const t = await shared({ writeMs: 60_000, retryMs: 60_000, logMax: mixed ? 2 : undefined });
    try {
      const ada = await t.window("Ada", "ada-window-1"),
        owner = await t.window("Owner", "owner-window-1", { own: true }),
        path = "a.md",
        { session } = (await owner.post("join", { path, scoped: true })).json,
        before = NOTE.replace("one", "one first"),
        typed = type(before, "tw", " draft"),
        text = withSteps(before, [typed]),
        after = before.replace("two", "new"),
        removed = drop(before, "two"),
        replace = mixed
          ? [
              removed,
              new ReplaceStep(
                removed.from,
                removed.from,
                new Slice(Fragment.from(parse("new").firstChild!), 0, 0),
              ).toJSON(),
            ]
          : [
              new ReplaceStep(
                removed.from + 1,
                removed.to - 1,
                new Slice(Fragment.from(schema.text("new")), 0, 0),
              ).toJSON(),
            ],
        keep = () => owner.post("keep", { path, session, version: 1, text }),
        story = async () => (await t.versions()).map((v) => [v.author, t.at(v)]);
      await ada.join(path);
      fs.chmodSync(t.root, 0o555);
      assert.equal((await ada.steps(path, 1, 0, [type(NOTE, "one", " first")])).json.version, 1);
      assert.equal((await ada.steps(path, 1, 1, replace)).json.version, 1 + replace.length);
      assert.equal((await ada.post("save", { path })).json.saved, false);
      assert.equal((await owner.post("steps", { path, session, epoch: 1, version: 1, steps: [typed] })).status, 409);
      assert.equal((await keep()).json.kept, true);
      const expected = [
        ["Owner", NOTE],
        ["Ada", before],
        ["Owner", text],
        ["Ada", after],
      ];
      assert.deepEqual(await story(), expected);
      assert.equal((await ada.post("save", { path })).json.saved, false);
      await t.own("POST", "/api/versions/checkpoint", {});
      assert.equal((await keep()).json.kept, true);
      assert.equal(t.text(), NOTE);
      fs.chmodSync(t.root, 0o755);
      assert.equal((await ada.post("save", { path })).json.saved, true);
      assert.equal(t.text(), after);
      assert.deepEqual(await story(), expected);
    } finally {
      fs.chmodSync(t.root, 0o755);
      await t.close();
    }
  });

test("repeated replacements keep a stale draft visible and preserve a later request for an interior prefix", {
  skip: skip || (process.getuid?.() === 0 && "root can still write the folder"),
}, async () => {
  const t = await shared({ writeMs: 60_000, retryMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bob-window-1"),
      cat = await t.window("Cat", "cat-window-1"),
      path = "a.md",
      { from, to } = drop(NOTE, "two"),
      early = NOTE.replace("two", "tw Bo;o"),
      middle = NOTE.replace("two", "199"),
      late = middle.replace("199", "19 Cat;9"),
      last = NOTE.replace("two", "299"),
      keepBo = () => bo.post("keep", { path, version: 0, text: early }),
      keepCat = () => cat.post("keep", { path, version: 100, text: late });
    for (const w of [ada, bo, cat]) await w.join(path);
    fs.chmodSync(t.root, 0o555);
    for (let i = 0; i < 200; i++) {
      const slice = new Slice(Fragment.from(schema.text(String(100 + i))), 0, 0);
      const step = new ReplaceStep(from + 1, to - 1, slice).toJSON();
      assert.equal((await ada.steps(path, 1, i, [step])).json.version, i + 1);
    }
    assert.equal((await ada.post("save", { path })).json.saved, false);
    assert.equal((await bo.steps(path, 1, 0, [type(NOTE, "tw", " Bo;")])).status, 409);
    assert.deepEqual((await keepBo()).json, { kept: true });
    const first = await t.versions();
    assert.deepEqual(
      first.map((v) => [v.author, t.at(v)]),
      [
        ["Owner", NOTE],
        ["Bo", early],
        ["Ada", last],
      ],
    );
    assert.equal((await keepBo()).json.kept, true);
    assert.deepEqual(await t.versions(), first);
    // Cat was silent until after the first recovery became durable.
    assert.equal((await cat.steps(path, 1, 100, [type(middle, "19", " Cat;")])).status, 409);
    assert.deepEqual((await keepCat()).json, { kept: true });
    const versions = await t.versions();
    assert.deepEqual(versions.slice(0, first.length), first);
    assert.deepEqual(
      versions.slice(first.length).map((v) => [v.author, t.at(v)]),
      [
        ["Ada", middle],
        ["Cat", late],
        ["Ada", last],
      ],
    );
    assert.deepEqual(
      versions.map((v) => v.id),
      t.git("log", "--reverse", "--format=%h", "--abbrev=12", "--", path).trim().split("\n"),
    );
    for (const v of versions) {
      const diff = await (await t.own("GET", `/api/version-diff?path=${path}&id=${v.id}`)).json();
      assert.equal(diff.before, t.at(v));
    }
    assert.equal(t.text(), NOTE);
    fs.chmodSync(t.root, 0o755);
    assert.equal((await ada.post("save", { path })).json.saved, true);
    assert.equal(t.text(), last);
    for (const keep of [keepCat, keepBo]) assert.equal((await keep()).json.kept, true);
    assert.deepEqual(await t.versions(), versions);
  } finally {
    fs.chmodSync(t.root, 0o755);
    await t.close();
  }
});

for (const kind of ["deletions", "replacements", "mixed steps"])
  for (const laterFirst of [false, true])
    test(`two drafts across pending ${kind}, ${laterFirst ? "later" : "earlier"} first`, {
      skip: skip || (process.getuid?.() === 0 && "root can still write the folder"),
    }, async (ctx) => {
      const replace = kind !== "deletions",
        t = await shared({ writeMs: 60_000, retryMs: 60_000, logMax: kind === "replacements" ? 3 : undefined });
      try {
        const ada = await t.window("Ada", "ada-window-1"),
          bo = await t.window("Bo", "bob-window-1"),
          cat = await t.window("Cat", "cat-window-1"),
          path = "a.md",
          first = NOTE.replace("one", "one first"),
          middle = first.replace(replace ? "two" : "two\n\n", replace ? "new" : ""),
          last = middle.replace(replace ? "three" : "\nthree\n", replace ? "other" : ""),
          two = drop(first, "two"),
          three = drop(middle, "three"),
          second = replace
            ? new ReplaceStep(two.from + 1, two.to - 1, new Slice(Fragment.from(schema.text("new")), 0, 0)).toJSON()
            : two,
          third: unknown[] = [],
          early = first.replace("two", "tw café;o"),
          late = middle.replace("three", "thr draft;ee"),
          keepBo = () => bo.post("keep", { path, version: 1, text: early }),
          keepCat = () => cat.post("keep", { path, version: 2, text: late }),
          writes = ctx.mock.method(t.app.hub!, "write");
        if (kind === "mixed steps") {
          const at = three.from + 1;
          for (let i = 0; i < "three".length; i++) third.push(new ReplaceStep(at, at + 1, Slice.empty).toJSON());
          third.push(type(middle, "three", "other", false));
        } else {
          third.push(three);
          if (replace)
            third.push(
              new ReplaceStep(
                three.from,
                three.from,
                new Slice(Fragment.from(parse("other").firstChild!), 0, 0),
              ).toJSON(),
            );
        }
        for (const w of [ada, bo, cat]) assert.equal((await w.join(path)).status, 200);
        fs.chmodSync(t.root, 0o555);
        assert.equal((await ada.steps(path, 1, 0, [type(NOTE, "one", " first")])).json.version, 1);
        assert.equal((await ada.steps(path, 1, 1, [second])).json.version, 2);
        assert.equal((await ada.steps(path, 1, 2, third)).json.version, 2 + third.length);
        assert.equal((await ada.post("save", { path })).json.saved, false);
        assert.equal((await bo.steps(path, 1, 1, [type(first, "tw", " café;")])).status, 409);
        assert.equal((await cat.steps(path, 1, 2, [type(middle, "thr", " draft;")])).status, 409);
        const requests = laterFirst ? [keepCat, keepBo] : [keepBo, keepCat];
        const ids: string[] = [];
        for (const keep of requests) {
          assert.deepEqual((await keep()).json, { kept: true });
          const head = t.git("rev-parse", "HEAD");
          ids.push(head.trim().slice(0, 12));
          assert.deepEqual((await keep()).json, { kept: true });
          assert.equal(t.git("rev-parse", "HEAD"), head);
        }
        await t.own("POST", "/api/versions/checkpoint", {});
        assert.equal(t.text(), NOTE);
        const versions = await t.versions();
        assert.deepEqual(
          versions.map((v) => v.id),
          t.git("log", "--reverse", "--format=%h", "--abbrev=12", "--", path).trim().split("\n"),
        );
        for (const v of versions) {
          const diff = await (await t.own("GET", `/api/version-diff?path=${path}&id=${v.id}`)).json();
          assert.equal(diff.id, v.id);
          assert.equal(diff.before, t.at(v));
          assert.equal(v.author, t.git("log", "-1", "--format=%an", v.id).trim());
        }
        // The second draft arrives after the first keep is durable. It must leave the
        // committed prefix intact and return history to the live text under Ada's name.
        assert.deepEqual(
          versions.map((v) => [v.author, t.at(v)]),
          [
            ["Owner", NOTE],
            ["Ada", first],
            ...(!laterFirst ? [["Bo", early]] : []),
            ["Ada", middle],
            ...(laterFirst ? [["Cat", late]] : []),
            ["Ada", last],
            laterFirst ? ["Bo", early] : ["Cat", late],
            ["Ada", last],
          ],
        );
        assert.deepEqual([versions[4].id, versions[6].id], ids);
        fs.chmodSync(t.root, 0o755);
        assert.equal((await ada.post("save", { path })).json.saved, true);
        assert.equal(t.text(), last);
        assert.deepEqual(
          writes.mock.calls.filter((c) => !c.error).map((c) => c.arguments[1]),
          [last],
        );
        for (const keep of requests) assert.equal((await keep()).json.kept, true);
        assert.deepEqual(await t.versions(), versions);
      } finally {
        fs.chmodSync(t.root, 0o755);
        await t.close();
      }
    });

for (const boundary of [1, 2, 3])
  test(`a failed lookup after commit ${boundary} of a live recovery does not replay a committed turn`, {
    skip,
  }, async () => {
    const disk = fullGit(tmp),
      t = await shared({ writeMs: 60_000 });
    try {
      const ada = await t.window("Ada", "ada-window-1"),
        bo = await t.window("Bo", "bo-window-1"),
        path = "a.md",
        before = NOTE.replace("one", "one first"),
        text = before.replace("two", "two draft"),
        after = before.replace("two\n\n", ""),
        keep = async () => (await bo.post("keep", { path, version: 1, text })).json.kept,
        story = async () => (await t.versions()).map((v) => [v.author, t.at(v)]),
        expected = [
          ["Owner", NOTE],
          ["Ada", before],
          ["Bo", text],
          ["Ada", after],
        ];
      await ada.join(path);
      await bo.join(path);
      await ada.steps(path, 1, 0, [type(NOTE, "one", " first")]);
      await ada.steps(path, 1, 1, [drop(before, "two")]);
      disk.failLookupAfter(boundary);
      assert.equal(await keep(), false);
      assert.deepEqual(await story(), expected.slice(0, boundary + 1));
      disk.fill();
      assert.equal(await keep(), false);
      disk.room();
      if (boundary !== 2) await t.own("POST", "/api/versions/checkpoint", {});
      assert.equal(await keep(), true);
      assert.equal(await keep(), true);
      assert.deepEqual(await story(), expected);
      assert.equal(t.text(), NOTE);
      assert.equal((await ada.post("save", { path })).json.saved, true);
      assert.equal(t.text(), after);
      assert.equal(await keep(), true);
      assert.deepEqual(await story(), expected);
    } finally {
      disk.close();
      await t.close();
    }
  });

test("two people can keep the same draft for one deletion without duplicating either retry", { skip }, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      cat = await t.window("Cat", "cat-window-1"),
      path = "a.md",
      text = NOTE.replace("two", "two draft"),
      gone = NOTE.replace("two\n\n", "");
    for (const w of [ada, bo, cat]) await w.join(path);
    await ada.steps(path, 1, 0, [drop(NOTE, "two")]);
    for (const w of [bo, cat, bo, cat])
      assert.equal((await w.post("keep", { path, version: 0, text })).json.kept, true);
    assert.equal(t.text(), NOTE);
    assert.equal((await ada.post("save", { path })).json.saved, true);
    assert.deepEqual(
      (await t.versions()).map((v) => [v.author, t.at(v)]),
      [
        ["Owner", NOTE],
        ["Bo", text],
        ["Ada", gone],
        ["Cat", text],
        ["Ada", gone],
      ],
    );
  } finally {
    await t.close();
  }
});

test("no keep succeeds for a note left out of Versions", { skip }, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      note = "ignored.md",
      text = NOTE.replace("two", "two draft");
    fs.writeFileSync(path.join(t.root, ".gitignore"), note + "\n");
    fs.writeFileSync(path.join(t.root, note), NOTE);
    await ada.join(note);
    await bo.join(note);
    await ada.steps(note, 1, 0, [drop(NOTE, "two")]);
    for (const version of [0, 1, undefined])
      assert.equal((await bo.post("keep", { path: note, text, version })).json.kept, false);
    assert.equal(t.text(note), NOTE);
  } finally {
    await t.close();
  }
});

test("a keep retry finishes the deletion if Git stopped just after committing the draft", () => {
  const root = makeHub(path.join(tmp, "partial"), { id: "h_partial", name: "partial" }),
    rel = "a.md";
  fs.writeFileSync(path.join(root, rel), NOTE);
  const hub = new Hub(root),
    history = new History(hub),
    edits = new Edits(hub, history),
    commit = () => edits.version(),
    ada = { name: "Ada", guest: "g-ada" },
    bo = { name: "Bo", guest: "g-bo" },
    text = NOTE.replace("two", "two draft"),
    gone = NOTE.replace("two\n\n", ""),
    parts = [
      { by: bo, text },
      { by: ada, text: gone },
    ],
    keep = () => edits.rescue(rel, text, bo, commit, { parts, was: Buffer.from(NOTE) });
  history.save();
  const save = history.saveSteps.bind(history);
  history.saveSteps = (steps, made) =>
    save(steps, (i) => {
      made?.(i);
      if (i === 1) throw new Error("no room for the deletion");
    });
  assert.throws(keep, /no room/);
  assert.ok(history.hasVersion(rel, text));
  assert.equal(history.hasVersion(rel, gone), false);
  history.saveSteps = save;
  keep();
  assert.deepEqual(
    history
      .versions(rel)
      .slice(0, -1)
      .map((v) => v.author),
    ["Ada", "Bo"],
  );
  assert.equal(history.last(rel)?.toString(), gone);
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), NOTE);
});

test("the owner's offline typing is a version even when the file after restart is also the owner's", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const owner = await t.window("Owner", "owner-window-1", { own: true });
    await owner.join("a.md");
    const mine = NOTE.replace("two", "two owner25;");
    assert.deepEqual((await owner.post("keep", { path: "a.md", version: 0, text: mine })).json, { kept: true });
    assert.equal(t.text(), NOTE);
    assert.deepEqual(
      (await t.versions()).map((v) => [v.author, t.at(v)]),
      [
        ["Owner", NOTE],
        ["Owner", mine],
        ["Owner", NOTE],
      ],
    );
  } finally {
    await t.close();
  }
});

test("retrying the owner's keep after Git failed commits the recovery before the next owner save", {
  skip,
}, async () => {
  const disk = fullGit(tmp),
    t = await shared({ writeMs: 60_000 });
  try {
    const owner = await t.window("Owner", "owner-window-1", { own: true });
    await owner.join("a.md");
    const text = NOTE.replace("two", "two recovered"),
      keep = async () => (await owner.post("keep", { path: "a.md", version: 0, text })).json.kept,
      history = () => t.git("log", "-p", "--", "a.md");
    disk.fill();
    assert.equal(await keep(), false);
    assert.equal(await keep(), false);
    disk.room();
    assert.equal(await keep(), true);
    const atReply = history();
    await owner.steps("a.md", 1, 0, [type(NOTE, "two", " online")]);
    await owner.post("save", { path: "a.md" });
    assert.equal(t.text(), NOTE.replace("two", "two online"));
    assert.match(history(), /\+two recovered/);
    assert.match(atReply, /\+two recovered/);

    // Another owner window can save before the retry arrives. It must flush the snapshot first.
    const waiting = NOTE.replace("two", "two waiting");
    disk.fill();
    assert.equal((await owner.post("keep", { path: "a.md", version: 1, text: waiting })).json.kept, false);
    disk.room();
    await owner.steps("a.md", 1, 1, [type(t.text(), "two online", " again")]);
    await owner.post("save", { path: "a.md" });
    assert.equal(t.text(), NOTE.replace("two", "two online again"));
    assert.match(history(), /\+two waiting/);
  } finally {
    disk.close();
    await t.close();
  }
});

test("a draft from another session is retrievable before a pending peer write", { skip }, async () => {
  const disk = fullGit(tmp),
    t = await shared({ writeMs: 60_000 });
  try {
    const owner = await t.window("Owner", "owner-window-1", { own: true }),
      peer = await t.window("Ada", "ada-window-1"),
      path = "a.md",
      { session } = (await owner.post("join", { path, scoped: true })).json,
      text = NOTE.replace("two", "two owner35;"),
      keep = async () => (await owner.post("keep", { path, session, text })).json.kept;
    await peer.join(path);
    await peer.steps(path, 1, 0, [type(NOTE, "one", " peer")]);
    disk.fill();
    assert.equal(await keep(), false);
    disk.room();
    // Ctrl S checkpoints even while the window waits to retry the failed recovery.
    await t.own("POST", "/api/versions/checkpoint", {});
    assert.ok((await t.versions()).some((v) => t.at(v) === text));
    assert.equal(await keep(), true);
    assert.equal(t.text(), NOTE);
    const recovered = (await t.versions()).filter((v) => t.at(v) === text);
    assert.equal(recovered.length, 1);
    const diff = await t.own("GET", `/api/version-diff?path=a.md&id=${recovered[0].id}`);
    assert.equal((await diff.json()).before, text);
    assert.equal((await peer.post("save", { path })).json.saved, true);
    assert.equal(t.text(), NOTE.replace("one", "one peer"));
    assert.equal((await t.versions()).filter((v) => t.at(v) === text).length, 1);
  } finally {
    disk.close();
    await t.close();
  }
});

test("the owner's recovered text stays separate from the owner's pending save", { skip }, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const owner = await t.window("Owner", "owner-window-1", { own: true });
    await owner.join("a.md");
    const mine = NOTE.replace("two", "two offline");
    await owner.steps("a.md", 1, 0, [type(NOTE, "one", " online")]);
    assert.deepEqual((await owner.post("keep", { path: "a.md", version: 0, text: mine })).json, { kept: true });
    await owner.post("save", { path: "a.md" });
    assert.equal(t.text(), NOTE.replace("one", "one online"));
    assert.ok((await t.versions()).some((v) => t.at(v) === mine));
  } finally {
    await t.close();
  }
});

test("words kept once the deletion is a version already: a version of their own after it, and nothing written", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 10 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const typed = type(NOTE, "two", " hello"),
      mine = withSteps(NOTE, [typed]),
      gone = "# Pump\n\none\n\nthree\n";
    await ada.steps("a.md", 1, 0, [drop(NOTE, "two")]);
    await until(() => ada.of("live-saved").length === 1);
    // Bo was on a slow line: he hears of the deletion only now, and his words are kept all the same
    assert.deepEqual((await bo.post("keep", { path: "a.md", version: 0, text: mine })).json, { kept: true });
    assert.equal(t.text(), gone);
    const [, ...rest] = await t.versions();
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [
        ["Ada", gone],
        ["Bo", mine],
        ["Owner", gone], // the file as it is, under nobody's name, after the version that has the words
      ],
    );
  } finally {
    await t.close();
  }
});

test("Edits: words typed where another deleted, kept before that person's version while it waits, after it once it is made", async () => {
  const root = makeHub(path.join(tmp, "rescue"), { id: "h_rescue", name: "rescue" });
  fs.appendFileSync(path.join(root, ".paperboat/hub.toml"), 'author = "Owner"\n');
  fs.writeFileSync(path.join(root, "a.md"), NOTE);
  const hub = new Hub(root),
    history = new History(hub),
    edits = new Edits(hub, history),
    ada: Who = { name: "Ada", guest: "g-ada" },
    bo: Who = { name: "Bo", guest: "g-bo" },
    write = (text: string) => hub.write("a.md", text),
    commit = () => edits.version(),
    gone = withSteps(NOTE, [drop(NOTE, "two")]),
    mine = withSteps(NOTE, [type(NOTE, "two", " hello")]),
    env = { ...process.env, GIT_DIR: path.join(home, "hubs", "h_rescue", "git"), GIT_WORK_TREE: root },
    git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", env }),
    story = () =>
      git("log", "--reverse", "--format=%H%x09%an", "--", "a.md")
        .trim()
        .split("\n")
        .map((l) => {
          const [sha, who] = l.split("\t");
          return [who, git("show", `${sha}:a.md`).replace(/\n$/, "")];
        });
  // Ada's deletion is written, and waits for its version; Bo's words go before it
  edits.saves("a.md", [{ by: ada, text: gone }], () => {}, write);
  edits.rescue("a.md", mine, bo, commit);
  assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), gone);
  assert.deepEqual(story(), [
    ["Owner", NOTE.trimEnd()],
    ["Bo", mine.trimEnd()],
    ["Ada", gone.trimEnd()],
  ]);
  // the deletion is a version already (the last one): Bo's words are a version of their own after it, and the file
  // as it is after that
  edits.rescue("a.md", mine, bo, commit);
  assert.deepEqual(story().slice(3), [
    ["Bo", mine.trimEnd()],
    ["Owner", gone.trimEnd()],
  ]);
  // words the file has already: nothing is kept
  edits.rescue("a.md", gone, ada, commit);
  assert.equal(story().length, 5);
  assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), gone);
});

test("a window asks for the note to be saved now: what was typed is written at once, as a version of its own", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 }); // nothing is written by itself in this test
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " by Ada");
    assert.deepEqual(await ada.steps("a.md", 1, 0, [s1]), { status: 200, json: { version: 1 } });
    assert.equal(t.text(), NOTE, "not written by itself yet");
    assert.deepEqual(await ada.post("save", { path: "a.md" }), { status: 200, json: { saved: true } });
    assert.equal(t.text(), withSteps(NOTE, [s1]));
    const saved = { type: "live-saved", path: "a.md", epoch: 1, version: 1 };
    await until(() => ada.of("live-saved").length === 1 && bo.of("live-saved").length === 1);
    assert.deepEqual([ada.of("live-saved")[0], bo.of("live-saved")[0]], [saved, saved]);
    // nothing typed since: saved again is nothing to do, and no version comes of it
    assert.deepEqual(await ada.post("save", { path: "a.md" }), { status: 200, json: { saved: true } });
    await sleep(100);
    assert.equal(ada.of("live-saved").length, 1);
    const [first, ...rest] = await t.versions();
    assert.equal(t.at(first), NOTE);
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [["Ada", "# Pump\n\none by Ada\n\ntwo\n\nthree\n"]],
    );
    // only the note the window has open
    assert.equal((await ada.post("save", { path: "b.md" })).status, 409);
  } finally {
    await t.close();
  }
});

test("the file is written once, after the last change; when the last window leaves; when the hub is closed", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 500 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    const before = await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " 1"),
      once = withSteps(NOTE, [s1]),
      s2 = type(once, "two", " 2"),
      twice = withSteps(once, [s2]);
    await ada.steps("a.md", 1, 0, [s1]);
    await bo.steps("a.md", 1, 1, [s2]);
    await until(() => ada.of("live-saved").length === 1);
    await sleep(150);
    assert.equal(ada.of("live-saved").length, 1, "one write for both changes");
    assert.equal(t.text(), twice);
    // a change, and Bo leaves: Ada still has the note open, so nothing is written yet
    const s3 = type(twice, "three", " 3"),
      thrice = withSteps(twice, [s3]);
    await ada.steps("a.md", 1, 2, [s3]);
    await bo.post("leave", { path: "a.md" });
    await sleep(150);
    assert.equal(t.text(), twice);
    // Ada leaves too: written at once, and the note is let go
    await ada.post("leave", { path: "a.md" });
    assert.equal(t.text(), thrice);
    const after = await ada.join("a.md");
    assert.notEqual(after.json.session, before.json.session);
    assert.deepEqual(after.json, {
      session: after.json.session,
      saved: true,
      epoch: 1,
      version: 0,
      text: thrice,
      sealed: false,
    });
    assert.equal(
      (await ada.post("steps", { path: "a.md", session: before.json.session, epoch: 1, version: 0, steps: [s1] }))
        .status,
      409,
    );
    // the hub is closed (another one opens): what was typed is written
    const s4 = type(thrice, "one", " 4"),
      four = withSteps(thrice, [s4]);
    await ada.steps("a.md", 1, 0, [s4]);
    const other = makeHub(path.join(tmp, "other"), { id: "h_other", name: "other" });
    assert.equal((await t.own("POST", "/api/workspace", { path: other })).status, 200);
    assert.equal(t.text(), four);
  } finally {
    await t.close();
  }
});

for (const route of ["save", "leave"] as const) {
  test(`an external replacement before ${route} preserves the acknowledged version and window membership`, {
    skip,
  }, async () => {
    const t = await shared({ writeMs: 60_000 });
    try {
      const a = await t.window("Ada", "ada-window-1");
      const file = "a.md";
      const { session } = (await a.post("join", { path: file, scoped: true })).json;
      const steps = [type(NOTE, "one", " draft")];
      const body = { path: file, session, epoch: 1, version: 0 };
      assert.equal((await a.post("steps", { ...body, steps })).json.version, 1);
      const outside = NOTE.replace("two", "outside");
      fs.writeFileSync(path.join(t.root, file), outside);
      assert.deepEqual(await a.post(route, { ...body, version: 1, flush: route === "leave" }), {
        status: 409,
        json: { join: true },
      });
      assert.equal(t.text(), outside);
      const kept = (await t.versions()).filter((v) => v.author === "Ada");
      assert.deepEqual(
        kept.map((v) => t.at(v)),
        [withSteps(NOTE, steps)],
      );
      // The same window is still joined and can edit the replacement.
      const next = [type(outside, "three", " next")];
      assert.equal((await a.post("steps", { ...body, epoch: 2, steps: next })).json.version, 1);
      const position = { session, epoch: 2, version: 1 };
      assert.deepEqual(await a.post("leave", { ...position, path: file, flush: true }), {
        status: 200,
        json: { ...position, saved: true },
      });
      assert.equal(t.text(), withSteps(outside, next));
      const b = await t.window("Bo", "bo-window-1");
      assert.equal((await b.join(file)).json.text, withSteps(outside, next));
    } finally {
      await t.close();
    }
  });
}

test("a file that changes on disk: what was typed and not written is a version of its own first, then the note is read again", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " by Ada"),
      outside = "# Pump\n\none from outside\n\ntwo\n\nthree\n";
    await ada.steps("a.md", 1, 0, [s1]);
    fs.writeFileSync(path.join(t.root, "a.md"), outside);
    await until(() => ada.of("live-resync").length === 1 && bo.of("live-resync").length === 1);
    const resync = { type: "live-resync", path: "a.md", epoch: 2, version: 0, text: outside };
    assert.deepEqual([ada.of("live-resync")[0], bo.of("live-resync")[0]], [resync, resync]);
    assert.equal(t.text(), outside);
    const [first, ...rest] = await t.versions();
    assert.equal(t.at(first), NOTE);
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [
        ["Ada", withSteps(NOTE, [s1])],
        ["Owner", outside],
      ],
    );
    // the note goes on from what the file says; a step of the old document is not taken
    const s2 = type(outside, "two", " by Bo");
    assert.deepEqual((await bo.steps("a.md", 2, 0, [s2])).json, { version: 1 });
    assert.equal((await ada.steps("a.md", 1, 1, [s1])).json.resync, true);
    // the file is gone: the windows leave the note, and what Bo typed is a version
    fs.rmSync(path.join(t.root, "a.md"));
    await until(() => ada.of("live-gone").length === 1 && bo.of("live-gone").length === 1);
    assert.deepEqual(ada.of("live-gone")[0], { type: "live-gone", path: "a.md" });
    const kept = (await t.versions()).find((v) => v.author === "Bo");
    assert.equal(t.at(kept!), withSteps(outside, [s2]), "what Bo typed is a version, though the file is gone");
  } finally {
    await t.close();
  }
});

test("a file that changes on disk while no version can be made: nothing is lost, and the note is read again once one can", {
  skip,
}, async () => {
  const disk = fullGit(tmp),
    t = await shared({ writeMs: 60_000, retryMs: 50 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " by Ada"),
      outside = "# Pump\n\none from outside\n\ntwo\n\nthree\n";
    assert.deepEqual(await ada.steps("a.md", 1, 0, [s1]), { status: 200, json: { version: 1 } });
    // no room for a version, and the file changes: what was typed waits, and the file's change with it
    disk.fill();
    fs.writeFileSync(path.join(t.root, "a.md"), outside);
    await until(() => ada.of("live-held").length === 1 && bo.of("live-held").length === 1);
    assert.match(ada.of("live-held")[0].why, /is full/);
    assert.deepEqual([ada.of("live-resync").length, bo.of("live-resync").length], [0, 0]);
    assert.equal(t.text(), outside, "the file's own change is left as it is");
    // they go on typing
    const s2 = type(withSteps(NOTE, [s1]), "two", " by Bo");
    assert.deepEqual(await bo.steps("a.md", 1, 1, [s2]), { status: 200, json: { version: 2 } });
    // room again: what they typed is a version of its own, and the note is what the file says
    disk.room();
    assert.equal((await t.own("PUT", "/api/note?path=b.md", { text: "# B\n\nsecond, by the owner\n" })).status, 200);
    await until(() => ada.of("live-resync").length === 1 && bo.of("live-resync").length === 1);
    const resync = { type: "live-resync", path: "a.md", epoch: 2, version: 0, text: outside };
    assert.deepEqual([ada.of("live-resync")[0], bo.of("live-resync")[0]], [resync, resync]);
    assert.deepEqual([ada.of("live-held").length, bo.of("live-held").length], [1, 1], "told once, not at every try");
    assert.equal(t.text(), outside);
    const [first, ...rest] = await t.versions();
    assert.equal(t.at(first), NOTE);
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [
        ["Ada", withSteps(NOTE, [s1])],
        ["Bo", withSteps(NOTE, [s1, s2])],
        ["Owner", outside],
      ],
    );
  } finally {
    disk.close();
    await t.close();
  }
});

test("a route that writes a note others have open: what was typed is written first, then the route's change; the note is read again", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    const s1 = type(NOTE, "one", " by Ada"),
      theirs = "# Pump\n\none by Ada and Bo\n\ntwo\n\nthree\n";
    await ada.steps("a.md", 1, 0, [s1]);
    const put = await t.raw(t.there, bo.cookie, "PUT", "/api/note?path=a.md", { text: theirs });
    assert.equal(put.status, 200);
    await until(() => ada.of("live-resync").length === 1 && bo.of("live-resync").length === 1);
    assert.deepEqual(ada.of("live-resync")[0], {
      type: "live-resync",
      path: "a.md",
      epoch: 2,
      version: 0,
      text: theirs,
    });
    assert.equal(t.text(), theirs);
    await t.own("POST", "/api/versions/checkpoint", {});
    const [, ...rest] = await t.versions();
    assert.deepEqual(
      rest.map((v) => [v.author, t.at(v)]),
      [
        ["Ada", withSteps(NOTE, [s1])],
        ["Bo", theirs],
      ],
    );
  } finally {
    await t.close();
  }
});

test("while a route writes the file, a change waits; once it has, the note is what the file says", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  const up = http.request({
    host: THERE,
    port: t.port,
    path: "/api/upload?path=a.md&replace=1",
    method: "POST",
    agent: false,
    headers: { host: `${THERE}:${t.port}`, origin: t.there, cookie: "" },
  });
  try {
    const ada = await t.window("Ada", "ada-window-1");
    up.setHeader("cookie", ada.cookie!);
    await ada.join("a.md");
    const s1 = type(NOTE, "one", " by Ada");
    await ada.steps("a.md", 1, 0, [s1]);
    // a file is uploaded over the note, slowly: the request's body isn't whole yet
    up.on("error", () => {}); // the test's own end
    const answered = new Promise<number>((ok) =>
      up.on("response", (r) => {
        r.resume();
        ok(r.statusCode!);
      }),
    );
    up.write("half");
    await sleep(200); // the server has the request by now, and holds the note while the file is written
    const s2 = type(withSteps(NOTE, [s1]), "two", " by Ada");
    assert.deepEqual(await ada.steps("a.md", 1, 1, [s2]), { status: 409, json: { busy: true, version: 1 } });
    up.end("half");
    assert.equal(await answered, 200);
    await until(() => ada.of("live-resync").length === 1);
    assert.deepEqual(ada.of("live-resync")[0], {
      type: "live-resync",
      path: "a.md",
      epoch: 2,
      version: 0,
      text: "halfhalf",
    });
    assert.equal(t.text(), "halfhalf");
  } finally {
    up.destroy();
    await t.close();
  }
});

test("a sealed note is only looked at; one that is sealed or moved while open lets its windows go", {
  skip,
}, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    fs.writeFileSync(path.join(t.root, "sealed.md"), "---\nsealed: 2026-01-01T00:00:00Z\n---\n\n# Sealed\n");
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    assert.deepEqual(await ada.join("sealed.md"), { status: 200, json: { sealed: true } });
    assert.equal((await ada.steps("sealed.md", 1, 0, [])).status, 409);
    // who is here is told all the same
    await bo.join("b.md");
    await until(() => bo.who().some((p) => p.name === "Ada" && p.state === "away"));
    // a note that is open when it is sealed: what was typed is written first, then the windows leave it
    await ada.join("a.md");
    const s1 = type(NOTE, "one", " by Ada");
    await ada.steps("a.md", 1, 0, [s1]);
    await bo.join("a.md");
    assert.equal((await t.own("POST", "/api/seal", { path: "a.md" })).status, 200);
    await until(() => ada.of("live-gone").length === 1 && bo.of("live-gone").length === 1);
    assert.match(t.text(), /^---\n[\s\S]*sealed:[\s\S]*one by Ada/);
    // one that is moved
    await bo.join("b.md");
    assert.equal((await t.own("POST", "/api/move", { from: "b.md", to: "c.md" })).status, 200);
    await until(() => bo.of("live-gone").length === 2);
    assert.deepEqual(bo.of("live-gone")[1], { type: "live-gone", path: "b.md" });
  } finally {
    await t.close();
  }
});

test("who is here: this note, another note, and never one's own; a colour to each name, kept in the hub; past five they go round", {
  skip,
}, async () => {
  const t = await shared();
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      cy = await t.window("Cy", "cy-window-1"),
      own = await t.window("Owner", "own-window-1", { own: true });
    await ada.join("a.md");
    await bo.join("a.md");
    await cy.join("b.md");
    await own.join("a.md");
    await until(
      () =>
        ada.who().some((p) => p.name === "Owner" && p.state === "here") &&
        bo.who().some((p) => p.name === "Owner" && p.state === "here") &&
        cy.who().length === 3 &&
        own.who().length === 3,
    );
    // each with the note they have open; the order the names first came in: Bo (seen from Ada's window), Ada (from
    // Bo's), Cy, Owner
    assert.deepEqual(ada.who().map(withoutActor), [
      { name: "Bo", color: 1, state: "here", note: "a.md" },
      { name: "Cy", color: 3, state: "away", note: "b.md" },
      { name: "Owner", color: 4, state: "here", note: "a.md" },
    ]);
    assert.deepEqual(bo.who().map(withoutActor), [
      { name: "Ada", color: 2, state: "here", note: "a.md" },
      { name: "Cy", color: 3, state: "away", note: "b.md" },
      { name: "Owner", color: 4, state: "here", note: "a.md" },
    ]);
    assert.deepEqual(cy.who().map(withoutActor), [
      { name: "Ada", color: 2, state: "away", note: "a.md" },
      { name: "Bo", color: 1, state: "away", note: "a.md" },
      { name: "Owner", color: 4, state: "away", note: "a.md" },
    ]);
    assert.deepEqual(own.who().map(withoutActor), [
      { name: "Ada", color: 2, state: "here", note: "a.md" },
      { name: "Bo", color: 1, state: "here", note: "a.md" },
      { name: "Cy", color: 3, state: "away", note: "b.md" },
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.root, ".paperboat", "people.json"), "utf8")), [
      "Bo",
      "Ada",
      "Cy",
      "Owner",
    ]);
    // Bo leaves the note: he is in no note now
    await bo.post("leave", { path: "a.md" });
    await until(() => ada.who().find((p) => p.name === "Bo")?.state === "away");
    const boAway = ada.who().find((p) => p.name === "Bo");
    assert.deepEqual(withoutActor(boAway!), { name: "Bo", color: 1, state: "away" });
    assert.ok(boAway?.actor, "guest identity is present even when its colour slot is zero");
    // two windows of one person in one note are one person; in two notes, one in each
    const cookie = await t.signIn("Di"),
      di1 = await t.window("Di", "di-window-1", { cookie }),
      di2 = await t.window("Di", "di-window-2", { cookie });
    const di = () => ada.who().filter((p) => p.name === "Di");
    await di1.join("a.md");
    await di2.join("a.md");
    // the window that is still in no note is told of, too: wait for the one where both are in a.md
    await until(() => di().length === 1 && di()[0].note === "a.md");
    assert.deepEqual(di().map(withoutActor), [{ name: "Di", color: 5, state: "here", note: "a.md" }]);
    assert.ok(di()[0].actor, "the signed-in identity survives both windows");
    await di2.join("b.md");
    // (a window stays in a note until it says it leaves it: Di's second window leaves a.md)
    await di2.post("leave", { path: "a.md" });
    await until(() => di().length === 2 && di()[1].note === "b.md");
    assert.deepEqual(di().map(withoutActor), [
      { name: "Di", color: 5, state: "here", note: "a.md" },
      { name: "Di", color: 5, state: "away", note: "b.md" },
    ]);
    assert.equal(new Set(di().map((person) => person.actor)).size, 1, "both windows group as one signed-in person");
    assert.equal(
      di1.who().some((p) => p.name === "Di"),
      false,
      "never one's own",
    );
    assert.equal(
      di2.who().some((p) => p.name === "Di"),
      false,
    );
    // past five people the colours go round
    const more: Awaited<ReturnType<typeof t.window>>[] = [];
    for (const name of ["Ed", "Fi", "Gu", "Ho", "Iz"])
      more.push(await t.window(name, `${name.toLowerCase()}-window-1`));
    await until(() => own.who().length === 10);
    assert.deepEqual(
      own.who().map((p) => [p.name, p.color]),
      [
        ["Ada", 2],
        ["Bo", 1],
        ["Cy", 3],
        ["Di", 5],
        ["Di", 5],
        ["Ed", 1],
        ["Fi", 2],
        ["Gu", 3],
        ["Ho", 4],
        ["Iz", 5],
      ],
    );
  } finally {
    await t.close();
  }
});

test("presence keeps same-name actors distinct and groups their windows across notes", { skip }, async () => {
  const t = await shared();
  try {
    const samePerson = await t.signIn("Grace"),
      otherPerson = await t.signIn("Grace"),
      first = await t.window("Grace", "grace-window-one", { cookie: samePerson }),
      second = await t.window("Grace", "grace-window-two", { cookie: samePerson }),
      third = await t.window("Grace", "grace-window-three", { cookie: otherPerson }),
      owner = await t.window("Owner", "owner-window", { own: true });
    await owner.join("a.md");
    await first.join("a.md");
    await second.join("a.md");
    await third.join("a.md");
    const graces = () => owner.who().filter((person) => person.name === "Grace");
    await until(() => graces().length === 2 && graces().every((person) => typeof person.actor === "string"));
    const actors = graces().map((person) => person.actor!);
    assert.equal(new Set(actors).size, 2, "different sign-ins with the same name stay distinct");

    await second.join("b.md");
    await second.post("leave", { path: "a.md" });
    await until(() => graces().length === 3 && graces().some((person) => person.note === "b.md"));
    const locations = graces().reduce((byActor, person) => {
      const current = byActor.get(person.actor!) ?? [];
      current.push(person.note);
      byActor.set(person.actor!, current);
      return byActor;
    }, new Map<string, (string | undefined)[]>());
    assert.deepEqual([...locations.values()].map((notes) => notes.length).sort(), [1, 2]);
    assert.ok([...locations.values()].some((notes) => notes.includes("a.md") && notes.includes("b.md")));
  } finally {
    await t.close();
  }
});

test("a window that still has words to send in a note stays in it while it shows another", { skip }, async () => {
  const t = await shared();
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1"),
      own = await t.window("Owner", "own-window-1", { own: true });
    await ada.join("a.md");
    await own.join("a.md");
    await bo.join("b.md");
    // Ada's window shows b.md now
    await ada.join("b.md");
    await until(() => ada.who().some((p) => p.name === "Bo" && p.state === "here"));
    // it has words to send in a.md: it joins that note again without showing it
    assert.equal((await ada.post("join", { path: "a.md", shown: false })).status, 200);
    // who is here is told from where each window shows it: Ada is in a.md and in b.md
    await until(() => own.who().filter((p) => p.name === "Ada").length === 2);
    assert.deepEqual(ada.who().map(withoutActor), [
      { name: "Bo", color: 1, state: "here", note: "b.md" },
      { name: "Owner", color: 3, state: "away", note: "a.md" },
    ]);
    assert.deepEqual(own.who().map(withoutActor), [
      { name: "Ada", color: 2, state: "here", note: "a.md" },
      { name: "Ada", color: 2, state: "away", note: "b.md" },
      { name: "Bo", color: 1, state: "away", note: "b.md" },
    ]);
    assert.deepEqual(bo.who().map(withoutActor), [
      { name: "Ada", color: 2, state: "away", note: "a.md" },
      { name: "Ada", color: 2, state: "here", note: "b.md" },
      { name: "Owner", color: 3, state: "away", note: "a.md" },
    ]);
    // her words in a.md go all the same, and the window that shows it hears them
    const s1 = type(NOTE, "one", " by Ada");
    assert.deepEqual((await ada.steps("a.md", 1, 0, [s1])).json, { version: 1 });
    await until(() => own.of("live-steps").length === 1);
    // once they are sent she leaves a.md: she is in b.md only
    await ada.post("leave", { path: "a.md" });
    await until(() => !own.who().some((p) => p.name === "Ada" && p.note === "a.md"));
    assert.deepEqual(own.who().map(withoutActor), [
      { name: "Ada", color: 2, state: "away", note: "b.md" },
      { name: "Bo", color: 1, state: "away", note: "b.md" },
    ]);
  } finally {
    await t.close();
  }
});

test("a colour is kept with the name in the hub: a name already in it has the one it had", { skip }, async () => {
  const t = await shared({}, ["Zoe", "Ada"]);
  try {
    await t.window("Ada", "ada-window-1");
    await t.window("Bo", "bo-window-1");
    const zoe = await t.window("Zoe", "zoe-window-1");
    await zoe.join("a.md");
    await until(() => zoe.of("who").length === 1 && zoe.who().length === 2);
    assert.deepEqual(
      zoe.who().map((p) => [p.name, p.color]),
      [
        ["Ada", 2],
        ["Bo", 3],
      ],
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.root, ".paperboat", "people.json"), "utf8")), [
      "Zoe",
      "Ada",
      "Bo",
    ]);
  } finally {
    await t.close();
  }
});

for (const replace of [true, false])
  test(`a broadcast while a ${replace ? "replaced" : "timed out"} stream is ending reaches the other window`, {
    skip,
  }, async (ctx) => {
    let now = 1;
    const disk = fullGit(tmp),
      open = ctx.mock.method(Live.prototype, "open"),
      closed = ctx.mock.method(Live.prototype, "closed"),
      t = await shared({ now: () => now, lostMs: 1000, sweepMs: 20 });
    try {
      const old = await t.window("Ada", "old-window", { own: replace, beat: false }),
        {
          this: live,
          arguments: [res],
        } = open.mock.calls[0],
        errors: Error[] = [],
        path = "a.md",
        text = NOTE.replace("two", "two recovered");
      assert.ok(live instanceof Live);
      now = 800;
      const other = await t.window("Bo", "other-window", { own: replace, beat: false });
      await other.join(path);
      res.on("error", (e) => errors.push(e));
      const end = res.end.bind(res);
      let kept: boolean | undefined;
      // Force the broadcast after end() and before the close event, in the same turn.
      ctx.mock.method(res, "end", () => {
        end();
        assert.ok(res.writableEnded);
        if (replace) {
          const reply = live.keep({ window: other.id, path, text }, null);
          assert.ok("kept" in reply);
          kept = reply.kept;
        } else t.app.share!.emit({ type: "alive" });
        return res;
      });
      if (replace) {
        disk.fill();
        await t.window("Ada", old.id, { own: true, beat: false });
      } else now = 1100;
      await until(() => old.ended() && other.of(replace ? "notices" : "alive").length === 1);
      assert.equal(closed.mock.calls.filter((c) => c.arguments[0] === res).length, 1);
      assert.deepEqual(errors, []);
      assert.equal((await old.post("here")).status, replace ? 200 : 409);
      if (replace) {
        assert.equal(kept, false);
        assert.equal((await t.versions()).length, 1);
        disk.room();
        for (let i = 0; i < 2; i++) assert.equal((await other.post("keep", { path, text })).json.kept, true);
        assert.deepEqual((await t.versions()).map(t.at), [NOTE, text, NOTE]);
        assert.equal(t.text(), NOTE);
      }
    } finally {
      disk.close();
      await t.close();
    }
  });

test("a person who loses the connection is shown dashed for two minutes; one who closes the window isn't shown", {
  skip,
}, async () => {
  const t = await shared({ lostMs: 200, goneMs: 800, sweepMs: 20 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1", { beat: false }),
      cy = await t.window("Cy", "cy-window-1");
    await ada.join("a.md");
    await bo.join("a.md");
    await cy.join("b.md");
    // Bo's connection goes without a word: still shown, without a connection, in the note he had open
    bo.close();
    await until(() => ada.who().find((p) => p.name === "Bo")?.state === "lost");
    // …and when it went, for the list's "No connection since 19:20"
    const said = (p?: Presence) => (p ? { ...withoutActor(p), since: 0 } : undefined);
    assert.deepEqual(said(ada.who().find((p) => p.name === "Bo")), {
      name: "Bo",
      color: 1,
      state: "lost",
      note: "a.md",
      since: 0,
    });
    assert.deepEqual(said(cy.who().find((p) => p.name === "Bo")), {
      name: "Bo",
      color: 1,
      state: "lost",
      note: "a.md",
      since: 0,
    });
    for (const w of [ada, cy]) {
      const since = w.who().find((p) => p.name === "Bo")?.since ?? 0;
      assert.ok(since > 0 && Date.now() - since < 5000, `the time the connection went (${since})`);
    }
    // for two minutes (here: goneMs), then not at all
    await sleep(400);
    assert.equal(ada.who().find((p) => p.name === "Bo")?.state, "lost");
    await until(() => !ada.who().some((p) => p.name === "Bo"));
    // Cy closes her window, and says so first: she isn't shown at all
    await cy.post("leave", { closing: true });
    cy.close();
    await until(() => !ada.who().some((p) => p.name === "Cy"));
    // a window that doesn't answer is lost too, and its stream ends
    const ed = await t.window("Ed", "ed-window-1", { beat: false });
    await ed.join("a.md");
    await until(() => ed.ended());
    assert.equal(ada.who().find((p) => p.name === "Ed")?.state, "lost");
    // a new code signs everybody out: nobody is here
    const own = await t.window("Owner", "own-window-1", { own: true });
    await until(() => own.who().some((p) => p.name === "Ada"));
    newCode(t.root);
    await until(() => !own.who().some((p) => p.name === "Ada") && ada.ended());
  } finally {
    await t.close();
  }
});

test("only signed in, only one's own window, only a note, within limits", { skip }, async () => {
  const t = await shared({ logMax: 3 });
  try {
    const ada = await t.window("Ada", "ada-window-1"),
      bo = await t.window("Bo", "bo-window-1");
    const routes = ["join", "steps", "keep", "here", "leave", "save"];
    for (const r of routes) {
      // nobody signed in
      const out = await t.raw(t.there, undefined, "POST", `/api/live/${r}`, { window: ada.id, path: "a.md" });
      assert.deepEqual([out.status, (await out.json()).id], [401, "malachite.msg.share-sign-in"], r);
      // another's window; one that was never opened
      for (const window of [ada.id, "no-window-1"])
        assert.deepEqual(await bo.post(r, { window, path: "a.md" }), {
          status: 403,
          json: { error: "only on the computer that shares this hub", id: "malachite.msg.share-closed" },
        });
      // a name no window has
      for (const window of ["short", 7, null])
        assert.equal((await bo.post(r, { window, path: "a.md" })).json.id, "malachite.msg.bad-request", r);
    }
    // a window whose stream is gone
    bo.close();
    let gone = await bo.post("here");
    for (let i = 0; i < 100 && gone.status !== 409; i++) {
      await sleep(25);
      gone = await bo.post("here");
    }
    assert.equal(gone.status, 409);
    // only notes, in the hub, that the person may change
    await ada.join("a.md");
    assert.deepEqual(
      (await ada.join("s.jl")).json,
      { error: "not a note", id: "malachite.msg.bad-request" },
      "script files keep the save of today",
    );
    assert.equal((await ada.join("missing.md")).status, 404);
    fs.mkdirSync(path.join(t.root, "packages/mine"), { recursive: true });
    fs.writeFileSync(path.join(t.root, "packages/mine/package.toml"), 'name = "mine"\n');
    for (const [p, refused] of [
      ["../outside.md", "malachite.msg.outside-hub"],
      ["/outside.md", "malachite.msg.file-not-found"], // read from the hub's folder, as every path is
      [".paperboat/hub.toml", "malachite.msg.share-hidden"],
      ["packages/mine/a.md", "malachite.msg.share-packages"],
    ] as const)
      assert.equal((await ada.join(p)).json.id, refused, p);
    // steps: what the server can't take
    const s = type(NOTE, "one", " x");
    for (const body of [
      { version: 9, steps: [s] },
      { version: -1, steps: [s] },
      { version: 0, steps: "x" },
      { version: 0, steps: Array(5001).fill(s) },
    ])
      assert.equal(
        (await ada.post("steps", { path: "a.md", epoch: 1, ...body })).status,
        400,
        JSON.stringify(body).slice(0, 40),
      );
    // a step that can't be put on the note, or isn't one: the text is sent instead
    const text = (r: { status: number; json: any }) => [
      r.status,
      r.json.resync,
      r.json.epoch,
      r.json.version,
      r.json.text,
    ];
    const no = await ada.steps("a.md", 1, 0, [
      new ReplaceStep(900, 900, new Slice(Fragment.from(schema.text("x")), 0, 0)).toJSON(),
    ]);
    assert.deepEqual(text(no), [409, true, 1, 0, NOTE]);
    assert.deepEqual(text(await ada.steps("a.md", 1, 0, [{ stepType: "nope" }])), [409, true, 1, 0, NOTE]);
    assert.deepEqual(text(await ada.steps("a.md", 2, 0, [s])), [409, true, 1, 0, NOTE], "another epoch");
    // too far behind for the steps it missed: the text; as far as the log goes: the steps
    for (let v = 0; v < 5; v++) assert.equal((await ada.steps("a.md", 1, v, [s])).status, 200);
    assert.deepEqual(text(await ada.steps("a.md", 1, 0, [s])), [409, true, 1, 5, withSteps(NOTE, [s, s, s, s, s])]);
    const some = await ada.steps("a.md", 1, 3, [s]);
    assert.equal(some.status, 409);
    assert.deepEqual(
      some.json.steps.map((x: { version: number }) => x.version),
      [4, 5],
    );
    // a body over 8 MB
    const big = await t.raw(t.there, ada.cookie, "POST", "/api/live/steps", {
      window: ada.id,
      path: "a.md",
      epoch: 1,
      version: 5,
      steps: [],
      pad: "x".repeat(9 << 20),
    });
    assert.deepEqual([big.status, (await big.json()).id], [413, "malachite.msg.too-large"]);
  } finally {
    await t.close();
  }
});

test("too many requests: one window, and one person in two windows", { skip }, async () => {
  const t = await shared({ perWindow: 5, perPerson: 100 });
  try {
    const ada = await t.window("Ada", "ada-window-1", { beat: false });
    for (let i = 0; i < 5; i++) assert.equal((await ada.post("here")).status, 200);
    assert.deepEqual(await ada.post("here"), {
      status: 429,
      json: { error: "too many changes at once", id: "malachite.msg.live-too-many" },
    });
  } finally {
    await t.close();
  }
  const u = await shared({ perWindow: 100, perPerson: 6 });
  try {
    const cookie = await u.signIn("Ada"),
      one = await u.window("Ada", "ada-window-1", { cookie, beat: false }),
      two = await u.window("Ada", "ada-window-2", { cookie, beat: false });
    for (let i = 0; i < 3; i++) {
      assert.equal((await one.post("here")).status, 200);
      assert.equal((await two.post("here")).status, 200);
    }
    assert.equal((await one.post("here")).status, 429, "the person's limit, whichever window");
    assert.equal((await two.post("here")).status, 429);
    const bo = await u.window("Bo", "bo-window-1", { beat: false });
    assert.equal((await bo.post("here")).status, 200, "another person isn't held to it");
  } finally {
    await u.close();
  }
});

test("a hub that isn't shared has no live editing: its notes are saved as they always were", async () => {
  const root = makeHub(path.join(tmp, "alone"), { id: "h_alone", name: "alone" });
  fs.writeFileSync(path.join(root, "a.md"), NOTE);
  const app = serve(root, 0, new Control(path.join(tmp, "none.sock"), false));
  await new Promise((r) => app.server.once("listening", r));
  try {
    const origin = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    for (const r of ["join", "steps", "keep", "here", "leave"]) {
      const x = await fetch(`${origin}/api/live/${r}`, {
        method: "POST",
        headers: { origin },
        body: JSON.stringify({ window: "own-window-1", path: "a.md" }),
      });
      assert.deepEqual([x.status, (await x.json()).id], [404, "malachite.msg.live-off"], r);
    }
    assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), NOTE);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
});

for (const reason of ["delete", "seal", "stream"] as const)
  test(`presence leaves exactly once on ${reason} even when SSE closes before the socket`, () => {
    const root = makeHub(path.join(tmp, `departure-${reason}`), { id: `h_departure_${reason}`, name: "Room" });
    const file = path.join(root, "a.md");
    fs.writeFileSync(file, NOTE);
    const hub = new Hub(root),
      edits = new Edits(hub, new History(hub));
    const live = new Live({ hub: () => hub, edits: () => edits, commit: () => edits.version() });
    const sender: Who = { name: "Ada", guest: "a" },
      viewer: Who = { name: "Bo", guest: "b" };
    const stream = () => ({ write: () => true, end: () => {} }) as unknown as http.ServerResponse;
    const a = stream(),
      b = stream(),
      id = "ada-window-1",
      events: Heard[] = [];
    try {
      live.open(a, id, sender);
      live.open(b, "bo-window-1", viewer);
      const joined = live.join({ window: id, path: "a.md", scoped: true }, sender);
      assert.ok("session" in joined);
      live.join({ window: "bo-window-1", path: "a.md", scoped: true }, viewer);
      live.sockets.set(b, {
        send(event) {
          events.push(event);
          return true;
        },
        close() {},
      });
      const body = {
        path: "a.md",
        session: joined.session,
        epoch: 1,
        version: 0,
        pointer: { pos: 2 },
        selection: null,
      };
      live.presence(id, a, body);
      assert.deepEqual(
        events.map((e) => e.value),
        [{ pointer: { pos: 2 }, selection: null }],
      );
      if (reason === "stream") live.closed(a);
      else {
        if (reason === "seal") fs.writeFileSync(file, "---\nsealed: 2026-01-01T00:00:00Z\n---\n\n# Sealed\n");
        else fs.unlinkSync(file);
        live.settle();
        assert.equal(live.has("a.md"), false);
      }
      assert.equal(events.length, 2);
      assert.equal(events[1].value, null);
      assert.equal(events[1].by, id);
      live.closed(a);
      live.unplug(id, a);
      live.presence(id, a, body);
      assert.equal(events.length, 2);
    } finally {
      live.close();
      live.stop();
    }
  });

test("a note that can't be written: nothing is lost, the windows are told, and it is written when it can", async () => {
  const root = makeHub(path.join(tmp, "held"), { id: "h_held", name: "held" });
  fs.writeFileSync(path.join(root, "a.md"), NOTE);
  const hub = new Hub(root),
    history = new History(hub),
    edits = new Edits(hub, history),
    live = new Live({ hub: () => hub, edits: () => edits, commit: () => edits.version(), writeMs: 10 });
  const fake = () => {
    let text = "";
    return {
      res: { write: (s: string) => void (text += s), end: () => {} } as unknown as http.ServerResponse,
      of: (type: string) =>
        [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1])).filter((e) => e.type === type),
    };
  };
  const ada: Who = { name: "Ada", guest: "g-ada" },
    bo: Who = { name: "Bo", guest: "g-bo" },
    a = fake(),
    b = fake(),
    own = fake();
  try {
    live.open(a.res, "ada-window-1", ada);
    live.open(b.res, "bo-window-1", bo);
    live.open(own.res, "own-window-1", null);
    live.join({ window: "own-window-1", path: "a.md" }, null);
    live.join({ window: "ada-window-1", path: "a.md" }, ada);
    live.join({ window: "bo-window-1", path: "a.md" }, bo);
    const write = hub.write.bind(hub);
    hub.write = () => {
      throw new Error(`EACCES: permission denied, open '${root}/a.md'`);
    };
    const s1 = type(NOTE, "one", " by Ada");
    assert.deepEqual(live.steps({ window: "ada-window-1", path: "a.md", epoch: 1, version: 0, steps: [s1] }, ada), {
      version: 1,
    });
    await until(() => a.of("live-held").length === 1 && b.of("live-held").length === 1);
    assert.equal(
      own.of("live-held")[0].why,
      `EACCES: permission denied, open '${root}/a.md'`,
      "as the hub's own computer is told",
    );
    for (const w of [a, b])
      assert.equal(
        w.of("live-held")[0].why,
        "EACCES: permission denied, open 'a.md'",
        "another computer is told no place on this one",
      );
    for (const [window, who, stream] of [
      ["ada-window-1", ada, a],
      ["own-window-1", null, own],
    ] as const) {
      const body = { window, path: "a.md" };
      const joined = live.join(body, who);
      assert.ok("saved" in joined);
      assert.equal(joined.saved, false);
      assert.equal(joined.why, stream.of("live-held")[0].why);
      assert.deepEqual(live.save(body, who), { saved: false, why: joined.why });
      assert.equal(stream.of("live-held").length, 1);
    }
    assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), NOTE);
    // the note can be written again: what waited is written, once
    hub.write = write;
    const done = live.hold();
    done();
    assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), withSteps(NOTE, [s1]));
    assert.deepEqual([a.of("live-saved").length, b.of("live-saved").length], [1, 1]);
  } finally {
    live.close();
    live.stop();
  }
});

test("a guest sees the author without a path for a hidden note", { skip }, async () => {
  const t = await shared();
  try {
    const guest = await t.window("Ada", "ada-window-1"),
      owner = await t.window("Owner", "own-window-1", { own: true });
    fs.writeFileSync(path.join(t.root, ".hidden.md"), NOTE);
    assert.equal((await owner.join(".hidden.md")).status, 200);
    await owner.join("a.md");
    await until(() => guest.who().some((p) => p.note === "a.md"));
    assert.ok(!JSON.stringify(guest.of("who")).includes(".hidden.md"));
  } finally {
    await t.close();
  }
});

test("scoped retries return the same acknowledgment without another event or version", { skip }, async () => {
  const t = await shared({ writeMs: 60_000 });
  try {
    const a = await t.window("Ada", "ada-window-1"),
      b = await t.window("Bo", "bo-window-1");
    const path = "a.md",
      join = { path, scoped: true, receipt: true };
    const { session } = (await a.post("join", join)).json;
    assert.equal((await b.post("join", join)).json.session, session);
    const steps = [type(NOTE, "one", " by Ada")];
    const batch = { path, session, epoch: 1, version: 0, batch: "batch-1", steps };
    assert.equal((await b.post("steps", { ...batch, window: a.id })).status, 403);
    assert.equal((await a.post("steps", { ...batch, session: undefined })).status, 409);
    for (const route of ["steps", "save", "keep"])
      assert.equal((await a.post(route, { ...batch, session: "stale" })).status, 409);
    for (let i = 0; i < 2; i++) assert.deepEqual(await a.post("steps", batch), { status: 200, json: { version: 1 } });
    await until(() => b.of("live-steps").length === 1);
    assert.equal(b.of("live-steps")[0].session, session);
    assert.equal((await b.post("join", join)).json.receipt, undefined);
    assert.deepEqual((await a.post("join", join)).json.receipt, {
      session,
      epoch: 1,
      version: 0,
      count: 1,
      batch: batch.batch,
    });
    const before = await t.versions();
    const position = { session, epoch: 1, version: 1 };
    for (const invalid of [
      { session },
      { ...position, epoch: 2 },
      { ...position, version: 0 },
      { ...position, session: "stale" },
    ]) {
      for (const route of ["save", "leave"] as const) {
        const refused = await a.post(route, { path, ...invalid, flush: true });
        assert.deepEqual(refused, { status: 409, json: { join: true } });
        assert.equal(t.text(), NOTE);
      }
    }
    assert.deepEqual(await a.post("save", { path, ...position }), { status: 200, json: { ...position, saved: true } });
    await until(() => b.of("live-saved").length === 1);
    assert.equal(b.of("live-steps").length, 1);
    assert.equal(t.text(), withSteps(NOTE, steps));
    const added = (await t.versions()).slice(before.length);
    assert.deepEqual(
      added.map((v) => [v.author, t.at(v)]),
      [["Ada", t.text()]],
    );
  } finally {
    await t.close();
  }
});

test("gateway guests persist both edits before disconnect and see them after restart", async () => {
  const root = makeHub(path.join(tmp, "gateway"), { id: "h_gateway", name: "Shared" });
  const file = path.join(root, "Pump.md");
  fs.writeFileSync(file, NOTE);
  const expected = NOTE.replace("one", "one Ada").replace("two", "two Bo");
  const key = "g".repeat(48);
  for (const restart of [false, true]) {
    const env = process.env;
    process.env = { ...env, PAPERBOAT_GATEWAY_TOKEN: key };
    const app = (() => {
      try {
        return serve(root, 0, new Control(path.join(tmp, "gateway.sock"), false), undefined, { writeMs: 100 });
      } finally {
        process.env = env;
      }
    })();
    await new Promise((r) => app.server.once("listening", r));
    const url = "http://127.0.0.1:" + (app.server.address() as { port: number }).port;
    const guest = async (name: string) => {
      const headers = {
        "X-Paperboat-Gateway": key,
        "X-Paperboat-Hub-Id": "h_gateway",
        "X-Paperboat-Base": "/h/h_gateway/malachite",
        "X-Paperboat-Person-Id": name,
        "X-Paperboat-Person-Name": name,
        "X-Paperboat-Person-Color": name === "Ada" ? "1" : "2",
        "X-Paperboat-Session-Id": "session-" + name,
      };
      const window = name + "-window";
      const stream = await fetch(url + "/events?window=" + window, { headers });
      assert.equal(stream.status, 200);
      const post = async (route: string, data = {}) => {
        const res = await fetch(url + "/api/live/" + route, {
          headers,
          method: "POST",
          body: JSON.stringify({ window, path: "Pump.md", ...data }),
        });
        assert.equal(res.status, 200);
        return res.json();
      };
      const joined = await post("join");
      assert.equal(joined.text, restart ? expected : NOTE);
      return (version: number, step: unknown) => post("steps", { epoch: joined.epoch, version, steps: [step] });
    };
    try {
      const ada = await guest("Ada");
      if (!restart) {
        const bo = await guest("Bo");
        assert.deepEqual(await ada(0, type(NOTE, "one", " Ada")), { version: 1 });
        assert.deepEqual(await bo(1, type(NOTE.replace("one", "one Ada"), "two", " Bo")), { version: 2 });
        await until(() => fs.readFileSync(file, "utf8") === expected);
      }
    } finally {
      app.server.closeAllConnections();
      await new Promise<void>((resolve) => app.server.close(() => resolve()));
    }
    assert.equal(fs.readFileSync(file, "utf8"), expected);
  }
});
