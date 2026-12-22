// The app server's API (server/main.ts), typed for the page.
import { appBase } from "./guest.ts";
import type { MakeDry } from "@paperboatlab/ui/packages";
import { sha256Hex } from "@paperboatlab/ui/pbr";
import type { Ask, Brought, Installed } from "./hubAsk.ts";
import type { HubNeedRow } from "./hubNotice.ts";
import type { TemplateShelf } from "./templateWords.ts";
import type { Example, RuntimeSession } from "@paperboatlab/ui";
import { editorFromToml } from "@paperboatlab/ui/editor";
import { shownIn } from "./filesShown.ts";
import { withoutBom } from "../shared/text.ts";
import type { HubPlace as Place } from "@paperboatlab/ui/hub";
import type { FileOpReason, FileOps, Stamp } from "@paperboatlab/ui/files";
import { httpSettingsIO, type SettingsIO, type AppSession, type RecentStore } from "@paperboatlab/ui/workspace";
import type { RegistryApp } from "./files.tsx";
import { ask, listen, NoAnswer, refusedAs, serverName } from "./connection.ts";
import { goneBy, guest, guestSettings, NO_CELLS, unasked } from "./guest.ts";
import { docsUrl } from "./help.ts";
import type { Contents } from "../shared/reader/contents.ts";
import type {
  Cell,
  Entry,
  Item,
  Lang,
  LinkImpact,
  LinksRewritten,
  Made,
  Output,
  Props,
  ReaderConf,
  ReaderKey,
  Run,
  StaleLinks,
  StationInfo,
  Trashed,
  VersionDiffResponse,
  ViewFile,
} from "../shared/types.ts";

export { listen, NoAnswer };
export type { Cell, Entry, Item, Lang, Made, Output, Props, Run, StaleLinks, Trashed };
/** A hub's packages as it opens (server/hubPackages.ts's Opened). */
export type HubPackages = {
  hub: string;
  author: string;
  trusted: boolean;
  installed: Installed[];
  failed: { name: string; version: string; why: string }[];
  ask: Ask[];
  clash: { name: string; have: string | null; from: string | null }[];
  notice: HubNeedRow[];
};
/** A station package (.pst), and the flows in the hub that use its station. */
export type Station = StationInfo & { flows: string[] };
export type NoteData = {
  path: string;
  text: string;
  props: Props;
  body: string;
  title: string;
  cells: Cell[];
  sealed: boolean;
  intact?: boolean;
  outputs: Record<string, Run>;
};
export type LogEvent =
  | { time: string; actor: string; action: string; target?: string; details?: Record<string, unknown> }
  | { damaged: string };
export type Links = {
  links: { link: string; path: string | null }[];
  backlinks: { path: string; title: string; context: string }[];
  history: LogEvent[];
};
export type Session = RuntimeSession & {
  runtime: string;
  lang: Lang;
  running: { note: string; title?: string; path?: string; since?: string }[];
};
/** The open hub's settings (.paperboat/hub.toml) and where it is. */
export type HubConf = {
  id: string;
  name: string;
  schema: number;
  author: string;
  created: string;
  keep: "90d" | "1y" | "always";
  ignore: string;
  root: string;
  shown: string;
  place: Place;
  conflicts: string[];
};
/** A hub this machine knows ($PAPERBOAT_HOME/hubs.toml). */
export type { Place };
export type KnownHub = {
  id: string;
  path: string;
  shown: string;
  place: Place;
  name: string;
  missing?: boolean;
  /** With `missing`: the folder is there and is no hub. */
  notHub?: boolean;
  /** With `missing`: the folder is there and its hub.toml can't be read: why. */
  problem?: string;
  conflicts?: string[];
  notes?: number;
};
/** What Malachite works in (the kit's `Workspace`): a hub, or nothing (the Start page). `example`: an example opened where it
 *  is (paperboat-examples), read-only: the server refuses every change. The server knows it however the window was opened
 *  (paperboat's PAPERBOAT_EXAMPLE). */
