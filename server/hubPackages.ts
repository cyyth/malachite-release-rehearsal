// A hub's packages when it opens. `paperboat package check <hub>` reads
// `.paperboat/hub.toml [packages]` and answers a row each: an index package (`optimization = "^0.2"`), or one of the
// hub's own (`mytools = { path = "packages/mytools" }`, its row's `install.path`, the folder made absolute). The hub's own install for you,
// recorded "from hub <name>" (`package install --from <hub>/packages/<name> --hub <hub>`): silently in a hub you
// trust (trust.ts), else after one question per new version, with what each adds and a toolkit unticked (native code).
// A clash (that name from elsewhere: `clash`) changes nothing until you choose. Index packages are never installed by
// opening: the NeedsNotice offers them, with Install all.
import fs from "node:fs";
import path from "node:path";
import { peek } from "./hub.ts";
import { askedBefore, canonical, isTrusted, markAsked, trust } from "./trust.ts";

/** The paperboat CLI with --json (main.ts's `paperboat`): its answer, or its words thrown. */
export type Run = (args: string[]) => Promise<any>;

/** A row of `package check`. */
export type HubRow = {
  kind: string;
  name: string;
  range: string;
  state: string;
  have: string | null;
  from: string | null;
  install: { package: string; version: string; update: boolean; path?: string; index?: string } | null;
  clash?: boolean;
  why?: string;
  /** A hub's own: its folder (absolute), installed or not. */
  path?: string;
};
/** A row of the NeedsNotice: the check's, a hub's own with its folder in the hub ("packages/mytools"). */
export type NoticeRow = HubRow & { folder?: string };
/** One of the hub's own packages the question lists. */
export type Ask = {
  name: string;
  version: string;
  update: boolean;
  adds: string;
  native: boolean;
  ticked: boolean;
  folder: string;
};
export type Installed = { name: string; version: string; update: boolean; addons: number };
export type Failed = { name: string; version: string; why: string };
export type Opened = {
  hub: string;
  author: string;
  trusted: boolean;
  installed: Installed[];
  failed: Failed[];
  ask: Ask[];
  clash: HubRow[];
  /** For the NeedsNotice: every need of the hub as it is after opening (noticeOf). */
  notice: NoticeRow[];
};

const unmet = (r: HubRow) => r.state !== "ok" && r.state !== "newer";
const ownOf = (r: HubRow) => !!r.install?.path;

/** An add-on kind in the question's words ("subsystems for Simplicial", "a Julia package"): the app's own words for its
 *  kinds, else the label its handler gives. A toolkit is native code. */
function addsWords(addons: { kind: string; handler?: { label?: string } | null }[]): { adds: string; native: boolean } {
  const WORDS: Record<string, string> = {
    toolkit: "a toolkit for Simplicial",
    "subsystem-library": "subsystems for Simplicial",
    template: "templates for Malachite",
    "julia-package": "a Julia package",
    "python-package": "a Python package",
    "modelica-library": "a Modelica library",
  };
  const words = [...new Set(addons.map((a) => WORDS[a.kind] ?? a.handler?.label ?? a.kind))];
  return { adds: words.join(", "), native: addons.some((a) => a.kind === "toolkit") };
}

/** A hub's own package folder, as the CLI says it (absolute) or relative to the hub, with links followed: inside the
 *  hub, else null. The CLI checks this too; nothing is read from outside the hub, not even for a dry run. */
export function ownFolder(root: string, p: string): string | null {
  const at = canonical(path.resolve(root, p)),
    hub = canonical(root);
  return at.startsWith(hub + path.sep) ? at : null;
}
const OUTSIDE = "its folder isn't in the hub";

async function install(root: string, run: Run, r: HubRow): Promise<Installed> {
  const from = ownFolder(root, r.install!.path!);
  if (!from) throw new Error(OUTSIDE);
  const was = { name: r.name, version: r.install!.version, update: r.install!.update };
  if (r.install!.update) {
    // a newer version in the hub of one installed from it: `package update`, which keeps it recorded from the hub;
    // `install --hub` refuses a package that is installed (QA B2). Its add-ons, as `package list` says them after.
    await run(["package", "update", r.name]);
    const have = await run(["package", "list"]).catch(() => []);
    const row = (Array.isArray(have) ? have : []).find((p: { name?: string }) => p.name === r.name);
    return { ...was, addons: typeof row?.addons === "number" ? row.addons : 0 };
  }
  const done = await run(["package", "install", "--from", from, "--hub", root]);
  return { ...was, addons: Array.isArray(done?.installed) ? done.installed.length : 0 }; // what it put in (QA B3)
}

