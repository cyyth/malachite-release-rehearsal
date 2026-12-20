// The open hub's files: the tree and index, notes, new files and folders, moves, the trash, versions, links,
// a file's bytes, a station's contents, and opening a file in another app.
import fs from "node:fs";
import path from "node:path";
import * as templates from "../templates.ts";
import { HubError, MovedOn, type Hub } from "../hub.ts";
import { type StationInfo, flowStation, stationInfo } from "../station.ts";
import { TYPES, stream } from "../responses.ts";
import { bodyHash, parse } from "../note.ts";
import { type Index, linkResolver, mdResolver, rewriteLinks } from "../noteIndex.ts";
import { mdTarget } from "../../shared/reader/paths.ts";
import { copyFolder, paperboat, registryApps } from "../paperboatCli.ts";
import { reveal } from "@paperboatlab/ui/app-server";
import { split } from "../../shared/frontmatter.ts";
import { say } from "../../shared/messages.ts";
import { tilde } from "../knownHubs.ts";
import { mayWrite } from "../who.ts";
import { TEXT_MAX, asText } from "../history.ts";
import { notKept, unkept } from "../kept.ts";
import { moveIcons, pruneIcons, readIcons, setIcon, withIcons } from "../folderIcons.ts";
import type { LinkImpact, LinksRewritten, StaleLinks, VersionDiffResponse } from "../../shared/types.ts";
import { type HubCtx, type Routes, ANSWERED, Reply } from "./context.ts";

/** One note whose links a move rewrites: its text before and after, and how many links. */
type Rewritten = { path: string; before: string; after: string; links: number };
/** What a move would rewrite (or did): the notes and their new text, how many links that is, and the sealed notes
 *  left as they are (a sealed note can't be written: its links keep naming the old place), with those that who asks
 *  may not change (who.ts). */
type Plan = { files: Rewritten[]; links: number; sealed: string[]; sealedLinks: number };

const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);

/** Deleted for good: the icons of folders neither in the hub nor in its trash go (one in the trash keeps its icon, so
 *  Undo and Restore bring it back). */
function forgetIcons(hub: Hub) {
  const binned = hub.trashed().map((t) => t.path);
  pruneIcons(hub.root, (p) => fs.existsSync(hub.resolve(p)) || binned.some((b) => under(p, b)));
}

/** How a link that found the file at `from` (now at `np`) names it next, as the note at `note` reads links once the
 *  move is done: the same convention where that still finds the file (a plain name, a path from the hub's root or
 *  from the note's folder), and never a text another link in that note already gives to a different file. */
function newTarget(
  old: string,
  np: string,
  note: string,
  post: (link: string, from: string) => string | null,
  others: ReadonlySet<string>,
): string | undefined {
  const was = old.replace(/\\/g, "/"),
    hadMd = /\.md$/i.test(was),
    base = path.posix.basename(np),
    cands: string[] = [];
  if (!was.includes("/")) cands.push(hadMd ? base : base.replace(/\.md$/i, ""));
  else if (was.startsWith(".")) {
    const rel = path.posix.relative(path.posix.dirname(note), np),
      words = hadMd ? rel : rel.replace(/\.md$/i, "");
    cands.push(rel.startsWith(".") ? words : `./${words}`);
  }
  cands.push(np.replace(/\.md$/i, ""), np);
  return cands.find((c) => post(c, note) === np && !others.has(`${note}\n${c}`));
}

/** How a Markdown link's path (decoded), which found `was` from the note at `note` before the move, names `np` from
 *  the note's place after it (`now`): the path from its folder, `./` and a left-off `.md` kept as written. */
function newMdTarget(l: string, was: string, np: string, note: string, now: string): string {
  let rel = path.posix.relative(path.posix.dirname(now), np);
  if (mdTarget(note, l) !== was) rel = rel.replace(/\.md$/i, ""); // it found that path's note
  return l.startsWith("./") && !rel.startsWith(".") ? `./${rel}` : rel;
}

/** The notes whose `[[…]]`, `![[…]]`, toctree and Markdown links a move `from` → `to` rewrites. `ahead`: the move is still to
 *  come, so links are found as they resolve now and written to name the file where it will be; otherwise it has
 *  happened, so links that still name the old place (as if it were there) are written to name the file where it is.
 *  `dry`: only count them, as renaming `from` would (nothing is written anywhere). */
