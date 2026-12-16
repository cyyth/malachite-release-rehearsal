// The Malachite app server: `malachite [<hub>] [--port N]`. Serves the page (dist/), a JSON API over the
// hub it works in (switched at runtime: open, new, close; none is the Start page), the shared store
// (`recent.json`, `settings.json`), and Server-Sent Events for what changes (files, cells, runtimes). It listens on 127.0.0.1 only
// and answers only requests addressed to it (Host) from its own page (Origin), so a web page elsewhere
// can't drive it.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PAGE_ROUTE, serverHello, servePage } from "@paperboatlab/ui/app-server";
import { checkWritable, WriteError } from "@paperboatlab/ui/write-server";
import { SITE_ROUTE, serveSite } from "./site.ts";
import { Control, ControlError } from "./control.ts";
import { Index } from "./noteIndex.ts";
import { NoSession, Sessions } from "./sessions.ts";
import { History } from "./history.ts";
import { Hub, HubError, isViewPath, launched } from "./hub.ts";
import { addRecent, hubAbove, remember, settings, watchSettings } from "./knownHubs.ts";
import { say } from "../shared/messages.ts";
import { diskFull } from "./disk.ts";
import { refusal, send, stream, TYPES } from "./responses.ts";
import { ANSWERED, type Ctx, type Handler, type HubCtx, type Open, Reply, type Workspace } from "./routes/context.ts";
import { cellRoutes } from "./routes/cellRoutes.ts";
import { workspaceRoutes } from "./routes/workspaceRoutes.ts";
import { fileRoutes } from "./routes/fileRoutes.ts";
import { hubRoutes } from "./routes/hubRoutes.ts";
import { exampleRoutes } from "./routes/exampleRoutes.ts";
import { makeRoutes } from "./routes/makeRoutes.ts";
import { readerRoutes } from "./routes/readerRoutes.ts";
import { siteRoutes } from "./routes/siteRoutes.ts";

export const DEFAULT_PORT = 30474; // Malachite's home port (paperboat/apps.toml); other hubs get --port from the CLI (30500–30599)
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
/** The API, by `"METHOD /path"`: what works without a hub, and what works in the open one. */
const WITHOUT_HUB = new Map(Object.entries<Handler<Ctx>>({ ...workspaceRoutes, ...exampleRoutes }));
const IN_HUB = new Map(
  Object.entries<Handler<HubCtx>>({
    ...cellRoutes,
    ...makeRoutes,
    ...hubRoutes,
    ...readerRoutes,
    ...siteRoutes,
    ...fileRoutes,
  }),
);
const UPLOAD_MAX = 2 ** 31; // 2 GiB: a video from a lab camera, not a disk image
/** How long the files stay still before an idle version: a burst of edits is one version, not one per keystroke. */
const HISTORY_IDLE_MS = 120_000;

export type { Workspace };

/** `ask`: a plain folder the page offers to make a hub (NotAHub) instead of making it one unasked. `historyIdleMs`:
 *  how long the hub's files must be still before the idle version (two minutes; the tests take less, so they need
 *  not wait). */
