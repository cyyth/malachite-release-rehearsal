// A hub shared with others on the network (malachite <hub> --share, server/share.ts): what a computer that isn't signed
// in gets, signing in, what someone signed in may and may not do, and that without --share nothing is different. The
// other computer is 127.0.0.2, another address of this one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { once } from "node:events";
import WebSocket from "ws";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { Control } from "../server/control.ts";
import { serve } from "../server/main.ts";
import { cliIdle } from "../server/paperboatCli.ts";
import { isPrivate, sharedJulia, Share, shareTo, shareWords } from "../server/share.ts";
import { codeFile, ensureCode, newCode, readCode, spoken, Tries } from "../server/shareCode.ts";
import { EACH, ownerOf, WAIT_MS } from "../server/shareDoors.ts";
import { People, personName, SESSION_MS } from "../server/sharePeople.ts";
import { CELLS, CLOSED, OPEN } from "../server/shareRoutes.ts";
import { makeHub, tempDir } from "./browser.ts";
import { standInCli } from "./standIn.ts";

const THERE = "127.0.0.2";
const skip = process.platform !== "linux" && "only Linux has 127.0.0.2 without being asked for it";
const tmp = tempDir("mlc-share-"),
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

type Answer = { status: number; headers: http.IncomingHttpHeaders; text: string; json: any };
type Ask = { method?: string; body?: unknown; form?: string; headers?: Record<string, string | undefined> };

let n = 0;
/** A hub of its own, shared at 127.0.0.2, and requests to it as another computer's browser sends them. */
async function shared({ cells = false, hub = "" } = {}) {
  const root = hub || makeHub(path.join(tmp, `hub${++n}`), { id: `h_share${n}`, name: `lab ${n}` });
  fs.writeFileSync(path.join(root, "a.md"), "# Pump\n\nThe secret rate is 42.\n\n```julia\n1 + 1\n```\n");
  const app = serve(root, 0, new Control(path.join(tmp, "none.sock"), false), undefined, {
    share: { at: [{ ip: THERE, name: THERE }], cells },
  });
  await new Promise((r) => app.server.once("listening", r));
  const port = (app.server.address() as { port: number }).port,
    share = app.share!;
  await share.listen(port);
  const origin = `http://${THERE}:${port}`;
  const ask = (url: string, o: Ask = {}): Promise<Answer> =>
    new Promise((ok, no) => {
      const method = o.method ?? "GET",
        body = o.form ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries({
        host: `${THERE}:${port}`,
        ...(method === "GET" ? {} : { origin }),
        ...(o.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...o.headers,
      }))
        if (v !== undefined) headers[k] = v;
      const req = http.request({ host: THERE, port, path: url, method, headers, agent: false }, (res) => {
        let text = "";
        res.setEncoding("utf8").on("data", (d) => (text += d));
        res.on("end", () => {
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* a page */
          }
          ok({ status: res.statusCode!, headers: res.headers, text, json });
        });
      });
      req.on("error", no);
      if (method === "DELETE" && body) req.setHeader("Content-Length", Buffer.byteLength(body));
      req.end(body);
    });
  const form = (code: string, name = "Ada") => new URLSearchParams({ name, code }).toString();
  const signIn = async (name?: string) => {
    const r = await ask("/share/sign-in", { method: "POST", form: form(readCode(root)!, name) });
    assert.equal(r.status, 303);
    return r.headers["set-cookie"]![0].split(";")[0];
  };
  /** `ask` as someone signed in. */
  const inside = async () => {
    const cookie = await signIn();
    return (url: string, o: Ask = {}) => ask(url, { ...o, headers: { cookie, ...o.headers } });
  };
  /** An open event stream: what it heard, and whether the server ended it. */
  const stream = async (cookie: string) => {
    const heard: Record<string, any>[] = [];
    const s = { heard, ended: false, close: () => {} };
    await new Promise<void>((ok, no) => {
      const req = http.get(
        { host: THERE, port, path: "/events", headers: { host: `${THERE}:${port}`, cookie }, agent: false },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.setEncoding("utf8").on("data", (d: string) => {
            for (const m of d.matchAll(/^data: (.*)$/gm)) heard.push(JSON.parse(m[1]));
            ok();
          });
          res.on("close", () => (s.ended = true));
          res.on("error", () => {});
        },
      );
      req.on("error", no);
      s.close = () => req.destroy();
    });
    return s;
  };
  const close = async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  };
  return { app, share, root, port, origin, ask, form, signIn, inside, stream, close };
}
const until = async (ok: () => boolean, ms = 6000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  assert.ok(ok(), String(ok));
};
const BROWSER = { accept: "text/html,application/xhtml+xml" };
const id = (r: Answer) => [r.status, r.json?.id];