function planLinks(hub: Hub, index: Index, from: string, to: string, ahead: boolean, dry = false): Plan {
  const real = [...index.items.keys()],
    swap = (p: string) =>
      ahead ? (under(p, from) ? to + p.slice(from.length) : p) : under(p, to) ? from + p.slice(to.length) : p,
    pre = linkResolver(ahead ? real : real.map(swap)),
    post = linkResolver(ahead ? real.map(swap) : real),
    notePre = (p: string) => (ahead ? p : swap(p)),
    notePost = (p: string) => (ahead ? swap(p) : p);
  // a Markdown path finds a file by its path only: from the note's folder before the move, and after it
  const preHas = new Set(ahead ? real : real.map(swap)),
    postHas = new Set(ahead ? real.map(swap) : real),
    mdPre = mdResolver((p) => preHas.has(p)),
    mdPost = mdResolver((p) => postHas.has(p));
  // the texts that name another file in a note: a rewritten link never takes one of them for the moved file
  const others = new Set<string>();
  for (const it of index.items.values())
    for (const l of it.links) {
      const p = pre(l, notePre(it.path));
      if (p !== null && !under(p, from)) others.add(`${notePost(it.path)}\n${l}`);
    }
  const files: Rewritten[] = [],
    sealed: string[] = [];
  let links = 0,
    sealedLinks = 0;
  for (const it of index.items.values()) {
    if (it.type !== "md" || (!it.links.length && !it.mdLinks?.length)) continue;
    const map = new Map<string, string>(),
      md = new Map<string, string>(),
      was = notePre(it.path),
      now = notePost(it.path);
    for (const l of it.links) {
      const p = pre(l, notePre(it.path));
      if (p === null || !under(p, from)) continue;
      const np = p === from ? to : to + p.slice(from.length),
        next = dry ? l : newTarget(l, np, notePost(it.path), post, others);
      if (next !== undefined && (dry || next !== l)) map.set(l, next);
    }
    // Markdown paths: to the moved file from elsewhere, and from a moved note to a file that stays (a path from the
    // note's folder breaks when either moves alone); a count only names the first
    for (const l of it.mdLinks ?? []) {
      const p = mdPre(l, was);
      if (p === null) continue;
      if (dry) {
        if (under(p, from) && !under(was, from)) md.set(l, l);
        continue;
      }
      const np = under(p, from) ? (p === from ? to : to + p.slice(from.length)) : p;
      // it still finds it, without climbing above the hub's root (`../x` from the root reads as `x`)
      if (mdPost(l, now) === np && !path.posix.join(path.posix.dirname(now), l).startsWith("..")) continue;
      md.set(l, newMdTarget(l, p, np, was, now));
    }
    if (!map.size && !md.size) continue;
    let text: string;
    try {
      text = hub.read(it.path);
    } catch {
      continue; // gone from the disk before the index knew
    }
    const r = rewriteLinks(text, map, md);
    if (!r.count) continue;
    if (split(text).props.sealed || !mayWrite(it.path) || !mayWrite(notePost(it.path))) {
      sealed.push(notePost(it.path));
      sealedLinks += r.count;
      continue;
    }
    files.push({ path: notePost(it.path), before: text, after: r.text, links: r.count });
    links += r.count;
  }
  return { files, links, sealed, sealedLinks };
}

/** What a set of rewritten notes comes to, as the page is told. */
const rewritten = (plans: Plan[]): LinksRewritten => ({
  notes: [...new Set(plans.flatMap((p) => p.files.map((f) => f.path)))].sort(),
  links: plans.reduce((n, p) => n + p.links, 0),
  sealed: [...new Set(plans.flatMap((p) => p.sealed))],
  sealedLinks: plans.reduce((n, p) => n + p.sealedLinks, 0),
});

/** Writes a plan's notes; one that fails puts back those written before it. */
function writeLinks(hub: Hub, plan: Plan): Rewritten[] {
  const wrote: Rewritten[] = [];
  try {
    for (const f of plan.files) {
      hub.write(f.path, f.after);
      wrote.push(f);
    }
  } catch (e) {
    for (const f of wrote.reverse())
      try {
        hub.write(f.path, f.before);
      } catch {
        /* left as it is: the refusal is the answer */
      }
    throw e;
  }
  return wrote;
}

