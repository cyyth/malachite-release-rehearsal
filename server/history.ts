// A hub's history: Git underneath, never shown as Git. The Git folder lives outside the
// hub ($PAPERBOAT_HOME/hubs/<id>/git), so no .git is ever synced with the files; the history travels
// inside the hub as one bundle per machine (.paperboat/history/<machine>.bundle), written whole and then
// renamed, so a sync client never sees half a file and no two machines write the same one. Opening the
// hub elsewhere fetches every other machine's bundle and merges it: the files came by the sync, the
// bundles bring their past. People see versions and Restore.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkWithin, checkWritable, writeWhole } from "@paperboatlab/ui/write-server";
import { diskFull } from "./disk.ts";
import { withLock } from "./fileLock.ts";
import { HubError, machine, type Hub } from "./hub.ts";
import { paperboatHome } from "./knownHubs.ts";
import { checkWho, type Who, whoActs } from "./who.ts";
import { say } from "../shared/messages.ts";
import type { VersionDiffFile } from "../shared/types.ts";

export type Version = { id: string; time: string; author: string; what: string };
/** What the server's idle version timer offers the routes (server/main.ts): a version now, whatever it had pending;
 *  its id, or null when nothing had changed. */
export type FlushHistory = (rest?: Who) => string | null;

/** No version's file is shown as text when it is bigger than this (a diff of it is of no use, and it would be read whole). */
export const TEXT_MAX = 16 << 20;

/** A Restore reads its files from Git this many at a time, and no more bytes than this: one process for all of them,
 *  and a big hub's files never all in memory at once. */
const BATCH_FILES = 200,
  BATCH_BYTES = 32 << 20;
const VERSION_LIMIT = 200;

/** One of several versions made at once (edits.ts): whose it is (none: the hub's author), and the text it has of these
 *  files in place of what is on disk (null: not there yet). */
export type Step = { by?: Who; files: Map<string, Buffer | null> };

/** A file of a version, as `git diff --raw` names it. */
type Blob = { mode: string; sha: string; rel: string };

export { machine };

export class History {
  readonly gitDir: string;
  readonly ok: boolean;
  /** No history was started for this hub, there being no room for it: `ok` is false until it opens again. */
  readonly full: boolean = false;
  private hub: Hub;

  constructor(hub: Hub) {
    this.hub = hub;
    this.gitDir = path.join(paperboatHome(), "hubs", hub.id, "git");
    // no Git: no history, the hub still works; an example has none (it changes in its repository, never here)
    let ok = !hub.example;
    if (ok)
      try {
        execFileSync("git", ["--version"], { stdio: "ignore" });
      } catch {
        ok = false;
      }
    this.ok = ok;
    if (!ok) return;
    // another server may open this hub at the same instant: one makes the repository, the other finds it made
    let room = true;
    this.locked(() => {
      const fresh = !fs.existsSync(path.join(this.gitDir, "HEAD")),
        there = fs.existsSync(this.gitDir);
      try {
        if (fresh) {
          fs.mkdirSync(this.gitDir, { recursive: true });
          this.git("init", "-q", "-b", "main");
        }
        this.excludes();
      } catch (e) {
        if (!diskFull(e)) throw e;
        if (!fresh) return; // the history is there: the list of what it leaves out stays as it was
        // half made by this open: the next one makes it. A folder that was there stays, HEAD or none: somebody's versions
        if (!there) fs.rmSync(this.gitDir, { recursive: true, force: true });
        room = false;
      }
    });
    this.ok = room;
    this.full = !room;
  }

  /** `fn` while no other process runs Git in this hub's history (malachite#488: two servers on one hub raced on Git's
   *  `init` and its index.lock). Held again by this process, it is not waited for twice. */
  private locked<T>(fn: () => T): T {
    return withLock(path.join(paperboatHome(), "hubs", this.hub.id, "git.lock"), fn);
  }

