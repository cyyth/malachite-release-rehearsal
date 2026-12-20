// `malachite <hub> --share <address>[:port]`, a developer option: other people on the network open this hub in their
// browsers. It listens on that address beside 127.0.0.1 and lets in only who typed the developer code, to this hub
// only and to the routes shareRoutes.ts opens. Nothing here runs without `--share`.
//
// Whoever can reach the address is taken for an attacker until signed in: without a session every request gets the
// sign-in page (or a refusal) and nothing of the hub, not even its name. The Host must be an address shared here (a
// name an attacker points at it, DNS rebinding, is refused) and a change's Origin this page's own. The code and the
// sessions are never in a URL, a log, an error or the hub.
import dns from "node:dns/promises";
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import { WebSocketEndpoint, type WebSocketChannel } from "@paperboatlab/collab/websocket";
import { say } from "../shared/messages.ts";
import { type Hub, HubError, paperboatHome } from "./hub.ts";
import { refusal, send } from "./responses.ts";
import { type Handler, type HubCtx, Reply } from "./routes/context.ts";
import { codeFile, ensureCode, isCode, readCode, real, spoken, Tries } from "./shareCode.ts";
import { Doors } from "./shareDoors.ts";
import { People, type Person, personName, SESSION_MS } from "./sharePeople.ts";
import { closedPage, SIGN_IN, signInPage } from "./shareSignIn.ts";
import { ANSWERS, canRead, checkFields, checkPath, openRoute, plainMessage } from "./shareRoutes.ts";
import type { Live } from "./live.ts";
import { actAs, type Check } from "./who.ts";

// ── the address ──

/** What `--share` asks for: where to listen, the port (none: Malachite's own), and whether cells run from there. */
export function sharedJulia(raw: string | undefined, hub: Pick<Hub, "id" | "root" | "example">) {
  if (!raw) return false;
  const policy = JSON.parse(raw);
  if (
    policy?.root !== hub.root ||
    policy.hub !== hub.id ||
    policy.execute !== "julia" ||
    hub.example ||
    Object.keys(policy).some((k) => !["root", "hub", "execute"].includes(k))
  ) {
    throw Error("Expected an explicit Julia cell grant for this hub.");
  }
  return true;
}

export type ShareTo = { at: { ip: string; name: string }[]; port?: number; cells: boolean };

const EVERY = "every-network";
const bad = (why: string) => new HubError(say("malachite.msg.share-address", { why }));
const inUrl = (h: string) => (net.isIPv6(h) ? `[${h}]` : h);
const plainIp = (ip: string) => (net.isIPv6(ip) ? new URL(`http://[${ip}]`).hostname.slice(1, -1) : ip);

/** `<address>[:port]` read, or refused with why. `own`: the port Malachite has on 127.0.0.1. */
export async function shareTo(arg: string | undefined, own: number, cells = false): Promise<ShareTo> {
  if (!arg || arg.startsWith("-"))
    throw bad("--share needs the address others open, one of this computer's own: --share 192.168.1.20");
  const m = /^(?:\[([^\]]+)\]|([^:]+))(?::(\d{1,5}))?$/.exec(arg) ?? (net.isIPv6(arg) ? [arg, arg] : null);
  const name = (m?.[1] ?? m?.[2])?.toLowerCase(),
    port = m?.[3] === undefined ? undefined : Number(m[3]);
  if (!name || (port !== undefined && (port < 1 || port > 65535)) || !/^[\w.:-]+$/.test(name))
    throw bad(`${arg} isn't an address, or an address and a port: 192.168.1.20 or 192.168.1.20:30480`);
  if (name === EVERY) {
    const at = Object.values(os.networkInterfaces())
      .flatMap((l) => l ?? [])
      .filter((i) => i.family === "IPv4" && !i.internal)
      .map((i) => ({ ip: i.address, name: i.address }));
    if (!at.length) throw bad("this computer is on no network now");
    return { at, port, cells };
  }
  let ip: string;
  try {
    ip = plainIp(net.isIP(name) ? name : (await dns.lookup(name, { verbatim: false })).address); // "0" is 0.0.0.0 here
  } catch {
    throw bad(`${name} isn't an address this computer knows`);
  }
  if (["0.0.0.0", "::", "::ffff:0:0"].includes(ip))
    throw bad(
      `${name} means every network this computer is on, now and later: a café's and a VPN's too. Give the one address others use, or say --share ${EVERY} for the networks it is on now`,
    );
  if ((ip === "127.0.0.1" || ip === "::1") && (port ?? own) === own)
    throw bad(
      `${name} is this computer only, where Malachite already answers on port ${own}. Give another port for it`,
    );
  return { at: [{ ip, name }], port, cells };
}