/** What each move or rewrite of links wrote, by `from\nto` (`links\n` before for a rewrite of links), per hub: an
 *  undo or redo of it puts those notes back as they were, byte for byte, never by a second rewrite the other way
 *  (QA M2). Kept while the server runs, as long as the page's own undo; the last 64. */
const kept = new WeakMap<Hub, Map<string, Rewritten[]>>();
function keep(hub: Hub, key: string, files: Rewritten[]) {
  let m = kept.get(hub);
  if (!m) kept.set(hub, (m = new Map()));
  m.delete(key);
  m.set(key, files);
  for (const k of m.keys()) if (m.size > 64) m.delete(k);
}

/** The notes `was` wrote put back as they were, each at `at(path)`: only those still as `was` left them (one changed
 *  since is left to a rewrite). Returns what it wrote, as `writeLinks` does. */
function putBack(hub: Hub, was: Rewritten[], at: (p: string) => string): { files: Rewritten[] } {
  const files: Rewritten[] = [];
  try {
    for (const f of was) {
      const p = at(f.path);
      let now: string | null = null;
      try {
        now = hub.read(p);
      } catch {
        /* gone since */
      }
      if (now !== f.after || !mayWrite(p)) continue;
      hub.write(p, f.before);
      files.push({ path: p, before: f.after, after: f.before, links: f.links });
    }
  } catch (e) {
    for (const f of files.reverse())
      try {
        hub.write(f.path, f.before);
      } catch {
        /* left as it is: the refusal is the answer */
      }
    throw e;
  }
  return { files };
}

/** A plan's notes less those put back already (`done`), and its count of links with them. */
const without = (plan: Plan, done: ReadonlySet<string>): Plan => {
  const files = plan.files.filter((f) => !done.has(f.path));
  return { ...plan, files, links: files.reduce((n, f) => n + f.links, 0) };
};

/** The files renamed outside Malachite whose links still name them by an old name: what the hub's history says was
 *  renamed, where the old path is gone and the new one is there, and a link that names nothing now could name it. */
function staleLinks(hub: Hub, index: Index, renames: ReadonlyMap<string, string>): StaleLinks[] {
  const broken = new Set<string>();
  for (const it of index.items.values()) {
    for (const l of it.links)
      if (index.resolve(l, it.path) === null) broken.add(l.replace(/\\/g, "/").toLowerCase().split("/").pop()!);
    for (const l of it.mdLinks ?? [])
      if (index.resolveMd(l, it.path) === null) broken.add(l.replace(/\.md$/i, "").toLowerCase().split("/").pop()!);
  }
  const out: StaleLinks[] = [];
  for (const [from, to] of renames) {
    if (index.items.has(from) || !index.items.has(to)) continue;
    const base = path.posix.basename(from).toLowerCase();
    // a link to it that names nothing now, or a moved note's own Markdown path that does
    const own = index.items.get(to)?.mdLinks?.some((l) => index.resolveMd(l, to) === null);
    if (!own && !broken.has(base) && !broken.has(base.replace(/\.md$/i, ""))) continue;
    const plan = planLinks(hub, index, from, to, false);
    if (plan.links) out.push({ path: to, from, links: plan.links, notes: plan.files.length });
  }
  return out;
}

