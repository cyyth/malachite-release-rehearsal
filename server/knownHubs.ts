// The hubs this machine knows: `$PAPERBOAT_HOME/hubs.toml`, written by Malachite, read by
// every app and the Launcher. Only where each hub is lives here; a hub's own settings travel inside it
// (`.paperboat/hub.toml`). A hub is found by its id, so a renamed or moved one is still the same hub.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HubError, exampleAbove, exampleAt, paperboatHome, peek } from "./hub.ts";
import { isTrusted } from "./trust.ts";
import { diskFull } from "./disk.ts";
import { say } from "../shared/messages.ts";

export { paperboatHome };

/** Where a hub's folder is: this computer, or a folder a sync client's desktop app keeps (v1: Paperboat
 *  syncs nothing itself, as Obsidian; the history travels as one bundle per machine, so that is safe). */
export type Place = "local" | "google-drive" | "onedrive" | "dropbox" | "icloud";

/** The sync client that keeps a folder, from its path: the folders their desktop apps make. */
export function placeOf(p: string): Place {
  const s = p.replace(/\\/g, "/");
  if (/\/Library\/Mobile Documents\/com~apple~CloudDocs(\/|$)|\/iCloud ?Drive(\/|$)/i.test(s)) return "icloud";
  if (/\/Dropbox( \([^/)]*\))?(\/|$)|\/Library\/CloudStorage\/Dropbox/.test(s)) return "dropbox";
  if (/\/OneDrive( - [^/]+)?(\/|$)|\/Library\/CloudStorage\/OneDrive-/.test(s)) return "onedrive";
  if (/\/(Google ?Drive|GoogleDrive-[^/]+|My Drive)(\/|$)|^[A-Za-z]:\/My Drive(\/|$)/i.test(s)) return "google-drive";
  return "local";
}

/** Copies a sync client made when two machines changed a file at once: Dropbox, Syncthing, rclone bisync. */
export const isConflictCopy = (name: string) =>
  /\([^)]*conflicted copy[^)]*\)/i.test(name) ||
  /\.sync-conflict-\d{8}-\d{6}/.test(name) ||
  /\.conflict\d+$/.test(name);
export type Known = { id: string; path: string; place: Place };
/** A known hub as the selector, the picker and `hub list` show it. */
export type HubInfo = Known & {
  name: string;
  shown: string;
  /** The folder can't be used as a hub: gone when this is all there is; with `notHub` or `problem` it is there. */
  missing?: boolean;
  /** With `missing`: the folder is there and has no `.paperboat/hub.toml`. */
  notHub?: boolean;
  /** With `missing`: the folder is there and its `hub.toml` can't be read: why, in words (no path in them). */
  problem?: string;
  conflicts?: string[];
  notes?: number;
  trusted?: boolean;
};

/** A path as people read it: the home folder as ~. */
export const tilde = (p: string) =>
  p === os.homedir() || p.startsWith(os.homedir() + path.sep) ? `~${p.slice(os.homedir().length)}` : p;

const listFile = () => path.join(paperboatHome(), "hubs.toml");

/** A new hub's folder by its name, under ~/Documents/paperboat. A name is never a path: one with a slash
 *  or a quote is refused, never joined under the default folder. */
