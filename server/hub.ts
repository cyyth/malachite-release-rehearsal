// The hub: the folder Malachite opens. The files are the record; `.paperboat/` is a cache
// (the outputs of cells, the trash, the activity log in `.paperboat/log/<machine>/`). Every path from the page goes through
// `resolve`, which keeps it inside the hub.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { bodyHash, diagramLinks, join, split } from "./note.ts";
import { starter } from "../shared/starters.ts";
import { packagesIn, withPackage, withoutPackage } from "./hubToml.ts";
import { withLock } from "./fileLock.ts";
import { viewsPlace, type ViewsPlace } from "./gitIgnore.ts";
import { FolderTrash, TrashError, stampOf, type Stamp } from "@paperboatlab/ui/trash-server";
import { checkWithin, checkWritable, removeWithin, writeNew, writeWhole } from "@paperboatlab/ui/write-server";
import { checkWho, mayWrite, whoActs } from "./who.ts";
import { say, type MessageId, type Said } from "../shared/messages.ts";
import { withoutBom } from "../shared/text.ts";
import type { Entry, Trashed, ViewFile } from "../shared/types.ts";

export type { Entry, Trashed };

/** `guest`: the actor is someone signed in to a shared hub (who.ts), under a name they typed. */
export type Event = {
  time: string;
  actor: string;
  guest?: string;
  action: string;
  target?: string;
  details?: Record<string, unknown>;
};
/** What a move carried besides the file (a note's diagrams): undo puts them back too. */
export type Carried = { moved: { from: string; to: string }[]; copied: { path: string }[] };
/** The hub's `keep` as a time, for the trash: what was trashed longer ago is cleared when the hub opens. */
const KEEP_MS: Record<string, number | null> = { "90d": 90 * 86400_000, "1y": 365 * 86400_000, always: null };
/** The kit's trash refusals by their reason: the words are the kit's, the message the catalogue's. */
const TRASH_IDS: Record<string, MessageId> = {
  refused: "malachite.msg.file-refused",
  missing: "malachite.msg.file-gone",
  taken: "malachite.msg.file-in-the-way",
  "trash-gone": "malachite.msg.not-in-trash",
};
const asHub = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof TrashError)
      throw new HubError(say(TRASH_IDS[e.reason] ?? "malachite.msg.file-refused", { error: e.message }), e.status);
    throw e;
  }
};
/** A refusal, in the catalogue's words (shared/messages.ts): the page gets them with the message's id, so its toast
 *  has Learn more. */
export class HubError extends Error {
  readonly status: number;
  readonly id: MessageId;
  constructor(said: Said, status = 400) {
    super(said.title);
    this.status = status;
    this.id = said.id;
  }
}

/** A save made on a text the file no longer holds (malachite#523): the page gets the one there now (`text`), and
 *  merges what was typed into it. */
export class MovedOn extends HubError {
  readonly text: string;
  constructor(rel: string, text: string) {
    super(say("malachite.msg.changed-on-disk", { path: rel }), 409);
    this.text = text;
  }
}
const textHash = (text: string) => createHash("sha256").update(withoutBom(text)).digest("hex");

const HIDDEN = new Set([".paperboat", ".git", "node_modules", ".DS_Store"]);
/** A name the tree never lists: what is Malachite's or the platform's (HIDDEN), a dot file or folder, a write in progress
 *  (`.tmp`). */
const hiddenName = (name: string) => HIDDEN.has(name) || name.startsWith(".") || name.endsWith(".tmp");
export const SCHEMA = 3; // 1: hub.toml at the root; 2: .paperboat/hub.toml, with an id; 3: the log in .paperboat/log/
const MONTH = /^\d{4}-\d{2}\.jsonl$/;
// one collator for the tree's order: `localeCompare` with options builds one per call (seconds on a big hub)
const byName = new Intl.Collator(undefined, { numeric: true }).compare;
/** A walk's error to pass over: what was removed mid-walk, and, when `lenient`, what can't be read. */
const skipped = (e: unknown, lenient: boolean) => {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "ENOENT" || (lenient && (code === "EACCES" || code === "EPERM"));
};

/** This machine's name in the files only it writes (its log, its history bundle): its host name, made safe. */
export const machine = () => (process.env.MALACHITE_MACHINE ?? os.hostname()).replace(/[^\w.-]+/g, "-") || "machine";
export const KEEP = ["90d", "1y", "always"] as const;

/** A hub's settings (`.paperboat/hub.toml`): set from its Settings pane or `paperboat hub config`, never by hand. */
export type HubConfig = {
  id: string;
  name: string;
  schema: number;
  author: string;
  created: string;
  keep: (typeof KEEP)[number];
  ignore: string;
};
export type HubKey = "name" | "author" | "keep" | "ignore";

/** A hub's `ignore` as a test of one hub-relative path, with Git's meaning (the history's exclude is the same
 *  patterns): `dir/` only a folder, a pattern with a `/` anchored at the root, else any name at any depth; `*` and
 *  `?` within a name, `**` across; `!` takes a path back in, but not one under an ignored folder. */
export function ignoreTest(patterns: string): (rel: string, dir?: boolean) => boolean {
  const rules = patterns
    .split(/\s+/)
    .filter((p) => p && !p.startsWith("#"))
    .map((p) => {
      const not = p.startsWith("!");
      if (not) p = p.slice(1);
      const dir = p.endsWith("/");
      p = p.replace(/\/+$/, "");
      const anchored = p.includes("/");
      p = p.replace(/^\//, "");
      const re = p
        .split(/(\*\*\/|\/\*\*|\*\*|\*|\?)/)
        .map((t) =>
          t === "**/"
            ? "(?:.*/)?"
            : t === "/**"
              ? "(?:/.*)?"
              : t === "**"
                ? ".*"
                : t === "*"
                  ? "[^/]*"
                  : t === "?"
                    ? "[^/]"
                    : t.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
        )
        .join("");
      return { not, dir, re: new RegExp(anchored ? `^${re}$` : `^(?:.*/)?${re}$`) };
    });
  const one = (rel: string, dir: boolean) => {
    let out = false;
    for (const r of rules) if ((!r.dir || dir) && r.re.test(rel)) out = !r.not;
    return out;
  };
  return (rel, dir = false) => {
    if (!rules.length) return false;
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) if (one(parts.slice(0, i).join("/"), true)) return true;
    return one(rel, dir);
  };
}

/** What Important files (the default) leaves out and All files shows, with `ignore`'s meaning: the
 *  settings and what Malachite, the platform or a build writes. The one list; the tree and the index mark it. */
export const NOT_IMPORTANT = [
  ".paperboat/", // the hub's settings, history bundles, outputs
  "Project.toml Manifest.toml JuliaProject.toml JuliaManifest.toml", // a Julia environment
  "station.toml descriptor.toml", // a station's settings (its source and .pst show)
  "views/*.toml", // the Views page writes them
  "example.toml", // an example's manifest (its goldens: below)
  "build/ out/ __pycache__/ *.pyc *.tmp *.lock package-lock.json", // builds (a build/ at any depth), exports, caches, locks
].join(" ");

/** The files an example's manifest (`example.toml`) names as its goldens: the platform's, made by its harness. */
export function goldens(root: string): string[] {
  try {
    return [...fs.readFileSync(path.join(root, "example.toml"), "utf8").matchAll(/^\s*golden\s*=\s*"([^"]+)"/gm)].map(
      (m) => m[1],
    );
  } catch {
    return [];
  }
}