  private git(...args: string[]): string {
    return this.run(args).toString("utf8");
  }
  /** One Git command in the hub's history, as bytes; `env` adds to its environment (a second index, say), `input` is
   *  what it reads. */
  private run(args: string[], env?: NodeJS.ProcessEnv, input?: string | Buffer): Buffer {
    return this.locked(() => this.runNow(args, env, input));
  }
  private runNow(args: string[], env?: NodeJS.ProcessEnv, input?: string | Buffer): Buffer {
    return execFileSync("git", args, {
      cwd: this.hub.root,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      input,
      maxBuffer: 1 << 30, // a status of 30 000 new files is past the default 1 MiB
      env: {
        ...process.env,
        LC_ALL: "C", // its reasons are read (plainGit)
        GIT_LITERAL_PATHSPECS: "1", // a path is a name, never a pattern: `[g]lob.md`, `:(a).md`
        GIT_DIR: this.gitDir,
        GIT_WORK_TREE: this.hub.root,
        GIT_AUTHOR_NAME: this.hub.author,
        GIT_AUTHOR_EMAIL: `${this.hub.author}@${machine()}`,
        GIT_COMMITTER_NAME: "Malachite",
        GIT_COMMITTER_EMAIL: `malachite@${machine()}`,
        ...env,
      },
    });
  }

  /** What is never versioned: what no file tree shows (dot files and folders: Malachite's own but hub.toml, reader.toml, icons.toml and views/*.toml,
   *  an app's own like `.julix/`) and the hub's `ignore`. */
  excludes() {
    const lines = [
      ".*",
      "!/.paperboat/",
      "/.paperboat/*",
      "!/.paperboat/hub.toml",
      "!/.paperboat/reader.toml",
      "!/.paperboat/icons.toml",
      "!/.paperboat/views/", // the Views page's files (malachite#477): the view files only
      "/.paperboat/views/*",
      "!/.paperboat/views/*.toml",
      "*.tmp",
      ...this.hub.conf.ignore.split(/\s+/).filter(Boolean),
    ];
    // whole or not at all: Git reads this file in another process meanwhile, and an empty one would version what is hidden
    const file = path.join(this.gitDir, "info", "exclude");
    writeWhole(file, lines.join("\n") + "\n");
  }

  private hasHead() {
    try {
      this.git("rev-parse", "-q", "--verify", "HEAD");
      return true;
    } catch {
      return false;
    }
  }

  /** The names of the view files `views/` has of a version, within `rel` (the whole hub when it is empty). */
  private restoredViews(id: string, rel: string): Set<string> {
    const want = rel && rel !== "." ? rel.replace(/\/+$/, "") : "";
    const names = new Set<string>();
    for (const f of this.git("ls-tree", "-r", "--name-only", id, "--", "views/").split("\n")) {
      const m = /^views\/([^/]+\.toml)$/.exec(f);
      if (m && (!want || f === want || f.startsWith(`${want}/`) || want === "views")) names.add(m[1]);
    }
    return names;
  }

  /** What is versioned whatever the hub's own .gitignore says (malachite#484): the hub's settings, `reader.toml` and
   *  `icons.toml`, and its view files (in `.paperboat/views/`, and any in `views/`). The work tree's .gitignore wins over
   *  `info/exclude`, so a hub that ignores `.paperboat/*` (the examples do) would leave them out; they are added by name. */
  private always(): string[] {
    const out: string[] = [];
    const file = (rel: string) => {
      try {
        if (fs.lstatSync(path.join(this.hub.root, rel)).isFile()) out.push(rel);
      } catch {
        /* not there */
      }
    };
    for (const f of ["hub.toml", "reader.toml", "icons.toml"]) file(`.paperboat/${f}`);
    for (const dir of [".paperboat/views", "views"]) {
      let names: string[] = [];
      try {
        names = fs.readdirSync(path.join(this.hub.root, dir));
      } catch {
        /* no such folder */
      }
      for (const n of names) if (n.endsWith(".toml")) file(`${dir}/${n}`);
    }
    return out;
  }

  /** A version of whatever changed, or nothing when nothing did. Without words, says what changed. Returns its id.
   *  `by`: whose it is (none: the hub's author). */
  save(what?: string, by?: Who): string | null {
    if (!this.ok) return null;
    return this.locked(() => {
      this.stage();
      return this.commit(what, by) ? this.headId() : null;
    });
  }

  /** The files that differ from the last version, removed ones too; `fresh`: not in it. */
  changed(): { rel: string; fresh: boolean }[] {
    const all = this.git("--no-optional-locks", "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all");
    return all
      .split("\0")
      .filter(Boolean)
      .map((l) => ({ rel: l.slice(3), fresh: l[0] === "A" || l[0] === "?" }));
  }
  /** A file as the last version has it, or null. */
  last(rel: string): Buffer | null {
    try {
      return this.run(["cat-file", "blob", `HEAD:${rel}`]);
    } catch {
      return null;
    }
  }