/** An address the internet doesn't route to: this computer, a home's, a private network's (Tailscale's 100.64/10). */
export const isPrivate = (ip: string) =>
  /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip) ||
  /^(::1$|f[cd]|fe[89ab])/i.test(ip);

// ── who is let in ──

/** What serve (main.ts) is given with a request from another computer. */
export type Guest = {
  /** A route's answer for others, in place of its own. */
  answers: ReadonlyMap<string, Handler<HubCtx>>;
  /** Before the route runs, its body read: its paths, and that the shared hub is still the one open. */
  check: (url: URL, body: unknown) => void;
  /** The app's page as others get it: it knows what it can't do (client/guest.ts), and nothing of this computer's. */
  page: (html: string) => string;
  /** A refusal's words without the hub's place on this computer. */
  plain: <T extends { error: string }>(refusal: T) => T;
  /** `/events`: what others hear. */
  listen: () => void;
};

/** What serve gives. */
export type ShareOf = {
  /** The server's hello, first on each `/events`. */
  hello: string;
  /** The hub open now, whichever it is. */
  hub: () => Hub | undefined;
  /** Whether a path is a file of the app's page (dist/). */
  isPage: (pathname: string) => boolean;
  answer: (req: http.IncomingMessage, res: http.ServerResponse, guest: Guest) => Promise<unknown>;
  /** The live notes of the hub (live.ts): each window's stream is its own. */
  live?: Live;
  maxPayload?: number;
};

const answers = new Map(Object.entries(ANSWERS));

export class Share {
  private servers: http.Server[] = [];
  private readonly sockets: WebSocketServer;
  /** Who is signed in, and who of them has the hub open now. */
  readonly people = new People();
  private tries = new Tries();
  private doors = new Doors();
  private sweep: NodeJS.Timeout;
  readonly to: ShareTo;
  /** The hub shared: its folder, and no other, whatever this computer's own window opens. */
  readonly root: string;
  private o: ShareOf;

  constructor(to: ShareTo, root: string, o: ShareOf) {
    this.sockets = new WebSocketServer({
      noServer: true,
      maxPayload: o.maxPayload ?? 8 << 20,
      perMessageDeflate: false,
    });
    this.to = to;
    this.root = real(root);
    this.o = o;
    // a hub that holds Paperboat's home would show the code, and every other hub's history, as files of its own
    if (`${real(paperboatHome())}${path.sep}`.startsWith(this.root + path.sep))
      throw bad(`this hub's folder holds Paperboat's own (${paperboatHome()}), which others must not see`);
    if (to.at.length) ensureCode(this.root);
    for (const a of to.at) {
      const s = http.createServer((req, res) => void this.admit(s, a, req, res));
      s.maxConnections = 256;
      s.on("connection", (c) => this.doors.came(c));
      this.attach(s, (req) => {
        const port = portOf(s);
        const host = req.headers.host?.toLowerCase();
        if (!host || !hostsFor(a, port).includes(host) || req.headers.origin !== "http://" + host) return null;
        return this.person(port, req);
      });
      this.servers.push(s);
    }
    this.sweep = setInterval(() => this.tidy(), 2000).unref();
  }

  /** Listens on every address, once Malachite has its own port. */
  async listen(own: number): Promise<string[]> {
    await Promise.all(
      this.servers.map(
        (s, i) =>
          new Promise<void>((ok, no) => {
            s.once("error", no);
            s.listen(this.to.port ?? own, this.to.at[i].ip, () => ok());
          }),
      ),
    );
    return this.urls();
  }
  urls = () => this.servers.map((s, i) => `http://${inUrl(this.to.at[i].name)}:${portOf(s)}/`);

