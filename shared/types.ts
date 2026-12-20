// What the server sends the page: the types of its answers, declared once. The server's modules build these values
// and client/api.ts types its calls with them.
import type { Props } from "./frontmatter.ts";
import type { Lang } from "./langs.ts";
import type { Said } from "./messages.ts";

export type { Lang, Props };

/** Someone in the hub, as a window is told: one for each person in each note. Filled for the note the window shows
 *  (`here`), outlined for another (`away`), dashed without a connection (`lost`); `note`: the one they have open;
 *  `since`: when a lost person's connection went. */
export type Presence = {
  actor?: string;
  name: string;
  color: number;
  state: "here" | "away" | "lost";
  note?: string;
  since?: number;
};

/** A file or folder in the hub's tree. `minor`: not one of the user's own files (`Hub.minor`): All files shows it,
 *  Important files leaves it out. */
export type Entry = {
  path: string;
  name: string;
  kind: "dir" | "file";
  size?: number;
  mtime?: number;
  minor?: true;
  /** A folder's own icon, an emoji (`.malachite/icons.toml`, paperboat-ui#358). */
  icon?: string;
  children?: Entry[];
};

/** A file in the index. */
export type Item = {
  path: string;
  name: string; // the file name without .md
  type: string; // the extension: md, pst, mo, jl, mx, csv, …
  title: string;
  props: Props;
  tags: string[];
  sections?: string[]; // heading targets for the note and embed pickers
  links: string[]; // as written: [[name]]
  linkOccurrences?: string[]; // parsed occurrences; `links` remains unique for outgoing-link consumers
  mdLinks?: string[]; // a note's Markdown link and image paths, decoded, from its folder (`mdTarget` finds the file)
  mdLinkOccurrences?: string[]; // parsed occurrences; `mdLinks` remains unique for outgoing-link consumers
  cells: number;
  mtime: number;
  size: number; // bytes
  minor?: true; // not one of the user's own files (Hub.minor): Search leaves it out in Important files
  diagrams?: string[]; // a note's: the .diagram.svg files its image lines show (hub paths), so Search finds their labels
  labels?: string[]; // a .diagram.svg's: the text of its shapes and arrows
};

/** What a rename or move rewrote: the notes whose `[[…]]`, `![[…]]`, toctree and Markdown links now name the file where it
 *  is, how many links that was, and the sealed notes left as they are (their links still name the old place) with how
 *  many links they hold. */
export type LinksRewritten = { notes: string[]; links: number; sealed: string[]; sealedLinks: number };

/** Links that still name a file by a name it had before it was renamed outside Malachite: `path` is where the file
 *  is now, `from` the old path, and how many links in how many notes `POST /api/rewrite-links` would rewrite. */
export type StaleLinks = { path: string; from: string; links: number; notes: number };

/** `GET /api/link-impact`: what renaming `path` would rewrite now (nothing without one), and the stale links that
 *  name it by an old name (for the whole hub without a path). */
export type LinkImpact = { links: number; notes: number; sealed: string[]; stale: StaleLinks[] };

/** A cell of a note. `file`: a run card, a `.jl` or `.py` file the note embeds (`![[models/step.jl]]`): its code is
 *  the file's, `mtime` when the file last changed; `big`: its size, when it is too big to run in a note (no code then). */
export type Cell = {
  lang: Lang;
  code: string;
  hash: string;
  line: number;
  file?: string;
  mtime?: number;
  big?: number;
};

/** One piece of a cell's output. */
export type Output =
  | { type: "stream"; name: string; text: string }
  | { type: "display"; data: Record<string, string> }
  | { type: "result"; data: Record<string, string> }
  | { type: "error"; error: { type?: string; message: string; traceback?: string } };

/** A cell's run. `file`: a run card's file (its outputs for an older text of the file are its stale result). */
export type Run = {
  note: string;
  hash: string;
  lang: Lang;
  file?: string;
  state: "queued" | "running" | "done" | "failed" | "skipped";
  ran?: string;
  ms?: number;
  outputs: Output[];
  runtime?: { name: string; version: string; backend: string; digest?: string; verified?: string };
};

/** Something in the hub's trash. */
export type Trashed = { id: string; path: string; kind: "file" | "folder"; time: string; actor: string };

/** What a station package (.pst) holds. `graph`: its starter flow (descriptor.toml `[graph]`) as written; the page
 *  checks it with the kit's `graphProblem`. */
export type StationInfo = {
  name: string;
  version?: string;
  language?: string;
  objects: { id: string; type: string }[];
  toolkits: string[];
  graph?: unknown;
};

/** A package made from hub files: where it was written, and that folder as the page shows it. */
export type Made = { name: string; version: string; folder: string; shown: string };

/** A key of `.malachite/reader.toml`, how Malachite reader shows the hub. */
export type ReaderKey = "title" | "icon" | "start" | "other_pages" | "margin" | "on_this_page" | "hidden";
/** The hub's reader settings (`GET /api/reader/conf`, server/readerConf.ts). */
export type ReaderConf = {
  /** The bar's name: the hub's own, else "Malachite reader". */
  title: string;
  /** The hub names itself (`title` set): its name and icon take the lockup's place, and the well goes. */
  own: boolean;
  /** The bar's icon, a square picture in the hub by its path; null: Malachite's mark. */
  icon: string | null;
  /** The index tree's root note; the first note by path when `start` isn't one ("" in a hub with no note). */
  start: string;
  /** The notes in no toctree: listed apart under Other pages, or hidden. */
  other_pages: "listed" | "hidden";
  /** The note column's margin (malachite#397): "zen", "normal" (the default) or "fill"; anything else reads as
   *  "normal". */
  margin: "zen" | "normal" | "fill";
  /** What a page opens with at the right (malachite#440): On this page "shown" (the default) or "hidden"; the
   *  viewer's own choice, kept in the browser, wins. */
  on_this_page: "shown" | "hidden";
  /** The folders, files and globs the reader and the export leave out (malachite#519): hub paths from reader.toml's
   *  `hidden` list, `./` and a closing `/` left off; an entry that is no path (empty, absolute, climbing out) is left out
   *  and `wrong` says so. */
  hidden: string[];
  /** The hub is the platform guide (`platform = true`, written by hand; off unless it says so): its `reference
   *  messages` blocks draw the kit's messages, and a `pb:paperboat/…` link in it is a link inside it. */
  platform: boolean;
  /** Each key as reader.toml writes it, "" when it isn't there: Settings › Hub › Reader's rows. */
  written: Record<ReaderKey, string>;
  /** A key that reads as its default, and why (the pane says so). */
  wrong: Partial<Record<ReaderKey, Said>>;
};

/** A file that differs between a version and the hub's files now, with its lines added and removed (0 and 0 when
 *  it is not text). */
export type VersionDiffFile = {
  path: string;
  status: "added" | "modified" | "deleted";
  added: number;
  removed: number;
};
/** `GET /api/version-diff`: what changed since a version, and the text of one changed file on both sides (null:
 *  not there, or not text). With a folder or no path, the first changed file that is text. */
export type VersionDiffResponse = {
  id: string;
  path: string;
  before: string | null;
  after: string | null;
  files: VersionDiffFile[];
};

/** A view file (the Views page's, `.malachite/views/<name>.toml`, or `views/<name>.toml` where one is still): its
 *  hub-relative path, when it changed and its text. */
export type ViewFile = { path: string; mtime: number; text: string };