export const defaultFolder = (name: string) => {
  if (!name || /[\\/"]/.test(name) || name === "." || name === "..")
    throw new HubError(say("malachite.msg.hub-name-not-folder", { name }));
  return path.join(os.homedir(), "Documents", "paperboat", name);
};

/** The hubs this machine knows. An example opened where it is is none of them (a copy of it is): an entry an
 *  earlier Malachite wrote for one leaves the list here, and the file with it. */
export function known(): Known[] {
  const f = listFile();
  if (!fs.existsSync(f)) return [];
  const out: Known[] = [];
  let cur: Partial<Known> | null = null;
  for (const line of fs.readFileSync(f, "utf8").split("\n")) {
    if (/^\s*\[\[hub\]\]\s*$/.test(line)) {
      cur = {};
      out.push(cur as Known);
      continue;
    }
    const m = /^\s*(\w+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(line);
    if (cur && m) (cur as Record<string, string>)[m[1]] = JSON.parse(`"${m[2]}"`);
  }
  const all = out.filter((k) => k.id && k.path),
    list = all.filter((k) => !exampleAt(k.path));
  if (list.length < all.length)
    try {
      save(list);
    } catch (e) {
      if (!diskFull(e)) throw e; // no room: the file keeps them until a later read
    }
  return list.map((k) => ({ ...k, place: k.place === "google-drive" ? "google-drive" : "local" }));
}

function save(list: Known[]) {
  const f = listFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const text =
    "# The hubs this machine knows: written by Malachite (paperboat hub …), read by every app.\n" +
    list
      .map(
        (k) =>
          `\n[[hub]]\nid = ${JSON.stringify(k.id)}\npath = ${JSON.stringify(k.path)}\nplace = ${JSON.stringify(k.place)}\n`,
      )
      .join("");
  writeWhole(f, text);
}

/** Adds a hub, or notes where it is now (opened from another folder after a move); an example where it is never. */
export function remember(id: string, root: string, place: Place = "local") {
  if (exampleAt(root)) return;
  const list = known().filter((k) => k.id !== id && path.resolve(k.path) !== path.resolve(root));
  save([...list, { id, path: root, place }].sort((a, b) => a.path.localeCompare(b.path)));
}

export function forget(id: string) {
  save(known().filter((k) => k.id !== id));
}

/** Why a hub.toml that is there can't be read, in words that name no path (the list is shown to people). */
function unreadable(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM") return ".paperboat/hub.toml can't be read: no permission";
  if (code === "EISDIR") return ".paperboat/hub.toml is a folder";
  return ".paperboat/hub.toml can't be read";
}

/** The known hubs with their names; a folder that can't be used says so (its last name is unknown): gone (`missing`
 *  alone), there with no hub.toml (`notHub`), or there with a hub.toml that can't be read (`problem`). */
export function infos(): HubInfo[] {
  return known().map((k) => {
    let c: ReturnType<typeof peek> = null;
    let why: Pick<HubInfo, "notHub" | "problem"> = {};
    if (fs.existsSync(k.path))
      try {
        c = peek(k.path);
        if (!c) why = { notHub: true };
      } catch (e) {
        why = { problem: unreadable(e) };
      }
    if (!c)
      return { ...k, place: placeOf(k.path), name: path.basename(k.path), shown: tilde(k.path), missing: true, ...why };
    const all = [...filesIn(k.path), ...viewFilesIn(k.path)],
      conflicts = all.filter((f) => isConflictCopy(path.posix.basename(f)));
    return {
      ...k,
      place: placeOf(k.path),
      name: c.name || path.basename(k.path),
      shown: tilde(k.path),
      notes: all.filter((f) => f.endsWith(".md")).length,
      trusted: isTrusted(c.id || k.id, k.path),
      ...(conflicts.length ? { conflicts } : {}),
    };
  });
}

/** A hub by its name, id or folder; an ambiguous name says so. */
export function find(word: string): HubInfo {
  const all = infos(),
    abs = path.resolve(word);
  const hit = all.filter((h) => h.id === word || path.resolve(h.path) === abs);
  const named = hit.length ? hit : all.filter((h) => h.name === word);
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw new HubError(
      say("malachite.msg.hub-name-ambiguous", {
        count: named.length,
        name: word,
        paths: named.map((h) => h.path).join(", "),
      }),
    );
  throw new HubError(say("malachite.msg.no-hub-named", { name: word }), 404);
}

/** The conflict copies in a hub, as hub-relative paths. */
export const conflictsIn = (root: string) => filesIn(root).filter((f) => isConflictCopy(path.posix.basename(f)));

/** A hub's files, as hub-relative paths (dot folders and node_modules skipped). */
function filesIn(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (d.name.startsWith(".") || d.name === "node_modules") continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(path.join(dir, d.name), r);
      else out.push(r);
    }
  };
  walk(root, "");
  return out;
}

/** The files of a hub's `.paperboat/views/` (the views, malachite#477), which `filesIn` leaves out with the other dot
 *  folders: a sync client's copy of a view is a conflict like any other. */
function viewFilesIn(root: string): string[] {
  try {
    return fs
      .readdirSync(path.join(root, ".paperboat", "views"), { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => `.paperboat/views/${d.name}`);
  } catch {
    return [];
  }
}

/** The hub a path lies in (the folder itself, or the nearest above it holding a hub's settings), or null. */
export function hubAbove(p: string): string | null {
  for (let d = path.resolve(p); ; d = path.dirname(d)) {
    if (peek(d)) return d;
    if (path.dirname(d) === d) return null;
  }
}

// ── the shared store (plans/2026-11-26_11-05_one_file_workflow.md, "The contract every app follows"):
// `recent.json` and `settings.json` under $PAPERBOAT_HOME, read by every app, written whole then renamed.

export type RecentEntry = { kind: "folder" | "hub" | "file"; path: string; hub?: string; app?: string; at: number };
const RECENT_MAX = 40;

/** A store file as it is: null when there is none, `broken` when it is there and no JSON. Another writer may be
 *  mid-write (a Windows rename, an app that writes in place), so a file that doesn't parse is read again a few
 *  times before it is called broken. */
function readStore(name: string): { value: any; broken: boolean } {
  const f = path.join(paperboatHome(), name);
  for (let i = 0; ; i++) {
    let text: string;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      return { value: null, broken: false };
    }
    try {
      return { value: JSON.parse(text), broken: false };
    } catch {
      if (i >= 3) return { value: null, broken: text.trim() !== "" };
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (i + 1));
    }
  }
}
function readJson(name: string): any {
  return readStore(name).value;
}
/** A temp file beside `f`, written and synced, then renamed over it: a reader sees the old file or the new, never
 *  half, and a crash or a full disk leaves the old one. */