export function serve(
  hubDir: string | null,
  port = DEFAULT_PORT,
  control = new Control(),
  ask?: string,
  { historyIdleMs = HISTORY_IDLE_MS }: { historyIdleMs?: number } = {},
) {
  const clients = new Set<http.ServerResponse>();
  const emit = (e: Record<string, unknown>) => {
    const s = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of clients) c.write(s);
  };
  // who this server is, first on each /events connection (the kit's ServerHello; ServerGone in the page, QA U2)
  const hello = serverHello();
  // the folders this server's make wrote, by their real path: Install it for me now and Save as .pbpkg… take only these,
  // so the page installs or packs nothing but what it just made (as Simplicial's and Articula's servers)
  const madeHere = new Set<string>();
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const madeFolder = (p: string) => {
    if (!path.isAbsolute(p) || !madeHere.has(real(p)))
      throw new HubError(say("malachite.msg.not-made-here", { path: p }), 400);
    return real(p);
  };

  const VERSIONS = "versions of this hub";
  const notKept = (what: string) => say("malachite.msg.not-kept", { what });
  /** What is kept beside the hub: with no room for it the hub opens all the same, and says so (malachite#535). */
  const keep = (hub: Hub, what: string, write: () => void) => {
    try {
      write();
    } catch (e) {
      if (!diskFull(e)) throw e;
      hub.notice(notKept(what));
    }
  };

  /** Opens a hub: its settings (made on a plain folder), the history, the index, the sessions, the watcher. */
  const work = (dir: string): Open => {
    // what the open does, for the page's Start (its words show past 2 s; sent before each long step, which
    // holds the event loop)
    const doing = (detail: string) => emit({ type: "opening", detail });
    const hub = new Hub(dir);
    // $PAPERBOAT_HOME/hubs.toml: every app's list of hubs (an example: never)
    keep(hub, "this hub in your list of hubs", () => remember(hub.id, hub.root));
    // while this serves the hub, `paperboat hub move` refuses to move it from under us (an example is no hub to move)
    const serving = path.join(hub.root, ".malachite", "serving.pid");
    if (!hub.example) fs.writeFileSync(serving, String(process.pid));
    // the history: other machines' pasts first, then what changed while no Malachite was watching
    doing("Reading the history");
    const history = new History(hub);
    if (history.full) hub.notice(notKept(VERSIONS));
    keep(hub, VERSIONS, () => {
      history.merge();
      history.save(history.versions(".", 1).length ? "Changes while Malachite was closed" : undefined);
    });
    let packTimer: NodeJS.Timeout | undefined, saveTimer: NodeJS.Timeout | undefined;
    const pack = () => {
      clearTimeout(packTimer);
      try {
        history.pack();
      } catch (e) {
        console.error(`malachite: history: ${(e as Error).message}`);
      }
    };
    // one version, now: whatever changed since the last one (null when nothing did)
    let saidFull = false; // no version for want of room: said once, until one is made again
    const commit = () => {
      try {
        const id = history.save();
        if (id) saidFull = false;
        if (id && !packTimer)
          packTimer = setTimeout(() => {
            packTimer = undefined;
            pack();
          }, 5 * 60_000).unref();
        return id;
      } catch (e) {
        console.error(`malachite: history: ${(e as Error).message}`);
        if (diskFull(e) && !saidFull) {
          saidFull = true;
          emit({ type: "notices", notices: [notKept(VERSIONS)] });
        }
        return null;
      }
    };
    const saveSoon = () => {
      // a version once the files have been still for a while; the bundle every few minutes after that
      clearTimeout(saveTimer);
      saveTimer = setTimeout(commit, historyIdleMs).unref(); // never what keeps the process up: closing saves anyway
    };
    /** A version now, not when the idle time is over: what the timer had pending is committed, not dropped. */
    const flushHistory = () => {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      return commit();
    };
    // what was trashed longer ago than the hub's keep leaves (Settings › Hub › Keep history)
    try {
      hub.clearTrash();
    } catch (e) {
      console.error(`malachite: trash: ${(e as Error).message}`);
    }
    const index = new Index(hub);
    index.build((n) => doing(`Indexing ${n.toLocaleString("en").replace(/,/g, " ")} files`));
    hub.onEvent = (e) => emit({ type: "log", event: e });
    const sessions = new Sessions(hub, control, emit, (l, from) => index.resolve(l, from));

    // the index follows the files: whoever changed them (this server, an editor, git)
    let pending = new Set<string>(),
      timer: NodeJS.Timeout | undefined;
    const watcher = hub.watch((rel) => {
      pending.add(rel);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const changed = [...pending];
        pending = new Set();
        // what changed, with its items: the page patches its tree and index instead of asking for them again
        // a views/ that comes back while the hub is open (a sync from a computer with 0.7.3): its views move now,
        // not at the next open, so none is listed twice
        const old = changed.some((p) => p === "views" || (isViewPath(p) && p.startsWith("views/")));
        const moved = old ? hub.moveViews() : [];
        emit({ type: "files", changed, ...index.apply(changed) });
        if (moved.length || changed.some(isViewPath)) emit({ type: "views" }); // a view still in views/
        saveSoon();
      }, 120);
    });
    // the Views page's files in .malachite/views/, which the tree's watch leaves out (a dot folder)
    let viewsTimer: NodeJS.Timeout | undefined;
    const viewsWatcher = hub.watchViews(() => {
      clearTimeout(viewsTimer);
      viewsTimer = setTimeout(() => {
        emit({ type: "views" });
        saveSoon();
      }, 120);
    });
    const close = () => {
      watcher.close();
      viewsWatcher.close();
      clearTimeout(viewsTimer);
      clearTimeout(timer);
      clearTimeout(saveTimer);
      clearTimeout(packTimer);
      sessions.stop(); // this hub's sessions end; the daemon connection stays for the next hub
      try {
        history.save();
        history.pack();
      } catch {
        /* the next open saves it */
      }
      try {
        if (!hub.example && fs.readFileSync(serving, "utf8") === String(process.pid)) fs.rmSync(serving);
      } catch {
        /* gone */
      }
    };
    return { hub, history, index, sessions, saveSoon, holdSave: () => clearTimeout(saveTimer), flushHistory, close };
  };

  let cur: Open | null = null;
  process.on("exit", () => cur?.close());
  // an example says so: the page is read-only there and shows its banner, however it was opened
  const workspace = (): Workspace =>
    cur
      ? {
          kind: "hub",
          root: cur.hub.root,
          name: cur.hub.name,
          hub: cur.hub.id,
          ...(cur.hub.example ? { example: cur.hub.example } : {}),
        }
      : null;
  /** Switches the hub at runtime (null: none, the Start page): the new one opens before the old one closes,
   *  so a hub that can't open leaves the page where it was. */
  const switchTo = (dir: string | null) => {
    if (dir && cur && fs.realpathSync(dir) === cur.hub.root) return;
    const next = dir ? work(dir) : null;
    cur?.close();
    cur = next;
    ask = undefined;
    if (cur) {
      const { hub } = cur;
      keep(hub, "this hub in your recent files", () => addRecent({ kind: "hub", path: hub.root, hub: hub.id }));
    }
    emit({ type: "workspace" });
  };
  const need = (): Open => {
    if (!cur) throw new HubError(say("malachite.msg.no-hub-open"), 409);
    return cur;
  };
  if (hubDir) switchTo(hubDir);

  const host = () => [
    `127.0.0.1:${server.address() && (server.address() as any).port}`,
    `localhost:${(server.address() as any)?.port}`,
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    try {
      if (!host().includes(req.headers.host ?? "")) return send(res, 421, refusal(say("malachite.msg.wrong-host")));
      if (req.method !== "GET" && req.headers.origin && !host().some((h) => req.headers.origin === `http://${h}`))
        return send(res, 403, refusal(say("malachite.msg.wrong-origin")));
      // a web page in the hub, for the user's browser (the kit's Open in browser): sandboxed, its files beside it
      if (url.pathname.startsWith(PAGE_ROUTE)) return servePage(req, res, cur?.hub.root, url.pathname);
      // the open hub's last site export, read-only, as a static server shows it (the export's Open in browser)
      if (url.pathname.startsWith(SITE_ROUTE)) return serveSite(req, res, cur?.hub, url.pathname);
      if (!url.pathname.startsWith("/api/") && url.pathname !== "/events") return file(res, url.pathname);
      if (url.pathname === "/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(": malachite\n\n");
        res.write(hello);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      const q = (k: string) => {
        const v = url.searchParams.get(k);
        if (v === null) throw new HubError(say("malachite.msg.bad-request", { why: `missing ${k}` }));
        return v;
      };
      // a file's bytes (a picture dropped in a note, an edited picture): before the JSON body is read
      if (req.method === "POST" && url.pathname === "/api/upload") {
        const { hub, index } = need();
        hub.writable();
        const p = await upload(req, hub, q("path"), url.searchParams.get("replace") === "1");
        index.update(p);
        return send(res, 200, { path: p });
      }
      const body = req.method === "GET" ? {} : await json(req);
      const route = `${req.method} ${url.pathname}`;
      const c: Ctx = {
        body,
        url,
        q,
        req,
        res,
        route,
        emit,
        workspace,
        switchTo,
        need,
        current: () => cur,
        ask,
        madeHere,
        madeFolder,
        real,
      };
      // what works without a hub: the workspace, the hubs, the shared store, About, the examples; the rest needs one
      const free = WITHOUT_HUB.get(route);
      if (free) return respond(res, await free(c));
      const open = need(),
        inHub = IN_HUB.get(route);
      if (inHub) return respond(res, await inHub({ ...c, ...open }));
      return send(res, 404, refusal(say("malachite.msg.bad-request", { why: `no ${route}` })));
    } catch (e) {
      // a refusal names its catalogue message (shared/messages.ts): the page's toast offers Learn more on its page
      if (e instanceof HubError) return send(res, e.status, { error: e.message, id: e.id });
      if (e instanceof ControlError) return send(res, 503, { error: e.message, id: e.id });
      if (e instanceof NoSession) return send(res, 409, { error: e.message, id: e.id });
      // a file not saved (read-only, a full disk): the kit's words name it, and it is as it was
      if (e instanceof WriteError)
        return send(res, e.status, refusal(say("malachite.msg.write-refused", { error: e.message })));
      // a disk that takes no write, in plain words (the file is as it was: every write is whole or not at all); only for
      // the system's bare line: one that already says what failed (the trash: "a.csv couldn't go to the trash: …") stays
      const bare = String((e as Error).message).startsWith(`${(e as NodeJS.ErrnoException).code}:`);
      const code = bare ? (e as NodeJS.ErrnoException).code : "";
      if (code === "ENOSPC" || code === "EDQUOT") return send(res, 507, refusal(say("malachite.msg.disk-full")));
      if (code === "EACCES" || code === "EPERM" || code === "EROFS")
        return send(res, 403, refusal(say("malachite.msg.write-denied")));
      console.error(e);
      return send(res, 500, refusal(say("malachite.msg.server-failed", { error: String((e as Error).message ?? e) })));
    }
  });

  server.listen(port, "127.0.0.1");
  // settings.json changed (another app, the Launcher, another window): every page takes it at once
  const unwatch = watchSettings(() => emit({ type: "settings", settings: settings() }));
  server.on("close", () => {
    unwatch();
    cur?.close();
    cur = null;
    control.close();
    for (const c of clients) c.end();
  });
  return {
    server,
    get hub() {
      return cur?.hub;
    },
    workspace,
  };
}

