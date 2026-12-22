// The site export's check (`paperboat hub site … --check`): the docs' warnings-as-errors, what Sphinx's -W,
// pbcheck.py and --check-links failed before the docs moved to hubs. Every problem is listed, an error or a warning:
// - a link or an embed in a page that names no file of the hub (the renderer says which, as it draws the page);
// - the contents' checks (shared/reader/contents.ts): a toctree line naming no note, a note in two toctrees, a cycle,
//   no start note; a note of a folder in no toctree only warns (it is an Other page, which the owner allows);
// - the help ids: one of the hub's `export/help-ids.json` (the app's committed docs/export/) that no page documents
//   (a `kit.msg.*` id the app's messages file lists is a help page of the export itself; one it doesn't only warns: the
//   platform's guide documents the kit's messages), in every `export/**/help-ids.json`; one a page names that the file
//   lacks, one whose `id#heading` names a heading its page hasn't, one that isn't a help id's shape (it names a file,
//   help/<id>.html);
// - a note or file of the hub at a path the export writes a file at (`help/<id>.html`, `reader/contents.json`): a note
//   named `help` or `reader`, or a folder of either name, is none;
// - a `reference` block naming no kind, a file the hub hasn't, or a file of another schema (the renderer says which);
// - a link into another guide (`pb:<guide>/<page>#<heading>`): a guide the site hasn't (nor `--guides`) fails; with
//   that guide's export given (`--guides`, server/guides.ts), a page or a heading it hasn't fails; without, it warns, and
//   says when the build has no address for the guide, so the link is shown as text (a link into the hub's own guide, the
//   hub name's first word or the platform's, is a link to the page, checked as any link);
// - what reader.toml's `hidden` leaves out: an entry that matches no file of the hub, and a link or toctree line of a
//   shown page to a note it hides, only warn;
// - pictures, as pbcheck.py checked screenshots: a `-light` picture without its `-dark` twin, or the reverse
//   (shared/reader/pairs.ts), and a picture in the hub's `shots/` folder that no page shows.
import fs from "node:fs";
import path from "node:path";
import { pageId, slug } from "../shared/reader/book.ts";
import { problemText, type Contents } from "../shared/reader/contents.ts";
import { hiddenUnused } from "../shared/reader/hidden.ts";
import { twinOf } from "../shared/reader/pairs.ts";
import { guideBase, guideLink, knownGuide } from "../shared/reader/guides.ts";
import { readExport, type GuideExport, type SiteGuides } from "./guides.ts";
import type { Hub } from "./hub.ts";
import { parse } from "./note.ts";
import { TYPES } from "./responses.ts";

export type SiteProblem = {
  level: "error" | "warning";
  kind: string;
  /** The note it is in (a hub path), or the file or folder it is about. */
  note?: string;
  /** Its line in the note's file (from 0), when the check knows it. */
  line?: number;
  message: string;
};

/** What the renderer said of a page's links (`ReaderHub.miss`). */
/** A link from the page `from` to a heading of the exported page `page` (`target` as the note wrote it). */
export type HeadingLink = { from: string; page: string; heading: string; target: string };
export type Miss = { from: string; target: string; kind: "link" | "embed" | "guide" | "reference"; why?: string };

/** A help id a `reference messages` block gives a section of the note (its heading's id). */
export type Section = { id: string; note: string };

/** Where the hub keeps its screenshots (as Shots writes them): each one shown by a page. */
export const SHOTS = "shots/";
/** The hub's reader settings, where a warning of `hidden` points. */
const READER_FILE = ".paperboat/reader.toml";

/** Where the hub lists the app's help ids: the app's docs/export/help-ids.json, the hub being its docs/. */
export const HELP_IDS = "export/help-ids.json";

/** What a help id looks like, as the kit's HELP_ID (`<app>.<kind>.<name>`) but any kind: it names a file of the
 *  export, `help/<id>.html`, so it is letters, digits, `-` and dots, and nothing else. */
export const HELP_NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;