async function installAll(root: string, run: Run, rows: HubRow[]) {
  const installed: Installed[] = [],
    failed: Failed[] = [];
  for (const r of rows) {
    // one at a time: each goes through the resolve check with the ones before it in
    try {
      installed.push(await install(root, run, r));
    } catch (e) {
      failed.push({ name: r.name, version: r.install!.version, why: String((e as Error).message ?? e) });
    }
  }
  return { installed, failed };
}

/** The NeedsNotice's rows: every need of the hub as checked, a met one beside
 *  the rest (the kit shows none while all are met), a hub's own with its folder; never a clash (its toast asks), one
 *  outside the hub, or one being asked about (`asking`). */
function noticeOf(root: string, rows: HubRow[], asking: string[] = []): NoticeRow[] {
  const out: NoticeRow[] = [];
  for (const r of rows) {
    if (r.clash || asking.includes(r.name)) continue;
    const p = r.path ?? r.install?.path;
    const at = p ? ownFolder(root, p) : null;
    if (!p) out.push(r);
    else if (at) out.push({ ...r, folder: path.relative(canonical(root), at) });
  }
  return out;
}

/** The hub's needs checked again, for the notice: after its installs, they are met. */
export async function needsOf(root: string, run: Run): Promise<NoticeRow[]> {
  return noticeOf(root, await run(["package", "check", root]));
}

/** The hub opened: what its packages are, its own installed for you when you trust it, the rest to ask or offer. */
export async function openHub(root: string, run: Run): Promise<Opened> {
  const conf = peek(root) ?? { schema: 0 },
    id = conf.id ?? "";
  const rows: HubRow[] = await run(["package", "check", root]);
  const trusted = !!id && isTrusted(id, root);
  const own = rows.filter((r) => ownOf(r) && unmet(r));
  const clash = own.filter((r) => r.clash);
  const wanted = own.filter((r) => !r.clash);
  const out: Opened = {
    hub: conf.name ?? path.basename(root),
    author: conf.author ?? "",
    trusted,
    installed: [],
    failed: [],
    ask: [],
    clash,
    notice: [],
  };
  if (trusted) {
    const done = await installAll(root, run, wanted);
    return { ...out, ...done, notice: done.installed.length ? await needsOf(root, run) : noticeOf(root, rows) };
  }
  for (const r of wanted) {
    if (!ownFolder(root, r.install!.path!)) {
      out.failed.push({ name: r.name, version: r.install!.version, why: OUTSIDE });
      continue;
    }
    if (askedBefore(id, root, r.name, r.install!.version)) continue; // offered in the notice
    out.ask.push(await askOf(root, run, r));
  }
  out.notice = noticeOf(
    root,
    rows,
    out.ask.map((a) => a.name),
  );
  return out;
}

/** One of the hub's own packages as the question lists it: what it adds, a toolkit unticked. */
async function askOf(root: string, run: Run, r: HubRow): Promise<Ask> {
  const from = ownFolder(root, r.install!.path!)!;
  const plan = await run(["package", "install", "--from", from, "--hub", root, "--dry-run"]).catch(() => ({
    addons: [],
  }));
  const { adds, native } = addsWords(Array.isArray(plan?.addons) ? plan.addons : []);
  return {
    name: r.name,
    version: r.install!.version,
    update: r.install!.update,
    adds,
    native,
    ticked: !native,
    folder: path.relative(canonical(root), from),
  };
}

/** The notice's or Settings' install of the hub's own `names` in a hub you don't trust: never straight in, the question
 *  again, as it opens (a toolkit unticked, unverified, the author; "a toolkit from a hub that isn't yours always asks").
 *  In a hub you trust, `ask` is empty: they install as they would on opening. */