function json(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (d) => {
      s += d;
      if (s.length > 32 << 20) {
        reject(new HubError(say("malachite.msg.too-large"), 413));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        reject(new HubError(say("malachite.msg.bad-request", { why: "bad JSON" })));
      }
    });
    req.on("error", reject);
  });
}

function file(res: http.ServerResponse, p: string) {
  // a folder's page: / is the app, /reader/ Malachite reader
  const rel = `${decodeURIComponent(p).replace(/^\/+/, "")}${p.endsWith("/") ? "index.html" : ""}`;
  const abs = path.resolve(DIST, rel);
  if (!abs.startsWith(DIST + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile())
    return send(res, 404, refusal(say("malachite.msg.file-not-found", { path: rel })));
  // the page's first frame in the user's theme (a picked light or dark; system: the browser's own), before its script
  if (rel === "index.html" || rel === "reader/index.html") {
    const t = settings().theme,
      html = fs.readFileSync(abs, "utf8");
    res.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-store" });
    return res.end(t === "light" || t === "dark" ? html.replace(/<html\b/, `<html data-theme="${t}"`) : html);
  }
  stream(res, abs, { "content-type": TYPES[path.extname(abs)] ?? "application/octet-stream" });
}

/** A route's result as the response: its JSON (200 unless a `Reply` says otherwise), or nothing when the route has
 *  answered itself. */
function respond(res: http.ServerResponse, out: unknown) {
  if (out === ANSWERED) return;
  return out instanceof Reply ? send(res, out.status, out.body) : send(res, 200, out);
}

/** A file written from the request's bytes: to a temporary name, then renamed, so a cut-off upload leaves
 *  nothing half-written. `replace` sends what was there to the trash (it can come back) once the new file is whole; otherwise
 *  a taken name becomes "<name> (2)". Returns the path written. */
async function upload(req: http.IncomingMessage, hub: Hub, rel: string, replace: boolean): Promise<string> {
  let to = rel;
  if (!path.extname(to) || /(^|\/)\./.test(to)) throw new HubError(say("malachite.msg.upload-name", { path: rel }));
  fs.mkdirSync(path.dirname(hub.resolve(to)), { recursive: true });
  let claimed = false;
  const replacing = replace && fs.existsSync(hub.resolve(to));
  if (!replacing) {
    // the free name claimed with an exclusive create, so two uploads at once never take the same one
    const ext = path.extname(to),
      stem = to.slice(0, -ext.length);
    for (let n = 2; ; n++) {
      try {
        fs.closeSync(fs.openSync(hub.resolve(to), "wx"));
        claimed = true;
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        to = `${stem} (${n})${ext}`;
      }
    }
  }
  const abs = hub.resolve(to),
    tmp = `${abs}.${process.pid}.upload.tmp`;
  // The bytes come as a stream (up to 2 GiB), which the kit's writeWhole doesn't take: written beside the file here, by
  // its rules. A read-only picture is refused before a byte of the new one is kept, and one replaced keeps its mode
  let mode: number | undefined;
  try {
    mode = replacing ? checkWritable(abs) : undefined;
  } catch (e) {
    req.resume(); // read and let go, so the refusal reaches the page
    throw e;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      let n = 0;
      const out = fs.createWriteStream(tmp);
      req.on("data", (d: Buffer) => {
        n += d.length;
        if (n > UPLOAD_MAX) {
          req.destroy();
          out.destroy();
          reject(new HubError(say("malachite.msg.upload-too-large"), 413));
        }
      });
      req.on("error", reject);
      out.on("error", (e) => {
        req.unpipe(out);
        req.resume(); // the rest is read and let go, so the refusal reaches the page
        reject(e);
      });
      out.on("finish", () => resolve());
      req.pipe(out);
    });
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    // the old one goes to the trash only once the new one is whole, and comes back if that can't take its place
    const old = replacing ? hub.trash(to) : null;
    try {
      fs.renameSync(tmp, abs);
    } catch (e) {
      if (old) hub.restore(old.id);
      throw e;
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (claimed) fs.rmSync(abs, { force: true });
    throw e;
  }
  hub.log(replace && to === rel ? "file.replaced" : "file.added", to, { bytes: fs.statSync(abs).size });
  return to;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2);
  const pi = args.indexOf("--port");
  const port = pi >= 0 ? Number(args.splice(pi, 2)[1]) : Number(process.env.MALACHITE_PORT ?? DEFAULT_PORT);
  const dir = args[0];
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      "usage: malachite [<hub folder>] [--port N]\n  Serves Malachite on 127.0.0.1, in the hub the folder is in, or on the Start page (a plain folder: it asks to make it a hub).\n       malachite hub …  the hubs this machine knows (paperboat hub …)",
    );
    process.exit(0);
  }
  if (dir) fs.mkdirSync(dir, { recursive: true });
  // the package changes Malachite makes through paperboat say so in the Launcher's bell; `app open` sets it
  process.env.PAPERBOAT_FROM ||= "malachite";
  // `paperboat example open` says the folder is an example (PAPERBOAT_EXAMPLE): it opens as the hub, as it
  // is; else a folder in a hub opens that hub, and a plain one is the Start page, asking to make it one
  const root = dir ? (launched(dir) ? path.resolve(dir) : hubAbove(dir)) : null;
  // a hub that can't be opened says why in its own words, not with a stack
  let started: ReturnType<typeof serve>;
  try {
    started = serve(root, port, undefined, dir && !root ? path.resolve(dir) : undefined);
  } catch (e) {
    if (!(e instanceof HubError)) throw e;
    console.error(`malachite: ${e.message}`);
    process.exit(1);
  }
  const { server, hub } = started;
  server.on("listening", () =>
    console.log(`Malachite: ${hub ? `${hub.name} (${hub.root})` : "no hub"} on http://127.0.0.1:${port}/`),
  );
  server.on("error", (e) => {
    console.error(`malachite: ${e.message}`);
    process.exit(1);
  });
  for (const s of ["SIGINT", "SIGTERM"])
    process.on(s, () => {
      server.close();
      process.exit(0);
    });
}