  /** Does a version in this file's Versions list contain these exact bytes? Compare
   *  blob ids so a retry doesn't have to read every copy of a large note. */
  hasVersion(rel: string, text: string): boolean {
    if (!this.ok || !this.hasHead()) return false;
    const blob = this.run(["hash-object", "--stdin"], undefined, text).toString().trim();
    const listed = this.git(
      "log",
      `-n${VERSION_LIMIT}`,
      "--full-history",
      "--format=",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "--",
      rel,
    )
      .split("\n")
      .some((line) => line.startsWith(":") && line.split(" ", 4)[3] === blob);
    // The log alone also names missing objects and files Versions can't show as text.
    return listed && asText(this.run(["cat-file", "blob", blob])) === text;
  }

  /** Several versions of whatever changed, in order, each under its own name. The first has what no step names too.
   *  `made`: told of each that is done, as a later one may fail. */
  saveSteps(steps: Step[], made: (i: number) => void = () => {}): string | null {
    if (!this.ok) return null;
    return this.locked(() => {
      this.stage();
      const rels = [...new Set(steps.flatMap((s) => [...s.files.keys()]))];
      // what is versioned of them, with its mode: an ignored file isn't there, and a link is left as it is
      const mode = new Map<string, string>();
      for (let i = 0; i < rels.length; i += 200)
        for (const l of this.git("ls-files", "-z", "-s", "--", ...rels.slice(i, i + 200)).split("\0")) {
          const m = /^(100\d+) \w+ 0\t(.+)$/s.exec(l);
          if (m) mode.set(m[2], m[1]);
        }
      // one that went is in the versions before whoever took it away
      for (const rel of this.hasHead() ? rels : []) {
        if (mode.has(rel) || fs.existsSync(path.join(this.hub.root, rel))) continue;
        const m = /^(100\d+) /.exec(this.git("ls-tree", "HEAD", "--", rel));
        mode.set(rel, m?.[1] ?? "100644");
      }
      let id: string | null = null;
      for (const [i, s] of steps.entries()) {
        for (const [rel, text] of s.files) {
          const m = mode.get(rel);
          if (!m) continue;
          if (text === null) this.git("update-index", "--force-remove", "--", rel);
          else {
            const sha = this.run(["hash-object", "-w", "--stdin", "--path", rel], undefined, text).toString().trim();
            this.git("update-index", "--add", "--cacheinfo", `${m},${sha},${rel}`);
          }
        }
        const committed = this.commit(undefined, s.by);
        // HEAD has advanced even if reading its id fails. Settle this turn
        // before any further Git command can make the caller retry.
        made(i);
        if (committed) id = this.headId();
      }
      return id;
    });
  }

  /** Everything that is versioned, as it is on disk, for the next version. */
  private stage() {
    this.add(["-A"]);
    const always = this.always();
    for (let i = 0; i < always.length; i += 200) this.add(["-f", "--", ...always.slice(i, i + 200)]);
    // files versioned before they were excluded (an older hub, a new `ignore`) leave the history from here on
    const keep = new Set(always);
    const stale = this.git("ls-files", "-z", "-c", "-i", "--exclude-standard")
      .split("\0")
      .filter((f) => f && !keep.has(f));
    if (stale.length) this.git("rm", "-q", "--cached", "--", ...stale);
  }
  private commit(what?: string, by?: Who): boolean {
    // staged only: a file that couldn't be read is changed or unknown still, and nothing of it goes in; one that only
    // differs on disk is a later step's
    const status = this.git("status", "--porcelain")
      .split("\n")
      .filter((l) => l && l[0] !== " " && l[0] !== "?");
    if (!status.length) return false;
    this.run(
      ["commit", "-q", "--no-verify", "-m", what ?? describe(status)],
      by && { GIT_AUTHOR_NAME: by.name, GIT_AUTHOR_EMAIL: `${by.guest}@guest.${machine()}` },
    );
    return true;
  }
  private headId(): string {
    return this.git("rev-parse", "--short=12", "HEAD").trim();
  }

  /** `git add`, past a file that can't be read (no permission): the version has the others, and that one as it last
   *  was. Any other failure is one. */
  private add(args: string[], env?: NodeJS.ProcessEnv) {
    try {
      this.run(["add", "--ignore-errors", ...args], env);
    } catch (e) {
      const said = String((e as { stderr?: Buffer }).stderr ?? "")
        .split("\n")
        .filter((l) => /^(error|fatal):/.test(l));
      const unread = /^error: (open\(".*"\): Permission denied|unable to index file '.*')$/;
      if (!said.length || !said.every((l) => unread.test(l))) throw e;
    }
  }