export type Workspace = {
  kind: "hub";
  root: string;
  name: string;
  hub: string;
  example?: { id: string; name?: string };
};
/** Opening a workspace: the hub, and the file to open in it (a file opened from outside). */
export type Entered = { workspace: Workspace | null; open?: string };
export type Version = { id: string; time: string; author: string; what: string };
export type Peek = { sessions: Session[]; runtimes: { name: string; version: string }[] };

/** A refusal's HTTP status as undo in Files reads it (the kit's FileOpReason): something in the way, the file gone,
 *  its trash entry gone; anything else the server's usual refusal. */
const REASONS: Record<number, FileOpReason> = { 409: "taken", 404: "missing", 410: "trash-gone" };

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const none = unasked(method, url); // from another computer (guest.ts): what it would be refused
  if (none !== undefined) return none as T;
  const r = await ask(url, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({ error: r.statusText }));
  // a refusal names its catalogue message (shared/messages.ts): its toast offers Learn more on the docs' page
  if (!r.ok) throw refused(r, j);
  return j as T;
}
/** A refusal, as the page throws it. */
function refused(r: Response, j: { error?: string; id?: string; install?: unknown }) {
  refusedAs(goneBy(j.id));
  return Object.assign(new Error(j.error ?? r.statusText), {
    body: j,
    status: r.status,
    reason: REASONS[r.status] ?? "refused",
    install: j.install,
    ...(j.id ? { id: j.id, help: docsUrl(j.id) } : {}),
  });
}
const q = (p: string) => encodeURIComponent(p);

// the kit's own SHA-256: `crypto.subtle` is there on localhost and https only, and a save works on plain http too
const textHash = (text: string) => sha256Hex(new TextEncoder().encode(withoutBom(text)));

/** A save refused because the file moved on (server's MovedOn): the text it holds now. */
export const movedOn = (e: unknown): string | undefined => {
  const t = (e as { status?: number; body?: { text?: unknown } }).body?.text;
  return (e as { status?: number }).status === 409 && typeof t === "string" ? t : undefined;
};