/** "n_" and 12 base32 letters: stable across renames; time-ordered enough to read. */
export const newId = (prefix = "n") => `${prefix}_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

/** The settings file of a hub folder: where schema 2 keeps it, else where schema 1 did. */
export const configFile = (root: string) => path.join(root, ".paperboat", "hub.toml");
const oldConfigFile = (root: string) => path.join(root, "hub.toml");

/** Paperboat's home, as the paperboat CLI finds it (src/lib/paths.cpp). */
export function paperboatHome(env = process.env): string {
  if (env.PAPERBOAT_HOME) return env.PAPERBOAT_HOME;
  if (process.platform === "win32" && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, "paperboat");
  return path.join(env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "paperboat");
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
/** An example opened where it is: its id (the CLI's, `<group>/<example>`) and its name. */
export type Example = { id: string; name: string };

/** The folder this server was started on as an example: `paperboat example open <id>` says so with
 *  PAPERBOAT_EXAMPLE=<id>, set on that server only (a plain folder, or a copy, has none). */
let launchedAs: { id: string; root: string } | null = null;
/** The server's start: the folder it was given (its cwd), an example when PAPERBOAT_EXAMPLE says so. */
export function launched(dir: string | null, env: NodeJS.ProcessEnv = process.env) {
  launchedAs = env.PAPERBOAT_EXAMPLE && dir ? { id: env.PAPERBOAT_EXAMPLE, root: real(dir) } : null;
  return launchedAs;
}

type Listed = { id?: string; name?: string; path?: string; root?: string };
let listed: { key: string; at: number; roots: string[] | null; entries: Listed[] } | undefined;
/** The folders the examples are in as paperboat finds them (`example list --json`'s `root`), with its
 *  entries; `roots` null when it doesn't say (an older paperboat, or none on PATH). Asked at most every minute,
 *  and again when what the CLI reads changes. */
function listing() {
  const env = process.env,
    key = [env.PAPERBOAT_BIN, env.PAPERBOAT_EXAMPLES_DIR, env.PAPERBOAT_HOME, env.XDG_DATA_HOME].join("\0");
  if (!listed || listed.key !== key || Date.now() - listed.at > 60_000) {
    let entries: Listed[] = [];
    try {
      const j = JSON.parse(
        execFileSync(env.PAPERBOAT_BIN ?? "paperboat", ["example", "list", "--json"], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
      if (Array.isArray(j)) entries = j.filter((e) => e && typeof e === "object");
    } catch {
      /* no CLI, or it failed: the markers below */
    }
    const roots = [
      ...new Set(
        entries
          .map((e) => e.root)
          .filter((r): r is string => typeof r === "string" && !!r)
          .map(real),
      ),
    ];
    listed = { key, at: Date.now(), roots: roots.length ? roots : null, entries };
  }
  return listed;
}

/** An example of paperboat-examples where it is, or null. The folder this server was started on as one
 *  (PAPERBOAT_EXAMPLE), else `<root>/<group>/<example>/` with its `example.toml`, `<root>` being one paperboat
 *  names (`example list --json`). An older paperboat names none: then `$PAPERBOAT_EXAMPLES_DIR` or GitHub's copy
 *  (`<home>/cache/examples`). A copy of one (the banner's Copy) is a folder of the user's: none. */
export function exampleAt(dir: string): Example | null {
  const d = real(dir);
  if (launchedAs?.root === d) return { id: launchedAs.id, name: nameIn(d) };
  const top = path.dirname(path.dirname(d));
  if (!fs.existsSync(path.join(d, "example.toml")) || top === path.dirname(top)) return null;
  const { roots, entries } = listing();
  const known =
    roots ??
    [process.env.PAPERBOAT_EXAMPLES_DIR, path.join(paperboatHome(), "cache", "examples")]
      .filter((r): r is string => !!r)
      .map(real);
  if (!known.includes(top)) return null;
  const e = entries.find((x) => typeof x.path === "string" && real(x.path) === d);
  return { id: e?.id ?? `${path.basename(path.dirname(d))}/${path.basename(d)}`, name: e?.name ?? nameIn(d) };
}
/** An example's name: its `example.toml`'s, else its folder's. */
function nameIn(d: string): string {
  try {
    const n = readToml(fs.readFileSync(path.join(d, "example.toml"), "utf8")).name;
    if (n) return n;
  } catch {
    /* none */
  }
  return path.basename(d);
}
/** The example a path lies in (the folder or one above it), or null. */
export function exampleAbove(p: string): (Example & { root: string }) | null {
  for (let d = path.resolve(p); path.dirname(d) !== d; d = path.dirname(d)) {
    const x = exampleAt(d);
    if (x) return { ...x, root: real(d) };
  }
  return null;
}

/** A folder's hub settings without opening it (no file is written), or null when it isn't a hub. */
export function peek(root: string): (Partial<HubConfig> & { schema: number }) | null {
  for (const f of [configFile(root), oldConfigFile(root)]) {
    if (fs.existsSync(f)) {
      const c = readToml(fs.readFileSync(f, "utf8"));
      return { ...c, schema: Number(c.schema ?? 1) } as Partial<HubConfig> & { schema: number };
    }
  }
  return null;
}

/** The files of `.paperboat/` that belong to the hub, not to a machine: they travel with it, are versioned, and
 *  All files shows them. hub.toml (its id and settings) and reader.toml (how Malachite reader shows it). */
export const OWN_FILES = ["hub.toml", "reader.toml"];

/** A hub's views, the files of its Views page: `.paperboat/views/<name>.toml` (malachite#477: any setting with an
 *  entry in the GUI is a dot file). Before that they were `views/<name>.toml`, among the user's own files; a hub
 *  that can't be written (an example) still has them there, and so has one whose name the new place took. */
export const VIEWS = ".paperboat/views";
export const OLD_VIEWS = "views";
/** Whether a hub-relative path is a view file, in either place. */
export const isViewPath = (rel: string) => /^(\.paperboat\/)?views\/[^/]+\.toml$/.test(rel);
/** The longest view file name the server takes, in bytes (the page's is shorter, with room for a number). */
const VIEW_NAME_MAX = 200;
const VIEW_MAX = 1 << 20; // a view file is a few lines: a bigger one is not read

/** Whether two files hold the same bytes (a view file is small: never read past VIEW_MAX). */
function sameBytes(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a),
      sb = fs.statSync(b);
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size || sa.size > VIEW_MAX) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

/** A view file's text with its `name` set, and nothing else changed (its other keys, filter and comments as they are):
 *  the first `name =` line before any table, else a line at the top. */
export function withName(text: string, name: string): string {
  const line = `name = ${JSON.stringify(name)}`;
  const lines = text.split("\n");
  const table = lines.findIndex((l) => /^\s*\[/.test(l));
  const top = table < 0 ? lines.length : table;
  const at = lines.slice(0, top).findIndex((l) => /^\s*name\s*=/.test(l));
  if (at >= 0) lines[at] = line;
  else lines.unshift(line);
  return lines.join("\n");
}

/** A copy of a hub made a hub of its own (an example's Copy): a new id, so it isn't a second root
 *  of the original's (hubs.toml keeps one root per id, and the history's Git folder is by id), and none of what
 *  the original's machines left in `.paperboat/` (the log, the history bundles, outputs, trash, serving.pid).
 *  A copy with no `.paperboat/hub.toml` (an examples package from before the settings moved there from `.malachite/`)
 *  is no hub to this Malachite: nothing in it is read, rewritten or removed, a leftover `.malachite/` included, and it
 *  opens as a plain folder, which offers to make it one. */
export function detach(root: string) {
  const dir = path.join(root, ".paperboat"),
    file = configFile(root);
  if (!fs.existsSync(file)) return;
  for (const f of fs.readdirSync(dir))
    if (!OWN_FILES.includes(f) && f !== "views" && f !== "icons.toml") removeWithin(root, path.join(dir, f)); // the views and the folder icons are the hub's own
  writeWhole(file, fs.readFileSync(file, "utf8").replace(/^id\s*=.*$/m, `id = "${newId("h")}"`), { within: root });
}

/** What makes a note this one and no other, never taken from a template: its id, time, author and
 *  title, and a seal (Seal writes `sealed`, `sealed_by` and `hash`; a sealed template's `status` goes too). */
export const NOTE_OWN = new Set(["id", "created", "author", "title", "sealed", "sealed_by", "hash"]);
/** The line of a body's first `# ` heading outside fenced code (as `parse` finds the title), or -1. */
function firstHeading(lines: string[]): number {
  for (let i = 0, fence = ""; i < lines.length; i++) {
    const f = /^(`{3,}|~{3,})/.exec(lines[i]);
    if (fence) {
      if (f && lines[i][0] === fence[0] && /^(`{3,}|~{3,})\s*$/.test(lines[i])) fence = "";
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    if (/^#[ \t]+\S/.test(lines[i])) return i;
  }
  return -1;
}

