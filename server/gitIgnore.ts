// Where a hub's views are kept, when the hub is in the user's own Git repository (malachite#484): `.paperboat/views/`,
// unless the repository ignores it (a hub's .gitignore with `**/.paperboat/*`, as the examples ship), which would make a
// commit drop every view. Malachite asks Git (`check-ignore`, which reads and writes nothing in the repository, in
// the user's own environment) and, when one line in the hub's own .gitignore keeps the views in Git, adds that line;
// where no added line can help (the whole `.paperboat/` ignored, or the rule in a file that is not the hub's) the
// views stay in `views/`. So they do where Git can't answer (it refuses the folder, is missing or is only an installer
// stub, or doesn't come back): the user may still commit with another client. Only Git's clear "not ignored", or no
// repository at all, moves them. Nothing else of the repository is ever staged, committed or changed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { withLock } from "./fileLock.ts";

// the line that keeps the views: the folder .paperboat/views/ taken out of what **/.paperboat/* hides
export const VIEWS_LINE = "!**/.paperboat/views/";

/** One Git command in the user's own repository, as the user runs it: Malachite's history variables (GIT_DIR,
 *  GIT_WORK_TREE…) are not passed on, and Git takes no optional locks. Its exit code, or null where Git can't run. */
function userGit(root: string, args: string[]): { code: number; out: string } | null {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_") && k !== "GIT_OPTIONAL_LOCKS") delete env[k];
  try {
    const out = execFileSync("git", args, {
      cwd: root,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    return { code: 0, out };
  } catch (e) {
    const x = e as { status?: number | null; stdout?: string };
    return typeof x.status === "number" ? { code: x.status, out: x.stdout ?? "" } : null;
  }
}

/** Whether there is a `.git` (a folder, or a file: a worktree or submodule) in the hub's folder or any above it. */
function inRepository(root: string): boolean {
  for (let d = path.resolve(root); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/** Whether Git can answer here at all: it runs, and says the folder is in a work tree. (The Mac's installer stub, a
 *  Git that refuses the folder, one that times out: no.) */
const answers = (root: string) => userGit(root, ["rev-parse", "--is-inside-work-tree"])?.out.trim() === "true";

/** Whether the user's repository ignores `rel` (a path in the hub): "yes" and "no" are Git's clear answers (exit 0, exit
 *  1); "unclear" is anything else (it refused, is missing, gave no answer). */
function asked(root: string, rel: string): "yes" | "no" | "unclear" {
  if (!answers(root)) return "unclear";
  // --no-index: as for a file that is not tracked yet, which is what a view is when it moves
  const q = userGit(root, ["check-ignore", "-q", "--no-index", "--", rel]);
  return q?.code === 0 ? "yes" : q?.code === 1 ? "no" : "unclear";
}

/** The file whose rule ignores `rel`, as an absolute path ("" when it can't be said). */
function ruleFile(root: string, rel: string): string {
  const v = userGit(root, ["check-ignore", "-v", "--no-index", "--", rel]);
  const m = v?.code === 0 ? /^(.*?):(\d+):/.exec(v.out.split("\n")[0] ?? "") : null;
  if (!m) return "";
  const top = userGit(root, ["rev-parse", "--show-toplevel"])?.out.trim();
  return path.resolve(top || root, m[1]);
}

const same = (a: string, b: string) => {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
};

export type ViewsPlace = {
  /** Where views are made and moved to: `.paperboat/views`, or `views` where the repository ignores the first. */
  home: ".paperboat/views" | "views";
  /** The line added to the hub's .gitignore, and which file. */
  added?: { file: string; line: string };
  /** Why the views are in `views/`: the whole `.paperboat/` is ignored, the rule is in a file that isn't the hub's, Git
   *  gave no clear answer, or the hub's .gitignore could not be read or written. */
  kept?: "folder" | "elsewhere" | "unclear" | "file";
};

/** Where the hub's views go, adding the one line to the hub's own .gitignore when it keeps them in Git. `lock` is a
 *  path (not made yet) the servers of one machine share for this hub: two servers opening it at the same instant
 *  take turns, so the second finds the line the first added (malachite#488). */
export function viewsPlace(root: string, lock: string): ViewsPlace {
  if (!inRepository(root)) return { home: ".paperboat/views" }; // no repository: nothing can hide them
  return withLock(lock, () => viewsPlaceNow(root));
}

function viewsPlaceNow(root: string): ViewsPlace {
  const home = ".paperboat/views" as const;
  const kept = (why: NonNullable<ViewsPlace["kept"]>): ViewsPlace => ({ home: "views", kept: why });
  const probe = `${home}/view.toml`;
  const by = asked(root, probe);
  if (by === "no") return { home };
  if (by === "unclear") return kept("unclear"); // the user may commit with another client: views/, as 0.7.3 had them
  const file = ruleFile(root, probe);
  const own = path.join(root, ".gitignore");
  if (!file || !same(file, own)) return kept("elsewhere");
  if (asked(root, ".paperboat") !== "no") return kept("folder"); // a file in an ignored folder can't be taken back
  let was: Buffer;
  try {
    was = fs.readFileSync(own);
  } catch {
    return kept("file");
  }
  const text = was.toString("utf8");
  if (text.split(/\r?\n/).some((l) => l.trim() === VIEWS_LINE)) return kept("folder"); // a later rule hides it again
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  // appended: the rest of the file is the same bytes, a missing last newline is made first
  const back = () => {
    try {
      // the line was only appended: cut to the old length, the user's bytes are never written again (a full disk
      // empties a file that is rewritten, and then fails)
      fs.truncateSync(own, was.length);
      return true;
    } catch {
      return false;
    }
  };
  try {
    fs.appendFileSync(own, `${text.length && !text.endsWith("\n") ? eol : ""}${VIEWS_LINE}${eol}`);
  } catch {
    back(); // a write that failed half way is taken back; a file that can't be written is as it was
    return kept("file");
  }
  const after = asked(root, probe);
  if (after !== "no") {
    back(); // the line did not help (or Git no longer answers): the file as it was, as far as it can be written
    return kept(after === "yes" ? "folder" : "unclear");
  }
  return { home, added: { file: ".gitignore", line: VIEWS_LINE } };
}