  /** An event of the server, to those who may hear it. */
  emit(e: Record<string, unknown>) {
    const on = this.people.connected();
    if (!on.length) return;
    // another hub here now: their pages hear nothing more, and say so
    if (!this.here()) return this.leave(on, { type: "hub-closed" });
    const m = plainMessage(e, this.to.cells);
    if (!m) return;
    this.tidy();
    this.people.tell(this.people.connected(), m);
  }

  close() {
    clearInterval(this.sweep);
    for (const ws of this.sockets.clients) ws.terminate();
    this.sockets.close();
    for (const s of this.servers) {
      s.close();
      s.closeAllConnections();
    }
  }

  /** The last they hear. The stream stays open, silent: ended, the page would take Malachite for stopped, and what is
   *  typed there couldn't be saved any more. */
  private leave(who: Person[], e: Record<string, unknown>) {
    this.people.tell(who, e);
    for (const p of who) {
      p.streams.clear();
      this.o.live?.drop({ name: p.name, guest: p.id });
    }
  }
  /** Sign-ins that are over go: their time, or a new code. */
  private tidy() {
    if (this.to.at.length) this.leave(this.people.ended(readCode(this.root)), { type: "signed-out" });
  }
  private here(): Hub | undefined {
    const hub = this.o.hub();
    return hub?.root === this.root ? hub : undefined;
  }

  // ── a request ──

  attachGateway(server: http.Server, secret: string) {
    this.attach(server, (req) => {
      if (!trustedGateway(req, secret) || req.headers["x-paperboat-hub-id"] !== this.here()?.id) return null;
      return this.people.gateway.get(String(req.headers["x-paperboat-session-id"] ?? "")) ?? null;
    });
  }

  private attach(server: http.Server, authenticate: (req: http.IncomingMessage) => Person | null) {
    server.on("upgrade", (req, socket, head) => {
      const live = this.o.live;
      const id = /^\/api\/live\/socket\?window=([\w-]{8,64})$/.exec(req.url ?? "")?.[1];
      const person = authenticate(req);
      if (!id || !person || !live || !this.here()) return socket.destroy();
      const who = { name: person.name, guest: person.id, color: person.color };
      const stream = live.stream(id, who);
      if (!stream || !person.streams.has(stream) || live.sockets.has(stream)) return socket.destroy();
      this.doors.asked(req.socket, true);
      this.sockets.handleUpgrade(req, socket, head, (ws) => {
        const stop = () => ws.terminate();
        const valid = () =>
          live.stream(id, who) === stream &&
          person.streams.has(stream) &&
          authenticate(req) === person &&
          !!this.here();
        const channel: WebSocketChannel = {
          isOpen: () => ws.readyState === ws.OPEN,
          bufferedAmount: () => ws.bufferedAmount,
          send(text) {
            if (ws.bufferedAmount > 8 << 20) {
              stop();
              throw Error("Slow connection");
            }
            ws.send(text);
          },
          onMessage(f) {
            const receive = (data: Buffer, binary: boolean) => (binary ? stop() : f(data.toString()));
            ws.on("message", receive);
            return () => {
              ws.off("message", receive);
            };
          },
          onOpen: () => () => {},
          onClose(f) {
            ws.on("close", f);
            return () => {
              ws.off("close", f);
            };
          },
        };
        const endpoint = new WebSocketEndpoint(channel, (_, body) => {
          if (!valid()) {
            stop();
            return { status: 403, body: null };
          }
          if (body.window !== id || typeof body.session !== "string") return { status: 403, body: null };
          try {
            const hub = this.here()!;
            checkFields(
              openRoute("POST /api/live/steps", this.to.cells),
              new URL("http://x/api/live/steps"),
              body,
              hub,
            );
            const result = actAs(
              who,
              (rel, how) => checkPath(hub, rel, how),
              () => live.steps(body, who),
            );
            return result instanceof Reply
              ? { status: result.status, body: result.body as Record<string, unknown> }
              : { status: 200, body: result };
          } catch (e) {
            if (e instanceof HubError)
              return { status: e.status, body: { id: e.id, error: this.withoutPlaces(e.message) } };
            return { status: 500, body: null };
          }
        });
        endpoint.onPresence((body) => {
          if (!valid()) return stop();
          live.presence(id, stream, body);
        });
        live.sockets.set(stream, {
          close: stop,
          send: (event) => {
            if (!valid()) {
              stop();
              return true;
            }
            if (!canRead(this.here()!, String(event.path))) return true;
            return endpoint.event(event);
          },
        });
        stream.once("close", stop);
        ws.on("error", stop);
        ws.once("close", () => {
          live.unplug(id, stream);
          live.sockets.delete(stream);
          stream.off("close", stop);
          endpoint.dispose();
        });
      });
    });
  }

