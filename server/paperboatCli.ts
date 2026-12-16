// The paperboat CLI as the server runs it (with --json), and the checks that keep what the page sends from reaching
// it as an option.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { say } from "../shared/messages.ts";
import { HubError } from "./hub.ts";

/** An example's id for the CLI, never an option. */
export function exampleId(v: unknown): string {
  if (typeof v !== "string" || !v || v.startsWith("-"))
    throw new HubError(say("malachite.msg.bad-request", { why: "which example: { id }" }));
  return v;
}
/** A folder for the CLI: a whole path (~ is home), never an option. */
export function folderArg(v: unknown): string {
  const p = typeof v === "string" ? v.trim().replace(/^~(?=$|[\\/])/, os.homedir()) : "";
  if (!path.isAbsolute(p) || p.startsWith("-") || p.includes("\0"))
    throw new HubError(say("malachite.msg.bad-request", { why: "a folder: a whole path, from / or ~" }));
  return p;
}

/** The examples for Malachite, with those of packages you don't have; [] without the CLI. */
export const examples = () =>
  paperboat(["example", "list", "--app", "malachite", "--index"])
    .catch(() => paperboat(["example", "list", "--app", "malachite"]))
    .catch(() => []);
/** A package's name as the page sends it, never a flag for the CLI. */
export function packageName(v: unknown): string {
  const name = String(v ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new HubError(say("malachite.msg.package-name", { name }), 400);
  return name;
}

/** The CLI calls still running, each as the promise of its child's end. */
const running = new Set<Promise<void>>();
/** Resolves once no CLI call is running: a call that fails on a timeout (or whose answer nobody waits for) may still be
 *  writing to Paperboat's home, so a test waits for this before it deletes the folder that home is in. Never rejects. */
export async function cliIdle(): Promise<void> {
  while (running.size) await Promise.all(running);
}

/** The paperboat CLI with --json: its answer, or its words as an error. */
export function paperboat(args: string[], input?: string, timeout = 120_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.PAPERBOAT_BIN ?? "paperboat", [...args, "--json"], {
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const ended = new Promise<void>((done) => {
      p.once("close", () => done());
      p.once("error", () => done()); // a CLI that can't start: no `close` is promised
    }).finally(() => running.delete(ended));
    running.add(ended);
    // a CLI that never answers (a lock its holder never lets go) fails the call, never hangs it
    const late = setTimeout(() => {
      p.kill("SIGKILL");
      reject(
        new HubError(
          say("malachite.msg.cli-no-answer", { command: args.slice(0, 2).join(" "), seconds: timeout / 1000 }),
          504,
        ),
      );
    }, timeout);
    p.on("close", () => clearTimeout(late));
    if (input !== undefined) {
      p.stdin!.on("error", () => {});
      p.stdin!.end(input);
    } // a patch of any size (no argv limit)
    let out = "",
      err = "";
    p.stdout!.on("data", (d) => (out += d));
    p.stderr!.on("data", (d) => (err += d));
    p.on("error", () => reject(new HubError(say("malachite.msg.no-cli"), 501)));
    p.on("close", (code) => {
      let j: any;
      try {
        j = JSON.parse(out);
      } catch {
        /* not JSON */
      }
      if (code === 0 && j !== undefined) return resolve(j);
      // its JSON goes with the error: an example's `install`
      reject(
        Object.assign(
          new HubError(
            say("malachite.msg.cli-refused", {
              command: args.slice(0, 2).join(" "),
              error: (j?.error ?? (err || out)).toString().trim() || `exit ${code}`,
            }),
            502,
          ),
          { extra: j },
        ),
      );
    });
  });
}

/** The registry's apps (paperboat app list): the types each opens (apps.toml `opens`, who opens a file) and whether it
 *  is installed beside Malachite; asked at most every 10 s of the same paperboat and home (another, a test's
 *  stand-in, is asked afresh), and again whenever `fresh`. */
type AppInfo = { name: string; label: string; opens: string[]; installed: boolean };
let appsSeen: { at: number; key: string; list: AppInfo[] } | undefined;
export async function registryApps(fresh = false) {
  const key = [process.env.PAPERBOAT_BIN, process.env.PAPERBOAT_HOME].join("\0");
  // `fresh`: the page is back in front (malachite#354), where an app may have been installed or removed meanwhile
  if (fresh || !appsSeen || appsSeen.key !== key || Date.now() - appsSeen.at > 10_000) {
    const all: { name: string; label: string; installed: unknown; opens?: string[] }[] = await paperboat([
      "app",
      "list",
    ]);
    appsSeen = {
      at: Date.now(),
      key,
      list: all.map((a) => ({ name: a.name, label: a.label, opens: a.opens ?? [], installed: !!a.installed })),
    };
  }
  return appsSeen.list;
}

/** Where "Copy to <app>" puts a file: the app's own folder, outside every hub. */
export const copyFolder = (app: string) => path.join(os.homedir(), "Documents", "paperboat", app);
