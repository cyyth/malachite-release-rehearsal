// The routes that work without a hub: what is open and switching it, the hubs this machine knows, recent files,
// the shared settings, About, the apps and the sessions running.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HubError, SCHEMA, exampleAbove } from "../hub.ts";
import {
  addRecent,
  defaultFolder,
  dropRecent,
  forget,
  hubAbove,
  infos,
  known,
  readConfigFile,
  recent,
  settings,
  tilde,
} from "../knownHubs.ts";
import { broughtBy, removeBrought } from "../hubPackages.ts";
import { paperboat, registryApps } from "../paperboatCli.ts";
import { paperboatVersion } from "../control.ts";
import { say } from "../../shared/messages.ts";
import { untrust } from "../trust.ts";
import { type Ctx, type Routes, Reply, refusal } from "./context.ts";

export const workspaceRoutes: Routes<Ctx> = {
  "GET /api/workspace": async ({ workspace, ask, current }) => ({
    workspace: workspace(),
    home: os.homedir(),
    // what the open hub has to say once (a line it added to its .gitignore), in the catalogue's words
    notices: current()?.hub.takeNotices() ?? [],
    ...(ask && { notHub: { name: path.basename(ask), path: ask } }),
  }),
  // { id }: a known hub; { path }: a folder or a file (its hub), { path, make: true }: a plain folder made a hub; {}: close
  "POST /api/workspace": async ({ body, workspace, switchTo, current }) => {
    if (typeof body.id === "string") {
      const h = infos().find((x) => x.id === body.id);
      if (!h) throw new HubError(say("malachite.msg.no-such-hub"), 404);
      if (h.missing) throw new HubError(say("malachite.msg.hub-folder-missing", { name: h.name, path: h.shown }), 410);
      switchTo(h.path);
      return { workspace: workspace() };
    }
    if (typeof body.path !== "string") {
      switchTo(null);
      return { workspace: null };
    }
    const typed = body.path.trim();
    if (!/^(\/|~(\/|$)|[A-Za-z]:[\\/])/.test(typed)) throw new HubError(say("malachite.msg.whole-path"));
    const abs = path.resolve(typed.replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(abs)) {
      dropRecent({ kind: "hub", path: abs });
      dropRecent({ kind: "file", path: abs });
      throw new HubError(say("malachite.msg.path-not-there", { path: tilde(abs) }), 404);
    }
    const isFile = fs.statSync(abs).isFile(),
      folder = isFile ? path.dirname(abs) : abs;
    const inExample = exampleAbove(folder);
    if (!hubAbove(folder) && body.make === true && inExample)
      throw new HubError(
        say("malachite.msg.folder-in-example", { name: path.basename(folder), example: inExample.id }),
        403,
      );
    const root = hubAbove(folder) ?? (body.make === true ? folder : null);
    // Malachite works in hubs only: a plain folder asks to become one (the page's NotAHub)
    if (!root)
      return new Reply(409, {
        ...refusal(say("malachite.msg.folder-not-a-hub", { name: path.basename(folder) })),
        notHub: { name: path.basename(folder), path: folder },
      });
    switchTo(root);
    const open = isFile
      ? path.relative(current()!.hub.root, fs.realpathSync(abs)).split(path.sep).join("/")
      : undefined;
    if (open) addRecent({ kind: "file", path: path.join(current()!.hub.root, open), hub: current()!.hub.id });
    return { workspace: workspace(), open };
  },
  "GET /api/hubs": async () => infos(),
  // removing a hub from the list: what only it brought is offered first; the removal forgets it,
  // takes back its trust (as `malachite hub remove` does), and removes the packages ticked
  "POST /api/hubs/brought": async ({ body }) => {
    const id = String(body.id),
      k = known().find((h) => h.id === id);
    return k ? await broughtBy(id, k.path, (a) => paperboat(a, undefined, 60_000)) : { remove: [], stays: [] };
  },
  "POST /api/hubs/remove": async ({ body }) => {
    const id = String(body.id),
      k = known().find((h) => h.id === id);
    const names = Array.isArray(body.packages) ? body.packages.map(String) : [];
    const done =
      k && names.length
        ? await removeBrought(id, k.path, (a) => paperboat(a, undefined, 30 * 60_000), names)
        : { removed: [], failed: [] };
    forget(id);
    if (k) untrust(k.path, id);
    return done;
  },
  "POST /api/hubs/new": async ({ body, workspace, switchTo }) => {
    // New hub…: in ~/Documents/paperboat/<name>, and Malachite works in it
    const name = String(body.name ?? "").trim();
    const dir = defaultFolder(name);
    if (fs.existsSync(dir)) throw new HubError(say("malachite.msg.hub-folder-exists", { path: dir }), 409);
    fs.mkdirSync(dir, { recursive: true });
    switchTo(dir);
    return { workspace: workspace() };
  },
  "GET /api/recent": async () => ({ version: 1, recent: recent() }),
  "POST /api/recent": async ({ body, need }) => {
    // a file the page opened, in the open hub
    const { hub } = need();
    addRecent({ kind: "file", path: hub.resolve(String(body.path)), hub: hub.id });
    return {};
  },
  "POST /api/recent/clear": async () => {
    dropRecent();
    return {};
  },
  "GET /api/settings": async () => settings(),
  // a patch, the keys that changed: `paperboat settings set` merges it under the lock every app's writes share
  // (another app's keys stay; last writer wins per key); the kit's schema checks the values as the page reads them
  "PUT /api/settings": async ({ body }) => {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new HubError(say("malachite.msg.bad-request", { why: "a patch: the settings that changed" }));
    return await paperboat(["settings", "set"], JSON.stringify(body), 10_000);
  },
  "GET /api/config": async () => {
    return readConfigFile(); // malachite.toml: the editor settings and Files' choice as kept before settings.json, read once to move them
  },
  // About: the hub format and Paperboat's version (null: not installed); never starts paperboatd
  "GET /api/about": async () => ({ format: SCHEMA, paperboat: await paperboatVersion() }),
  "POST /api/launcher": async ({ body }) => {
    // Manage runtimes…; Show in Packages (a package made)
    await paperboat(["launcher", "--page", body.page === "packages" ? "packages" : "runtimes"]);
    return {};
  },
  "GET /api/apps": async ({ url }) => await registryApps(url.searchParams.has("fresh")).catch(() => []),
  "GET /api/sessions": async () => {
    return await paperboat(["session", "list"], undefined, 10_000).catch(() => []); // what runs now: Switch app…
  },
};