export const api = {
  hub: () => call<HubConf>("GET", "/api/hub"),
  hubs: () => call<KnownHub[]>("GET", "/api/hubs"),
  hubSet: (key: "name" | "author" | "keep" | "ignore", value: string) =>
    call<HubConf>("POST", "/api/hub/config", { key, value }),
  /** How Malachite reader shows the hub (.paperboat/reader.toml): Settings › Hub › Reader. */
  readerConf: () => call<ReaderConf>("GET", "/api/reader/conf"),
  /** One of its keys set; "" (or its default) takes it out of the file. */
  readerSet: (key: ReaderKey, value: string) => call<ReaderConf>("POST", "/api/hub/reader", { key, value }),
  /** The hub's packages as it opens: its own installed for you when you trust it, else the question. */
  hubPackagesOpen: () => call<HubPackages>("POST", "/api/hub/packages/open", {}),
  hubPackagesAnswer: (a: { install: string[]; trust: boolean; asked: { name: string; version: string }[] }) =>
    call<{ installed: Installed[]; failed: { name: string; version: string; why: string }[]; notice: HubNeedRow[] }>(
      "POST",
      "/api/hub/packages/answer",
      a,
    ),
  /** The NeedsNotice's rows checked again, and its Install: the hub's own from its folder (`path`), else from an index. */
  hubPackagesCheck: () => call<{ notice: HubNeedRow[]; trusted: boolean }>("POST", "/api/hub/packages/check", {}),
  /** Trust this hub: its own packages install and update without asking (kept in your settings). */
  hubTrust: (trusted: boolean) => call<{ trusted: boolean }>("POST", "/api/hub/trust", { trusted }),
  /** Make a package: `paths` as listed (taken or not), else the hub's files something takes. */
  makeFiles: (paths?: string[]) =>
    call<{ path: string; takes: string | null; kind: string | null }[]>(
      "POST",
      "/api/make/files",
      paths ? { paths } : {},
    ),
  /** The dry run (`package make --dry-run`) as the kit's MakePackage takes it, with `installed`: the package of that
   *  name you have already, else null. */
  makeDry: (name: string, files: string[]) => call<MakeDry>("POST", "/api/make/dry", { name, files }),
  makePackage: (o: { name: string; files: string[]; licence: string; where: "hub" | "folder"; folder?: string }) =>
    call<Made>("POST", "/api/make", o),
  /** Install it for me now: a folder this server's make wrote; how many add-ons it installed. */
  installMade: (folder: string) => call<{ installed: number }>("POST", "/api/make/install", { folder }),
  /** Save as .pbpkg… (`package pack`): into that folder. */
  packPackage: (folder: string, to: string) => call<{ file?: string }>("POST", "/api/make/pack", { folder, to }),
  /** Show in Packages: the Launcher on its Packages page. */
  showPackages: () => call<{}>("POST", "/api/launcher", { page: "packages" }),
  /** The packages you have (`paperboat package list`): Add to this hub…'s choices. */
  installedPackages: () => call<{ name: string; version: string }[]>("GET", "/api/packages/installed"),
  /** Add to this hub…: `name = "^<version you have>"` in hub.toml [packages]; the table's rows again. */
  hubPackageAdd: (name: string) => call<{ notice: HubNeedRow[] }>("POST", "/api/hub/packages/add", { package: name }),
  /** ×: the entry off hub.toml [packages], never an uninstall; the table's rows again. */
  hubPackageTakeOff: (name: string) =>
    call<{ notice: HubNeedRow[] }>("POST", "/api/hub/packages/takeoff", { package: name }),
  /** `ask`: the hub's own in a hub you don't trust, not installed: its question again. */
  hubPackagesInstall: (i: { package: string; version: string; path?: string }) =>
    call<{ ask?: HubPackages }>("POST", "/api/hub/packages/install", i),
  /** Install all's hub packages: the question again, unless you trust the hub. */
  hubPackagesAsk: (packages: string[]) => call<HubPackages>("POST", "/api/hub/packages/ask", { packages }),
  workspace: () =>
    call<{
      workspace: Workspace | null;
      home: string;
      notHub?: { name: string; path: string };
      notices?: { id: string; title: string; detail?: string }[];
    }>("GET", "/api/workspace"),
  /** { id }: a known hub; { path }: a folder or a file (a plain folder throws with `body.notHub`), `make` makes it a hub; {}: close. */
  enter: (to: { id: string } | { path: string; make?: boolean } | Record<string, never>) =>
    call<Entered>("POST", "/api/workspace", to),
  hubNew: (name: string) => call<Entered>("POST", "/api/hubs/new", { name }),
  recent: () => call<RecentStore>("GET", "/api/recent"),
  opened: (p: string) => call("POST", "/api/recent", { path: p }),
  clearRecent: () => call("POST", "/api/recent/clear", {}),
  /** malachite.toml, where the editor settings and Files' choice were kept before settings.json: its path as shown and its text (null while there is none), read once to move them. */
  config: () => call<{ path: string; text: string | null }>("GET", "/api/config"),
  hubForget: (id: string, packages: string[] = []) =>
    call<{ removed: string[]; failed: { name: string; why: string }[] }>("POST", "/api/hubs/remove", { id, packages }),
  /** What removing a hub from the list offers to remove too: what only it brought. */
  hubBrought: (id: string) => call<Brought>("POST", "/api/hubs/brought", { id }),
  /** The registry's apps: the types each opens (apps.toml `opens`) and whether it is installed. */
  apps: (fresh = false) => call<RegistryApp[]>("GET", fresh ? "/api/apps?fresh=1" : "/api/apps"),
  openIn: (app: string, p: string, copy: boolean) =>
    call<{ url: string; folder: string; file: string }>("POST", "/api/apps/open", { app, path: p, copy }),
  /** What runs now (`paperboat session list`): Switch app… keeps this hub's. */
  sessions: () => call<AppSession[]>("GET", "/api/sessions"),
  versions: (p: string) =>
    call<{ ok: boolean; example?: boolean; full?: boolean; versions: Version[] }>("GET", `/api/versions?path=${q(p)}`),
  restoreVersion: (id: string, p: string) =>
    call<{ id: string | null }>("POST", "/api/versions/restore", { id, path: p }),
  /** What a version would bring back, against the files now: the changed files, and one file's text on both sides.
   *  A file, a folder or (no path) the whole hub. */
  versionDiff: (id: string, p?: string) =>
    call<VersionDiffResponse>("GET", `/api/version-diff?id=${q(id)}${p ? `&path=${q(p)}` : ""}`),
  /** A version now, whatever the idle time left pending (the note switch, an explicit save): its id, or null when
   *  nothing had changed. */
  checkpointHistory: () => call<{ id: string | null }>("POST", "/api/versions/checkpoint", {}),
  /** The file as it is on disk is in a version; refused, with why, when none can have it. */
  keepVersion: (p: string) => call<{}>("POST", "/api/versions/keep", { path: p }),
  about: () => call<{ format: number; paperboat: string | null }>("GET", "/api/about"),
  tree: () => call<Entry[]>("GET", "/api/tree"),
  index: () => call<Item[]>("GET", "/api/index"),
  note: (p: string) => call<NoteData>("GET", `/api/note?path=${q(p)}`),
  text: async (p: string) => {
    const r = await ask(`/api/raw?path=${q(p)}`);
    if (!r.ok) throw refused(r, await r.json().catch(() => ({})));
    return r.text();
  },
  /** A .pst a note embeds: what it holds (server/station.ts) and the hub's flows on it. */
  station: (p: string) => call<Station>("GET", `/api/station?path=${q(p)}`),
  /** The Views page's files with their text: `.paperboat/views/*.toml` and any still in `views/` (server/hub.ts). */
  views: () => call<{ home: string; files: ViewFile[] }>("GET", "/api/views"),
  /** Writes a view file: the views' own write, the only one that may write in `.paperboat/views/`. */
  saveView: (p: string, text: string) => call<Record<string, never>>("PUT", `/api/view?path=${q(p)}`, { text }),
  /** A view's delete: to the hub's trash (Restore in Trash, or the toast's Undo, brings it back). */
  trashView: (path: string) => call<{ id: string; path: string }>("POST", "/api/view/trash", { path }),
  /** A view's rename: its file `from` becomes `to` (never over a file), named `name`; the rest of it as the file holds it. */
  renameView: (from: string, to: string, name: string) =>
    call<{ path: string }>("POST", "/api/view/rename", { from, to, name }),
  /** Writes the file; `mtime` is the one it has now (its watcher event says the same). `base`: the text the new one
   *  was made on; refused (409, `movedOn` reads the text there now) when the file holds another by now. */
  save: (p: string, text: string, base?: string) =>
    call<{ mtime?: number }>("PUT", `/api/note?path=${q(p)}`, {
      text,
      ...(base !== undefined ? { base: textHash(base) } : {}),
    }),
  /** A file a link names, not written yet, from its starter (shared/starters.ts). */
  createFile: (p: string) => call<{ path: string; dirs: string[]; expect?: Stamp }>("POST", "/api/create", { path: p }),
  create: (dir: string, title: string, kind = "note") =>
    call<{ path: string; expect?: Stamp }>("POST", "/api/note", { dir, title, kind }),
  /** New note from a template: the installed ones, by package; a note made from one. */
  templates: () => call<TemplateShelf[]>("GET", "/api/templates"),
  createFrom: (dir: string, title: string, template: { name: string; file: string }) =>
    call<{ path: string; expect?: Stamp }>("POST", "/api/note", { dir, title, template }),
  folder: (p: string) => call<{ path: string; expect?: Stamp }>("POST", "/api/folder", { path: p }),
  /** `expect` and `undone`: undo in Files (fileOps). What the move carried (a note's diagrams) and the links it
   *  rewrote (`links`: what named the file now names it where it is) come back. */
  /** A folder's icon (an emoji; undefined: Reset icon), its line of .paperboat/icons.toml. */
  setIcon: (path: string, icon?: string) =>
    call<{ icons: Record<string, string> }>("POST", "/api/icon", { path, icon }),
  move: (from: string, to: string, expect?: Stamp, undone = false) =>
    call<{
      expect: Stamp;
      changed: boolean;
      carried: { moved: { from: string; to: string }[]; copied: { path: string }[] };
      links: LinksRewritten;
    }>("POST", "/api/move", { from, to, expect, undone }),
  /** What renaming `path` would rewrite now, and the links that still name it by an old name (renamed outside
   *  Malachite); without one, the latter for the whole hub. */
  linkImpact: (p?: string) => call<LinkImpact>("GET", `/api/link-impact${p ? `?path=${q(p)}` : ""}`),
  /** Rewrite links to this note: the file is at `to`, and links that still name `from` are written to name `to`.
   *  `undo` takes that back. */
  rewriteLinks: (from: string, to: string, undo = false) =>
    call<{ links: LinksRewritten }>("POST", "/api/rewrite-links", { from, to, undo }),
  /** `prune`: folders made for it, removed after it while empty (undo of a linked file's create). */
  trash: (p: string, expect?: Stamp, prune: string[] = [], undone = false) =>
    call<{ id: string; path: string; changed: boolean }>("POST", "/api/trash", { path: p, expect, prune, undone }),
  trashed: () => call<Trashed[]>("GET", "/api/trash"),
  /** Back where it was, or to `to`; beside a newcomer as "name (restored)". */
  restore: (id: string, to?: string, undone = false) =>
    call<{ path: string; expect?: Stamp }>("POST", "/api/trash/restore", { id, to, undone }),
  purge: (id: string) => call("POST", "/api/trash/delete", { id }),
  emptyTrash: () => call("POST", "/api/trash/empty", {}),
  seal: (p: string) => call("POST", "/api/seal", { path: p }),
  prop: (p: string, key: string, value: string) => call("POST", "/api/prop", { path: p, key, value }),
  reveal: (p: string) => call("POST", "/api/reveal", { path: p }),
  links: (p: string) => call<Links>("GET", `/api/links?path=${q(p)}`),
  /** The hub's contents from its toctree blocks (Malachite reader's, and the editor's Contents card's checks). */
  readerContents: () => call<Contents>("GET", "/api/reader/contents"),
  /** Where this hub was last exported as a site on this machine (null: never). */
  siteFolder: () => call<{ folder: string | null; shown?: string }>("GET", "/api/reader/export"),
  /** Exports the hub as a site to `folder`, else to where it went last; remembered for the next. */
  exportSite: (folder?: string) =>
    call<{ folder: string; shown: string; pages: number; files: number }>("POST", "/api/reader/export", { folder }),
  /** Shows the last export's folder in the system's file manager. */
  revealSite: () => call("POST", "/api/reader/export/reveal", {}),
  /** The note as one self-contained page: written to `to` (a full path), else sent back to download. */
  noteHtml: (p: string, to?: string) =>
    call<{ name: string; html?: string; to?: string; shown?: string }>("POST", "/api/reader/note-html", {
      path: p,
      to,
    }),
  log: () => call<LogEvent[]>("GET", "/api/log?limit=300"),
  run: (p: string, hash: string) => call<Run>("POST", "/api/run", { path: p, hash }),
  /** Every cell of the note, in order; after one fails the rest are skipped. */
  runAll: (p: string) => call<Run[]>("POST", "/api/run-all", { path: p }),
  /** A run card's Clear output: its saved runs gone, it shows as never run. */
  clear: (p: string, file: string) => call("POST", "/api/clear", { path: p, file }),
  interrupt: (lang: Lang) => call("POST", "/api/interrupt", { lang }),
  restart: (lang: Lang) => call("POST", "/api/restart", { lang }),
  /** Makes the container engine's virtual machine (a Mac's Podman), on the key of the engine's toast. */
  makeMachine: () => call("POST", "/api/machine"),
  /** Manage runtimes…: the Paperboat Launcher on its Runtimes page. */
  manageRuntimes: () => call("POST", "/api/launcher", {}),
  /** The examples Paperboat has for Malachite (paperboat example list); [] without the CLI. */
  examples: () => call<Example[]>("GET", "/api/examples"),
  /** Open example: where it is, in a new Paperboat window whose banner offers to copy it to `to` (left out: the
   *  open hub's parent folder; null: none, the banner asks where). */
  openExample: (id: string, to?: string | null) => call("POST", "/api/examples/open", { id, to }),
  /** What installing an example's package would add (its install's dry run), for the kit's ExampleOffer. */
  examplePlan: (pkg: string) => call<unknown>("POST", "/api/examples/plan", { package: pkg }),
  /** Install an example's package for you; the examples again, its own now among them. */
  installExamplePackage: (pkg: string, version?: string) =>
    call<Example[]>("POST", "/api/examples/install", { package: pkg, version }),
  /** The banner's Copy: into <to>/<its folder>, a hub of its own, opened in a new window. */
  copyExample: (id: string, to: string) => call<{ path: string }>("POST", "/api/examples/copy", { id, to }),
  runtimes: () => call<Peek>("GET", "/api/runtimes"),
  ask: (lang: Lang, op: string, args: Record<string, unknown>) =>
    NO_CELLS ? Promise.reject(new Error(NO_CELLS)) : call<unknown>("POST", "/api/ask", { lang, op, args }),
  /** A file's bytes; `v` (its mtime) makes a changed file load again. */
  raw: (p: string, v?: number) => appBase + `/api/raw?path=${q(p)}${v ? `&v=${Math.round(v)}` : ""}`,
  /** Bytes into the hub: a new file gets a free name; `replace` sends the old one to the trash first. */
  upload: async (p: string, body: Blob, replace = false) => {
    const r = await ask(`/api/upload?path=${q(p)}${replace ? "&replace=1" : ""}`, { method: "POST", body });
    const j = await r.json().catch(() => ({ error: r.statusText }));
    if (!r.ok) throw refused(r, j);
    return j as { path: string };
  },
};

