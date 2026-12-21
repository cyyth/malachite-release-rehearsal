// The open hub's settings and packages: hub.toml, the packages it needs, trust, and adding or taking off one.
import { type Hub, HubError, type HubKey } from "../hub.ts";
import { answer, askAgain, needsOf, openHub, ownFolder } from "../hubPackages.ts";
import { conflictsIn, placeOf, tilde } from "../knownHubs.ts";
import { isTrusted, trust, untrust } from "../trust.ts";
import { paperboat } from "../paperboatCli.ts";
import { overviewOf } from "../overview.ts";
import { readerConf, setReader } from "../readerConf.ts";
import { say } from "../../shared/messages.ts";
import { type HubCtx, type Routes, routesFor } from "./context.ts";

/** The open hub's settings as the page shows them, with where it is. */
const hubInfo = (hub: Hub) => ({
  ...hub.conf,
  root: hub.root,
  shown: tilde(hub.root),
  place: placeOf(hub.root),
  conflicts: conflictsIn(hub.root),
  ...(hub.example ? { example: hub.example } : {}),
});

export const hubRoutes: Routes<HubCtx> = {
  "GET /api/hub": async ({ hub }) => hubInfo(hub),
  // from the note index, which holds every file with its time and size and follows the files: no walk of the hub per request
  "GET /api/hub/overview": async ({ hub, index, url }) => {
    const raw = url.searchParams.get("limit");
    const limit = raw === null || raw.trim() === "" ? undefined : Number(raw);
    return overviewOf(hub, { limit, items: index.items.values() });
  },
  "POST /api/hub/config": async ({ body, hub, history, index, saveSoon, emit }) => {
    const key = String(body.key) as HubKey,
      was = hub.conf.ignore;
    hub.set(key, String(body.value ?? ""));
    history.excludes();
    saveSoon();
    if (hub.conf.ignore !== was) {
      index.build();
      emit({ type: "files", changed: [] });
    } // the tree and index as ignore now says (the page reloads them)
    return hubInfo(hub);
  },
  // Settings › Hub › Reader: one key of .paperboat/reader.toml; the reader's settings as they now read
  "POST /api/hub/reader": async ({ body, hub, index, saveSoon }) => {
    setReader(hub, String(body.key ?? ""), String(body.value ?? ""));
    saveSoon(); // a version of it: the file belongs to the hub
    return readerConf(
      hub,
      index.list().map((i) => i.path),
    );
  },
  // the hub's packages as it opens (hubPackages.ts); an example installs nothing
  "POST /api/hub/packages/open": async ({ hub }) => {
    if (hub.example)
      return {
        hub: hub.conf.name,
        author: hub.conf.author,
        trusted: false,
        installed: [],
        failed: [],
        ask: [],
        clash: [],
        notice: [],
      };
    return await openHub(hub.root, (a) => paperboat(a, undefined, 30 * 60_000));
  },
  "POST /api/hub/packages/check": async ({ hub }) => {
    // the NeedsNotice's rows again, after its installs; Settings › Hub › Packages
    if (hub.example) return { notice: [], trusted: false };
    const id = hub.conf.id;
    return {
      notice: await needsOf(hub.root, (a) => paperboat(a, undefined, 60_000)),
      trusted: !!id && isTrusted(id, hub.root),
    };
  },
  "POST /api/hub/trust": async ({ body, hub }) => {
    // Trust this hub (Settings › Hub › Packages): kept in your settings, never in the hub
    hub.writable();
    const id = hub.conf.id;
    if (!id) throw new HubError(say("malachite.msg.hub-no-id", { hub: hub.name }), 409);
    if (body.trusted === true) trust(id, hub.root);
    else untrust(hub.root, id);
    return { trusted: isTrusted(id, hub.root) };
  },
  "POST /api/hub/packages/answer": async ({ body, hub }) => {
    hub.writable();
    const list = (x: unknown) => (Array.isArray(x) ? x : []);
    return await answer(hub.root, (a) => paperboat(a, undefined, 30 * 60_000), {
      install: list(body.install).map(String),
      trust: body.trust === true,
      asked: list(body.asked).map((x: any) => ({ name: String(x?.name), version: String(x?.version) })),
    });
  },
  "POST /api/hub/packages/ask": async ({ body, hub }) => {
    // Install all's hub packages in a hub you don't trust: the question again
    hub.writable();
    const names = Array.isArray(body.packages) ? body.packages.map(String) : [];
    return await askAgain(hub.root, (a) => paperboat(a, undefined, 60_000), names);
  },
  "POST /api/hub/packages/install": async ({ body, hub }) => {
    // the NeedsNotice's Install: the hub's own from its folder, else from an index
    hub.writable();
    const name = String(body.package ?? ""),
      version = String(body.version ?? ""),
      from = typeof body.path === "string" ? body.path : "";
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || (!from && !/^[0-9A-Za-z.+-]{1,64}$/.test(version)))
      throw new HubError(say("malachite.msg.not-a-package", { spec: `${name}@${version}` }), 400);
    // the row's path as the CLI says it (absolute), or one relative to the hub: inside the hub with links followed
    const folder = from ? ownFolder(hub.root, from) : null;
    if (from && !folder) throw new HubError(say("malachite.msg.package-not-in-folder", { path: from }), 400);
    // the hub's own in a hub you don't trust: the question again (a toolkit unticked), never a straight install
    if (folder) {
      const again = await askAgain(hub.root, (a) => paperboat(a, undefined, 60_000), [name]);
      if (!again.trusted) return { ask: again };
    }
    const args = folder
      ? ["package", "install", "--from", folder, "--hub", hub.root]
      : ["package", "install", `${name}@${version}`];
    return await paperboat(args, undefined, 30 * 60_000);
  },
  // Settings › Hub › Packages, Add to this hub… and ×: the packages you have; one added goes in
  // hub.toml [packages] at ^ the version you have; × takes an entry off, never uninstalling (the Launcher's Packages page)
  "GET /api/packages/installed": async () => {
    const all: { name?: unknown; version?: unknown }[] = await paperboat(["package", "list"], undefined, 60_000);
    return (Array.isArray(all) ? all : [])
      .map((p) => ({ name: String(p.name ?? ""), version: String(p.version ?? "") }))
      .filter((p) => p.name);
  },
  ...routesFor(["POST /api/hub/packages/add", "POST /api/hub/packages/takeoff"], async ({ body, route, hub }) => {
    const name = String(body.package ?? "");
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new HubError(say("malachite.msg.package-name", { name }), 400);
    if (route.endsWith("/add")) {
      const all: { name?: unknown; version?: unknown }[] = await paperboat(["package", "list"], undefined, 60_000);
      const have = (Array.isArray(all) ? all : []).find((p) => p.name === name);
      if (!have) throw new HubError(say("malachite.msg.package-not-yours", { name }), 404);
      if (name in hub.packages()) throw new HubError(say("malachite.msg.package-in-hub", { name, hub: hub.name }), 409);
      hub.setPackage(name, JSON.stringify(`^${String(have.version)}`));
    } else if (!hub.setPackage(name, null))
      throw new HubError(say("malachite.msg.package-not-in-hub", { name, hub: hub.name }), 404);
    return { notice: await needsOf(hub.root, (a) => paperboat(a, undefined, 60_000)) };
  }),
};