export async function askAgain(root: string, run: Run, names: string[]): Promise<Opened> {
  const conf = peek(root) ?? { schema: 0 },
    id = conf.id ?? "";
  const trusted = !!id && isTrusted(id, root);
  const out: Opened = {
    hub: conf.name ?? path.basename(root),
    author: conf.author ?? "",
    trusted,
    installed: [],
    failed: [],
    ask: [],
    clash: [],
    notice: [],
  };
  if (trusted) return out;
  const rows: HubRow[] = await run(["package", "check", root]);
  for (const r of rows)
    if (names.includes(r.name) && ownOf(r) && unmet(r) && !r.clash && ownFolder(root, r.install!.path!))
      out.ask.push(await askOf(root, run, r));
  return out;
}

/** The question answered: what was asked is remembered (not asked again until a new version), Trust this hub trusts
 *  it, and the ticked ones install, each only at the version asked about (a newer one the hub got meanwhile asks). */
export async function answer(
  root: string,
  run: Run,
  a: { install: string[]; trust: boolean; asked: { name: string; version: string }[] },
) {
  const id = peek(root)?.id ?? "";
  if (id) markAsked(id, root, a.asked);
  if (a.trust && id) trust(id, root);
  const rows: HubRow[] = await run(["package", "check", root]);
  const done = await installAll(
    root,
    run,
    rows.filter(
      (r) =>
        ownOf(r) &&
        unmet(r) &&
        !r.clash &&
        a.install.includes(r.name) &&
        a.asked.some((x) => x.name === r.name && x.version === r.install!.version),
    ),
  );
  return { ...done, notice: await needsOf(root, run) }; // what wasn't ticked is offered there
}

/** What removing a hub from your list offers to remove too: a package recorded
 *  from this hub (`package status`'s `hub.id` and `hub.path`: its id and its folder, as trust is keyed, so a copy of the
 *  hub elsewhere claiming the same id never offers this one's) that no other package you have needs and no app brought;
 *  and what stays, with why: one another needs, and an index package the hub wants that you installed yourself. A hub
 *  whose folder is gone: its packages by the folder it had, its wants not read. */
export type Brought = { remove: { name: string; version: string }[]; stays: { name: string; why: string }[] };
type Status = {
  name: string;
  version: string;
  hub: { id: string; path?: string } | null;
  dependencies?: Record<string, string>;
  pinned_by: { label: string } | null;
};

export async function broughtBy(id: string, folder: string, run: Run): Promise<Brought> {
  const pk: Status[] = (await run(["package", "status"]))?.packages ?? [];
  // this hub's: its id and its folder, as trust is keyed (a copy of the hub elsewhere claims the same id)
  const at = canonical(folder),
    root = fs.existsSync(folder) ? folder : null;
  const mine = pk.filter((p) => p.hub?.id === id && !!p.hub.path && canonical(p.hub.path) === at),
    names = new Set(mine.map((p) => p.name));
  const out: Brought = { remove: [], stays: [] };
  for (const p of mine) {
    const needs = pk.find((o) => !names.has(o.name) && o.dependencies && p.name in o.dependencies);
    if (p.pinned_by) out.stays.push({ name: p.name, why: `it comes with ${p.pinned_by.label}` });
    else if (needs) out.stays.push({ name: p.name, why: `${needs.name} needs it` });
    else out.remove.push({ name: p.name, version: p.version });
  }
  if (root) {
    const rows: HubRow[] = await run(["package", "check", root]).catch(() => []);
    for (const r of rows)
      if (!(r.path ?? r.install?.path) && r.have && pk.some((p) => p.name === r.name && !p.hub))
        out.stays.push({ name: r.name, why: "you installed it yourself" });
  }
  return out;
}

/** The hub's packages ticked in that offer removed, one at a time; only ones it offered (asked again, now). */
export async function removeBrought(id: string, folder: string, run: Run, names: string[]) {
  const offered = new Set((await broughtBy(id, folder, run)).remove.map((p) => p.name));
  const removed: string[] = [],
    failed: { name: string; why: string }[] = [];
  for (const n of names.filter((x) => offered.has(x))) {
    try {
      await run(["package", "remove", n]);
      removed.push(n);
    } catch (e) {
      failed.push({ name: n, why: String((e as Error).message ?? e) });
    }
  }
  return { removed, failed };
}