  /** The versions, newest first: the whole hub, or one file or folder (then in its own words: Edited, Added…). */
  versions(rel = "", limit = VERSION_LIMIT): Version[] {
    if (!this.ok || !this.hasHead()) return [];
    const one =
      rel &&
      rel !== "." &&
      fs.existsSync(path.join(this.hub.root, rel)) &&
      fs.statSync(path.join(this.hub.root, rel)).isFile();
    const out = this.git(
      "log",
      `-n${limit}`,
      // every side of a merge: one that takes in another machine's past keeps this one's files, and Git would else
      // follow that side alone and leave the other's versions out (malachite#543)
      "--full-history",
      "--format=%x1e%h%x09%aI%x09%an%x09%s",
      "--abbrev=12",
      ...(one ? ["--name-status"] : []),
      "--",
      rel || ".",
    );
    const said: Record<string, string> = {
      A: "Added",
      M: "Edited",
      D: "Removed",
      R: "Moved here",
      C: "Copied here",
      T: "Edited",
    };
    return out
      .split("\x1e")
      .filter((c) => c.trim())
      .map((c) => {
        const [head, ...files] = c.split("\n").filter(Boolean);
        const [id, time, author, subject] = head.split("\t");
        const mine = files.find((f) => f.split("\t").pop() === rel);
        const what = !one
          ? subject
          : /^Restored /.test(subject)
            ? `Restored from ${subject.split(" from ").pop()}`
            : mine && !/^(History from|Before a restore)/.test(subject)
              ? (said[mine[0]] ?? "Edited")
              : subject;
        return { id, time, author, what };
      });
  }

