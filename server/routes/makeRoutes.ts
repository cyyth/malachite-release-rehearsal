// Make a package from hub files: the files something takes, the dry run, the make, its install and its .pbpkg.
import fs from "node:fs";
import path from "node:path";
import { checkWithin } from "@paperboatlab/ui/write-server";
import { HubError } from "../hub.ts";
import { installMade, make, makeDry, makeFiles } from "../make.ts";
import { paperboat } from "../paperboatCli.ts";
import { say } from "../../shared/messages.ts";
import { type HubCtx, type Routes, routesFor } from "./context.ts";

export const makeRoutes: Routes<HubCtx> = {
  // Make a package (server/make.ts): the files something takes, the dry run (the kit's MakePackage
  // words it), the make, its install
  "POST /api/make/files": async ({ body, hub }) => {
    // the asked ones (a note, or a folder's files), else the hub's; each inside the hub, else refused
    const asked: string[] | undefined = Array.isArray(body.paths) ? body.paths.map(String) : undefined;
    const files = new Set<string>(),
      list: string[] = [];
    for (const p of asked ?? [""]) {
      const at = hub.resolve(p);
      if (p && !fs.statSync(at, { throwIfNoEntry: false })?.isDirectory()) {
        files.add(p);
        list.push(p);
      } else list.push(...hub.files(p).map((f) => f.path));
    }
    return await makeFiles((a) => paperboat(a, undefined, 60_000), [...new Set(list)], files);
  },
  ...routesFor(["POST /api/make/dry", "POST /api/make"], async ({ body, route, hub, madeHere, real }) => {
    const name = String(body.name ?? ""),
      files: string[] = Array.isArray(body.files) ? body.files.map(String) : [];
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new HubError(say("malachite.msg.package-name", { name }), 400);
    if (!files.length) throw new HubError(say("malachite.msg.no-files-to-make"), 400);
    const abs = files.map((f) => hub.resolve(f));
    const run = (a: string[]) => paperboat(a, undefined, route === "POST /api/make" ? 30 * 60_000 : 60_000);
    if (route === "POST /api/make/dry") return await makeDry(run, hub.root, name, abs);
    const licence = String(body.licence ?? "");
    if (!/^[A-Za-z0-9.+-]{1,64}( (AND|OR|WITH) [A-Za-z0-9.+-]{1,64}){0,7}$/.test(licence))
      throw new HubError(say("malachite.msg.not-a-licence", { licence }), 400);
    const inHub = body.where === "hub",
      folder = typeof body.folder === "string" ? body.folder : "";
    if (inHub) {
      hub.writable();
      // what the CLI writes in the hub: the package's folder in packages/, and its line in hub.toml
      checkWithin(hub.root, path.join(hub.root, "packages", name));
      checkWithin(hub.root, path.join(hub.root, ".malachite", "hub.toml"));
    } else if (!path.isAbsolute(folder) || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory())
      throw new HubError(say("malachite.msg.which-folder"), 400);
    const made = await make(run, {
      name,
      files: abs,
      licence,
      ...(inHub ? { hub: { root: hub.root, name: hub.name } } : { folder }),
    });
    madeHere.add(real(made.folder));
    return made;
  }),
  "POST /api/make/install": async ({ body, hub, madeFolder, real }) => {
    // Install it for me now: a folder this server made, from the hub when it is in it
    const from = madeFolder(String(body.folder ?? ""));
    const inHub = from.startsWith(`${path.join(real(hub.root), "packages")}${path.sep}`) ? hub.root : null; // --hub takes only the hub's packages/
    const installed = await installMade((a) => paperboat(a, undefined, 30 * 60_000), from, inHub);
    return { installed };
  },
  "POST /api/make/pack": async ({ body, madeFolder }) => {
    // Save as .pbpkg… (`package pack`): the made package's folder, into a folder
    const folder = madeFolder(String(body.folder ?? "")),
      to = String(body.to ?? "");
    for (const f of [folder, to])
      if (!path.isAbsolute(f) || !fs.statSync(f, { throwIfNoEntry: false })?.isDirectory())
        throw new HubError(say("malachite.msg.not-a-folder", { path: f }), 400);
    return await paperboat(["package", "pack", folder, "--to", to], undefined, 5 * 60_000);
  },
};