export class Hub {
  readonly root: string;
  conf: HubConfig;
  /** An example where it is (paperboat-examples): read-only. Nothing is written in its folder: every change is
   *  refused (403), and what Malachite keeps of it (the log, the cells' outputs) goes to `state`. */
  readonly example: Example | null;
  /** Where Malachite keeps the hub's own state: `.paperboat/` in the hub; an example's outside it, in
   *  `<home>/cache/malachite/examples/<its id>/`. */
  readonly state: string;
  /** Opened only to be read (`paperboat hub site` on a checkout, maybe one this machine doesn't know): its settings
   *  read as they are, never written nor upgraded, nothing logged, every change refused. Nothing is written in the hub
   *  or in `$PAPERBOAT_HOME`. */
  readonly readOnly: boolean;
  onEvent: (e: Event) => void = () => {};
  /** Where views are made and moved to: `.paperboat/views`, or `views` where the user's Git ignores the first and no line
   *  in the hub's .gitignore can change that (malachite#484). */
  viewsHome: ViewsPlace["home"] = VIEWS;
  /** What the page says once, when it first asks after the hub opened (a line added to the .gitignore). */
  private notices: Said[] = [];
  takeNotices(): Said[] {
    return this.notices.splice(0);
  }
  /** Something to say when the page next asks. */
  notice(said: Said) {
    this.notices.push(said);
  }