  /** The renames the history knows, each old path to where it went last (a → b, then b → c: a → c), from the newest
   *  `limit` versions: the hint the Contents card and Files give a toctree line that names a renamed note. Kept until
   *  the next version: Files asks again each time the hub's files change. */
  renames(limit = 1000): Map<string, string> {
    const next = new Map<string, string>();
    if (!this.ok || !this.hasHead()) return next;
    const head = this.git("rev-parse", "HEAD").trim();
    if (this.renamesAt?.head === head && this.renamesAt.limit === limit) return new Map(this.renamesAt.renames);
    // newest first: an old path's first rename is where it went last
    const parts = this.git("log", `-n${limit}`, "-z", "-M", "--diff-filter=R", "--name-status", "--format=").split(
      "\0",
    );
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i].trim();
      if (!/^R\d*$/.test(s) || i + 2 >= parts.length) continue;
      const from = parts[i + 1],
        to = parts[i + 2];
      i += 2;
      if (!next.has(from)) next.set(from, to);
    }
    const out = new Map<string, string>();
    for (const from of next.keys()) {
      let to = next.get(from)!;
      for (let n = 0; n < 100 && next.has(to) && to !== from; n++) to = next.get(to)!;
      out.set(from, to);
    }
    this.renamesAt = { head, limit, renames: out };
    return new Map(out);
  }
  private renamesAt?: { head: string; limit: number; renames: ReadonlyMap<string, string> };

  /** A file's text as it was in a version: null when it was not in that version (added since, or a folder's
   *  path), or when it is not text (a picture, a big export). A path out of the hub is refused. */
  async show(id: string, rel: string): Promise<string | null> {
    const p = this.check(id, rel);
    if (!this.ok) throw new HubError(say("malachite.msg.bad-request", { why: "this hub keeps no versions" }), 409);
    const object = `${id}:${p}`;
    try {
      if (Number(this.git("cat-file", "-s", object)) > TEXT_MAX) return null;
      return asText(this.run(["cat-file", "blob", object]));
    } catch {
      return null; // not in that version
    }
  }

  /** Whether `rel` is a file in a version (false: not there, or a folder). */
  async isFileAt(id: string, rel: string): Promise<boolean> {
    const p = this.check(id, rel);
    if (!this.ok) return false;
    try {
      return this.git("cat-file", "-t", `${id}:${p}`).trim() === "blob";
    } catch {
      return false;
    }
  }

  /** What changed in the hub since a version, by the files on disk now: one file, a folder, or the whole hub. Each
   *  file that differs, with its lines added and removed; what `save()` would not version is not here. A binary file
   *  counts 0 and 0. Nothing changed: none. */
  async diffSummary(id: string, rel?: string): Promise<VersionDiffFile[]> {
    const under = this.check(id, rel || undefined);
    if (!this.ok) throw new HubError(say("malachite.msg.bad-request", { why: "this hub keeps no versions" }), 409);
    // the files on disk as `save()` would take them, in an index of their own (the hub's own is never touched)
    const index = path.join(this.gitDir, `diff-${process.pid}-${++this.diffCount}.index`),
      env = { GIT_INDEX_FILE: index };
    try {
      const own = path.join(this.gitDir, "index");
      if (fs.existsSync(own)) fs.copyFileSync(own, index);
      else this.run(["read-tree", id], env);
      this.add(["-A"], env);
      const stale = this.run(["ls-files", "-z", "-c", "-i", "--exclude-standard"], env)
        .toString("utf8")
        .split("\0")
        .filter(Boolean);
      if (stale.length) this.run(["rm", "-q", "--cached", "--", ...stale], env);
      const diff = (format: string) =>
        this.run(["diff", "--cached", "--no-renames", "-z", format, id, "--", under], env).toString("utf8");
      // "M<TAB>path<TAB>A<TAB>path…" and "added<TAB>removed<TAB>path…", each path ended by a NUL
      const names = diff("--name-status").split("\0").filter(Boolean),
        state = new Map<string, string>();
      for (let i = 0; i + 1 < names.length; i += 2) state.set(names[i + 1], names[i]);
      return diff("--numstat")
        .split("\0")
        .filter(Boolean)
        .map((line) => {
          // "added<TAB>removed<TAB>path" (a binary file: "-<TAB>-")
          const [added, removed, ...rest] = line.split("\t"),
            p = rest.join("\t"),
            s = state.get(p);
          return {
            path: p,
            status: s === "A" ? "added" : s === "D" ? "deleted" : "modified",
            added: Number(added) || 0,
            removed: Number(removed) || 0,
          };
        });
    } finally {
      fs.rmSync(index, { force: true });
      fs.rmSync(`${index}.lock`, { force: true });
    }
  }
  private diffCount = 0;

  /** A version's id and a path inside the hub, or a refusal (400). Returns the path as Git knows it; no path at
   *  all is the whole hub ("."). */
  private check(id: string, rel?: string): string {
    if (!/^[0-9a-f]{7,40}$/.test(id)) throw new HubError(say("malachite.msg.bad-request", { why: `no version ${id}` }));
    return rel === undefined ? "." : inside(rel);
  }

  /** A file or folder (or the whole hub) as it was in a version; the current one stays a version too. Each file is
   *  written whole or stays as it was. */
  restore(id: string, rel = ""): string | null {
    this.hub.writable(...(rel ? [rel] : []));
    if (!this.ok) throw new Error("this hub keeps no versions");
    if (!/^[0-9a-f]{7,40}$/.test(id)) throw new Error(`no version ${id}`);
    try {
      this.checkPaths(id); // before anything is written
      this.save("Before a restore");
      try {
        this.checkout(id, rel || ".");
      } catch (e) {
        throw this.stopped(plainGit(e), rel || ".");
      }
    } catch (e) {
      throw plainGit(e);
    }
    // views/ of a version from before they moved to .paperboat/views/: moved again, and in place of the view of that
    // name (Restore is the hub as it was; the state before it was saved first), so there are never two
    this.hub.moveViews(this.restoredViews(id, rel));
    const when = this.git("log", "-1", "--format=%aI", id).trim().slice(0, 16).replace("T", " ");
    try {
      return this.save(`Restored ${rel || "the hub"} from ${when}`, whoActs());
    } catch (e) {
      console.error(`malachite: history: ${(e as Error).message}`); // the files are back: the next version has them
      return null;
    }
  }

  /** A restore's failure, said as one that stopped part way when files are already as the version has them: each is
   *  written whole, one after the other, and those before the one that failed stay (malachite#541). */
  private stopped(e: unknown, under: string): unknown {
    let changed = "";
    try {
      changed = this.git("--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--", under);
    } catch {
      /* Git can't tell: the failure as it is */
    }
    if (!changed) return e;
    const { code, message } = e as NodeJS.ErrnoException,
      full = code === "ENOSPC" || code === "EDQUOT";
    // a system's own error in its words alone, without the code and the path ("permission denied")
    const why = full
      ? "the disk is full"
      : message.startsWith(`${code}: `)
        ? message.slice(`${code}: `.length).split(",")[0]
        : message;
    return new HubError(say("malachite.msg.restore-stopped", { error: why }), full ? 507 : 500);
  }

  /** Refuses a version that holds a path not to be written to, anywhere in it: a version can come with another
   *  machine's bundle, and `checkout` writes the files itself. */
  private checkPaths(id: string) {
    const index = path.join(this.gitDir, `restore-${process.pid}.index`);
    try {
      // Git's own refusals, asked for as on every system: an empty, `.` or `..` part, an absolute path, and `.git`
      // however it is spelt, or however Windows or macOS would read it
      const protect = ["-c", "core.protectNTFS=true", "-c", "core.protectHFS=true"];
      this.run([...protect, "read-tree", id], { GIT_INDEX_FILE: index });
    } catch (e) {
      const why = /invalid path '(.*)'|empty filename/.exec(String((e as { stderr?: unknown }).stderr ?? ""));
      if (why) throw unsafe(why[1] ?? "");
      throw e;
    } finally {
      fs.rmSync(index, { force: true });
      fs.rmSync(`${index}.lock`, { force: true });
    }
    // and what Git lets through (safePath); and a link in Malachite's own folder, where it makes
    // none: the trash, the log and the history bundles are written (and cleared) through it
    for (const entry of this.git("ls-tree", "-r", "-z", "--full-tree", id).split("\0")) {
      const rel = entry.slice(entry.indexOf("\t") + 1); // "<mode> <type> <sha><TAB><path>"
      if (
        entry &&
        (!safePath(rel) || (entry.startsWith("120000") && /^\.paperboat(\/|$)/i.test(rel.replace(IGNORED, ""))))
      )
        throw unsafe(rel);
    }
  }

  /** `git checkout <id> -- <under>` by hand: Git writes in place, so a full disk would cut a file short (malachite#534).
   *  The files that differ from now (just saved as a version) are written as the version has them; one added since
   *  stays. */
  private checkout(id: string, under: string) {
    if (under !== "." && !this.git("ls-tree", "--name-only", id, "--", under))
      throw new HubError(say("malachite.msg.bad-request", { why: `${under} is not in that version` }));
    // ":<mode> <mode> <sha> <sha> <status>", then the path, each ended by a NUL
    const diff = this.git("diff", "--raw", "-z", "--no-renames", "--no-abbrev", "HEAD", id, "--", under).split("\0");
    const files: Blob[] = [];
    for (let i = 0; i + 1 < diff.length; i += 2) {
      const [, mode, , sha] = diff[i].split(" "),
        rel = diff[i + 1];
      if (mode === "000000" || mode === "160000") continue; // not in the version; a repository of its own
      if (inside(rel) !== rel) throw unsafe(rel); // checkPaths again, by our own rule, before the first write
      checkWho(rel, "write");
      files.push({ mode, sha, rel });
    }
    // a read-only file is never replaced: each is asked before the first write, so none of the version is half there
    for (const { rel } of files) {
      const own = plainFile(this.hub.root, rel);
      if (own) checkWritable(own);
    }
    for (const { mode, rel, bytes } of this.contents(files)) {
      const abs = path.join(this.hub.root, rel),
        link = mode === "120000";
      // as Git does: a file or a link where the version has a folder makes way, and a folder where it has a file. So
      // every folder on the way is a real one, and no link (one there before, or one just written) leads out of the hub
      let dir = this.hub.root;
      for (const part of rel.split("/").slice(0, -1)) {
        dir = path.join(dir, part);
        if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === false) fs.rmSync(dir);
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const clear = () => {
        if (fs.lstatSync(abs, { throwIfNoEntry: false })?.isDirectory()) fs.rmSync(abs, { recursive: true });
      };
      if (link && process.platform !== "win32") {
        const tmp = `${abs}.${process.pid}.tmp`;
        fs.rmSync(tmp, { force: true });
        fs.symlinkSync(bytes.toString("utf8"), tmp);
        clear();
        fs.renameSync(tmp, abs);
      } else {
        // the version's: runnable or not; else the file keeps the mode it has
        const own = plainFile(this.hub.root, rel),
          runs = own !== undefined && (fs.statSync(own).mode & 0o111) !== 0;
        writeWhole(abs, bytes, { mode: mode === "100755" ? 0o777 : runs ? 0o666 : undefined, check: clear });
      }
    }
  }

  /** Each of `files` with what it holds, in order, as a checkout writes it: a batch at a time. */
  private *contents(files: Blob[]): Generator<Blob & { bytes: Buffer }> {
    if (!files.length) return;
    const sizes = this.run(["cat-file", "--batch-check"], undefined, files.map((f) => `${f.sha}\n`).join(""))
      .toString("utf8")
      .split("\n")
      .slice(0, files.length)
      .map((line) => {
        const size = Number(line.split(" ")[2]); // "<sha> blob <size>", or "<sha> missing"
        if (Number.isNaN(size)) throw new HubError(say("malachite.msg.server-failed", { error: line }), 500);
        return size;
      });
    for (let from = 0, to = 0; from < files.length; from = to) {
      let bytes = 0;
      do bytes += sizes[to++];
      while (to < files.length && to - from < BATCH_FILES && bytes + sizes[to] <= BATCH_BYTES);
      const batch = files.slice(from, to),
        // a name with a line break can't be a line of the batch's input
        alone = (f: Blob) => f.rel.includes("\n"),
        plain = this.batch(
          batch.filter((f) => f.mode !== "120000" && !alone(f)),
          true,
        ),
        links = this.batch(
          batch.filter((f) => f.mode === "120000"),
          false,
        );
      for (const f of batch)
        yield {
          ...f,
          bytes:
            f.mode === "120000"
              ? (links.shift() as Buffer)
              : alone(f)
                ? this.run(["cat-file", "--filters", `--path=${f.rel}`, f.sha])
                : (plain.shift() as Buffer),
        };
    }
  }

  /** What each of `files` holds, from one `git cat-file --batch`; with `filters`, with the line endings a checkout
   *  gives it at its path. */
  private batch(files: Blob[], filters: boolean): Buffer[] {
    if (!files.length) return [];
    // each file's bytes follow a line of a mark no file can hold; Git's own size is of the file before the filters
    const mark = `${randomBytes(16).toString("hex")}\n`,
      out = this.run(
        ["cat-file", "--buffer", `--batch=${mark.trim()}`, ...(filters ? ["--filters"] : [])],
        undefined,
        files.map((f) => (filters ? `${f.sha} ${f.rel}\n` : `${f.sha}\n`)).join(""),
      );
    const parts: Buffer[] = [];
    for (let at = out.indexOf(mark); at >= 0; ) {
      const start = at + mark.length,
        next = out.indexOf(mark, start);
      parts.push(out.subarray(start, (next < 0 ? out.length : next) - 1)); // the line break Git puts after each
      at = next;
    }
    if (parts.length !== files.length)
      throw new HubError(say("malachite.msg.server-failed", { error: "a file is missing" }), 500);
    return parts;
  }

  /** This machine's history, packed in one file in the hub (written whole, then renamed). */
  pack() {
    if (!this.ok || !this.hasHead()) return;
    const dir = path.join(this.hub.root, ".paperboat", "history"),
      to = path.join(dir, `${machine()}.bundle`),
      tmp = `${to}.${process.pid}.tmp`;
    checkWithin(this.hub.root, to);
    fs.mkdirSync(dir, { recursive: true });
    this.git("bundle", "create", "-q", tmp, "main");
    fs.renameSync(tmp, to);
  }

  /** The newest version two pasts share, or "" when they share none: each machine began its history before the
   *  other's came with the sync. */
  private shared(a: string, b: string) {
    try {
      return this.git("merge-base", a, b).trim();
    } catch (e) {
      if ((e as { status?: number }).status === 1) return ""; // Git's word for none
      throw e;
    }
  }

  /** The index follows the version HEAD points to now; the files stay. One that holds a path Git takes into no index
   *  is left out of it: the next version is made of the files as they are, and the hub opens (malachite#545). */
  private follow() {
    try {
      this.git("reset", "-q");
    } catch (e) {
      if (!/invalid path|empty filename/.test(String((e as { stderr?: unknown }).stderr))) throw e;
    }
  }

  /** Every other machine's bundle, merged in: their past joins ours; the files on disk stay as they are. */
  merge(): string[] {
    const dir = path.join(this.hub.root, ".paperboat", "history"),
      joined: string[] = [];
    if (!this.ok || !fs.existsSync(dir)) return joined;
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".bundle") && f !== `${machine()}.bundle`)) {
      const m = f.slice(0, -".bundle".length),
        ref = `refs/machines/${m}/main`;
      try {
        this.git("fetch", "-q", path.join(dir, f), `+main:${ref}`);
      } catch {
        continue;
      } // half-synced or damaged: next time
      const theirs = this.git("rev-parse", ref).trim();
      if (this.hasHead()) {
        const ours = this.git("rev-parse", "HEAD").trim();
        if (this.shared(ours, theirs) === theirs) continue; // nothing new from them
        this.save("Changes on this machine");
        // keep the files as they are (the sync brought them), with both pasts as parents
        const tree = (this.add(["-A"]), this.git("write-tree").trim());
        const commit = this.git("commit-tree", tree, "-p", "HEAD", "-p", theirs, "-m", `History from ${m}`).trim();
        this.git("update-ref", "HEAD", commit);
      } else {
        this.git("update-ref", "HEAD", theirs);
        this.follow();
        this.save("Changes on this machine");
      }
      joined.push(m);
    }
    return joined;
  }
}

