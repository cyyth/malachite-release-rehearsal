// `malachite hub …` and `malachite template …` (addons.toml's commands for the kind `template`). commands.toml registers
// three hub verbs, `paperboat hub site|trust|untrust`, which run here; the other hub verbs below are the commands
// `paperboat hub …` ships natively now.
import fs from "node:fs";
import path from "node:path";
import { Hub, HubError, KEEP, exampleAbove, peek, type HubKey } from "./hub.ts";
import { formatBytes } from "./bytes.ts";
import { History } from "./history.ts";
import { summaryOf } from "./overview.ts";
import { READER_KEYS, readerFile, readerValues, setReader } from "./readerConf.ts";
import { defaultFolder, find, forget, infos, remember, tilde, type HubInfo, type Place } from "./knownHubs.ts";
import { moveTrust, trust, untrust } from "./trust.ts";
import { say } from "../shared/messages.ts";
import * as templates from "./templates.ts";
import { siteOf } from "./site.ts";
import { readGuides } from "./guides.ts";
import { problemLine } from "./siteCheck.ts";

const PLACES: Record<Place, string> = {
  local: "Local",
  "google-drive": "Google Drive",
  onedrive: "OneDrive",
  dropbox: "Dropbox",
  icloud: "iCloud Drive",
};
const placeName = (h: HubInfo) => PLACES[h.place];
/** A hub's state in words: what is wrong first, then who keeps it in sync. */
const state = (h: HubInfo) =>
  h.missing
    ? "can't find the folder"
    : h.conflicts?.length
      ? `${h.conflicts.length} conflict cop${h.conflicts.length === 1 ? "y" : "ies"}`
      : h.place === "local"
        ? "on this computer"
        : `${PLACES[h.place]}'s app syncs it`;

function table(head: string[], rows: string[][]) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  for (const r of [head, ...rows])
    console.log(
      r
        .map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i])))
        .join("   ")
        .trimEnd(),
    );
}

type CliErrorCode = "missing" | "unreadable" | "invalid" | "schema_newer" | "ambiguous" | "not_found";