/** settings.json through the kit, from the server as it is named now (connection.ts). */
const shared = () =>
  httpSettingsIO({
    server: serverName(),
    listen,
    // malachite.toml's [editor], [themes.*] and [files] show, what the user set there: moved into settings.json once
    legacy: () =>
      api.config().then((c) => ({
        ...editorFromToml(c.text),
        ...(c.text && /^\s*\[files\]/m.test(c.text) ? { "malachite.files": shownIn(c.text) } : {}),
      })),
    legacyName: "malachite.toml", // moved once, then never read again
  });
/** settings.json (every app's settings, the kit's schema), live: the server pushes it as it changes anywhere. */
export const settingsIO: SettingsIO = guest
  ? guestSettings
  : {
      ...shared(),
      get: () => shared().get(),
      put: (patch) => shared().put(patch),
      flush: (patch) => shared().flush?.(patch),
    };

/** The index with a watcher event's changes: items updated or added, paths gone; the order stays the server's. */
export function patchItems(items: Item[], updated: Item[], gone: string[]): Item[] {
  const upd = new Map(updated.map((i) => [i.path, i])),
    out = new Set(gone);
  const next = items
    .filter((i) => !out.has(i.path))
    .map((i) => {
      const u = upd.get(i.path);
      upd.delete(i.path);
      return u ?? i;
    });
  return upd.size ? [...next, ...upd.values()].sort((a, b) => a.path.localeCompare(b.path)) : next;
}

/** Undo in Files' three operations (the kit's FileOps), on this server; every call is an undo or a redo. `prune`
 *  says which folders a created file's undo removes after it, while they are empty (createFiles). */
export function fileOps(prune: Map<string, string[]>): FileOps {
  return {
    move: (from, to, expect) => api.move(from, to, expect, true),
    trash: (p, expect) => api.trash(p, expect, prune.get(p) ?? [], true),
    restore: (id, to) => api.restore(id, to, true),
  };
}