// HFS+ reads past these: ".<U+200C>." is ".." there
const IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

/** Whether a version's path, which Git's own check let through, names the file it says: no part that is empty, `.` or
 *  `..` once the characters macOS ignores are gone. On Windows also no drive letter, backslash, or part ending in a
 *  dot or a space, which it reads as another name; elsewhere `A: notes.md` is a name like any other. */
export function safePath(rel: string, windows = process.platform === "win32"): boolean {
  if (windows && (/^[a-z]:/i.test(rel) || rel.includes("\\"))) return false;
  return rel.split("/").every((part) => {
    const seen = part.replace(IGNORED, "");
    return !["", ".", ".."].includes(seen) && !(windows && /[. ]$/.test(seen));
  });
}

/** The refusal of a whole Restore, naming the path (its invisible characters written out). */
function unsafe(rel: string): HubError {
  const shown = rel.replace(IGNORED, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return new HubError(say("malachite.msg.restore-unsafe", { path: shown }));
}

/** The file at `rel` of the folder, reached through real folders only (no link on the way, no file in a folder's
 *  place), else undefined. */
function plainFile(root: string, rel: string): string | undefined {
  let at = root;
  const parts = rel.split("/");
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    const s = fs.lstatSync(at, { throwIfNoEntry: false });
    if (i < parts.length - 1 ? !s?.isDirectory() : !s?.isFile()) return undefined;
  }
  return at;
}