test("one address has its own share of the connections: at its limit others come in, and it can still sign in", {
  skip,
  timeout: 60_000,
}, async () => {
  const t = await shared();
  const held: net.Socket[] = [];
  try {
    const cookie = await t.signIn(), // from 127.0.0.1, as every request of `ask`
      idle = await t.stream(cookie);
    let open = 0;
    const hold = (localAddress: string) =>
      new Promise<void>((ok) => {
        const c = net.connect({ host: THERE, port: t.port, localAddress }, () => {
          open++;
          ok();
        });
        c.on("error", () => ok());
        c.on("close", () => open--);
        held.push(c);
      });
    for (let i = 0; i < 400; i++) await hold("127.0.0.3");
    await until(() => open <= EACH);
    assert.ok(open > 0);
    // another address: signs in and works
    assert.equal((await t.ask("/api/note?path=a.md", { headers: { cookie: await t.signIn("Grace") } })).status, 200);
    // the same one too: a connection that nobody signed in uses makes room
    const here = (o: http.RequestOptions, body?: string) =>
      new Promise<http.IncomingMessage>((ok, no) => {
        const req = http.request(
          {
            host: THERE,
            port: t.port,
            localAddress: "127.0.0.3",
            agent: false,
            ...o,
            headers: { host: `${THERE}:${t.port}`, origin: t.origin, ...o.headers },
          },
          (r) => void r.resume().on("end", () => ok(r)),
        );
        req.on("error", no);
        req.end(body);
      });
    const signed = await here(
      { path: "/share/sign-in", method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" } },
      t.form(readCode(t.root)!),
    );
    assert.equal(signed.statusCode, 303);
    const theirs = signed.headers["set-cookie"]![0].split(";")[0];
    assert.equal((await here({ path: "/api/note?path=a.md", headers: { cookie: theirs } })).statusCode, 200);
    // what says nothing is closed after a while; a window signed in that only listens is not
    await until(() => open === 0, WAIT_MS + 5000);
    assert.equal(idle.ended, false);
    fs.writeFileSync(path.join(t.root, "b.md"), "new\n");
    await until(() => idle.heard.some((e) => e.type === "files" && e.changed?.includes("b.md")));
    idle.close();
  } finally {
    for (const c of held) c.destroy();
    await t.close();
  }
});

test("an address is its IPv4, or the network of its IPv6", () => {
  assert.equal(ownerOf("192.168.1.7"), "192.168.1.7");
  assert.equal(ownerOf("::ffff:192.168.1.7"), "192.168.1.7");
  assert.equal(ownerOf("fd7a:115c:a1e0::1"), ownerOf("fd7a:115c:a1e0:0:9::2"));
  assert.notEqual(ownerOf("fd7a:115c:a1e0::1"), ownerOf("fd7a:115c:a1e0:1::1"));
  assert.equal(ownerOf("fe80::1%eth0"), ownerOf("fe80::2"));
});

test("without a session: the sign-in page or a refusal, and nothing of the hub, for every address", {
  skip,
}, async () => {
  const t = await shared();
  try {
    for (const url of ["/", "/reader/", "/reader/?page=a", "/nothing-here", "/page/a.html", "/site/"]) {
      const r = await t.ask(url, { headers: BROWSER });
      assert.equal(r.status, 401, url);
      assert.match(r.text, /The code is in the terminal/);
      assert.match(r.text, /Your name/);
      assert.doesNotMatch(r.text, /lab \d|Pump|secret|<script|src="(?!data:)|url\((?!data:)|main\.js/);
      assert.match(String(r.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/);
      assert.equal(r.headers["set-cookie"], undefined);
    }
    // the page's own files, the event stream and every route, open or not: refused alike
    const gets = [...Object.keys(OPEN), ...Object.keys(CELLS), ...CLOSED].filter((r) => r.startsWith("GET /"));
    for (const url of ["/main.js", "/main.css", "/api/raw?path=a.md", ...gets.map((r) => r.slice(4))])
      assert.deepEqual(id(await t.ask(url)), [401, "malachite.msg.share-sign-in"], url);
    for (const r of [...Object.keys(OPEN), ...CLOSED].filter((x) => !x.startsWith("GET"))) {
      const [method, url] = r.split(" ");
      assert.deepEqual(id(await t.ask(url, { method, body: {} })), [401, "malachite.msg.share-sign-in"], r);
    }
    // a cookie that isn't a session's
    const made = `malachite_${t.port}=${"A".repeat(43)}`;
    assert.equal((await t.ask("/api/tree", { headers: { cookie: made } })).status, 401);
    assert.equal(fs.readFileSync(path.join(t.root, "a.md"), "utf8").includes("secret"), true);
  } finally {
    await t.close();
  }
});

test("Host and Origin: only the shared address, so a name pointed at it (DNS rebinding) gets nothing", {
  skip,
}, async () => {
  const t = await shared();
  try {
    const ask = await t.inside();
    for (const host of [
      "evil.example",
      `evil.example:${t.port}`,
      THERE,
      `${THERE}:1`,
      `${THERE}.evil.example:${t.port}`,
    ])
      assert.equal((await ask("/api/tree", { headers: { host } })).status, 421, host);
    // no Host at all
    const bare = await new Promise<string>((ok, no) => {
      const c = net.connect(t.port, THERE, () => c.write("GET /api/tree HTTP/1.0\r\n\r\n"));
      let text = "";
      c.on("data", (d) => (text += d))
        .on("end", () => ok(text))
        .on("error", no);
    });
    assert.match(bare, /^HTTP\/1\.1 421 /);
    // the near end of an SSH tunnel to this address
    for (const h of ["localhost", "127.0.0.1"])
      assert.equal((await ask("/api/tree", { headers: { host: `${h}:${t.port}` } })).status, 200, h);
    const put = (origin: string | undefined) =>
      ask("/api/folder", { method: "POST", body: { path: "new" }, headers: { origin } });
    for (const o of ["http://evil.example", "null", `https://${THERE}:${t.port}`, `http://${THERE}`, undefined])
      assert.deepEqual(id(await put(o)), [403, "malachite.msg.wrong-origin"], String(o));
    assert.equal((await ask("/api/tree", { headers: { origin: "http://evil.example" } })).status, 403);
    assert.equal(fs.existsSync(path.join(t.root, "new")), false);
    assert.equal((await put(t.origin)).status, 200);
    // signing in from another site's page too
    const r = await t.ask("/share/sign-in", {
      method: "POST",
      form: t.form(readCode(t.root)!),
      headers: { origin: "http://evil.example" },
    });
    assert.equal(r.status, 403);
  } finally {
    await t.close();
  }
});

test("signing in: the code and a name; the cookie; never the code in an answer", { skip }, async () => {
  const t = await shared();
  try {
    const code = readCode(t.root)!;
    assert.match(code, /^[a-z2-9]{25}$/);
    // no name: nothing said of the code, and no try counted
    for (const c of [code, "wrong"]) {
      const r = await t.ask("/share/sign-in", { method: "POST", form: t.form(c, " ‮\u0000 ") });
      assert.equal(r.status, 400);
      assert.match(r.text, /Type your name too/);
    }
    const name = `<b>"Ada" & co</b>‮\n${"x".repeat(200)}`;
    const r = await t.ask("/share/sign-in", { method: "POST", form: t.form(spoken(code).toUpperCase(), name) });
    assert.deepEqual([r.status, r.headers.location, r.text], [303, "/", ""]);
    const set = r.headers["set-cookie"]![0];
    assert.match(
      set,
      new RegExp(`^malachite_${t.port}=[\\w-]{43}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800$`),
    );
    const cookie = set.split(";")[0];
    const page = await t.ask("/", { headers: { ...BROWSER, cookie } });
    assert.equal(page.status, 200);
    assert.match(page.text, /<html data-guest="no-cells"/);
    // the name: one line, short, without marks that turn text around or that Git takes out
    const s = await t.stream(cookie);
    const [person] = t.share.people.connected();
    assert.equal(person.name, `b "Ada" & co /b ${"x".repeat(200)}`.slice(0, 60));
    assert.ok(!cookie.includes(person.id));
    s.close();
    await until(() => !t.share.people.connected().length);
    // the sign-in page's address, once in
    assert.equal((await t.ask("/share/sign-in", { headers: { ...BROWSER, cookie } })).headers.location, "/");
  } finally {
    await t.close();
  }
});

test("a wrong code: wait, longer each time, and a try before that isn't looked at", { skip }, async () => {
  const t = await shared();
  try {
    const code = readCode(t.root)!;
    const post = (c: string) => t.ask("/share/sign-in", { method: "POST", form: t.form(c) });
    const r = await post("abcde-abcde");
    assert.equal(r.status, 401);
    assert.match(r.text, /That isn't the code of this hub. Look in the terminal again, and try again in 1 second\./);
    assert.ok(!r.text.includes("abcde"), "the code typed isn't said back");
    assert.match(r.text, /name="name"[^>]* value="Ada"/);
    assert.equal((await t.ask("/share/sign-in", { method: "POST", form: t.form("x", '"><script>') })).status, 429);
    assert.equal(r.headers["retry-after"], "1");
    // all at once, the right one among them: none is looked at
    for (const x of await Promise.all(["a", "b", code].map(post))) assert.equal(x.status, 429);
    await new Promise((ok) => setTimeout(ok, 1100));
    assert.match((await post("c")).text, /try again in 2 seconds/);
    await new Promise((ok) => setTimeout(ok, 2100));
    assert.equal((await post(code)).status, 303);
    assert.equal((await post("d")).headers["retry-after"], "1", "a right one starts over");
  } finally {
    await t.close();
  }
  let now = 0;
  const tries = new Tries(() => now),
    waits: number[] = [];
  for (let i = 0; i < 12; i++) {
    tries.wrong("x");
    waits.push(tries.wait("x"));
    now += waits.at(-1)! * 1000;
    assert.equal(tries.wait("x"), 0);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 60, 120, 240, 480, 900, 900, 900, 900]);
  assert.equal(tries.wait("someone else"), 0);
});

test("a session ends: in a week, or with a new code, its event stream too", { skip }, async () => {
  let now = 1000;
  const people = new People(() => now),
    token = people.add("Ada", "c1");
  now += SESSION_MS - 1;
  assert.equal(people.find(token, "c1")!.name, "Ada");
  assert.equal(people.find(token, "c2"), null);
  assert.equal(people.find(token, null), null);
  now += 1;
  assert.equal(people.find(token, "c1"), null);
  assert.equal(people.ended("c1").length, 1);
  assert.equal(personName("  Grace\t Hopper \u0007"), "Grace Hopper");
  // what Git has no author from isn't a name
  for (const none of ["", " ... ", "<>", "\u0027;", "\u202e"]) assert.equal(personName(none), "", none);

  const t = await shared();
  try {
    const cookie = await t.signIn(),
      s = await t.stream(cookie);
    fs.writeFileSync(path.join(t.root, "b.md"), "# B\n");
    await until(() => s.heard.some((e) => e.type === "files"));
    const old = readCode(t.root);
    newCode(t.root); // what --new-share-code does, beside the server that runs
    assert.notEqual(readCode(t.root), old);
    assert.equal((await t.ask("/api/tree", { headers: { cookie } })).status, 401, "at once");
    await until(() => s.heard.at(-1)?.type === "signed-out");
    const heard = s.heard.length;
    fs.writeFileSync(path.join(t.root, "c.md"), "# C\n");
    await new Promise((ok) => setTimeout(ok, 1000));
    assert.equal(s.heard.length, heard, "it hears nothing more");
    // its time over, with the stream open
    const again = await t.signIn(),
      s2 = await t.stream(again);
    t.share.people.connected()[0].until = Date.now();
    await until(() => s2.heard.at(-1)?.type === "signed-out");
    assert.equal((await t.ask("/api/tree", { headers: { cookie: again } })).status, 401);
    // no code at all (its file gone): nobody gets in
    fs.rmSync(codeFile(t.root));
    for (const c of ["", "null", "undefined"])
      assert.notEqual((await t.ask("/share/sign-in", { method: "POST", form: t.form(c) })).status, 303);
    s.close();
    s2.close();
  } finally {
    await t.close();
  }
});

test("signed in: the notes, files, search, pictures, trash, versions and undo of this hub", { skip }, async () => {
  const t = await shared();
  try {
    const ask = await t.inside();
    const ok = async (url: string, o?: Ask) => {
      const r = await ask(url, o);
      assert.equal(r.status, 200, `${url}: ${r.text}`);
      return r;
    };
    assert.match((await ok("/api/note?path=a.md")).json.text, /rate is 42/);
    await ok("/api/note?path=a.md", { method: "PUT", body: { text: "# Pump\n\nThe rate is 43.\n" } });
    assert.match(fs.readFileSync(path.join(t.root, "a.md"), "utf8"), /43/);
    for (const u of [
      "/api/tree",
      "/api/index",
      "/api/views",
      "/api/reader/contents",
      "/api/reader/search",
      "/api/trash",
    ])
      await ok(u);
    const made = await ok("/api/note", { method: "POST", body: { dir: "", title: "New one", kind: "note" } });
    await ok("/api/move", { method: "POST", body: { from: made.json.path, to: "moved.md" } });
    const up = await ok("/api/upload?path=pic.png", { method: "POST", body: "bytes" });
    assert.equal((await ok(`/api/raw?path=${up.json.path}`)).headers["content-type"], "image/png");
    const gone = await ok("/api/trash", { method: "POST", body: { path: "moved.md" } });
    await ok("/api/trash/restore", { method: "POST", body: { id: gone.json.id } });
    await ok("/api/versions/checkpoint", { method: "POST", body: {} });
    await ok("/api/versions?path=a.md");
    const page = await ok("/api/reader/note-html", { method: "POST", body: { path: "a.md" } });
    assert.match(page.json.html, /43/);
  } finally {
    await t.close();
  }
});

test("signed in: every closed route is refused, and so are cells without --share-cells", { skip }, async () => {
  const t = await shared();
  try {
    const ask = await t.inside();
    const each = async (routes: readonly string[], want: string) => {
      for (const r of routes) {
        const [method, url] = r.split(" ");
        const x = await ask(url, method === "GET" ? {} : { method, body: { path: "a.md", id: "x", page: "x" } });
        assert.deepEqual(id(x), [403, want], r);
      }
    };
    await each(CLOSED, "malachite.msg.share-closed");
    await each(
      ["GET /page/a.html", "GET /site/index.html", "GET /api/no", "DELETE /api/note"],
      "malachite.msg.share-closed",
    );
    await each(Object.keys(CELLS), "malachite.msg.share-cells-off");
    assert.equal(t.app.hub?.root, t.root);
    assert.equal(fs.existsSync(path.join(home, "settings.json")), false);
    // addresses that aren't what they look like
    for (const url of [
      "//",
      "/%zz",
      "/..%2fserver/main.ts",
      "/%2e%2e/package.json",
      "/api%2fhubs",
      "/API/hubs",
      "/api/hubs/",
    ])
      assert.ok([400, 403, 404].includes((await ask(url)).status), url);
    assert.equal((await ask("/")).status, 200, "and the server still runs");
  } finally {
    await t.close();
  }
});

test("--share-cells opens the cells' routes, and no other", { skip }, async () => {
  const t = await shared({ cells: true });
  try {
    const ask = await t.inside();
    assert.match((await ask("/")).text, /data-guest="cells"/);
    const r = await ask("/api/run", { method: "POST", body: { path: "a.md", hash: "none" } });
    assert.notEqual(r.status, 403);
    assert.equal((await ask("/api/launcher", { method: "POST", body: {} })).status, 403);
    assert.match(shareWords(t.share, true), /cells run from there too/);
  } finally {
    await t.close();
  }
});

test("a path out of the hub, a hidden one, or one in the hub's own packages is refused", { skip }, async () => {
  const t = await shared();
  try {
    const at = (p: string) => path.join(t.root, p);
    fs.writeFileSync(path.join(tmp, "outside.md"), "# Outside secret\n");
    fs.mkdirSync(at(".git/hooks"), { recursive: true });
    fs.writeFileSync(at(".git/config"), "token = hidden-secret\n");
    fs.writeFileSync(at(".env"), "KEY=hidden-secret\n");
    fs.mkdirSync(at(".secret"));
    fs.writeFileSync(at(".secret/a.csv"), "x,y\nhidden-secret,1\n");
    fs.writeFileSync(at(".secret/a.jl"), "# hidden-secret\n");
    fs.writeFileSync(at(".secret/a.md"), "# hidden-secret\n");
    fs.mkdirSync(at("packages/mine"), { recursive: true });
    fs.writeFileSync(at("packages/mine/package.toml"), 'name = "mine"\n');
    fs.mkdirSync(at("tools/own"), { recursive: true });
    fs.appendFileSync(at(".paperboat/hub.toml"), '\n[packages]\nown = { path = "tools/own" }\n');
    fs.symlinkSync(tmp, at("out"));
    fs.symlinkSync(at(".git"), at("git"));
    const ask = await t.inside();
    const outside = ["../outside.md", path.join(tmp, "outside.md"), "out/outside.md", "x/../../outside.md"],
      hidden = [".git/config", ".env", "git/config", "./.git/config", "notes/../.env", ".paperboat/log.jsonl"];
    for (const p of [...outside, ...hidden]) {
      for (const [route, f] of Object.entries(OPEN))
        for (const k of [...(f.read ?? []), ...(f.write ?? []), ...(f.move ?? [])]) {
          const [method, url] = route.split(" ");
          const body = {
            [k]: ["paths", "dirs", "prune"].includes(k) ? [p] : p,
            text: "x",
            title: "x",
            key: "tags",
            value: "x",
          };
          const tries = [
            await ask(`${url}?${new URLSearchParams({ [k]: p })}`, method === "GET" ? {} : { method, body: {} }),
          ];
          if (method !== "GET") tries.push(await ask(`${url}?path=ok.md&path=${p}`, { method, body }));
          for (const r of tries) {
            assert.ok(r.status >= 400 && r.status < 500, `${route} ${k}=${p}: ${r.status}`);
            assert.doesNotMatch(r.text, /hidden-secret|Outside secret/);
          }
        }
    }
    // written nowhere, whatever was said
    assert.equal(fs.readFileSync(at(".env"), "utf8"), "KEY=hidden-secret\n");
    assert.deepEqual(fs.readdirSync(at(".git/hooks")), []);
    assert.equal(fs.readFileSync(path.join(tmp, "outside.md"), "utf8"), "# Outside secret\n");
    // fields that aren't a path's text
    for (const p of [{ a: 1 }, ["a.md"], 7, true])
      assert.equal((await ask("/api/trash", { method: "POST", body: { path: p } })).status, 400);
    // the hub's own packages are read, and changed only on the computer itself: by any way in
    assert.equal((await ask("/api/raw?path=packages/mine/package.toml")).status, 200);
    const no = async (url: string, o: Ask) =>
      assert.deepEqual(
        id(await ask(url, { method: "POST", ...o })),
        [403, "malachite.msg.share-packages"],
        url + JSON.stringify(o),
      );
    await no("/api/note?path=packages/mine/package.toml", { method: "PUT", body: { text: "x" } });
    await no("/api/note?path=PACKAGES/mine/package.toml", { method: "PUT", body: { text: "x" } });
    await no("/api/note?path=tools/own/package.toml", { method: "PUT", body: { text: "x" } });
    await no("/api/upload?path=packages/mine/x.jl", { body: "x" });
    await no("/api/move", { body: { from: "a.md", to: "packages/a.md" } });
    await no("/api/move", { body: { from: "tools", to: "elsewhere" } });
    await no("/api/trash", { body: { path: "tools" } });
    // what reaches outside by another field
    assert.equal(
      (await ask("/api/reader/note-html", { method: "POST", body: { path: "a.md", to: path.join(tmp, "x.html") } }))
        .status,
      403,
    );
    const tpl = { name: "x", file: "../../outside.md" };
    assert.equal(
      (await ask("/api/note", { method: "POST", body: { dir: "", title: "t", template: tpl } })).status,
      403,
    );
    assert.equal(fs.existsSync(path.join(tmp, "x.html")), false);
    // a note that embeds a hidden file, or one outside, shows nothing of it; one the hub shows, it does
    for (const f of ["seen.jl", "seen.csv"]) fs.writeFileSync(at(f), "x,y\nhidden-secret,1\n");
    const embeds = async (p: string) => {
      const text = `# E\n\n![[${p}]]\n\n![x](${p})\n`;
      assert.equal((await ask("/api/note?path=e.md", { method: "PUT", body: { text } })).status, 200);
      const ways = [
        await ask("/api/reader/page?page=e"),
        await ask("/api/reader/note-html", { method: "POST", body: { path: "e.md" } }),
        await ask("/api/note?path=e.md"),
        await ask("/api/reader/search"),
        await ask("/api/index"),
      ];
      for (const r of ways) assert.equal(r.status, 200);
      return ways.map((r) => /hidden-secret|Outside secret/.test(r.text));
    };
    // once the hub's index has them: it waits until the files are still, so nothing is written meanwhile
    let index = "";
    for (const end = Date.now() + 10_000; !(index.includes("seen.jl") && index.includes("seen.csv")); ) {
      assert.ok(Date.now() < end, "the index never had the files");
      await new Promise((r) => setTimeout(r, 100));
      index = (await ask("/api/index")).text;
    }
    for (const p of ["seen.jl", "seen.csv"]) assert.deepEqual((await embeds(p)).slice(0, 2), [true, true], p);
    for (const p of [".secret/a.csv", ".secret/a.jl", ".secret/a.md", ".env", "out/outside.md", "git/config"])
      assert.deepEqual(await embeds(p), [false, false, false, false, false], p);
  } finally {
    await t.close();
  }
});

test("no answer, event or refusal names a place on the computer, or the code", { skip }, async () => {
  const t = await shared();
  try {
    const said: string[] = [];
    const keep = (level: "log" | "error") => {
      const f = console[level];
      console[level] = (...a: unknown[]) => void said.push(a.map(String).join(" "));
      return () => (console[level] = f);
    };
    const back = [keep("log"), keep("error")];
    const code = readCode(t.root)!,
      texts: string[] = [];
    try {
      const cookie = await t.signIn(),
        s = await t.stream(cookie);
      const ask = async (url: string, o: Ask = {}) => {
        const r = await t.ask(url, { ...o, headers: { cookie, ...o.headers } });
        texts.push(r.text, JSON.stringify(r.headers).replace(/malachite_\d+=[\w-]+/g, ""));
        return r;
      };
      t.app.hub!.log("copied", "a.md", { to: path.join(tmp, "elsewhere"), from: "~/there", kind: "note" });
      for (const r of Object.keys(OPEN).filter((x) => x.startsWith("GET /api")))
        for (const q of ["", "?path=a.md", "?path=missing.md", "?id=x", `?path=${"n".repeat(300)}.md`])
          await ask(r.slice(4) + q);
      for (const r of Object.keys(OPEN).filter((x) => !x.startsWith("GET"))) {
        const [method, url] = r.split(" ");
        for (const body of [{}, { path: "missing/x.md" }, { from: "missing.md", to: "b/c.md" }, { id: "../../x" }])
          await ask(url, { method, body });
      }
      await t.ask("/share/sign-in", { method: "POST", form: t.form(`${code}x`) }).then((r) => texts.push(r.text));
      assert.equal(
        (await ask("/api/log")).json.some((e: any) => e.details?.kind === "note"),
        true,
      );
      fs.writeFileSync(path.join(t.root, "z.md"), "# Z\n");
      await until(() => s.heard.some((e) => e.type === "files"));
      texts.push(JSON.stringify(s.heard));
      s.close();
    } finally {
      for (const b of back) b();
    }
    for (const x of texts) {
      assert.ok(!x.includes(tmp) && !x.includes(home), x.slice(0, 400));
      assert.ok(!/elsewhere|~\/there/.test(x), x.slice(0, 400));
    }
    const hubText = fs
      .readdirSync(t.root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), "utf8"));
    for (const x of [...texts, ...said, ...hubText])
      assert.ok(!x.includes(code) && !x.includes(spoken(code)), x.slice(0, 200));
  } finally {
    await t.close();
  }
});

test("the computer's own window opens another hub: others get nothing of it, and hear that theirs is closed", {
  skip,
}, async () => {
  const t = await shared();
  const other = makeHub(path.join(tmp, "private"), { id: "h_private", name: "private" });
  fs.writeFileSync(path.join(other, "a.md"), "# Private\n");
  try {
    const cookie = await t.signIn(),
      s = await t.stream(cookie);
    const own = (body: unknown) =>
      fetch(`http://127.0.0.1:${t.port}/api/workspace`, { method: "POST", body: JSON.stringify(body) });
    assert.equal((await own({ path: other })).status, 200);
    await until(() => s.heard.at(-1)?.type === "hub-closed");
    fs.writeFileSync(path.join(other, "b.md"), "# Private too\n");
    for (const url of ["/api/note?path=a.md", "/api/tree", "/api/workspace", "/"]) {
      const r = await t.ask(url, { headers: { cookie } });
      assert.deepEqual(id(r), [503, "malachite.msg.share-hub-closed"], url);
    }
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(s.heard.at(-1)?.type, "hub-closed");
    assert.ok(!JSON.stringify(s.heard).includes("rivate"));
    assert.equal((await own({ path: t.root })).status, 200);
    assert.equal((await t.ask("/api/tree", { headers: { cookie } })).status, 200, "open again");
    s.close();
  } finally {
    await t.close();
  }
});

test("the code's file: outside the hub, the user's only, one per hub, remade when others could read it", () => {
  const a = makeHub(path.join(tmp, "code-a"), { id: "h_same", name: "a" }),
    b = makeHub(path.join(tmp, "code-b"), { id: "h_same", name: "b" });
  const code = ensureCode(a),
    f = codeFile(a);
  assert.equal(ensureCode(a), code, "the same the next time");
  assert.notEqual(ensureCode(b), code);
  assert.ok(f.startsWith(path.join(home, "malachite", "share") + path.sep));
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  fs.chmodSync(f, 0o644);
  assert.notEqual(ensureCode(a), code);
  assert.equal(fs.statSync(codeFile(a)).mode & 0o777, 0o600);
  fs.writeFileSync(f, "short\n");
  assert.equal(readCode(a), null);
});

test("--share's address: one of this computer's; every network only by name", async () => {
  const no = (arg: string | undefined, why: RegExp) => assert.rejects(shareTo(arg, 30474), why, String(arg));
  for (const all of ["0.0.0.0", "0.0.0.0:80", "[::]", "::", "0", "[::]:99"])
    await no(all, /every network this computer is on.*--share every-network/);
  await no(undefined, /needs the address/);
  await no("--share-cells", /needs the address/);
  await no("127.0.0.1", /this computer only/);
  await no("localhost:30474", /this computer only/);
  for (const x of ["192.168.1.20:0", "192.168.1.20:70000", "a b", "http://192.168.1.20", "192.168.1.20/24"])
    await no(x, /isn't an address/);
  assert.deepEqual(await shareTo("192.168.1.20", 30474), {
    at: [{ ip: "192.168.1.20", name: "192.168.1.20" }],
    port: undefined,
    cells: false,
  });
  assert.equal((await shareTo("192.168.1.20:8080", 30474, true)).port, 8080);
  assert.equal((await shareTo("[fd00::1]:8080", 30474)).at[0].ip, "fd00::1");
  assert.equal((await shareTo("127.0.0.1:30480", 30474)).port, 30480);
  for (const ip of ["192.168.1.20", "10.0.0.4", "172.16.0.1", "100.101.2.3", "fd00::1", "127.0.0.2"])
    assert.ok(isPrivate(ip), ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1"]) assert.ok(!isPrivate(ip), ip);
});

test("a hub that holds Paperboat's own folder isn't shared", () => {
  const root = makeHub(path.join(tmp, "holds"), { id: "h_holds", name: "holds" });
  process.env.PAPERBOAT_HOME = path.join(root, "home");
  try {
    assert.throws(
      () =>
        new Share({ at: [{ ip: THERE, name: THERE }], cells: false }, root, {
          hello: "",
          hub: () => undefined,
          isPage: () => false,
          answer: async () => {},
        }),
      /holds Paperboat's own/,
    );
  } finally {
    process.env.PAPERBOAT_HOME = home;
  }
});

/** The command line, as a service runs it (its output no terminal): what it printed until `ready`, or its end. */
async function cli(args: string[], ready?: RegExp) {
  const p = spawn(process.execPath, ["server/main.ts", ...args], {
    cwd: path.join(import.meta.dirname, ".."),
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let code: number | null | undefined;
  const ended = new Promise<void>((r) => p.on("exit", (c) => ((code = c), r())));
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
  if (ready) await until(() => ready.test(out) || code !== undefined, 15_000);
  else await ended;
  return { out: () => out, code: () => code, stop: () => (p.kill(), ended) };
}
const freePort = () =>
  new Promise<number>((r) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => r(port));
    });
  });

test("the command line: what it says once, never the code outside a terminal; a new code; what it refuses", {
  skip,
}, async () => {
  const root = makeHub(path.join(tmp, "cli"), { id: "h_cli", name: "cli" });
  const port = String(await freePort());
  const help = await cli(["--help"]);
  assert.match(help.out(), /Developer options.*--share <address>.*--share-cells.*--new-share-code/s);
  const run = await cli([root, "--port", port, "--share", THERE], /avoids that/);
  try {
    const code = readCode(root)!;
    assert.match(run.out(), new RegExp(`Shared with others \\(developer option\\): http://${THERE}:${port}/`));
    assert.match(run.out(), /travel unencrypted/);
    assert.match(run.out(), /SSH tunnel or a private network such as Tailscale/);
    assert.ok(run.out().includes(codeFile(root)));
    assert.ok(!run.out().includes(spoken(code)) && !run.out().includes(code));
    assert.equal((await fetch(`http://${THERE}:${port}/api/tree`)).status, 401);
    const fresh = await cli([root, "--new-share-code"]);
    assert.equal(fresh.code(), 0);
    assert.notEqual(readCode(root), code);
    assert.ok(!fresh.out().includes(spoken(readCode(root)!)));
  } finally {
    await run.stop();
  }
  for (const [args, why] of [
    [[root, "--share"], /needs the address/],
    [[root, "--share", "0.0.0.0"], /every network/],
    [["--share", THERE], /give its folder/],
    [[root, "--share-cells"], /goes with --share/],
    [[root, "--share", "192.0.2.1"], /EADDRNOTAVAIL/],
  ] as const) {
    const r = await cli([...args, "--port", port]);
    assert.equal(r.code(), 1, args.join(" "));
    assert.match(r.out(), why);
  }
});

test("without --share: 127.0.0.1 only, with today's Host and Origin answers, and no code made", { skip }, async () => {
  const root = makeHub(path.join(tmp, "alone"), { id: "h_alone", name: "alone" });
  fs.writeFileSync(path.join(root, "a.md"), "# A\n");
  const port = await freePort();
  const run = await cli([root, "--port", String(port)], /Malachite:/);
  try {
    assert.equal(run.out(), `Malachite: alone (${root}) on http://127.0.0.1:${port}/\n`);
    await assert.rejects(fetch(`http://${THERE}:${port}/`), "nothing listens on another address");
    const at = (headers: Record<string, string>, method = "GET", url = "/api/hub") =>
      new Promise<Answer>((ok, no) => {
        http
          .request({ host: "127.0.0.1", port, path: url, method, headers, agent: false }, (res) => {
            let text = "";
            res.on("data", (d) => (text += d));
            res.on("end", () =>
              ok({ status: res.statusCode!, headers: res.headers, text, json: JSON.parse(text || "null") }),
            );
          })
          .on("error", no)
          .end(method === "GET" ? undefined : "{}");
      });
    const host = `127.0.0.1:${port}`;
    assert.equal((await at({ host })).json.root, root, "the hub's folder, as before");
    assert.equal((await at({ host: `localhost:${port}` })).status, 200);
    assert.deepEqual(id(await at({ host: "evil.example" })), [421, "malachite.msg.wrong-host"]);
    assert.deepEqual(id(await at({ host: `${THERE}:${port}` })), [421, "malachite.msg.wrong-host"]);
    assert.deepEqual(id(await at({ host, origin: "http://evil.example" }, "POST", "/api/folder")), [
      403,
      "malachite.msg.wrong-origin",
    ]);
    assert.equal((await at({ host }, "GET", "/share/sign-in")).status, 404);
    assert.equal(fs.existsSync(codeFile(root)), false);
    const page = await fetch(`http://${host}/`);
    assert.doesNotMatch(await page.text(), /data-guest/);
    for (const h of ["x-frame-options", "cross-origin-resource-policy", "set-cookie"])
      assert.equal(page.headers.get(h), null);
  } finally {
    await run.stop();
  }
});

test("gateway-only listeners require a matching hub, preserve identity and revoke streams", async () => {
  const root = makeHub(path.join(tmp, "gateway"), { id: "h_gateway", name: "Shared" });
  const key = "x".repeat(48);
  process.env.PAPERBOAT_GATEWAY_TOKEN = key;
  const app = serve(root, 0, new Control(path.join(tmp, "gateway.sock"), false));
  delete process.env.PAPERBOAT_GATEWAY_TOKEN;
  await new Promise((r) => app.server.once("listening", r));
  const url = "http://127.0.0.1:" + (app.server.address() as { port: number }).port;
  const headers = {
    "X-Paperboat-Gateway": key,
    "X-Paperboat-Hub-Id": "h_gateway",
    "X-Paperboat-Base": "/h/h_gateway/malachite",
    "X-Paperboat-Person-Id": "ada",
    "X-Paperboat-Person-Name": "Ada",
    "X-Paperboat-Person-Color": "4",
    "X-Paperboat-Session-Id": "guest1",
  };
  try {
    assert.equal((await fetch(url + "/api/index")).status, 403);
    assert.equal((await fetch(url, { headers: { ...headers, "X-Paperboat-Gateway": "bad" } })).status, 403);
    assert.equal((await fetch(url, { headers: { ...headers, "X-Paperboat-Hub-Id": "other" } })).status, 403);
    const stream = await fetch(url + "/events?window=peer-window", { headers });
    assert.equal(stream.status, 200);
    const person = app.share!.people.connected()[0];
    assert.deepEqual([person.id, person.name, person.color], ["ada", "Ada", 4]);
    const socketURL = url.replace("http:", "ws:") + "/api/live/socket?window=peer-window";
    await assert.rejects(
      once(new WebSocket(socketURL, { headers: { ...headers, "X-Paperboat-Gateway": "bad" } }), "open"),
    );
    const ws = new WebSocket(socketURL, { headers });
    await once(ws, "open");
    const revoked = once(ws, "close");
    assert.equal(
      (
        await fetch(url + "/_paperboat/revoke", {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionId: "guest1" }),
        })
      ).status,
      204,
    );
    await stream.text();
    await revoked;
    assert.equal(app.share!.people.connected().length, 0);
  } finally {
    app.server.closeAllConnections();
    app.server.close();
  }
});