  async gateway(req: http.IncomingMessage, res: http.ServerResponse, secret: string) {
    const field = (key: string) => String(req.headers["x-paperboat-" + key] ?? "");
    const refuse = () => {
      res.writeHead(403).end();
    };
    if (!trustedGateway(req, secret)) return refuse();
    try {
      if (req.url === "/_paperboat/revoke" && req.method === "POST") {
        let body = "";
        for await (const part of req) {
          body += part;
          if (body.length > 512) return refuse();
        }
        const { sessionId } = JSON.parse(body);
        const p = this.people.gateway.get(sessionId);
        if (p) {
          this.people.gateway.delete(sessionId);
          for (const stream of p.streams) stream.end();
          this.leave([p], { type: "signed-out" });
        }
        res.writeHead(204).end();
        return;
      }
      const hub = field("hub-id"),
        base = field("base"),
        session = field("session-id"),
        id = field("person-id");
      const color = Number(field("person-color")),
        name = personName(decodeURIComponent(field("person-name")));
      if (
        !/^[a-zA-Z0-9_-]+$/.test(hub) ||
        hub !== this.here()?.id ||
        base !== "/h/" + hub + "/malachite" ||
        !session ||
        !id ||
        !name ||
        !Number.isInteger(color) ||
        color < 1 ||
        color > 5
      )
        return refuse();
      let person = this.people.gateway.get(session);
      if (!person) {
        person = { id, name, color, until: Infinity, code: "", streams: new Set() };
        this.people.gateway.set(session, person);
      }
      if (person.id !== id || person.name !== name || person.color !== color) return refuse();
      const url = new URL(req.url ?? "/", "http://x");
      await this.serveGuest(req, res, person, url, req.method === "GET" || req.method === "HEAD", base);
    } catch (e) {
      this.fail(res, e);
    }
  }