/** Each help id a page claims in its front matter (`help:`, an id or `id#heading`), in order, with its note. */
export function helpClaims(hub: Hub, pages: string[]): { id: string; note: string; heading?: string }[] {
  const out: { id: string; note: string; heading?: string }[] = [];
  for (const rel of pages) {
    let help: unknown;
    try {
      help = parse(hub.read(rel)).props.help;
    } catch {
      continue;
    }
    for (const h of Array.isArray(help) ? help : typeof help === "string" ? [help] : []) {
      if (typeof h !== "string" || !h.trim()) continue;
      const [id, heading] = h.trim().split(/#(.*)/s);
      out.push({ id: id.trim(), note: rel, ...(heading?.trim() ? { heading: heading.trim() } : {}) });
    }
  }
  return out;
}

/** One id of help-ids.json, with the words the app shows for it. */
export type HelpIdEntry = { id: string; title?: string };

/** Every help-ids.json of the hub's export/ folder (the app's own `export/help-ids.json`, and the Launcher's and the
 *  CLI's, `export/<name>/help-ids.json`), as hub paths, `export/help-ids.json` first. */
export function helpIdFiles(hub: Hub): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(hub.resolve("export"), { recursive: true, encoding: "utf8" });
  } catch {
    return [];
  }
  return names
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f === "help-ids.json" || f.endsWith("/help-ids.json"))
    .map((f) => `export/${f}`)
    .sort((a, b) => (a === HELP_IDS ? -1 : b === HELP_IDS ? 1 : a.localeCompare(b)));
}

/** The ids of the hub's help-ids.json files (all of them: export/help-ids.json, export/<name>/help-ids.json); null
 *  when the hub has none (a hub that isn't an app's docs). A file that can't be read says so, with its path. */
export function helpIdsFile(hub: Hub): { ids: HelpIdEntry[] } | { bad: string; file: string } | null {
  const files = helpIdFiles(hub);
  if (!files.length) return null;
  const ids: HelpIdEntry[] = [],
    seen = new Set<string>();
  for (const file of files) {
    let j: { ids?: unknown };
    try {
      j = JSON.parse(fs.readFileSync(hub.resolve(file), "utf8"));
    } catch (e) {
      return { bad: (e as Error).message, file };
    }
    if (!Array.isArray(j?.ids)) return { bad: "it has no ids list", file };
    for (const x of j.ids as { id?: unknown; title?: unknown }[])
      if (typeof x?.id === "string" && !seen.has(x.id)) {
        seen.add(x.id);
        ids.push({ id: x.id, ...(typeof x.title === "string" ? { title: x.title } : {}) });
      }
  }
  return { ids };
}

/** The kit's messages the hub's export files give in full (`from: "kit"` in an an `export/…/messages.json`): each app's
 *  catalogue lists the kit messages it shows with their words, so the app's docs can say them with no network. */
export function kitMessages(hub: Hub): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  let names: string[] = [];
  try {
    names = fs.readdirSync(hub.resolve("export"), { recursive: true, encoding: "utf8" });
  } catch {
    return out;
  }
  for (const f of names.map((n) => n.split(path.sep).join("/")).sort()) {
    if (f !== "messages.json" && !f.endsWith("/messages.json")) continue;
    try {
      const j = JSON.parse(fs.readFileSync(hub.resolve(`export/${f}`), "utf8"));
      for (const m of Array.isArray(j?.messages) ? j.messages : [])
        if (m && typeof m.id === "string" && m.from === "kit" && !out.has(m.id)) out.set(m.id, { ...m, from: "page" });
    } catch {
      /* not readable: the check says so for help-ids.json; a messages file is the reference block's to report */
    }
  }
  return out;
}

/** Every problem of an export: `pages` the exported notes, `misses` what the renderer said of their links, `headings`
 *  each page's heading ids. Errors first, then warnings, each in the order found. */