function writeWhole(f: string, text: string) {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try {
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, f);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
function writeJson(name: string, value: unknown) {
  const f = path.join(paperboatHome(), name);
  // a file that is there and no JSON is someone's: kept aside, never written over (as `paperboat settings set` does)
  if (readStore(name).broken) fs.renameSync(f, `${f}.bad-${Date.now()}`);
  writeWhole(f, `${JSON.stringify(value, null, 2)}\n`);
}

/** Everything opened, newest first, every app's (each shows its own files and every folder and hub). An example
 *  hub, or a note in one, that an earlier Malachite put there is left out (another app's own files stay theirs). */
export function recent(): RecentEntry[] {
  const list = readJson("recent.json")?.recent;
  return (Array.isArray(list) ? list : [])
    .filter(
      (e: RecentEntry) =>
        !!e &&
        ["folder", "hub", "file"].includes(e.kind) &&
        typeof e.path === "string" &&
        e.path !== "" &&
        Number.isFinite(e.at),
    )
    .filter((e: RecentEntry) => !((e.kind === "hub" || e.app === "malachite") && exampleAbove(e.path)))
    .slice(0, RECENT_MAX);
}

/** Malachite opened this: first in the list, an older entry of the same kind and path gone. An example, or a
 *  file in one, is not kept: it is no hub of the user's (paperboat example open finds it again). */
export function addRecent(e: { kind: RecentEntry["kind"]; path: string; hub?: string }) {
  if (exampleAbove(e.path)) return;
  const entry: RecentEntry = { ...e, app: "malachite", at: Math.floor(Date.now() / 1000) };
  writeJson("recent.json", {
    version: 1,
    recent: [entry, ...recent().filter((x) => x.kind !== e.kind || x.path !== e.path)].slice(0, RECENT_MAX),
  });
}

/** One entry gone (its folder is), or, without one, what Malachite shows (hubs and its own files): Clear recent. */
export function dropRecent(e?: { kind: RecentEntry["kind"]; path: string }) {
  const keep = (x: RecentEntry) =>
    e ? x.kind !== e.kind || x.path !== e.path : x.kind !== "hub" && !(x.kind === "file" && x.app === "malachite");
  writeJson("recent.json", { version: 1, recent: recent().filter(keep) });
}

/** `settings.json` as it is (`{}` when missing or broken): every setting of every app and the Launcher, which the page
 *  reads through the kit's schema. */
export function settings(): Record<string, unknown> {
  const s = readJson("settings.json");
  return s && typeof s === "object" && !Array.isArray(s) ? s : {};
}
/** Calls `on` after settings.json changes (any app, the Launcher, a hand edit), once its writes settle. */
export function watchSettings(on: () => void): () => void {
  const dir = paperboatHome();
  fs.mkdirSync(dir, { recursive: true });
  let t: ReturnType<typeof setTimeout> | undefined;
  const w = fs.watch(dir, (_e, f) => {
    if (f === "settings.json") {
      clearTimeout(t);
      t = setTimeout(on, 100);
    }
  });
  w.on("error", () => {});
  return () => {
    clearTimeout(t);
    w.close();
  };
}

/** `malachite.toml`, the editor settings file (the kit's ConfigStore: [editor] and [themes.<name>], as Julix keeps
 *  julix.toml and Articula articula.toml): $XDG_CONFIG_HOME/paperboat (else ~/.config/paperboat; %APPDATA%\paperboat
 *  on Windows). One file for every Malachite window, whatever port its page is on, where the page's own storage is per port. */
export function configFile(): string {
  const env = process.env;
  const dir =
    process.platform === "win32"
      ? env.APPDATA || path.join(os.homedir(), "AppData", "Roaming")
      : env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(dir, "paperboat", "malachite.toml");
}
/** The file as the page shows it (`~` for the home folder) and its text, null while there is none. */
export function readConfigFile(): { path: string; text: string | null } {
  const f = configFile();
  try {
    return { path: tilde(f), text: fs.readFileSync(f, "utf8") };
  } catch {
    return { path: tilde(f), text: null };
  }
}