class CliError extends Error {
  readonly code: CliErrorCode;
  constructor(code: CliErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function cliErrorCode(e: unknown): CliErrorCode | undefined {
  if (e instanceof CliError) return e.code;
  if (e instanceof HubError) {
    if (e.id === "malachite.msg.hub-schema-newer") return "schema_newer";
    if (e.id === "malachite.msg.hub-folder-link") return "invalid";
    if (e.id === "malachite.msg.hub-name-ambiguous") return "ambiguous";
    if (e.id === "malachite.msg.no-hub-named") return "not_found";
    if (e.id === "malachite.msg.hub-folder-missing") return "missing";
    if (e.id === "malachite.msg.bad-request") return "invalid";
  }
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT") return "missing";
  if (code === "EACCES" || code === "EPERM") return "unreadable";
  if (code === "ENOTDIR") return "invalid";
  return undefined;
}

/** Classify why a hub folder failed `peek()` when listing hubs. */
function probeUnavailable(dir: string): "missing" | "unreadable" | "invalid" {
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory()) return "invalid";
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return "unreadable";
    if (code === "ENOTDIR") return "invalid";
    return "missing";
  }
  const meta = path.join(dir, ".paperboat");
  try {
    const ms = fs.lstatSync(meta, { throwIfNoEntry: false });
    if (ms?.isSymbolicLink()) return "invalid";
    if (ms?.isDirectory()) {
      fs.accessSync(meta, fs.constants.R_OK | fs.constants.X_OK);
      const cfg = path.join(meta, "hub.toml");
      if (fs.lstatSync(cfg, { throwIfNoEntry: false })) fs.accessSync(cfg, fs.constants.R_OK);
    } else {
      const old = path.join(dir, "hub.toml");
      if (fs.lstatSync(old, { throwIfNoEntry: false })) fs.accessSync(old, fs.constants.R_OK);
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return "unreadable";
    return "invalid";
  }
  return "invalid";
}

/** An example where it is is no hub of the user's: never added to the list, nor made a hub inside. */
function notExample(dir: string) {
  const x = exampleAbove(dir);
  if (x) throw new HubError(say("malachite.msg.example-copy-first", { path: tilde(dir), example: x.id }), 403);
}

/** `malachite template install|uninstall|list` (addons.toml's commands for the kind `template`). */
function template(verb: string, rest: string[], json: boolean, flag: (name: string) => string | undefined): number {
  const dir = flag("--path");
  switch (verb) {
    case "install": {
      if (!rest[0] || !dir) throw new HubError(say("malachite.msg.template-install-usage"));
      const notes = templates.install(rest[0], path.resolve(dir));
      if (json) console.log(JSON.stringify({ name: rest[0], notes }));
      else
        console.log(
          `${rest[0]}: ${notes.length} template${notes.length === 1 ? "" : "s"} for New note › From a template`,
        );
      return 0;
    }
    case "uninstall":
      if (!rest[0]) throw new HubError(say("malachite.msg.template-uninstall-usage"));
      templates.uninstall(rest[0]);
      if (!json) console.log(`${rest[0]}: its templates are gone`);
      return 0;
    case "list": {
      const l = templates.list();
      if (json) console.log(JSON.stringify(l));
      else for (const t of l) console.log(`${t.name}  ${t.notes.map((n) => n.title).join(", ")}`);
      return 0;
    }
    default:
      throw new HubError(say("malachite.msg.template-not-a-command", { verb: verb ?? "" }));
  }
}

export function run(argv: string[]): number | Promise<number> {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const check = args.includes("--check");
  if (check) args.splice(args.indexOf("--check"), 1);
  const unreleased = args.includes("--unreleased");
  if (unreleased) args.splice(args.indexOf("--unreleased"), 1);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const guidesFile = flag("--guides"); // hub site's, wherever it is on the line
  // `hub show`'s --recent-limit, as `--recent-limit 3` or `--recent-limit=3`
  const recentFlag =
    args[0] === "hub" && args[1] === "show" ? args.findIndex((a) => /^--recent-limit(=|$)/.test(a)) : -1;
  const hasRecentLimit = recentFlag >= 0;
  const recentLimitRaw = hasRecentLimit
    ? args[recentFlag].includes("=")
      ? args.splice(recentFlag, 1)[0].slice("--recent-limit=".length)
      : flag("--recent-limit")
    : undefined;
  const [group, verb, ...rest] = args;
  const need = (i: number, what: string) => {
    if (!rest[i]) throw new HubError(say("malachite.msg.hub-which", { what, verb }));
    return rest[i];
  };
  const out = (data: unknown, words: () => void) => (json ? console.log(JSON.stringify(data, null, 2)) : words());
  if (group === "template") return template(verb, rest, json, flag);
  if (group !== "hub") throw new HubError(say("malachite.msg.cli-not-a-command", { group }));

  switch (verb) {
    case undefined:
    case "list": {
      const all = infos();
      out(all, () => {
        if (!all.length) return console.log("No hubs yet · paperboat hub new <name> makes one");
        table(
          ["HUB", "WHERE", "STATE"],
          all.map((h) => [h.name, `${placeName(h)} · ${tilde(h.path)}`, state(h)]),
        );
      });
      return 0;
    }
    case "show": {
      let limit: number | undefined;
      if (hasRecentLimit) {
        if (recentLimitRaw === undefined || recentLimitRaw.trim() === "" || recentLimitRaw.startsWith("--"))
          throw new CliError("invalid", "--recent-limit requires a number");
        const parsed = Number(recentLimitRaw);
        if (!Number.isFinite(parsed)) throw new CliError("invalid", "--recent-limit requires a number");
        limit = parsed;
      }
      const h = find(need(0, "hub"));
      if (h.missing) {
        const code = probeUnavailable(h.path);
        if (code === "unreadable") throw new CliError("unreadable", `can't read ${h.name}'s folder (${tilde(h.path)})`);
        if (code === "invalid") throw new CliError("invalid", `${tilde(h.path)} is not a valid hub`);
        throw new HubError(say("malachite.msg.hub-folder-missing", { name: h.name, path: tilde(h.path) }));
      }
      const hub = new Hub(h.path, { readOnly: true });
      const c = peek(hub.root)!;
      const { overview: ov, holds: x } = summaryOf(hub, { limit });
      out({ ...h, ...c, holds: x, fileTypes: ov.fileTypes, recent: ov.recent }, () => {
        console.log(`${h.name.padEnd(9)}   ${placeName(h)} · ${tilde(h.path)}`);
        console.log(
          `holds       ${x.notes} notes · ${x.runs} runs · ${x.models} models · ${x.files} files · ${formatBytes(x.bytes)}`,
        );
        console.log(
          `history     ${new History(hub).versions(".", 100_000).length} versions, kept ${c.keep === "always" ? "always" : c.keep === "1y" ? "1 year" : "90 days"}`,
        );
        console.log(`made        ${String(c.created).slice(0, 10)} by ${c.author} · hub format ${c.schema}`);
        if (h.place !== "local") console.log(`sync        ${state(h)} (Paperboat syncs nothing itself)`);
        console.log(
          h.trusted
            ? "trust       yours: its own packages install when it opens"
            : `trust       not yet: its own packages ask before they install · paperboat hub trust ${h.name}`,
        );
        for (const f of h.conflicts ?? [])
          console.log(`conflict    ${f}: a sync client's copy; keep what you want, trash the other`);
      });
      return 0;
    }
    case "new": {
      const name = need(0, "name");
      if (flag("--cloud")) throw new HubError(say("malachite.msg.cloud-hub-new"));
      const dir = path.resolve(flag("--in") ?? defaultFolder(name));
      if (peek(dir)) throw new HubError(say("malachite.msg.hub-already", { path: tilde(dir) }), 409);
      notExample(dir);
      fs.mkdirSync(dir, { recursive: true });
      const hub = new Hub(dir);
      if (hub.name !== name) hub.set("name", name);
      remember(hub.id, hub.root);
      trust(hub.id, hub.root); // made on this computer: yours
      out({ id: hub.id, name, path: hub.root }, () =>
        console.log(`made ${name} in ${tilde(hub.root)} · paperboat app open malachite ${tilde(hub.root)}`),
      );
      return 0;
    }
    case "add": {
      const dir = path.resolve(need(0, "folder"));
      if (!fs.existsSync(dir) || !peek(dir)) throw new HubError(say("malachite.msg.not-a-hub", { path: tilde(dir) }));
      notExample(dir);
      const hub = new Hub(dir);
      remember(hub.id, hub.root);
      out({ id: hub.id, name: hub.name, path: hub.root }, () => console.log(`added ${hub.name} (${tilde(hub.root)})`));
      return 0;
    }
    case "rename": {
      const h = find(need(0, "hub")),
        name = need(1, "name");
      new Hub(h.path).set("name", name);
      out({ ...h, name }, () => console.log(`${h.name} → ${name} (the folder keeps its name)`));
      return 0;
    }
    case "config": {
      const h = find(need(0, "hub")),
        [, key, value] = rest;
      const hub = new Hub(h.path),
        keys: HubKey[] = ["author", "keep", "ignore"];
      // the reader's settings (.paperboat/reader.toml), as written ("" is the default), under reader.<key>
      const reader = () => {
        let text = "";
        try {
          text = fs.readFileSync(readerFile(hub.root), "utf8");
        } catch {
          /* none: the defaults */
        }
        const v = readerValues(text);
        return Object.fromEntries(READER_KEYS.map((k) => [`reader.${k}`, v[k] ?? ""]));
      };
      const all = () => ({ ...Object.fromEntries(keys.map((k) => [k, hub.conf[k]])), ...reader() });
      if (key === undefined) {
        const a = all();
        out(a, () =>
          table(
            ["KEY", "VALUE"],
            Object.entries(a).map(([k, v]) => [k, v]),
          ),
        );
        return 0;
      }
      const names = [...keys, ...READER_KEYS.map((k) => `reader.${k}`)];
      if (!names.includes(key))
        throw new HubError(say("malachite.msg.not-a-hub-key", { key, keys: names.join(", "), keep: KEEP.join(" | ") }));
      const from = (all() as Record<string, string>)[key];
      if (value === undefined) {
        out({ [key]: from }, () => console.log(from));
        return 0;
      }
      if (key.startsWith("reader.")) setReader(hub, key.slice("reader.".length), value);
      else hub.set(key as HubKey, value);
      out({ [key]: value }, () => console.log(`${key.padEnd(9)}   ${from} → ${value}`));
      return 0;
    }
    case "move": {
      const h = find(need(0, "hub")),
        to = path.resolve(need(1, "folder"));
      if (flag("--cloud")) throw new HubError(say("malachite.msg.cloud-hub-move"));
      if (h.missing) {
        // the folder was moved by hand: point the hub at where it is now
        const c = peek(to);
        if (c?.id !== h.id) throw new HubError(say("malachite.msg.hub-id-differs", { path: tilde(to), name: h.name }));
        remember(h.id, to);
        out({ ...h, path: to }, () => console.log(`${h.name} is at ${tilde(to)} now`));
        return 0;
      }
      if (fs.existsSync(to)) throw new HubError(say("malachite.msg.folder-exists", { path: tilde(to) }), 409);
      const pid = Number(
        fs.existsSync(path.join(h.path, ".paperboat", "serving.pid")) &&
          fs.readFileSync(path.join(h.path, ".paperboat", "serving.pid"), "utf8"),
      );
      if (pid) {
        try {
          process.kill(pid, 0);
          throw new HubError(say("malachite.msg.hub-open-elsewhere", { name: h.name }), 409);
        } catch (e) {
          if (e instanceof HubError) throw e;
        }
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      try {
        fs.renameSync(h.path, to);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
        fs.cpSync(h.path, to, { recursive: true, preserveTimestamps: true }); // another disk: copy, then remove
        fs.rmSync(h.path, { recursive: true, force: true });
      }
      remember(h.id, to);
      moveTrust(peek(to)?.id || h.id, h.path, to);
      out({ ...h, path: to }, () => console.log(`moved ${h.name}: ${tilde(h.path)} → ${tilde(to)}`));
      return 0;
    }
    case "history": {
      const h = find(need(0, "hub")),
        rel = rest[1] ?? "";
      const vs = new History(new Hub(h.path)).versions(rel);
      out(vs, () => {
        if (!vs.length) return console.log(`${h.name}${rel ? ` · ${rel}` : ""} has no versions yet`);
        table(
          ["VERSION", "WHEN", "WHO", "WHAT"],
          vs.map((v) => [v.id, v.time.slice(0, 16).replace("T", " "), v.author, v.what]),
        );
      });
      return 0;
    }
    case "restore": {
      const h = find(need(0, "hub")),
        id = need(1, "version"),
        rel = rest[2] ?? "";
      const made = new History(new Hub(h.path)).restore(id, rel);
      out({ restored: rel || ".", from: id, version: made }, () =>
        console.log(`restored ${rel || h.name} from ${id}; the version before is kept`),
      );
      return 0;
    }
    case "trust":
    case "untrust": {
      const h = find(need(0, "hub"));
      if (h.missing) throw new HubError(say("malachite.msg.hub-folder-missing", { name: h.name, path: tilde(h.path) }));
      const id = peek(h.path)?.id || h.id;
      if (verb === "trust") trust(id, h.path);
      else untrust(h.path, id);
      out({ ...h, trusted: verb === "trust" }, () =>
        console.log(
          verb === "trust"
            ? `trusted ${h.name}: its own packages install when it opens, without asking`
            : `${h.name} isn't trusted now: its own packages ask before they install`,
        ),
      );
      return 0;
    }
    case "site": {
      // the hub as a folder of pages (server/site.ts), as Ctrl K › Export hub as a site… writes it. The hub is a
      // folder (a checkout's docs/, known here or not) or a hub this machine knows, by its name or id; `--check`
      // fails on what siteCheck.ts lists; `--guides <file>` and `--unreleased` place the other guides (server/guides.ts);
      // a docs build says its version, whether it is unreleased, and where the site's versions and merged search are
      // (BookBuild)
      const guides = readGuides(guidesFile, unreleased);
      const value = (name: string, what: string) => {
        if (!args.includes(name)) return undefined;
        const v = flag(name);
        if (!v || v.startsWith("--"))
          throw new HubError(say("malachite.msg.hub-which", { what, verb: `site ${name}` }));
        return v;
      };
      const build = {
        version: value("--version", "version"),
        unreleased,
        site: value("--site", "url"),
        search: value("--search", "url"),
      };
      rest.splice(0, rest.length, ...args.slice(2)); // the flags taken out, wherever they were
      const word = need(0, "hub"),
        to = path.resolve(need(1, "folder"));
      let root: string, name: string;
      if (fs.statSync(word, { throwIfNoEntry: false })?.isDirectory())
        (root = path.resolve(word)), (name = peek(root)?.name || path.basename(root));
      else {
        const h = find(word);
        if (h.missing)
          throw new HubError(say("malachite.msg.hub-folder-missing", { name: h.name, path: tilde(h.path) }));
        (root = h.path), (name = h.name);
      }
      return siteOf(root, to, undefined, { guides, ...build }).then((r) => {
        const errors = r.problems.filter((p) => p.level === "error").length,
          warnings = r.problems.length - errors;
        const { problems, ...done } = r;
        out(check ? r : done, () => {
          if (check) for (const p of problems) console.error(problemLine(p));
          console.log(`exported ${name}: ${r.pages} page${r.pages === 1 ? "" : "s"} to ${tilde(r.folder)}`);
          if (check)
            console.log(
              errors || warnings
                ? `the check: ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`
                : "the check: no problems",
            );
        });
        return check && errors ? 1 : 0;
      });
    }
    case "remove": {
      const h = find(need(0, "hub"));
      forget(h.id);
      untrust(h.path);
      out({ removed: h }, () => console.log(`${h.name} is off the list; its files stay in ${tilde(h.path)}`));
      return 0;
    }
    default:
      throw new HubError(say("malachite.msg.hub-not-a-command", { verb }));
  }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const json = process.argv.includes("--json");
  const failed = (e: unknown) => {
    const message = (e as Error).message;
    const code = cliErrorCode(e);
    if (json && code) {
      console.log(JSON.stringify({ error: { code, message } }));
    } else {
      console.error(`${process.argv[2] === "template" ? "malachite template" : "paperboat hub"}: ${message}`);
    }
    process.exit(e instanceof HubError || e instanceof CliError ? 2 : 1);
  };
  try {
    Promise.resolve(run(process.argv.slice(2))).then((code) => process.exit(code), failed);
  } catch (e) {
    failed(e);
  }
}