export function checkSite(o: {
  hub: Hub;
  files: string[]; // every file of the hub's index, as hub paths
  contents: Contents;
  pages: string[];
  misses: Miss[];
  /** The paths two files of the export would take. */
  collisions?: string[];
  headings: Map<string, Set<string>>;
  /** The pages' links to another page's heading. */
  toHeadings?: HeadingLink[];
  /** The files the pages show (a picture of a pair shows its twin too). */
  shown: Set<string>;
  /** The help ids of the pages' reference blocks' message sections. */
  sections?: Section[];
  /** The other guides, and their exports to check `pb:` links against (`--guides`). */
  guides?: SiteGuides;
  /** reader.toml's `hidden`, and the links of the shown pages to the notes it leaves out (malachite#519). */
  hidden?: string[];
  hiddenLinks?: { from: string; target: string }[];
}): SiteProblem[] {
  const out: SiteProblem[] = [];
  const err = (p: Omit<SiteProblem, "level">) => out.push({ level: "error", ...p });
  const warn = (p: Omit<SiteProblem, "level">) => out.push({ level: "warning", ...p });

  // two files of the export at one path: a note or a file of the hub and a file the export writes (a note named
  // help/rig.page.start, or a file reader/contents.json); a note named reader or help is no such file (reader.html)
  for (const rel of new Set(o.collisions ?? []))
    err({
      kind: "export-collision",
      note: rel,
      message: "the export writes a file at this path and so does a note or file of the hub; rename the note or file",
    });

  // links into other guides: to a guide the site has, and with its export given, to a page and a heading it has
  const exports = new Map<string, GuideExport | { bad: string }>();
  const guide = (m: Miss) => {
    const l = guideLink(m.target);
    const at = { note: m.from };
    if (!l)
      return err({
        kind: "guide-link-bad",
        ...at,
        message: `${m.target}: not a link into a guide (pb:<guide>/<page>)`,
      });
    if (!knownGuide(l.guide, o.guides))
      return err({ kind: "guide-unknown", ...at, message: `${m.target}: no guide ${l.guide} on the site` });
    const folder = o.guides?.exports?.[l.guide];
    if (!folder)
      return warn(
        guideBase(l.guide, o.guides) === null
          ? {
              kind: "guide-link-unplaced",
              ...at,
              message: `${m.target}: no address for the ${l.guide} guide (--guides gives it, --unreleased makes it next/), so the link is shown as text`,
            }
          : {
              kind: "guide-link",
              ...at,
              message: `${m.target}: a link into another guide, not checked without that guide's export`,
            },
      );
    if (!exports.has(l.guide)) {
      const x = readExport(folder);
      exports.set(l.guide, x);
      if ("bad" in x)
        err({ kind: "guide-export", note: folder, message: `the ${l.guide} guide's export can't be read: ${x.bad}` });
    }
    const x = exports.get(l.guide)!;
    if ("bad" in x) return;
    if (!x.pages.has(l.page))
      return err({ kind: "guide-page", ...at, message: `${m.target}: the ${l.guide} guide has no page ${l.page}` });
    if (l.heading && !x.headings.get(l.page)?.has(l.heading))
      err({
        kind: "guide-heading",
        ...at,
        message: `${m.target}: ${l.guide}'s page ${l.page || "(its start)"} has no heading #${l.heading}`,
      });
  };

  // links and embeds to nothing; links into other guides
  const said = new Set<string>();
  for (const m of o.misses) {
    const key = `${m.kind}\0${m.from}\0${m.target}`;
    if (said.has(key)) continue;
    said.add(key);
    if (m.kind === "reference") err({ kind: "reference", note: m.from, message: `${m.target}: ${m.why}` });
    else if (m.kind === "guide") guide(m);
    else
      err({
        kind: m.kind === "embed" ? "embed-to-nothing" : "link-to-nothing",
        note: m.from,
        message: `${m.target}: ${m.kind === "embed" ? "an embed of" : "a link to"} no file of the hub`,
      });
  }

  // what the hub hides (reader.toml): an entry that matches no file of the hub, and a link from a shown page to a note
  // it leaves out, which has no page to go to
  for (const e of hiddenUnused(o.hidden ?? [], o.files))
    warn({ kind: "hidden-unused", note: READER_FILE, message: `hidden: ${e} matches no file of the hub` });
  for (const l of o.hiddenLinks ?? []) {
    const key = `hidden\0${l.from}\0${l.target}`;
    if (said.has(key)) continue;
    said.add(key);
    warn({
      kind: "link-to-hidden",
      note: l.from,
      message: `${l.target}: a link to a note the reader hides: it has no page`,
    });
  }

  // links to a heading: one the page has
  for (const l of o.toHeadings ?? []) {
    const key = `heading\0${l.from}\0${l.target}`;
    if (said.has(key) || o.headings.get(l.page)?.has(l.heading)) continue;
    said.add(key);
    err({ kind: "link-to-heading", note: l.from, message: `${l.target}: ${l.page} has no heading #${l.heading}` });
  }

  // the contents (a problem's line is in the note's body: made the file's)
  const above = (note: string) => {
    try {
      const text = o.hub.read(note);
      return text.slice(0, text.length - parse(text).body.length).split("\n").length - 1;
    } catch {
      return 0;
    }
  };
  for (const p of o.contents.problems)
    (p.kind === "not-listed" || p.kind === "lists-hidden" ? warn : err)({
      kind: p.kind,
      note: p.note,
      ...("line" in p ? { line: p.line + above(p.note) } : {}),
      message: problemText(p),
    });

  // the help ids
  const claims = helpClaims(o.hub, o.pages);
  for (const c of claims)
    if (!HELP_NAME.test(c.id))
      err({
        kind: "help-id-name",
        note: c.note,
        message: `help ${c.id}: not a help id (<app>.<kind>.<name>, as help/<id>.html names it)`,
      });
    else if (c.heading && !o.headings.get(c.note)?.has(slug(c.heading)))
      err({
        kind: "help-heading",
        note: c.note,
        message: `help ${c.id}#${c.heading}: ${pageId(c.note)} has no heading “${c.heading}”`,
      });
  claims.push(...(o.sections ?? []));
  const file = helpIdsFile(o.hub);
  if (file && "bad" in file) err({ kind: "help-ids-file", note: file.file, message: `${file.file}: ${file.bad}` });
  else if (file) {
    const found = helpIdFiles(o.hub),
      names = found.length === 1 ? found[0] : "export/**/help-ids.json";
    const kits = kitMessages(o.hub);
    const listed = new Set(file.ids.map((e) => e.id)),
      claimed = new Set(claims.map((c) => c.id));
    for (const c of claims)
      if (!listed.has(c.id))
        err({ kind: "help-id-unknown", note: c.note, message: `help ${c.id}: ${names} has no such id` });
    for (const { id } of file.ids) {
      if (claimed.has(id)) continue;
      const kit = id.startsWith("kit.msg.");
      if (kit && kits.has(id)) continue; // the export's own help page says it, from the app's messages file
      (kit ? warn : err)({
        kind: "help-id-undocumented",
        note: HELP_IDS,
        message: `help ${id}: no page documents it${kit ? " (the platform's guide documents the kit's messages)" : ""}`,
      });
    }
  }
  // pictures: each of a pair with its twin; each screenshot shown
  const files = new Set(o.files);
  for (const f of o.files) {
    if (!TYPES[path.posix.extname(f).toLowerCase()]?.startsWith("image/")) continue;
    const twin = twinOf(f);
    if (twin && !files.has(twin))
      err({ kind: "picture-twin", note: f, message: `no ${twin} beside it, its twin in the other theme` });
    if (f.startsWith(SHOTS) && !o.shown.has(f))
      err({ kind: "shot-not-shown", note: f, message: "a screenshot no page shows" });
  }
  return [...out.filter((p) => p.level === "error"), ...out.filter((p) => p.level === "warning")];
}

/** A problem as the CLI says it: `error: stations/index.md:7: …`. */
export const problemLine = (p: SiteProblem) =>
  `${p.level}: ${p.note ? `${p.note}${p.line !== undefined ? `:${p.line + 1}` : ""}: ` : ""}${p.message}`;