export const fileRoutes: Routes<HubCtx> = {
  "GET /api/versions": async ({ url, hub, history }) => ({
    ok: history.ok,
    example: !!hub.example,
    full: history.full,
    versions: history.versions(url.searchParams.get("path") ?? ""),
  }),
  /** What a version would bring back, against the files on disk now: the changed files with their lines added and
   *  removed, and the text of one (the named file; else the first changed one that is text) on both sides. */
  "GET /api/version-diff": async ({ url, q, hub, history }) => {
    const id = q("id"),
      rel = url.searchParams.get("path") ?? "";
    if (!/^[0-9a-f]{7,40}$/.test(id)) throw new HubError(say("malachite.msg.bad-request", { why: `no version ${id}` }));
    const abs = hub.resolve(rel),
      onDisk = fs.existsSync(abs) ? (fs.statSync(abs).isFile() ? "file" : "folder") : null;
    const files = await history.diffSummary(id, rel || undefined);
    // a file's text on disk now: null when it is not there, or is not text
    const now = (p: string) => {
      const a = hub.resolve(p);
      if (!fs.existsSync(a) || !fs.statSync(a).isFile() || fs.statSync(a).size > TEXT_MAX) return null;
      return asText(fs.readFileSync(a));
    };
    // a file on disk, or one the version has and is gone now (Restore would bring it back)
    if (onDisk === "file" || (onDisk === null && (await history.isFileAt(id, rel)))) {
      const before = await history.show(id, rel);
      return { id, path: rel, before, after: now(rel), files } satisfies VersionDiffResponse;
    }
    // a folder, or the hub: the first changed file that is text on the side it has (a new file has no before, a
    // deleted one no after)
    for (const f of files) {
      const before = f.status === "added" ? null : await history.show(id, f.path);
      if (f.status !== "added" && before === null) continue; // not text then
      const after = f.status === "deleted" ? null : now(f.path);
      if (f.status !== "deleted" && after === null) continue; // not text now
      return { id, path: rel, before, after, files } satisfies VersionDiffResponse;
    }
    return { id, path: rel, before: null, after: null, files } satisfies VersionDiffResponse;
  },
  /** A version now, whatever the idle time left pending: the page's note switch and explicit save. */
  "POST /api/versions/checkpoint": async (c) => ({ id: c.flushHistory() }),
  /** Before a file is written over (Keep mine): it is in a version as it is now, or this is refused. */
  "POST /api/versions/keep": async ({ body, hub, keepNow }) => {
    const p = String(body.path);
    keepNow(hub.rel(hub.real(hub.resolve(p)))); // through a link: the file it leads to is the one written
    return {};
  },
  "POST /api/versions/restore": async (c) => {
    const { body, hub, history, index, flushHistory, keepNow } = c,
      from = String(body.id),
      rel = String(body.path ?? "");
    hub.writable(...(rel ? [rel] : []));
    keepNow(); // edits not a version yet become one first: nothing is lost when the old one comes back
    const lost = await unkept(hub, history, from, rel);
    if (lost !== undefined) throw notKept(lost, history);
    const id = history.restore(from, rel);
    flushHistory(); // and the restore is committed before the page hears of it
    for (const f of hub.files()) index.update(f.path);
    return { id };
  },
  // a file another app draws: open it there on this hub (the app works in the hub), or copy it out. On an example
  // too: `paperboat app open` on the example's folder starts that app on it as the example, read-only with its
  // banner
  "POST /api/apps/open": async ({ body, hub }) => {
    const app = String(body.app),
      rel = String(body.path),
      copy = !!body.copy;
    if (!(await registryApps()).some((a) => a.name === app && a.installed))
      throw new HubError(say("malachite.msg.app-not-installed", { app }), 409);
    if (!fs.statSync(hub.resolve(rel)).isFile()) throw new HubError(say("malachite.msg.not-a-file", { path: rel }));
    let folder = hub.root,
      open = rel;
    if (copy) {
      folder = copyFolder(app);
      fs.mkdirSync(folder, { recursive: true });
      const ext = path.extname(rel),
        stem = path.basename(rel, ext);
      open = `${stem}${ext}`;
      for (let n = 2; fs.existsSync(path.join(folder, open)); n++) open = `${stem} (${n})${ext}`;
      fs.copyFileSync(hub.resolve(rel), path.join(folder, open), fs.constants.COPYFILE_EXCL);
      hub.log("file.copied", rel, { app, to: path.join(folder, open) });
    }
    const s = await paperboat(["app", "open", app, folder, "--no-open"]);
    return {
      url: `${s.url.replace(/\/?$/, "/")}?open=${encodeURIComponent(open)}`,
      folder: tilde(folder),
      file: open,
    };
  },
  "GET /api/tree": async ({ hub }) => withIcons(hub.shown(), readIcons(hub.root)),
  // the Views page's files, `.malachite/views/*.toml` and any still in `views/` with their text, and its own write: the
  // only one that may write in `.malachite/views/` (malachite#477)
  "GET /api/views": async ({ hub }) => ({ home: hub.viewsHome, files: hub.views() }),
  "PUT /api/view": async ({ body, q, hub }) => {
    hub.writeView(q("path"), String(body.text ?? ""));
    return {};
  },
  // a view's delete (to the hub's trash, restorable) and rename (its file too): the views' own, as the write is; the
  // windows are told so the one that shows the view follows it (malachite#480)
  "POST /api/view/trash": async ({ body, hub, emit }) => {
    const r = hub.trashView(String(body.path));
    emit({ type: "views", gone: r.path });
    return r;
  },
  "POST /api/view/rename": async ({ body, hub, emit }) => {
    hub.renameView(String(body.from), String(body.to), String(body.name ?? ""));
    emit({ type: "views", renamed: { from: String(body.from), to: String(body.to) } });
    return { path: String(body.to) };
  },
  // a folder's Set icon… or Reset icon (no icon) in Files: its line of .malachite/icons.toml (paperboat-ui#358)
  "POST /api/icon": async ({ body, hub }) => ({ icons: setIcon(hub, String(body.path), body.icon) }),
  "GET /api/index": async ({ index }) => index.list(),
  "GET /api/note": async ({ q, hub, sessions }) => {
    const p = q("path"),
      text = hub.read(p),
      n = parse(text, path.basename(p, ".md"));
    const id = typeof n.props.id === "string" ? n.props.id : p;
    const intact = n.props.hash ? `sha256:${bodyHash(n.body)}` === n.props.hash : undefined;
    return {
      path: p,
      text,
      props: n.props,
      body: n.body,
      title: n.title,
      cells: sessions.cells(p, n),
      sealed: !!n.props.sealed,
      intact,
      outputs: sessions.outputs(id),
    };
  },
  // `base`: the hash of the text the page's was made on; a file that moved on is a 409 with the text it holds now
  "PUT /api/note": async ({ body, q, hub, index }) => {
    try {
      hub.write(q("path"), String(body.text ?? ""), typeof body.base === "string" ? body.base : undefined);
    } catch (e) {
      if (e instanceof MovedOn) return new Reply(409, { error: e.message, id: e.id, text: e.text });
      throw e;
    }
    return { mtime: index.update(q("path"))?.mtime };
  },
  // a new note, file or folder says what it left (`expect`), so undoing it can tell whether it changed since;
  // From a template: an installed template's note, by name and file
  "POST /api/note": async ({ body, hub, index }) => {
    const t =
      body.template && typeof body.template === "object"
        ? templates.read(String(body.template.name), String(body.template.file))
        : undefined;
    const p = hub.create(String(body.dir ?? ""), String(body.title ?? "Untitled"), String(body.kind ?? "note"), t);
    index.update(p);
    return { path: p, expect: hub.stamp(p) };
  },
  "GET /api/templates": async () => {
    return await templates.shelf((a) => paperboat(a, undefined, 30_000)); // the picker: by package, each note's look
  },
  "POST /api/create": async ({ body, hub, index }) => {
    const made = hub.createFile(String(body.path));
    index.update(made.path);
    return { ...made, expect: hub.stamp(made.path) };
  },
  "POST /api/create/undo": async ({ body, hub, index }) => {
    const paths = (body.paths ?? []).map(String),
      dirs = (body.dirs ?? []).map(String);
    hub.uncreate(paths, dirs);
    index.apply([...paths, ...dirs]);
    return {};
  },
  "POST /api/folder": async ({ body, hub }) => {
    hub.mkdir(String(body.path));
    return { path: String(body.path), expect: hub.stamp(String(body.path)) };
  },
  // undo in Files: `expect` the stamp the step left, `undone` an undo or redo (the log says so);
  // a refusal is 404 (gone), 409 (in the way) or 410 (not in the trash any more), and nothing changes.
  // A move rewrites the links that named the file or folder (malachite#327): found before anything moves, written
  // after it. An undo or redo puts back the notes the move it takes back wrote, as they were (QA M2); a note changed
  // since has its links rewritten the other way round instead. A link that can't be written (a sealed note) leaves
  // the move as it is, and is named in the answer.
  "POST /api/move": async ({ body, hub, index }) => {
    const from = String(body.from),
      to = String(body.to),
      undone = body.undone === true,
      back = undone ? kept.get(hub)?.get(`${to}\n${from}`) : undefined; // what the move this takes back wrote
    let ahead = planLinks(hub, index, from, to, true);
    const r = hub.rename(from, to, body.expect, undone);
    const carried = [
      from,
      to,
      ...r.carried.moved.flatMap((m) => [m.from, m.to]),
      ...r.carried.copied.map((c) => c.path),
    ];
    index.apply(carried);
    const none: Plan = { files: [], links: 0, sealed: [], sealedLinks: 0 };
    let wrote: Rewritten[] = [],
      behind = none,
      restored = none;
    try {
      // an undo or redo: first the notes the move it takes back wrote, as they were; the rest as any move
      const put = back ? putBack(hub, back, (p) => (under(p, from) ? to + p.slice(from.length) : p)) : null,
        done = new Set(put?.files.map((f) => f.path));
      if (put) {
        wrote = put.files;
        restored = { ...none, files: put.files, links: put.files.reduce((n, f) => n + f.links, 0) };
        ahead = without(ahead, done);
      }
      wrote = [...wrote, ...writeLinks(hub, ahead)];
      if (undone) behind = without(planLinks(hub, index, from, to, false), done);
      wrote = [...wrote, ...writeLinks(hub, behind)];
    } catch (e) {
      // nothing is left half done: the notes written go back, and the file (with what it carried) returns
      for (const f of [...wrote].reverse())
        try {
          hub.write(f.path, f.before);
        } catch {
          /* said in the refusal */
        }
      for (const m of r.carried.moved)
        try {
          fs.renameSync(hub.resolve(m.to), hub.resolve(m.from));
        } catch {
          /* said in the refusal */
        }
      for (const c of r.carried.copied)
        try {
          fs.rmSync(hub.resolve(c.path));
        } catch {
          /* said in the refusal */
        }
      try {
        fs.renameSync(hub.resolve(to), hub.resolve(from));
      } catch {
        /* said in the refusal */
      }
      index.apply([...carried, ...wrote.map((f) => f.path)]);
      throw e;
    }
    index.apply(wrote.map((f) => f.path));
    keep(hub, `${from}\n${to}`, wrote);
    moveIcons(hub.root, from, to); // a folder's icon, and those under it, follow it
    return { ...r, links: rewritten([restored, ahead, behind]) };
  },
  /** What renaming `path` would rewrite now (its links, in how many notes, the sealed ones left), and the links
   *  that still name it by an old name (renamed outside Malachite). Without a path: the latter, for the whole hub. */
  "GET /api/link-impact": async ({ url, hub, index, history }) => {
    const p = url.searchParams.get("path"),
      stale = staleLinks(hub, index, history.renames()),
      plan = p ? planLinks(hub, index, p, p, true, true) : { files: [], links: 0, sealed: [], sealedLinks: 0 };
    return {
      links: plan.links,
      notes: plan.files.length,
      sealed: plan.sealed,
      stale: p ? stale.filter((s) => s.path === p) : stale,
    } satisfies LinkImpact;
  },
  /** Rewrite links to this note (malachite#327): the file is at `to` now, and links that still name `from` (as it
   *  was called before it was renamed outside Malachite) are written to name `to`. `undo` takes that back. `from`
   *  being there (409) or `to` gone (404) changes nothing. */
  "POST /api/rewrite-links": async ({ body, hub, index }) => {
    const from = String(body.from),
      to = String(body.to);
    hub.writable(from, to);
    if (!fs.existsSync(hub.resolve(to)))
      throw new HubError(say("malachite.msg.file-gone", { error: `${to} isn't there now` }), 404);
    if (fs.existsSync(hub.resolve(from)))
      throw new HubError(say("malachite.msg.file-in-the-way", { error: `${from} is there now` }), 409);
    // the file is at `to`: links that still name `from` are written to name it; `undo` puts the notes back as they
    // were (QA M2), and a redo puts its rewrite back; a note changed since is rewritten instead
    const undo = body.undo === true,
      key = (u: boolean) => `links\n${u ? `${to}\n${from}` : `${from}\n${to}`}`,
      back = kept.get(hub)?.get(key(!undo)),
      put = back ? putBack(hub, back, (p) => p) : { files: [] },
      done = new Set(put.files.map((f) => f.path));
    let plan: Plan = { files: [], links: 0, sealed: [], sealedLinks: 0 };
    try {
      plan = without(undo ? planLinks(hub, index, to, from, true) : planLinks(hub, index, from, to, false), done);
      plan = { ...plan, files: [...put.files, ...writeLinks(hub, plan)] };
    } catch (e) {
      for (const f of [...put.files].reverse())
        try {
          hub.write(f.path, f.before);
        } catch {
          /* said in the refusal */
        }
      index.apply(put.files.map((f) => f.path));
      throw e;
    }
    plan.links = plan.files.reduce((n, f) => n + f.links, 0);
    index.apply(plan.files.map((f) => f.path));
    keep(hub, key(undo), plan.files);
    return { links: rewritten([plan]) };
  },
  "POST /api/trash": async ({ body, hub, index }) => {
    const prune = Array.isArray(body.prune) ? body.prune.map(String) : [];
    const r = hub.trash(String(body.path), body.expect, prune, body.undone === true);
    index.apply([r.path, ...prune]);
    return r;
  },
  "GET /api/trash": async ({ hub }) => hub.trashed(),
  "POST /api/trash/restore": async ({ body, hub, index }) => {
    const p = hub.restore(String(body.id), body.undone === true, typeof body.to === "string" ? body.to : undefined);
    index.apply([p]);
    return { path: p, expect: hub.stamp(p) };
  },
  "POST /api/trash/delete": async ({ body, hub }) => {
    hub.purge(String(body.id));
    forgetIcons(hub);
    return {};
  },
  "POST /api/trash/empty": async ({ hub }) => {
    hub.purge();
    forgetIcons(hub);
    return {};
  },
  "POST /api/prop": async ({ body, hub, index }) => {
    hub.setProp(String(body.path), String(body.key), String(body.value ?? ""));
    index.update(String(body.path));
    return {};
  },
  "POST /api/seal": async ({ body, hub, index }) => {
    hub.seal(String(body.path));
    index.update(String(body.path));
    return {};
  },
  "GET /api/links": async ({ q, hub, index }) => {
    const p = q("path");
    return {
      links: index.links(p),
      backlinks: index.backlinkCounts(p).map(({ path: b, count }) => ({
        path: b,
        count,
        title: index.items.get(b)?.title ?? b,
        context: index.context(b, p),
      })),
      history: hub.events(20, p),
    };
  },
  "POST /api/reveal": async ({ body, hub }) => {
    // the folder in the OS file manager (this server runs on the user's machine)
    const abs = hub.resolve(String(body.path)),
      dir = fs.statSync(abs).isDirectory() ? abs : path.dirname(abs);
    reveal(dir); // the kit's: without the session's tag, so its stop leaves the file manager alone
    return {};
  },
  "GET /api/log": async ({ url, hub }) => hub.events(Number(url.searchParams.get("limit") ?? 200)),
  "GET /api/raw": async ({ q, req, res, hub }) => {
    const abs = hub.resolve(q("path"));
    stream(
      res,
      abs,
      {
        "content-type": TYPES[path.extname(abs).toLowerCase()] ?? "application/octet-stream",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      },
      req.headers.range,
    );
    return ANSWERED;
  },
  "GET /api/station": async ({ q, hub }) => {
    // a .pst a note embeds: what it holds, and the hub's flows on it
    const p = q("path"),
      abs = hub.resolve(p);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile())
      throw new HubError(say("malachite.msg.file-not-found", { path: p }), 404);
    let info: StationInfo;
    try {
      info = stationInfo(abs);
    } catch (e) {
      throw new HubError(say("malachite.msg.bad-request", { why: (e as Error).message }), 422);
    }
    const flows = hub
      .files()
      .filter((e) => e.path.endsWith(".psf") && (e.size ?? 0) < 1 << 20 && flowStation(hub.read(e.path)) === info.name)
      .map((e) => e.path);
    return { ...info, flows };
  },
};
