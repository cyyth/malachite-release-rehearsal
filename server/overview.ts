// Read-only overview of a hub's own files: category counts, total bytes, and recent modifications in one pass. Never a
// file Malachite itself marks as minor (NOT_IMPORTANT: lock files, build folders, a station's settings…), nor one under
// a dependency folder (the note index leaves them out too). The server answers from its note index, which holds every
// file with its time and size and follows the files as they change, so a request reads no disk; `hub show` has no
// index and walks the hub once.
import type { Hub } from "./hub.ts";
import { dependency } from "./noteIndex.ts";

export type HubFileCategory = "notes" | "models" | "runs" | "media" | "others";

export type HubFileCounts = {
  notes: number;
  models: number;
  runs: number;
  media: number;
  others: number;
};

export type HubRecentFile = {
  path: string;
  category: HubFileCategory;
  modifiedAt: string;
  size: number;
};

/** What a hub shows as its own totals, as `hub show` and the Launcher's totals line always had them: `notes` the .md
 *  files, `runs` the distinct folders under `runs/`, `models` the .mo, .psf and .pst files; `files` and `bytes` the
 *  overview's. (Not the five categories: those are `fileTypes`, and a run folder of 30 files is one run here.) */
export type HubHolds = {
  notes: number;
  runs: number;
  models: number;
  files: number;
  bytes: number;
};

/** A file as the index or a walk gives it. */
export type CountedFile = { path: string; size?: number; mtime?: number; minor?: boolean };

export type HubOverview = {
  hubId: string;
  files: number;
  bytes: number;
  fileTypes: HubFileCounts;
  recent: HubRecentFile[];
};

// Keep in sync with IMAGE_EXTS, VIDEO_EXTS, AUDIO_EXTS in @paperboatlab/ui src/icons/fileTypes.ts (the server runs
// without a bundle, so it cannot import the kit's .ts/.tsx entry; test/overview.test.ts checks parity).
export const IMAGE_EXTS: ReadonlySet<string> = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "bmp"]);
export const VIDEO_EXTS: ReadonlySet<string> = new Set(["mp4", "m4v", "webm", "mov", "ogv"]);
export const AUDIO_EXTS: ReadonlySet<string> = new Set(["mp3", "m4a", "wav", "ogg", "oga", "flac"]);
export const MEDIA_EXTS: ReadonlySet<string> = new Set([...IMAGE_EXTS, ...VIDEO_EXTS, ...AUDIO_EXTS]);

const MODEL_EXTS: ReadonlySet<string> = new Set(["mo", "psf", "pst", "pss"]);
const IN_RUNS_DIR = /(?:^|\/)runs\/.+/i;
const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

/** Lower-case extension from the last path segment (dotfiles like `.gitignore` have none), matching the kit's extOf. */
function extOf(relPath: string): string {
  const name = relPath.slice(Math.max(relPath.lastIndexOf("/"), relPath.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Mutually-exclusive 5-category classification for a hub-relative POSIX path (case-insensitive). */
export function classifyHubFile(relPath: string): HubFileCategory {
  const norm = relPath.replace(/\\/g, "/");
  const ext = extOf(norm);
  if (IN_RUNS_DIR.test(norm) || ext === "pbr") return "runs";
  if (ext === "md") return "notes";
  if (MODEL_EXTS.has(ext)) return "models";
  if (MEDIA_EXTS.has(ext)) return "media";
  return "others";
}

/** A file dated after this many ms past the server's clock says nothing about when it changed (a clock set wrong, an
 *  archive made with future times): it is counted but never listed as recent, so it cannot sit first for good. Up to
 *  an hour ahead is clock skew between two computers sharing the hub, and is listed as it is. */
const FUTURE_MS = 60 * 60 * 1000;
/** The latest and earliest time a JavaScript Date holds. */
const DATE_MAX = 8.64e15;

function clampLimit(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(raw)));
}

/** Newest first, then by path (ascending, so a tie is always in the same order). */
const newer = (a: { path: string; mtime: number }, b: { path: string; mtime: number }) =>
  a.mtime !== b.mtime ? a.mtime > b.mtime : a.path < b.path;

/** The overview and the totals of `files`, in one pass. Minor files are not counted. A file whose time is no date
 *  (NaN, past what a Date holds) or is in the future is counted but not listed as recent. Only the `limit` newest are
 *  kept while it goes, so 60 000 files cost no sort. */
export function summarize(
  hubId: string,
  files: Iterable<CountedFile>,
  opts: { limit?: number; now?: number } = {},
): { overview: HubOverview; holds: HubHolds } {
  const limit = clampLimit(opts.limit);
  const latest = (opts.now ?? Date.now()) + FUTURE_MS;
  const fileTypes: HubFileCounts = { notes: 0, models: 0, runs: 0, media: 0, others: 0 };
  const holds = { notes: 0, models: 0 };
  const runFolders = new Set<string>();
  const top: Array<{ path: string; category: HubFileCategory; mtime: number; size: number }> = [];
  let count = 0;
  let bytes = 0;

  for (const f of files) {
    if (f.minor) continue;
    const size = f.size ?? 0;
    const category = classifyHubFile(f.path);
    count += 1;
    bytes += size;
    fileTypes[category] += 1;
    if (f.path.endsWith(".md")) holds.notes += 1;
    if (/\.(mo|psf|pst)$/.test(f.path)) holds.models += 1;
    if (f.path.startsWith("runs/")) runFolders.add(f.path.split("/")[1]);
    const mtime = f.mtime;
    if (mtime === undefined || !Number.isFinite(mtime) || Math.abs(mtime) > DATE_MAX || mtime > latest) continue;
    const row = { path: f.path, category, mtime, size };
    if (top.length === limit && !newer(row, top[top.length - 1])) continue;
    let lo = 0;
    let hi = top.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newer(top[mid], row)) lo = mid + 1;
      else hi = mid;
    }
    top.splice(lo, 0, row);
    if (top.length > limit) top.pop();
  }

  return {
    overview: {
      hubId,
      files: count,
      bytes,
      fileTypes,
      recent: top.map((e) => ({
        path: e.path,
        category: e.category,
        modifiedAt: new Date(e.mtime).toISOString(),
        size: e.size,
      })),
    },
    holds: { notes: holds.notes, runs: runFolders.size, models: holds.models, files: count, bytes },
  };
}

/** The hub's overview and totals. `items`: the files the server's note index holds (no disk is read); without them the
 *  hub is walked once, a folder that can't be read left out. */
export function summaryOf(hub: Hub, opts: { limit?: number; now?: number; items?: Iterable<CountedFile> } = {}) {
  return summarize(hub.id, opts.items ?? hub.files("", dependency, true), opts);
}

export const overviewOf = (hub: Hub, opts: { limit?: number; now?: number; items?: Iterable<CountedFile> } = {}) =>
  summaryOf(hub, opts).overview;
