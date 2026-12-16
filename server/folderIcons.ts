// A hub's folder icons (paperboat-ui#358): `.malachite/icons.toml`, one line a folder, its path from the hub's root
// to its emoji (`"Literature" = "📚"`), set from a folder's Set icon… in Files and drawn by the kit's tree
// (`FileEntry.icon`). Emoji only: nothing to go missing, nothing to tint in dark. A move rewrites a folder's key and
// those under it; a folder deleted for good (out of the trash) loses its line, one in the trash keeps it, so Undo and
// Restore bring the icon back. Plain text, so it is versioned and syncs with the hub (history.ts keeps it).
import fs from "node:fs";
import path from "node:path";
import { checkWritable, removeWithin, WriteError, writeWhole } from "@paperboatlab/ui/write-server";
import { type Hub, HubError } from "./hub.ts";
import { say } from "../shared/messages.ts";
import type { Entry } from "../shared/types.ts";

export const iconsFile = (root: string) => path.join(root, ".malachite", "icons.toml");
const HEAD =
  "# This hub's folder icons: a folder's path from the hub's root, then its emoji. Set from Files › Set icon….";
const KEY = /^\s*("(?:[^"\\\n]|\\.)*"|[A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\\n]|\\.)*")\s*(?:#.*)?$/;

/** Whether a value is one emoji (or a short run of them), as the kit's picker gives: never words, never a path. */
export const isEmoji = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length > 0 &&
  s.length <= 16 &&
  /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|\u20e3)+$/u.test(s) &&
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s);

/** The icons a file's text names: each `"path" = "emoji"` line; a line that isn't one, or a value that isn't an emoji, is
 *  passed over. */
export function parseIcons(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = KEY.exec(line);
    if (!m) continue;
    try {
      const k = m[1].startsWith('"') ? JSON.parse(m[1]) : m[1],
        v = JSON.parse(m[2]);
      if (typeof k === "string" && k && isEmoji(v)) out[k] = v;
    } catch {
      /* not a string JSON reads the same way: passed over */
    }
  }
  return out;
}

/** The file's text for these icons: the head, then a line each, by path. */
export const iconsText = (icons: Record<string, string>) =>
  `${[
    HEAD,
    ...Object.keys(icons)
      .sort()
      .map((k) => `${JSON.stringify(k)} = ${JSON.stringify(icons[k])}`),
  ].join("\n")}\n`;

/** The hub's icons; none when it has no file (or it can't be read). */
export function readIcons(root: string): Record<string, string> {
  try {
    return parseIcons(fs.readFileSync(iconsFile(root), "utf8"));
  } catch {
    return {};
  }
}

/** Writes the icons (whole, then in place); with none left the file goes. */
function writeIcons(root: string, icons: Record<string, string>) {
  const file = iconsFile(root);
  if (Object.keys(icons).length) return writeWhole(file, iconsText(icons), { within: root });
  checkWritable(file);
  removeWithin(root, file);
}

/** `writeIcons` after a move or a delete, which is done by then: icons that may not be written are left, not said as
 *  the step's failure. */
function followIcons(root: string, icons: Record<string, string>) {
  try {
    writeIcons(root, icons);
  } catch (e) {
    if (!(e instanceof WriteError && e.reason === "link")) throw e;
    console.error(`malachite: folder icons not saved: ${e.message}`);
  }
}

/** Set icon… (an emoji) or Reset icon (undefined) for a folder of the hub; the icons as they are now. */
export function setIcon(hub: Hub, folder: string, icon: unknown): Record<string, string> {
  hub.writable(folder);
  if (icon !== undefined && icon !== null && icon !== "" && !isEmoji(icon))
    throw new HubError(say("malachite.msg.not-an-emoji"));
  const abs = hub.resolve(folder),
    rel = hub.rel(abs);
  if (!rel || !fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory())
    throw new HubError(say("malachite.msg.file-gone", { error: `${folder} isn't a folder of the hub` }), 404);
  const icons = readIcons(hub.root),
    was = icons[rel];
  if (isEmoji(icon)) icons[rel] = icon;
  else delete icons[rel];
  if (was !== icons[rel]) {
    writeIcons(hub.root, icons);
    hub.log("folder.icon", rel, { from: was ?? "", to: icons[rel] ?? "" });
  }
  return icons;
}

/** A move `from` → `to`: the folder's key, and those of the folders under it, follow it. */
export function moveIcons(root: string, from: string, to: string) {
  const icons = readIcons(root);
  let moved = false;
  for (const k of Object.keys(icons))
    if (k === from || k.startsWith(`${from}/`)) {
      const v = icons[k];
      delete icons[k];
      icons[to + k.slice(from.length)] = v;
      moved = true;
    }
  if (moved) followIcons(root, icons);
}

/** After a folder is deleted for good: the lines of folders that aren't in the hub (nor in its trash) any more go. */
export function pruneIcons(root: string, kept: (rel: string) => boolean) {
  const icons = readIcons(root);
  const left = Object.fromEntries(Object.entries(icons).filter(([k]) => kept(k)));
  if (Object.keys(left).length !== Object.keys(icons).length) followIcons(root, left);
}

/** The tree's folders with their icons (`GET /api/tree`). */
export function withIcons(entries: Entry[], icons: Record<string, string>): Entry[] {
  if (!Object.keys(icons).length) return entries;
  const walk = (es: Entry[]): Entry[] =>
    es.map((e) =>
      e.kind === "dir"
        ? {
            ...e,
            ...(icons[e.path] ? { icon: icons[e.path] } : {}),
            ...(e.children ? { children: walk(e.children) } : {}),
          }
        : e,
    );
  return walk(entries);
}
