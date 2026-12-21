// Read-only overview of a hub's visible files: category counts, total bytes, and recent modifications in one pass
// over Hub.files() (no extra stat calls, no disk writes).
import type { Hub } from "./hub.ts";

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

function clampLimit(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(raw)));
}

/** Single-pass hub overview built solely from `hub.files()` (open the hub with `{ readOnly: true }` to avoid writes). */
export function overviewOf(hub: Hub, opts: { limit?: number } = {}): HubOverview {
  const limit = clampLimit(opts.limit);
  const fileTypes: HubFileCounts = { notes: 0, models: 0, runs: 0, media: 0, others: 0 };
  const entries: Array<{ path: string; category: HubFileCategory; mtime: number; size: number }> = [];
  let bytes = 0;

  for (const entry of hub.files()) {
    const size = entry.size ?? 0;
    const mtime = entry.mtime ?? 0;
    const category = classifyHubFile(entry.path);
    fileTypes[category] += 1;
    bytes += size;
    entries.push({ path: entry.path, category, mtime, size });
  }

  entries.sort((a, b) => (b.mtime !== a.mtime ? b.mtime - a.mtime : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const recent: HubRecentFile[] = entries.slice(0, limit).map((e) => ({
    path: e.path,
    category: e.category,
    modifiedAt: new Date(e.mtime).toISOString(),
    size: e.size,
  }));

  return {
    hubId: hub.id,
    files: entries.length,
    bytes,
    fileTypes,
    recent,
  };
}