  private async admit(
    s: http.Server,
    at: { ip: string; name: string },
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) {
    this.doors.asked(req.socket, false);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "SAMEORIGIN");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    res.setHeader("referrer-policy", "same-origin");
    try {
      const port = portOf(s);
      // 127.0.0.1 and localhost: the near end of an SSH tunnel to here. No name an attacker owns is one of these
      const hosts = hostsFor(at, port);
      if (!hosts.includes((req.headers.host ?? "").toLowerCase()))
        return send(res, 421, refusal(say("malachite.msg.wrong-host")));
      const read = req.method === "GET" || req.method === "HEAD";
      const origin = req.headers.origin?.toLowerCase();
      // a browser says where a change comes from: one that doesn't say isn't Malachite's page
      if (origin === undefined ? !read : !hosts.some((h) => origin === `http://${h}`))
        return send(res, 403, refusal(say("malachite.msg.wrong-origin")));
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://x");
        decodeURIComponent(url.pathname);
      } catch {
        return send(res, 400, refusal(say("malachite.msg.bad-request", { why: "the address" })));
      }
      if (req.method === "POST" && url.pathname === SIGN_IN) return await this.signIn(port, req, res);
      const person = this.person(port, req);
      if (!person) {
        if (read && (req.headers.accept ?? "").includes("text/html")) return signInPage(res);
        return send(res, 401, refusal(say("malachite.msg.share-sign-in")));
      }
      this.doors.asked(req.socket, true);
      await this.serveGuest(req, res, person, url, read);
    } catch (e) {
      this.fail(res, e);
    }
  }
  private async serveGuest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    person: Person,
    url: URL,
    read: boolean,
    base = "",
  ) {
    // the sign-in page's own address, opened again by who is in by now
    if (read && url.pathname === SIGN_IN) return void res.writeHead(303, { location: "/" }).end();
    if (!this.here()) return this.away(req, res);
    // a file of the app's page, or a route by its name: the lists have every one, and what they haven't is refused
    const page = read && url.pathname !== "/events" && !url.pathname.startsWith("/api/") && this.o.isPage(url.pathname);
    const julia = base && this.to.cells;
    const session = req.headers["x-paperboat-session-id"];
    const permit = julia
      ? () => typeof session === "string" && this.people.gateway.get(session) === person && !!this.here()
      : undefined;
    const fields = openRoute(page ? "GET page" : `${req.method} ${url.pathname}`, this.to.cells);
    const plain: Guest["plain"] = (r) => ({ ...r, error: this.withoutPlaces(r.error) });
    const guest: Guest = {
      answers,
      check: (u, body) => {
        const hub = this.here(); // another one may have opened while the body came
        if (!hub) throw new HubError(say("malachite.msg.share-hub-closed"), 503);
        if (
          permit &&
          (!permit() ||
            (["/api/ask", "/api/restart", "/api/interrupt"].includes(u.pathname) &&
              (body as { lang?: unknown })?.lang !== "julia"))
        ) {
          throw new HubError(say("malachite.msg.share-cells-off"), 403);
        }
        checkFields(fields, u, body, hub);
      },
      page: (html) =>
        html.replace(
          /<html\b/,
          `<html data-guest="${julia ? "julia" : this.to.cells ? "cells" : "no-cells"}"${base ? ` data-base="${base}"` : ""}`,
        ),
      plain,
      listen: () => {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`: malachite\n\n${this.o.hello}`);
        person.streams.add(res);
        res.once("close", () => {
          person.streams.delete(res);
          this.o.live?.closed(res);
        });
        this.o.live?.open(res, new URL(req.url ?? "/", "http://x").searchParams.get("window"), {
          name: person.name,
          guest: person.id,
          color: person.color,
        });
      },
    };
    // what the hub keeps of it is under their name
    const check: Check = (rel, how) => {
      const hub = this.here();
      if (hub) checkPath(hub, rel, how);
    };
    await actAs(
      { name: person.name, guest: person.id, color: person.color },
      check,
      () => this.o.answer(req, res, guest),
      permit,
    );
  }
  private fail(res: http.ServerResponse, e: unknown) {
    if (res.destroyed || res.socket?.destroyed) return; // they went away before the answer: nothing to say, and no error
    if (e instanceof HubError) return send(res, e.status, { error: this.withoutPlaces(e.message), id: e.id });
    console.error(`malachite: share: ${(e as Error).message}`);
    if (res.headersSent) res.destroy();
    else send(res, 500, refusal(say("malachite.msg.server-failed", { error: "the terminal running it says why" })));
  }

  /** The hub's folder, the user's home and Paperboat's in a message: by what they are, never where. */
  private withoutPlaces(s: string): string {
    return withoutPlaces(this.root, s);
  }

  private away(req: http.IncomingMessage, res: http.ServerResponse) {
    if ((req.headers.accept ?? "").includes("text/html")) return closedPage(res);
    return send(res, 503, refusal(say("malachite.msg.share-hub-closed")));
  }

  // a cookie is sent to every port of its host: one per port, or two Malachites there would sign each other out
  private cookie = (port: number) => `malachite_${port}`;
  /** Who asks, if they are signed in and it still holds. */
  private person(port: number, req: http.IncomingMessage): Person | null {
    const code = readCode(this.root);
    for (const c of (req.headers.cookie ?? "").split(/;\s*/)) {
      const p = c.startsWith(`${this.cookie(port)}=`) ? this.people.find(c.slice(c.indexOf("=") + 1), code) : null;
      if (p) return p;
    }
    return null;
  }

  private async signIn(port: number, req: http.IncomingMessage, res: http.ServerResponse) {
    let body = "";
    for await (const d of req) {
      body += d;
      if (body.length > 2048) {
        signInPage(res, { status: 413, code: "That is too long for a code and a name." });
        return void req.destroy();
      }
    }
    const form = new URLSearchParams(body),
      name = personName(form.get("name") ?? ""),
      who = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""),
      wait = this.tries.wait(who);
    if (wait)
      return signInPage(res, { status: 429, name, wait, code: `Too many wrong codes. Try again in ${inWords(wait)}.` });
    // before the code is looked at, so this says nothing of it
    if (!name) return signInPage(res, { status: 400, noName: "Type your name too." });
    const code = readCode(this.root);
    if (!code || !isCode(form.get("code") ?? "", code)) {
      this.tries.wrong(who);
      const next = this.tries.wait(who);
      return signInPage(res, {
        status: 401,
        name,
        wait: next,
        code: `That isn't the code of this hub. Look in the terminal again, and try again in ${inWords(next)}.`,
      });
    }
    this.tries.right(who);
    this.tidy();
    const token = this.people.add(name, code);
    res.writeHead(303, {
      location: "/",
      "cache-control": "no-store",
      "set-cookie": `${this.cookie(port)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`,
    });
    res.end();
  }
}