  constructor(root: string, o: { readOnly?: boolean } = {}) {
    this.root = fs.realpathSync(root);
    this.readOnly = !!o.readOnly;
    if (this.readOnly) {
      this.example = null; // not asked: asking may run paperboat
      this.state = path.join(this.root, ".paperboat");
      if (fs.lstatSync(this.state, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new HubError(say("malachite.msg.hub-folder-link", { path: this.state }));
      const c = peek(this.root) ?? { schema: SCHEMA };
      if (c.schema > SCHEMA)
        throw new HubError(say("malachite.msg.hub-schema-newer", { schema: String(c.schema), reads: SCHEMA }));
      this.conf = {
        id: c.id || `h_${createHash("sha256").update(this.root).digest("hex").slice(0, 12)}`,
        name: c.name || path.basename(this.root),
        schema: SCHEMA,
        author: c.author || "", // os.userInfo() throws for a CI user with no passwd entry
        created: c.created || "",
        keep: (KEEP as readonly string[]).includes(c.keep as string) ? (c.keep as HubConfig["keep"]) : "always",
        ignore: c.ignore ?? ".paperboat/out/ out/ *.tmp",
      };
      return;
    }
    this.example = exampleAt(this.root);
    this.state = this.example
      ? path.join(
          paperboatHome(),
          "cache",
          "malachite",
          "examples",
          ...this.example.id.split("/").map((s) => s.replace(/[^\w.-]+/g, "_")),
        )
      : path.join(this.root, ".paperboat");
    if (this.example) {
      // as it is: its settings read, never written (nor upgraded)
      const c = peek(this.root) ?? { schema: SCHEMA };
      if (c.schema > SCHEMA)
        throw new HubError(say("malachite.msg.hub-schema-newer", { schema: String(c.schema), reads: SCHEMA }));
      this.conf = {
        id: c.id || `h_${createHash("sha256").update(this.root).digest("hex").slice(0, 12)}`,
        name: c.name || this.example.name,
        schema: SCHEMA,
        author: os.userInfo().username,
        created: c.created || "",
        keep: "always",
        ignore: c.ignore ?? ".paperboat/out/ out/ *.tmp",
      };
      return;
    }
    // everything Malachite keeps of a hub is written in .paperboat/, and Git records nothing through a link there: a
    // hub with one is not opened, before a byte of it is written (malachite#545)
    if (fs.lstatSync(this.state, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new HubError(say("malachite.msg.hub-folder-link", { path: this.state }));
    const file = configFile(this.root),
      old = oldConfigFile(this.root);
    const fresh = !fs.existsSync(file) && !fs.existsSync(old);
    let upgraded = false;
    if (!fs.existsSync(file) && fs.existsSync(old)) {
      // schema 1 → 2: the settings move out of sight
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.renameSync(old, file);
      upgraded = true;
    }
    const c = fs.existsSync(file) ? readToml(fs.readFileSync(file, "utf8")) : {};
    if (!fresh && Number(c.schema ?? 1) < 3 && this.moveOldLog()) upgraded = true;
    if (c.schema && Number(c.schema) > SCHEMA)
      throw new HubError(say("malachite.msg.hub-schema-newer", { schema: String(c.schema), reads: SCHEMA }));
    this.conf = {
      id: c.id || newId("h"),
      name: c.name || path.basename(this.root),
      schema: SCHEMA,
      author: c.author || os.userInfo().username,
      created: c.created || new Date().toISOString(),
      keep: (KEEP as readonly string[]).includes(c.keep) ? (c.keep as HubConfig["keep"]) : "always",
      ignore: c.ignore ?? ".paperboat/out/ out/ *.tmp", // out/: what apps export, made again from the hub; take it out to version it
    };
    if (fresh || upgraded || !c.id || Number(c.schema) !== SCHEMA) this.save();
    if (fresh) this.log("hub.created");
    else if (upgraded) this.log("hub.upgraded", undefined, { schema: SCHEMA });
    // the user's Git must keep the views: a line in the hub's .gitignore, or they stay in views/
    const place = viewsPlace(this.root, path.join(paperboatHome(), "hubs", this.conf.id, "views.lock"));
    this.viewsHome = place.home;
    if (place.added) {
      this.log("gitignore.added", place.added.file, { line: place.added.line });
      this.notices.push(say("malachite.msg.gitignore-views-added", { line: place.added.line, file: place.added.file }));
    }
    if (place.kept) this.log("views.kept", OLD_VIEWS, { why: place.kept });
    this.moveViews();
  }

  /** The view files in `views/` move to `.paperboat/views/` (malachite#477), when the hub opens for writing. Nothing is
   *  overwritten or lost: a file is linked into place (which fails where the name is taken; any other failure but a
   *  file that is gone is copied, never over a file) and only then taken from the old folder. A name the new place has
   *  with the same bytes is the same file: the old one is removed. With other bytes both files are kept (and both views are listed); what is not a view
   *  (`views/notes.txt`, a folder) stays, and the old folder goes only when nothing is left in it. Returns the paths
   *  moved. A move that can't be made (a disk that is full or refuses) leaves the file where it is, and a copy made
   *  before the old file turned out not to be removable is taken back. `replace`: names (restored by a version) that
   *  take the place of a view of the same name in `.paperboat/views/` instead of staying beside it. */
  moveViews(replace?: ReadonlySet<string>): string[] {
    if (this.readOnly || this.example || this.viewsHome !== VIEWS) return [];
    const old = path.join(this.root, OLD_VIEWS),
      moved: string[] = [],
      failed: string[] = [];
    let names: string[], to: string;
    try {
      if (fs.lstatSync(old).isSymbolicLink()) return []; // a link to somewhere: not ours to empty
      to = this.resolve(VIEWS); // never a place outside the hub
      names = fs
        .readdirSync(old, { withFileTypes: true })
        .filter((d) => d.isFile() && isViewPath(`${OLD_VIEWS}/${d.name}`))
        .map((d) => d.name);
    } catch {
      return []; // no views/ (or not a folder)
    }
    for (const name of names) {
      const from = path.join(old, name),
        dest = path.join(to, name);
      let made = false; // this move made `dest` (never one that was there)
      try {
        fs.mkdirSync(to, { recursive: true });
        try {
          fs.linkSync(from, dest); // never over a file that is there
          made = true;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "EEXIST" || code === "ENOENT") throw e; // the name is taken (see below), or the file is gone
          // a disk that has no links (a mounted or cloud one answers EPERM, ENOTSUP, ENOSYS, EXDEV, EACCES…): copied, never over
          try {
            fs.copyFileSync(from, dest, fs.constants.COPYFILE_EXCL);
            made = true;
          } catch (c) {
            if ((c as NodeJS.ErrnoException).code !== "EEXIST") fs.rmSync(dest, { force: true }); // a half copy is no view
            throw c;
          }
        }
        fs.unlinkSync(from);
        moved.push(`${OLD_VIEWS}/${name}`);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // the old file can't be removed (its folder is read-only): the new copy goes back, and the view stays where it
        // is, listed once; a file that is gone was moved by another window, whose copy this one is
        if (made && code !== "ENOENT") fs.rmSync(dest, { force: true });
        if (code === "EEXIST" && sameBytes(from, dest)) {
          // the same file in both places (a restore of an older version brings it back): nothing is lost by removing the old
          try {
            fs.unlinkSync(from);
            moved.push(`${OLD_VIEWS}/${name}`);
          } catch {
            /* gone, or refused: it stays */
          }
        } else if (code === "EEXIST" && replace?.has(name)) {
          // a restore brought this view back from a version: it is the hub as it was, in place of the view of that
          // name (the state before was saved first)
          try {
            fs.renameSync(from, dest);
            moved.push(`${OLD_VIEWS}/${name}`);
          } catch (r) {
            failed.push(`${name}: ${(r as Error).message}`);
          }
        } else if (code !== "EEXIST" && code !== "ENOENT") failed.push(`${name}: ${(e as Error).message}`);
      }
    }
    this.dropOldViews();
    // one line however many files stay (a folder that can't be written would be a line per file at every open)
    if (failed.length)
      console.error(
        `malachite: views: ${failed.length} view${failed.length === 1 ? "" : "s"} stay in views/ (${failed[0]})`,
      );
    if (moved.length) this.log("views.moved", undefined, { files: moved.length });
    return moved;
  }

  /** `views/` goes once nothing is left in it (a view renamed or deleted from it was the last; not a folder that holds
   *  anything else, a link or a folder not empty). */
  private dropOldViews() {
    try {
      fs.rmdirSync(path.join(this.root, OLD_VIEWS));
    } catch {
      /* not empty, not a folder, or gone */
    }
  }

  /** Every view file, `.paperboat/views/` first and `views/` after (an example's, or one the move left): path, time and
   *  text. A broken file is still here: the page says it can't read it. */
  views(): ViewFile[] {
    const out: ViewFile[] = [];
    for (const dir of [VIEWS, OLD_VIEWS]) {
      let names: string[];
      try {
        names = fs.readdirSync(path.join(this.root, dir)).sort(byName);
      } catch {
        continue;
      }
      for (const n of names) {
        const rel = `${dir}/${n}`;
        if (!isViewPath(rel)) continue;
        try {
          const abs = this.resolve(rel),
            st = fs.statSync(abs);
          if (st.isFile() && st.size <= VIEW_MAX)
            out.push({ path: rel, mtime: st.mtimeMs, text: fs.readFileSync(abs, "utf8") });
        } catch {
          /* gone, or out of the hub */
        }
      }
    }
    return out;
  }

  /** A view file's absolute path, for the views' own writes: a view file, and not a link into somewhere else. */
  private viewAbs(rel: string): string {
    // a file's name is at most 255 bytes, and the page makes them short (viewFiles.ts): more is asked for by a client
    // that doesn't, and is refused in words here, not as the disk's ENAMETOOLONG with the whole path
    if (!isViewPath(rel) || Buffer.byteLength(path.posix.basename(rel)) > VIEW_NAME_MAX)
      throw new HubError(say("malachite.msg.bad-path"), 400);
    const abs = this.resolve(rel);
    if (!isViewPath(this.rel(this.real(abs)))) throw new HubError(say("malachite.msg.hub-own", { path: rel }), 403); // a link into somewhere else
    return abs;
  }

  /** The views' own write, the one that may write in `.paperboat/views/` (`writable()` refuses every other): a view
   *  file, `.paperboat/views/<name>.toml`, or `views/<name>.toml` where one is still. */
  writeView(rel: string, text: string) {
    this.writable();
    this.put(this.viewAbs(rel), text);
    this.log("view.updated", rel);
  }

  /** A view's delete: its file goes to the hub's trash (the one Files has, so Trash lists it and Restore brings it
   *  back), and `path` is where it was. Only a view file, in either place. */
  trashView(rel: string): { id: string; path: string } {
    this.writable();
    const abs = this.viewAbs(rel);
    if (!fs.lstatSync(abs, { throwIfNoEntry: false })?.isFile())
      throw new HubError(say("malachite.msg.file-gone", { error: `${rel} isn't there now` }), 404);
    const r = asHub(() => this.bin.put(rel, {}));
    this.log("file.trashed", r.path, { trash: r.id });
    if (rel.startsWith(`${OLD_VIEWS}/`)) this.dropOldViews(); // the last one in it: the empty folder goes too
    return { id: r.id, path: r.path };
  }

  /** A view's rename: its file `from` (either place) becomes `to`, in `.paperboat/views/`, with `name` for its name and
   *  everything else as the file holds it now (an undo of a rename keeps what was changed after it). Never over a
   *  file: one at `to` is 409 and nothing changes; the new file is whole before the old one goes, so a view is never
   *  lost between them. `to` the same as `from` only changes the name. */
  renameView(from: string, to: string, name: string) {
    this.writable();
    const a = this.viewAbs(from);
    if (!to.startsWith(`${this.viewsHome}/`)) throw new HubError(say("malachite.msg.bad-path"), 400); // never into a place Git ignores
    const b = this.viewAbs(to);
    if (!fs.lstatSync(a, { throwIfNoEntry: false })?.isFile())
      throw new HubError(say("malachite.msg.file-gone", { error: `${from} isn't there now` }), 404);
    if (typeof name !== "string" || !name.trim()) throw new HubError(say("malachite.msg.bad-path"), 400);
    const text = withName(fs.readFileSync(a, "utf8"), name.trim());
    if (from === to) return this.writeView(from, text);
    const taken = () => new HubError(say("malachite.msg.file-in-the-way", { error: `${to} is there now` }), 409);
    if (fs.existsSync(b)) throw taken();
    checkWritable(a); // a read-only view keeps its name, as it keeps its text
    try {
      writeNew(b, text);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw taken(); // made meanwhile
      throw e;
    }
    fs.unlinkSync(a);
    if (from.startsWith(`${OLD_VIEWS}/`)) this.dropOldViews();
    this.log("view.renamed", to, { from });
  }

  /** Calls `on` when a view file in `.paperboat/views/` changes, whoever changed it (the tree's watch leaves dot
   *  folders out). Watches `.paperboat/` for the folder to come, and the folder when it is there. */
  watchViews(on: () => void): { close: () => void } {
    const parent = path.join(this.root, ".paperboat"),
      dir = path.join(this.root, VIEWS);
    let inner: fs.FSWatcher | undefined,
      outer: fs.FSWatcher | undefined,
      closed = false;
    const attach = () => {
      if (inner || closed) return;
      try {
        inner = fs.watch(dir, (_e, f) => !f || f.toString().endsWith(".tmp") || on());
        inner.on("error", () => {
          inner?.close();
          inner = undefined;
        });
      } catch {
        inner = undefined; // not there yet
      }
    };
    try {
      outer = fs.watch(parent, (_e, f) => {
        if (f?.toString() !== "views") return;
        inner?.close(); // a folder that came, went or came again
        inner = undefined;
        attach();
        on();
      });
      outer.on("error", () => outer?.close());
    } catch {
      /* no .paperboat/ */
    }
    attach();
    return {
      close: () => {
        closed = true;
        inner?.close();
        outer?.close();
      },
    };
  }

  /** Schema 2 and before kept the log at the root (`log/YYYY-MM.jsonl`), in every file tree: into this machine's. */
  private moveOldLog(): boolean {
    const old = path.join(this.root, "log");
    if (!fs.lstatSync(old, { throwIfNoEntry: false })?.isDirectory()) return false;
    const months = fs.readdirSync(old).filter((f) => MONTH.test(f));
    if (!months.length) return false;
    const to = path.join(this.root, ".paperboat", "log", machine());
    try {
      checkWithin(this.root, path.join(to, months[0]));
    } catch {
      return false; // the old log stays where it is
    }
    fs.mkdirSync(to, { recursive: true });
    for (const f of months) {
      if (fs.existsSync(path.join(to, f))) {
        writeWhole(
          path.join(to, f),
          Buffer.concat([path.join(to, f), path.join(old, f)].map((x) => fs.readFileSync(x))),
          { within: this.root },
        );
        fs.rmSync(path.join(old, f));
      } else fs.renameSync(path.join(old, f), path.join(to, f));
    }
    if (!fs.readdirSync(old).length) fs.rmdirSync(old); // the user's own files there stay
    return true;
  }

  get id() {
    return this.conf.id;
  }
  get name() {
    return this.conf.name;
  }
  /** Who acts now: someone signed in to a shared hub, else the hub's author. */
  get actor() {
    return whoActs()?.name ?? this.author;
  }
  get author() {
    return this.conf.author;
  }
  /** Where what Malachite keeps of the hub must stay: the hub. An example's is kept beside the hubs, not in it. */
  get within() {
    return this.example ? undefined : this.root;
  }

  /** One setting changed (the Settings pane, `paperboat hub config`). */
  set(key: HubKey, value: string) {
    this.writable();
    const v = value.trim();
    if (key === "keep" && !(KEEP as readonly string[]).includes(v))
      throw new HubError(say("malachite.msg.keep-values", { values: KEEP.join(", ") }));
    if ((key === "name" || key === "author") && (!v || /[\n"]/.test(v)))
      throw new HubError(say("malachite.msg.setting-empty", { key }));
    if (!["name", "author", "keep", "ignore"].includes(key))
      throw new HubError(say("malachite.msg.not-a-hub-setting", { key }));
    const from = this.conf[key];
    if (from === v) return;
    (this.conf as Record<HubKey, string>)[key] = v;
    try {
      this.save();
    } catch (e) {
      (this.conf as Record<HubKey, string>)[key] = from; // not saved: as it was
      throw e;
    }
    this.log("hub.config", undefined, { key, from, to: v });
  }

  private save() {
    const c = this.conf,
      file = configFile(this.root);
    const lines = [
      "# A Malachite hub (github.com/paperboatlab/malachite). Set from its Settings or `paperboat hub config`.",
    ].concat(
      (Object.keys(c) as (keyof HubConfig)[]).map(
        (k) => `${k} = ${typeof c[k] === "number" ? c[k] : JSON.stringify(c[k])}`,
      ),
    );
    // the settings are the top-level keys; the file's tables after them ([packages]) are kept as written
    let was = "";
    try {
      was = fs.readFileSync(file, "utf8");
    } catch {
      /* a new hub */
    }
    const at = was.split("\n").findIndex((l) => /^\s*\[/.test(l));
    const tables = at < 0 ? "" : was.split("\n").slice(at).join("\n");
    const text = lines.join("\n") + "\n" + (tables ? `\n${tables.endsWith("\n") ? tables : tables + "\n"}` : "");
    writeWhole(file, text, { within: this.root });
  }

  /** hub.toml's [packages], each name to its value as written. */
  packages(): Record<string, string> {
    try {
      return packagesIn(fs.readFileSync(configFile(this.root), "utf8"));
    } catch (e) {
      throw new HubError(say("malachite.msg.hub-packages-error", { error: (e as Error).message }), 409);
    }
  }

  /** Settings › Hub › Packages: `[packages] name = value` (TOML text, `"^0.3.1"`) set, or taken off with
   *  null (false: it wasn't there). The rest of hub.toml stays as written (hubToml.ts). */
  setPackage(name: string, value: string | null): boolean {
    this.writable();
    const file = configFile(this.root),
      was = fs.readFileSync(file, "utf8");
    let now: string | null;
    try {
      now = value === null ? withoutPackage(was, name) : withPackage(was, name, value);
    } catch (e) {
      throw new HubError(say("malachite.msg.hub-packages-error", { error: (e as Error).message }), 409);
    }
    if (now === null) return false;
    writeWhole(file, now, { within: this.root });
    this.log("hub.packages", undefined, { package: name, from: packagesIn(was)[name] ?? null, to: value });
    return true;
  }

  /** Refuses a change to an example (403): it is read as it is; its banner's Copy makes one to change. And one in
   *  or into `.paperboat/` (All files shows it): moving or deleting hub.toml would give the hub a new id. */
  writable(...rels: string[]) {
    if (this.readOnly) throw new HubError(say("malachite.msg.hub-read-only", { name: this.name }), 403);
    if (this.example) throw new HubError(say("malachite.msg.example-read-only", { name: this.name }), 403);
    for (const r of rels) {
      if (Hub.own(this.rel(this.real(this.resolve(r)))))
        throw new HubError(say("malachite.msg.hub-own", { path: r }), 403);
      checkWho(r, "write");
    }
  }
  /** In the hub's own folder, `.paperboat/`. */
  static own = (rel: string) => rel === ".paperboat" || rel.startsWith(".paperboat/");

  /** An absolute path for a hub-relative one, or an error if it leaves the hub. */
  resolve(rel: string): string {
    if (typeof rel !== "string" || rel.includes("\0")) throw new HubError(say("malachite.msg.bad-path"));
    const abs = path.resolve(this.root, rel.replace(/^\/+/, ""));
    if (abs !== this.root && !abs.startsWith(this.root + path.sep))
      throw new HubError(say("malachite.msg.outside-hub"));
    const real = this.real(abs); // a symlink may point out: check where it really lands
    if (real !== this.root && !real.startsWith(this.root + path.sep))
      throw new HubError(say("malachite.msg.outside-hub"));
    return abs;
  }
  rel = (abs: string) => path.relative(this.root, abs).split(path.sep).join("/");
  /** Where `abs` really lands, through symlinks: its nearest existing folder's real path, and what is not there yet. */
  real(abs: string): string {
    for (let head = abs, tail = ""; ; tail = path.join(path.basename(head), tail), head = path.dirname(head)) {
      try {
        return path.join(fs.realpathSync.native(head), tail);
      } catch {
        if (head === path.dirname(head)) return abs;
      }
    }
  }

  private ignoring?: { patterns: string; test: (rel: string, dir?: boolean) => boolean };
  /** What the hub's `ignore` keeps out of the tree, the index and the history (a build folder, what apps export). */
  ignored(rel: string, dir = false): boolean {
    if (this.ignoring?.patterns !== this.conf.ignore)
      this.ignoring = { patterns: this.conf.ignore, test: ignoreTest(this.conf.ignore) };
    return !!rel && this.ignoring.test(rel, dir);
  }

  private minorTest?: (rel: string, dir?: boolean) => boolean;
  /** Not one of the user's own files: NOT_IMPORTANT, or a golden of the example's manifest (read once per open). */
  minor(rel: string, dir = false): boolean {
    this.minorTest ??= ignoreTest([NOT_IMPORTANT, ...goldens(this.root).map((g) => `/${g}`)].join(" "));
    return !!rel && this.minorTest(rel, dir);
  }

  /** Whether the tree leaves `rel` out for its name: a part of it is a dot name, Malachite's own, or a write in progress. */
  hidden(rel: string): boolean {
    return rel.split("/").some(hiddenName);
  }

  /** Whether `rel`, or a folder on the way to it, is a symbolic link: the tree lists no link and walks into none. */
  linked(rel: string): boolean {
    let at = this.root;
    for (const name of rel.split("/")) {
      if (!name) continue;
      at = path.join(at, name);
      try {
        if (fs.lstatSync(at).isSymbolicLink()) return true;
      } catch {
        return false; // not there (yet, or any more): nothing to follow
      }
    }
    return false;
  }

  /** The tree the page shows: the hub's, and its own files in `.paperboat/` (OWN_FILES), the rest out of sight. */
  shown(): Entry[] {
    const own: Entry[] = [];
    for (const name of OWN_FILES) {
      const f = path.join(this.root, ".paperboat", name);
      if (!fs.existsSync(f)) continue;
      const st = fs.statSync(f);
      own.push({ path: `.paperboat/${name}`, name, kind: "file", size: st.size, mtime: st.mtimeMs, minor: true });
    }
    // the views, as the Views page keeps them (read-only in Files: the page writes them)
    const views: Entry[] = [];
    for (const v of this.views().filter((v) => v.path.startsWith(`${VIEWS}/`))) {
      const name = path.posix.basename(v.path);
      views.push({ path: v.path, name, kind: "file", size: Buffer.byteLength(v.text), mtime: v.mtime, minor: true });
    }
    if (views.length) own.push({ path: VIEWS, name: "views", kind: "dir", minor: true, children: views });
    if (!own.length) return this.tree();
    return [{ path: ".paperboat", name: ".paperboat", kind: "dir", minor: true, children: own }, ...this.tree()];
  }

  /** `lenient`: a folder or file below the root that can't be read (no permission) is left out, not thrown: for the
   *  overview, which counts what it can read. The root's own errors still throw. */
  tree(dir = this.root, rel = this.rel(dir), skip?: (rel: string) => boolean, lenient = false): Entry[] {
    const out: Entry[] = [];
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (hiddenName(d.name)) continue;
      const abs = path.join(dir, d.name),
        p = rel ? `${rel}/${d.name}` : d.name;
      if (this.ignored(p, d.isDirectory()) || (d.isDirectory() && skip?.(p))) continue;
      const minor = this.minor(p, d.isDirectory()) ? { minor: true as const } : {};
      if (d.isDirectory()) {
        let children: Entry[];
        try {
          children = this.tree(abs, p, skip, lenient);
        } catch (e) {
          if (skipped(e, lenient)) continue;
          throw e;
        }
        out.push({ path: p, name: d.name, kind: "dir", ...minor, children });
      } else if (d.isFile()) {
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch (e) {
          if (skipped(e, lenient)) continue;
          throw e;
        }
        out.push({ path: p, name: d.name, kind: "file", size: st.size, mtime: st.mtimeMs, ...minor });
      }
    }
    return out.sort((a, b) => (a.kind === b.kind ? byName(a.name, b.name) : a.kind === "dir" ? -1 : 1));
  }

  /** Calls `on` with the hub-relative path of what changes (a file or a folder; whoever changed it), but what
   *  the tree hides (dot folders, node_modules, a write in progress, what `ignore` names). On Linux one watch per folder: Node's own
   *  recursive watch there also watches every file, stats it on each change, and loses a file once a rename
   *  replaces it (every save here is one), so a note saved once never showed a change from outside again. */
  watch(on: (rel: string) => void): { close: () => void } {
    const hidden = (rel: string) =>
      rel.split("/").some((p) => p.startsWith(".") || HIDDEN.has(p)) || rel.endsWith(".tmp");
    const tell = (rel: string) => {
      if (!hidden(rel) && !this.ignored(rel)) on(rel);
    };
    if (process.platform !== "linux") {
      const w = fs.watch(this.root, { recursive: true }, (_e, f) => f && tell(f.toString().split(path.sep).join("/")));
      return { close: () => w.close() };
    }
    const dirs = new Map<string, fs.FSWatcher>();
    const drop = (rel: string) => {
      for (const [k, w] of dirs)
        if (k === rel || k.startsWith(`${rel}/`)) {
          w.close();
          dirs.delete(k);
        }
    };
    const add = (rel: string) => {
      if (dirs.has(rel) || (rel && (hidden(rel) || this.ignored(rel, true)))) return; // a build folder's thousands unwatched
      const abs = path.join(this.root, rel);
      let w: fs.FSWatcher, ds: fs.Dirent[];
      try {
        w = fs.watch(abs, (ev, f) => {
          if (!f) return;
          const r = rel ? `${rel}/${f}` : f.toString();
          tell(r);
          if (ev !== "rename") return; // a folder that came (watched, with its folders) or went
          try {
            if (fs.statSync(this.resolve(r)).isDirectory()) add(r);
          } catch {
            drop(r); // gone, or a link that leads out of the hub now: nothing there is watched
          }
        });
        ds = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      } // gone already
      w.on("error", () => drop(rel));
      dirs.set(rel, w);
      for (const d of ds) if (d.isDirectory()) add(rel ? `${rel}/${d.name}` : d.name);
    };
    add("");
    return {
      close: () => {
        for (const w of dirs.values()) w.close();
        dirs.clear();
      },
    };
  }

  /** Every file, relative (the index walks this): the hub's, or one folder's (none in an ignored one). */
  files(under = "", skip?: (rel: string) => boolean, lenient = false): Entry[] {
    const out: Entry[] = [];
    if (this.ignored(under, true) || skip?.(under)) return out;
    const walk = (es: Entry[]) => {
      for (const e of es) e.kind === "dir" ? walk(e.children!) : out.push(e);
    };
    walk(this.tree(under ? this.resolve(under) : this.root, under, skip, lenient));
    return out;
  }

  read(rel: string): string {
    const abs = this.resolve(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile())
      throw new HubError(say("malachite.msg.file-not-found", { path: rel }), 404);
    return fs.readFileSync(abs, "utf8");
  }

  /** Writes a note; a sealed one refuses (corrections are annotations or a new note). `base`: the hash of the text
   *  the new one was made on; a file that holds another by now (another window or program wrote it) is left, and said
   *  (`MovedOn`). Without one, written whatever is there. */
  write(rel: string, text: string, base?: string) {
    this.writable(rel);
    const abs = this.resolve(rel);
    // asked of the file as it is when the new one is whole, right before that takes its place
    const check = () => {
      const now = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      if (now !== null && split(now).props.sealed)
        throw new HubError(say("malachite.msg.note-sealed", { path: rel }), 409);
      if (split(text).props.sealed) throw new HubError(say("malachite.msg.seal-by-writing"), 409);
      if (base !== undefined && now !== null && now !== text && textHash(now) !== base) throw new MovedOn(rel, now);
    };
    // the check and the write are one, for two servers on this hub too
    withLock(path.join(paperboatHome(), "hubs", this.conf.id, "write.lock"), () => this.put(abs, text, check));
    this.log("note.updated", rel);
  }

  /** One front matter property set (a board card moved to a column), or removed with "". */
  setProp(rel: string, key: string, value: string) {
    this.writable(rel);
    if (!/^[A-Za-z_][\w-]*$/.test(key) || ["id", "sealed", "sealed_by", "hash"].includes(key))
      throw new HubError(say("malachite.msg.not-a-property", { key }), 400);
    const abs = this.resolve(rel),
      { props, body } = split(fs.readFileSync(abs, "utf8"));
    if (props.sealed) throw new HubError(say("malachite.msg.note-sealed", { path: rel }), 409);
    const from = props[key] ?? "";
    if (String(from) === value) return; // a card dropped where it was
    if (value) props[key] = value;
    else delete props[key];
    this.put(abs, join(props, body));
    this.log("note.property", rel, { key, from, to: value });
  }

  /** A save of what the person edits (a note, a source file, a view): a link in the file's place stays, and the file
   *  it points to in the hub is saved. Malachite's own files are written by writeWhole as it is. */
  private put(abs: string, text: string, check?: () => void) {
    writeWhole(abs, text, { followLink: true, within: this.root, check });
  }

  /** A new note with its id, time and author set by the app; a free name if this one is taken. Or one from a template
   *  (`template`, its text): the template's properties and body kept, but never what makes a note this
   *  one (`NOTE_OWN`: its own id, time, author and title, and no seal), its first heading (outside code) the title. */
  create(dir: string, title: string, kind = "note", template?: string): string {
    this.writable(dir);
    const base =
      title
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "") || "untitled";
    let rel = path.posix.join(dir, `${base}.md`);
    for (let n = 2; fs.existsSync(this.resolve(rel)); n++) rel = path.posix.join(dir, `${base}-${n}.md`);
    const t = template === undefined ? null : split(template);
    const kept = Object.fromEntries(Object.entries(t?.props ?? {}).filter(([k]) => !NOTE_OWN.has(k)));
    if (kept.status === "sealed") delete kept.status;
    const props = {
      kind,
      status: "open",
      ...kept,
      id: newId(),
      created: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      author: this.actor,
    };
    const head = `# ${title.trim() || "Untitled"}`;
    let body = `\n${head}\n\n`;
    if (t) {
      const lines = t.body.split("\n"),
        at = firstHeading(lines);
      body = at < 0 ? `${head}\n\n${t.body}` : [...lines.slice(0, at), head, ...lines.slice(at + 1)].join("\n");
    }
    if (!body.startsWith("\n")) body = `\n${body}`;
    const abs = this.resolve(rel);
    writeNew(abs, join(props, body));
    this.log("note.created", rel, { id: props.id });
    return rel;
  }

  /** A file a link names but that isn't written yet, at that path (its folders made), from its kind's starter
   *  (starters.ts; a note with its id, time and author). One of another kind, or one that exists, is refused.
   *  Returns its path as the hub writes paths (`a/../b.md` is `b.md`) and the folders it made, deepest first (for Undo). */
  createFile(rel: string): { path: string; dirs: string[] } {
    this.writable(rel);
    const text = starter(rel);
    if (text === undefined)
      throw new HubError(say("malachite.msg.not-started-here", { name: path.posix.basename(rel) }), 400);
    const abs = this.resolve(rel),
      p = this.rel(abs),
      id = p.toLowerCase().endsWith(".md") ? newId() : undefined;
    if (fs.existsSync(abs)) throw new HubError(say("malachite.msg.file-exists", { path: p }), 409);
    const dirs: string[] = [];
    for (let d = path.dirname(abs); d !== this.root && !fs.existsSync(d); d = path.dirname(d)) dirs.push(this.rel(d));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    try {
      writeNew(
        abs,
        id
          ? join(
              {
                id,
                created: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
                author: this.actor,
                kind: "note",
                status: "open",
              },
              text,
            )
          : text,
      );
    } catch (e) {
      // made by something else since the check: kept as it is
      if ((e as NodeJS.ErrnoException).code === "EEXIST")
        throw new HubError(say("malachite.msg.file-made-meanwhile", { path: p }), 409);
      throw e;
    }
    this.log(id ? "note.created" : "file.created", p, id ? { id } : {});
    return { path: p, dirs };
  }

  /** Undo of createFile: the files to the trash (whatever was typed in them is kept there), then the folders it made,
   *  deepest first, removed while they are empty. */
  uncreate(paths: string[], dirs: string[]) {
    this.writable(...paths, ...dirs);
    for (const p of paths) if (fs.existsSync(this.resolve(p))) this.trash(p);
    for (const d of dirs) {
      try {
        fs.rmdirSync(this.resolve(d));
      } catch {
        /* not empty, or gone: left as it is */
      }
    }
  }

  mkdir(rel: string) {
    this.writable(rel);
    fs.mkdirSync(this.resolve(rel), { recursive: true });
    this.log("folder.created", rel);
  }

  /** Moves a file or folder; checked on disk first, as undo in Files needs: a file gone is 404, one in the way 409,
   *  and nothing changes. `expect`: the stamp the step left; `changed` says what moved differs from it (it still moves:
   *  a move loses nothing). Returns the stamp it leaves and what it carried. `undone`: an undo or redo in Files. */
  rename(
    from: string,
    to: string,
    expect?: Stamp,
    undone = false,
  ): { expect: Stamp; changed: boolean; carried: Carried } {
    this.writable(from, to);
    const a = this.resolve(from),
      b = this.resolve(to);
    if (a === this.root) throw new HubError(say("malachite.msg.hub-cant-move"));
    const was = stampOf(a);
    if (!was) throw new HubError(say("malachite.msg.file-gone", { error: `${from} isn't there now` }), 404);
    if (fs.existsSync(b))
      throw new HubError(say("malachite.msg.file-in-the-way", { error: `${to} is there now` }), 409);
    // a note's diagrams go with it to its new folder, so its `diagrams/…` lines still show them; one
    // another note's line shows too is copied, so both lines still do. Settled before anything moves; a carry that
    // fails puts everything back
    const dir = (p: string) => path.posix.dirname(p);
    const carry =
      from.endsWith(".md") && dir(from) !== dir(to) && fs.statSync(a).isFile()
        ? diagramLinks(fs.readFileSync(a, "utf8"))
            .map((l) => [path.posix.join(dir(from), l), path.posix.join(dir(to), l)])
            .filter(([f, t]) => fs.existsSync(this.resolve(f)) && !fs.existsSync(this.resolve(t)))
            .filter(([f, t]) => mayWrite(f) && mayWrite(t)) // one they may not change stays where it is
        : [];
    const shared = new Set<string>();
    if (carry.length) {
      // shortcut: reads every note that names a diagram; a hub of many thousands of notes would want the index's `diagrams`
      for (const e of this.files()) {
        if (!e.path.endsWith(".md") || e.path === from) continue;
        const text = fs.readFileSync(this.resolve(e.path), "utf8");
        if (text.includes(".diagram.svg"))
          for (const l of diagramLinks(text)) shared.add(path.posix.join(dir(e.path), l));
      }
    }
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.renameSync(a, b);
    const done: [string, string, boolean][] = [];
    try {
      for (const [f, t] of carry) {
        const fa = this.resolve(f),
          ta = this.resolve(t),
          copy = shared.has(f);
        fs.mkdirSync(path.dirname(ta), { recursive: true });
        if (copy) fs.copyFileSync(fa, ta, fs.constants.COPYFILE_EXCL);
        else fs.renameSync(fa, ta);
        done.push([fa, ta, copy]);
      }
    } catch (e) {
      for (const [fa, ta, copy] of done.reverse())
        if (copy) fs.rmSync(ta);
        else fs.renameSync(ta, fa);
      fs.renameSync(b, a);
      throw new HubError(say("malachite.msg.diagrams-not-moved", { path: from, error: (e as Error).message }), 409);
    }
    this.log("file.moved", to, { from });
    for (const [f, t] of carry) this.log(shared.has(f) ? "file.copied" : "file.moved", t, { from: f });
    if (undone) this.log("file.undone", to, { from });
    return {
      expect: stampOf(b)!,
      changed: expect !== undefined && JSON.stringify(expect) !== JSON.stringify(was),
      carried: {
        moved: carry.filter(([f]) => !shared.has(f)).map(([f, t]) => ({ from: f, to: t })),
        copied: carry.filter(([f]) => shared.has(f)).map(([, t]) => ({ path: t })),
      },
    };
  }

  /** The hub's trash, in the format every app writes (the kit's trash-server): `.paperboat/trash/<id>/<path>` with
   *  `trashed.json` saying what, from where, who and when, so it can come back. Julix and Articula use it in a hub. */
  private trashBin?: FolderTrash;
  private get bin() {
    this.trashBin ??= new FolderTrash({
      root: this.root,
      dir: path.join(this.root, ".paperboat", "trash"),
    });
    this.trashBin.actor = this.actor; // as it is now
    return this.trashBin;
  }

  /** To the hub's trash. `expect`: the stamp the step left (undo of a create): what changed since still goes, and
   *  `changed` says so. `prune`: folders made for it, removed after it while empty (undo of a linked file's create). */
  trash(
    rel: string,
    expect?: Stamp,
    prune: string[] = [],
    undone = false,
  ): { id: string; path: string; changed: boolean } {
    this.writable(rel, ...prune);
    if (this.resolve(rel) === this.root) throw new HubError(say("malachite.msg.hub-cant-trash"));
    const r = asHub(() => this.bin.put(rel, { expect }));
    for (const d of prune) {
      try {
        fs.rmdirSync(this.resolve(d));
      } catch {
        /* not empty, or gone: left as it is */
      }
    }
    this.log("file.trashed", r.path, { trash: r.id });
    if (undone) this.log("file.undone", r.path, { trash: r.id });
    return r;
  }

  /** What a step left at `rel` (size and time, or a folder's entries), for undo in Files; undefined when it's gone. */
  stamp(rel: string): Stamp | undefined {
    return stampOf(this.resolve(rel)) ?? undefined;
  }

  /** What is in the trash, newest first. An entry from before trashed.json is read from its folders. */
  trashed(): Trashed[] {
    return this.bin.list();
  }

  /** Back where it was (or `to`); if something new has that name, beside it as "<name> (restored)". Returns its path.
   *  An entry gone from the trash is 410. */
  restore(id: string, undone = false, to?: string): string {
    this.writable(...(to ? [to] : []));
    const t = this.trashed().find((x) => x.id === id);
    // what came from `.paperboat/` is a view (trashView), and back in `.paperboat/views` only: Restore writes nothing else
    // there. Its path is checked in the plain form, as it lands: `x/../.paperboat/…` and a link into it are in it too
    const at = t && this.rel(this.real(this.resolve(t.path)));
    if (t && at !== undefined && Hub.own(at) && !isViewPath(at))
      throw new HubError(say("malachite.msg.hub-own", { path: t.path }), 403);
    if (t && !to && !isViewPath(t.path)) checkWho(t.path, "move"); // where it was, with all that is in it
    const r = asHub(() => this.bin.restore(id, to));
    this.log("file.restored", r.path, t && r.path !== t.path ? { was: t.path } : {});
    if (undone) this.log("file.undone", r.path, { trash: id });
    return r.path;
  }

  /** Gone for good: one entry, or (no id) the whole trash. */
  purge(id?: string) {
    this.writable();
    const gone = asHub(() => this.bin.purge(id));
    if (id) this.log("file.deleted", gone[0].path, { trash: id });
    else this.log("trash.emptied", undefined, { count: gone.length });
  }

  /** What was trashed longer ago than the hub's `keep` goes, when the hub opens. Returns how many. */
  clearTrash(now = new Date()): number {
    const keep = KEEP_MS[this.conf.keep];
    if (keep == null || this.example) return 0;
    return this.bin.clear(keep, now);
  }

  /** Seal: freeze the body, record who, when and its hash. Afterwards the note only takes annotations. */
  seal(rel: string) {
    this.writable(rel);
    const abs = this.resolve(rel);
    const { props, body } = split(this.read(rel));
    if (props.sealed) throw new HubError(say("malachite.msg.already-sealed", { path: rel }), 409);
    const hash = bodyHash(body);
    this.put(
      abs,
      join(
        {
          ...props,
          status: "sealed",
          sealed: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
          sealed_by: this.actor,
          hash: `sha256:${hash}`,
        },
        body,
      ),
    );
    this.log("note.sealed", rel, { hash: `sha256:${hash}` });
  }

  /** The append-only activity log: a file per machine and month, so two machines never write the same file
   *  (a sync client would keep one and make a conflict copy of the other). */
  log(action: string, target?: string, details?: Record<string, unknown>) {
    if (this.readOnly) return;
    const e: Event = {
      time: new Date().toISOString(),
      actor: this.actor,
      ...(whoActs() ? { guest: whoActs()!.guest } : {}),
      action,
      ...(target ? { target } : {}),
      ...(details ? { details } : {}),
    };
    const dir = path.join(this.state, "log", machine()),
      file = path.join(dir, `${e.time.slice(0, 7)}.jsonl`);
    try {
      if (this.within) checkWithin(this.within, file);
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${file} is a link`);
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, JSON.stringify(e) + "\n");
    } catch (err) {
      // the step it records is done: a log that can't be written (a full disk) doesn't say it failed
      return console.error(`malachite: ${action} not logged: ${(err as Error).message}`);
    }
    this.onEvent(e);
  }

  /** The newest events first, optionally for one file. A damaged line is shown, not repaired. */
  events(limit = 200, target?: string): (Event | { damaged: string })[] {
    const dir = path.join(this.state, "log");
    if (!fs.existsSync(dir)) return [];
    const machines = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const months = [...new Set(machines.flatMap((m) => fs.readdirSync(path.join(dir, m)).filter((f) => MONTH.test(f))))]
      .sort()
      .reverse();
    const out: (Event | { damaged: string })[] = [];
    for (const f of months) {
      // a month at a time: every machine's lines, newest first
      const all: { t: string; e: Event | { damaged: string } }[] = [];
      for (const m of machines.filter((m) => fs.existsSync(path.join(dir, m, f)))) {
        let t = ""; // a damaged line sits where it was: at the time of the line before it
        for (const l of fs
          .readFileSync(path.join(dir, m, f), "utf8")
          .split("\n")
          .filter(Boolean)) {
          let e: Event | { damaged: string };
          try {
            e = JSON.parse(l);
            t = (e as Event).time ?? t;
          } catch {
            e = { damaged: `${m}/${f}: ${l.slice(0, 80)}` };
          }
          all.push({ t, e });
        }
      }
      for (const { e } of all.reverse().sort((a, b) => b.t.localeCompare(a.t))) {
        if (target && ("damaged" in e || e.target !== target)) continue;
        out.push(e);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }
}

// ponytail: hub.toml holds flat `key = value` lines; a full TOML parser when it grows tables.
function readToml(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (/^\s*\[/.test(line)) break; // the top-level keys only: an example's [[check]] has a name of its own
    const m = /^\s*([\w-]+)\s*=\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2].replace(/\s+#.*$/, "");
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v);
      } catch {
        /* keep as written */
      }
    }
    out[m[1]] = v;
  }
  return out;
}