/** A Git command's failure without the command: a full disk or a read-only one as the system's own bare line (the
 *  server words it), else Git's last line. Anything else as it is. */
export function plainGit(e: unknown): unknown {
  const out = String((e as { stderr?: unknown }).stderr ?? "").trim();
  if (!out) return e;
  const code = /no space left|quota exceeded/i.test(out)
    ? "ENOSPC"
    : /permission denied|insufficient permission|read-only file system/i.test(out)
      ? "EACCES"
      : "";
  if (code) return Object.assign(new Error(`${code}: ${out}`), { code });
  const why = out
    .split("\n")
    .pop()!
    .replace(/^(fatal|error): /, "");
  return new HubError(say("malachite.msg.server-failed", { error: why }), 500);
}

/** What changed, in words, from `git status --porcelain` lines: "Edited notes/a.md", "Added 3 files: …". */
export function describe(status: string[]): string {
  const verb: Record<string, string> = { A: "Added", M: "Edited", D: "Removed", R: "Moved", C: "Copied", T: "Edited" };
  const all = status.map((l) => ({ v: verb[l[0]] ?? "Edited", p: l.slice(3).replace(/^"|"$/g, "") }));
  const own = all.filter((i) => !i.p.startsWith("log/")),
    items = own.length ? own : all; // the activity log changes with everything
  if (items.length === 1) return `${items[0].v} ${items[0].p.replace(" -> ", " to ")}`;
  const kinds = new Set(items.map((i) => i.v)),
    names = items.slice(0, 3).map((i) => i.p.split(" -> ").pop()!.split("/").pop());
  return `${kinds.size === 1 ? items[0].v : "Changed"} ${items.length} files: ${names.join(", ")}${items.length > 3 ? ", …" : ""}`;
}

/** A hub-relative path as Git knows it (no leading slash, no `.` or `..` step left), or a refusal when it leaves
 *  the hub. The hub itself is "." */
export function inside(rel: string): string {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) throw new HubError(say("malachite.msg.bad-path"));
  const norm = path.posix.normalize(rel.replace(/^\/+/, ""));
  if (norm === ".." || norm.startsWith("../")) throw new HubError(say("malachite.msg.outside-hub"));
  return norm;
}

/** Bytes as text, or null when they are not text: a NUL in the first bytes (as Git sees a binary file), or too big. */
export function asText(bytes: Buffer): string | null {
  if (bytes.length > TEXT_MAX || bytes.subarray(0, 8000).includes(0)) return null;
  return bytes.toString("utf8");
}