/** The hub's folder, the user's home and Paperboat's in a message: by what they are, never where. */
export function withoutPlaces(root: string, s: string): string {
  return s
    .replaceAll(root + path.sep, "")
    .replaceAll(root, "the hub")
    .replaceAll(paperboatHome(), "Paperboat's folder")
    .replaceAll(os.homedir(), "~");
}

function trustedGateway(req: http.IncomingMessage, secret: string) {
  const token = Buffer.from(String(req.headers["x-paperboat-gateway"] ?? ""));
  return (
    req.socket.remoteAddress === "127.0.0.1" &&
    token.length === Buffer.byteLength(secret) &&
    timingSafeEqual(token, Buffer.from(secret))
  );
}

const hostsFor = (at: ShareTo["at"][number], port: number) =>
  [...new Set([at.name, at.ip, "127.0.0.1", "localhost"])].flatMap((h) =>
    port === 80 ? [inUrl(h), `${inUrl(h)}:80`] : [`${inUrl(h)}:${port}`],
  );
const portOf = (s: http.Server) => (s.address() as net.AddressInfo | null)?.port ?? 0;
const inWords = (s: number) =>
  s < 60 ? `${s} second${s === 1 ? "" : "s"}` : `${Math.ceil(s / 60)} minute${s > 60 ? "s" : ""}`;

// ── the command line ──

export const SHARE_HELP = `
Developer options, for a home network:
  --share <address>[:port]   others on the network open this hub in their browsers at that address of this computer,
                             with a developer code the terminal shows. The same port unless given
  --share-cells              others may also run the notes' cells, which is running code on this computer
  --new-share-code           a new code: everybody signed in is signed out (alone, or with --share)`;

/** The share options taken off the command line. */
export function shareArgs(args: string[]): { share?: string; asked: boolean; cells: boolean; fresh: boolean } {
  const has = (f: string) => {
    const i = args.indexOf(f);
    return i >= 0 && !!args.splice(i, 1);
  };
  const cells = has("--share-cells"),
    fresh = has("--new-share-code"),
    i = args.indexOf("--share"),
    share = i >= 0 ? args.splice(i, 2)[1] : undefined;
  return { share, asked: i >= 0, cells, fresh };
}

/** What the terminal says once as sharing starts. The code only in a terminal: elsewhere (a service's log) its file. */
export function shareWords(share: Share, tty: boolean): string {
  const code = readCode(share.root);
  return [
    `Shared with others (developer option): ${share.urls().join(" ")}`,
    `  this hub only; its cells ${share.to.cells ? "run from there too, as code on this computer (--share-cells)" : "don't run from there"}`,
    `  developer code: ${tty && code ? spoken(code) : `in ${codeFile(share.root)}`}`,
    "  Plain http: the code and the notes travel unencrypted on that network, and who can listen there can read them.",
    "  An SSH tunnel or a private network such as Tailscale avoids that.",
    ...(share.to.at.every((a) => isPrivate(a.ip))
      ? []
      : ["  This isn't a home network's address: the internet may reach it. Share a private one instead."]),
  ].join("\n");
}