test("gateway cell admission is explicit, Julia-only and scoped to this hub", async () => {
  const root = fs.realpathSync(makeHub(path.join(tmp, "cell-grant"), { id: "h_cells", name: "Shared" }));
  const hub = { root, id: "h_cells", example: null };
  const grant = { root, hub: hub.id, execute: "julia" };
  assert.equal(sharedJulia(undefined, hub), false);
  assert.equal(sharedJulia(JSON.stringify(grant), hub), true);
  for (const change of [
    { root: "/other" },
    { hub: "another" },
    { execute: true },
    { execute: "python" },
    { unknown: 1 },
  ]) {
    assert.throws(() => sharedJulia(JSON.stringify({ ...grant, ...change }), hub));
  }
  fs.writeFileSync(path.join(root, "mixed.md"), "~~~julia\n6*7\n~~~\n\n~~~python\nprint(7)\n~~~\n");
  const key = "x".repeat(48);
  const headers = {
    "X-Paperboat-Gateway": key,
    "X-Paperboat-Hub-Id": hub.id,
    "X-Paperboat-Base": "/h/h_cells/malachite",
    "X-Paperboat-Person-Id": "ada",
    "X-Paperboat-Person-Name": "Ada",
    "X-Paperboat-Person-Color": "4",
    "X-Paperboat-Session-Id": "guest1",
  };
  for (const enabled of [false, true]) {
    process.env.PAPERBOAT_GATEWAY_TOKEN = key;
    if (enabled) process.env.PAPERBOAT_SHARE_CELLS = JSON.stringify(grant);
    else delete process.env.PAPERBOAT_SHARE_CELLS;
    const app = serve(root, 0, new Control(path.join(tmp, "denied.sock"), false));
    delete process.env.PAPERBOAT_GATEWAY_TOKEN;
    delete process.env.PAPERBOAT_SHARE_CELLS;
    await once(app.server, "listening");
    const url = "http://127.0.0.1:" + (app.server.address() as net.AddressInfo).port;
    const post = async (route: string, body: object) =>
      (await fetch(url + "/api/" + route, { headers, method: "POST", body: JSON.stringify(body) })).status;
    try {
      const reply = await fetch(url + "/api/note?path=mixed.md", { headers });
      assert.equal(reply.status, 200);
      const note = (await reply.json()) as { cells: { lang: string; hash: string }[] };
      assert.equal(note.cells.length, 2);
      for (const c of note.cells)
        if (c.lang === "python" || !enabled)
          assert.equal(await post("run", { path: "mixed.md", hash: c.hash, lang: "julia" }), 403);
      assert.equal(await post("run-all", { path: "mixed.md" }), 403);
      assert.equal(await post("restart", { lang: "python" }), 403);
      assert.equal(await post("run", { path: "mixed.md", hash: "missing" }), enabled ? 409 : 403);
    } finally {
      app.server.closeAllConnections();
      app.server.close();
    }
  }
});
