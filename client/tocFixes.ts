// The fixes for the hub's contents (malachite#378), from Files in contents order: a ghost row's menu (Create here, Pick
// the note it meant, Change the line, Remove the line, Show the line), a drag between rows (the toctree line moves) or
// onto a folder (the file moves and its line follows), and the prompts both ways between a rename and a toctree line.
// Each fix edits the index note's text through the API (its toctree lines, client/tocEdits.ts) and shows a toast with
// Undo, which puts the text back while nobody changed it since.
import type { Ask, MenuEntry, useToasts } from "@paperboatlab/ui";
import type { FileEntry } from "@paperboatlab/ui/files";
import type { RefObject } from "react";
import type { Contents } from "../shared/reader/contents.ts";
import { api } from "./api.ts";
import { HELP, toast } from "./help.ts";
import {
  appendLine,
  bodyStart,
  insertLine,
  lineFor,
  listedIn,
  lineTarget,
  moveLine,
  removeLine,
  setTarget,
  targetFor,
} from "./tocEdits.ts";
import type { Ghost } from "./treeOrder.ts";
import type { Draft } from "./useDraft.ts";

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** A ghost's new target, when the hub knows what the line meant: the renamed note's, or the folder's index note. */
export function fixedTarget(g: Ghost, resolve: (l: string) => string | null): string | null {
  if (g.kind === "names-a-folder") return g.index ? `${g.folder}/index` : null;
  return g.renamed ? targetFor(g.renamed, resolve) : null;
}

/** A change of one note's text: `change` from its text now to the next (the same text: nothing to do). */
type Change = { note: string; change: (text: string) => string };

export type TocFixesOf = {
  contents: Contents | null;
  resolve: (l: string) => string | null;
  titles: ReadonlyMap<string, string>;
  draft: RefObject<Draft | null>;
  flush: RefObject<() => Promise<void>>;
  show: ReturnType<typeof useToasts>["show"];
  fail: (e: unknown, title?: string) => number;
  reload: () => void;
  createFiles: (paths: string[], openIt: boolean) => Promise<(string | undefined | null)[]>;
  open: (p: string) => void;
  setAsk: (a: Ask | null) => void;
  /** A move in Files (a rename or a drag): true once it is done. */
  move: (from: string, to: string) => Promise<boolean>;
  locked?: string;
};

export function tocFixes(o: TocFixesOf) {
  const { contents, resolve, titles, draft, flush, show, fail, reload, createFiles, open, setAsk, move, locked } = o;
  const titleOf = (p: string) => titles.get(p) || baseOf(p).replace(/\.md$/i, "");
  /** How a line names a note just moved from `from` to `to` (the hub's names don't know it yet): its file name
   *  unless another note has it. */
  const movedTarget = (from: string, to: string) =>
    targetFor(to, (l) => {
      const r = resolve(l);
      return r === null || r === from
        ? baseOf(to).replace(/\.md$/i, "").toLowerCase() === l.toLowerCase()
          ? to
          : r
        : r;
    });

  /** Each change saved, one toast for them all with Undo (each note back, while none changed since). */
  const edit = async (changes: Change[], news: { title: string; detail?: string }) => {
    try {
      const done: { note: string; before: string; after: string }[] = [];
      for (const { note, change } of changes) {
        if (draft.current?.path === note) await flush.current();
        const before = done.find((d) => d.note === note)?.after ?? (await api.text(note));
        const after = change(before);
        if (after === before) continue;
        await api.save(note, after, before);
        const was = done.find((d) => d.note === note);
        if (was) was.after = after;
        else done.push({ note, before, after });
      }
      if (!done.length) return false;
      reload();
      show({
        ...news,
        actions: [
          {
            label: "Undo",
            run: async () => {
              for (const d of done)
                if ((await api.text(d.note)) !== d.after)
                  return void show(toast("malachite.msg.toc-changed-since", { note: d.note }));
              for (const d of done) await api.save(d.note, d.before, d.after);
              reload();
            },
          },
        ],
      });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };
  const line = (t: string) => `[[${t}]]`;

  /** A line's link changed to `to`. */
  const change = (note: string, at: number, was: string, to: string) =>
    edit(
      [{ note, change: (t) => setTarget(t, at, to) }],
      toast("malachite.msg.toc-line-changed", { note, was: line(was), now: line(to) }),
    );
  const remove = (note: string, at: number, was: string) =>
    edit(
      [{ note, change: (t) => removeLine(t, at) }],
      toast("malachite.msg.toc-line-removed", { note, line: line(was) }),
    );
  /** Create here: the note a line names, where the line finds it (beside the index note). */
  const create = (note: string, target: string) => {
    const t = target.replace(/\\/g, "/").replace(/\.md$/i, "");
    const dir = dirOf(note);
    void createFiles([`${dir ? `${dir}/` : ""}${t}.md`], true);
  };
  /** The notes in no toctree, those of `dir` first: what Pick the note offers. */
  const free = (dir: string) =>
    [...(contents?.other ?? [])].sort(
      (a, b) => Number(dirOf(b.path) === dir) - Number(dirOf(a.path) === dir) || a.path.localeCompare(b.path),
    );

  /** A ghost row's menu: what is wrong, then its fixes (greyed, with why, in a hub that can't change). */
  const ghostMenu = (g: Ghost): MenuEntry[] => {
    const ro = locked ? { disabled: true, why: locked } : {};
    const to = fixedTarget(g, resolve),
      dir = dirOf(g.note);
    const items: MenuEntry[] = [
      {
        note:
          g.kind === "names-a-folder"
            ? `${line(g.target)} in ${g.note} names a folder, not a note.`
            : g.renamed
              ? `${line(g.target)} in ${g.note} names no note: ${baseOf(g.target)}.md was renamed to ${baseOf(g.renamed)}.`
              : `${line(g.target)} in ${g.note} names no note.`,
      },
    ];
    if (to)
      items.push({
        id: "change",
        label: `Change the line to ${line(to)}`,
        run: () => void change(g.note, g.line, g.target, to),
        ...ro,
      });
    if (g.kind === "no-such-note" && !g.renamed)
      items.push({
        id: "create",
        label: `Create ${baseOf(g.target).replace(/\.md$/i, "")}.md here`,
        run: () => create(g.note, g.target),
        ...ro,
      });
    if (g.kind === "no-such-note") {
      const notes = free(dir);
      items.push({
        id: "pick",
        label: "Pick the note it meant…",
        ...(notes.length && !locked
          ? {
              sub: [
                { note: "Notes in no toctree, this folder's first" },
                ...notes.map(
                  (n): MenuEntry => ({
                    id: `pick:${n.path}`,
                    label: n.title || titleOf(n.path),
                    meta: n.path,
                    run: () => void change(g.note, g.line, g.target, targetFor(n.path, resolve)),
                  }),
                ),
              ],
            }
          : { disabled: true, why: locked ?? "Every note is in the contents" }),
        run: () => {},
      });
    }
    items.push(
      {
        id: "remove",
        label: "Remove the line",
        run: () => void remove(g.note, g.line, g.target),
        ...ro,
      },
      "-",
      { id: "show", label: "Show the line", meta: g.note, run: () => open(g.note) },
    );
    return items;
  };

  /** Where `path` is listed in `note`'s toctree, as the note's text is now (a move rewrites its lines). */
  const placeIn = async (note: string, path: string): Promise<{ note: string; at: number; text: string } | null> => {
    if (draft.current?.path === note) await flush.current();
    const text = await api.text(note);
    const at = lineFor(text, note, path);
    return at < 0 ? null : { note, at, text };
  };
  /** Where a row's note is listed: the note whose toctree lists it (the page's contents) and that line's place. */
  const placeOf = async (path: string) => {
    const note = listedIn(contents, path);
    return note ? placeIn(note, path) : null;
  };
  /** The note that places a row: a file's own, a folder's first listed note. */
  const noteOf = (e: FileEntry): string | null => {
    if (e.kind === "file") return contents?.order.includes(e.path) ? e.path : null;
    return contents?.order.find((p) => p.startsWith(`${e.path}/`)) ?? null;
  };

  /** A drop between rows: the source's toctree line moves to the row's line (a note in no toctree gets one, as Add
   *  here); from another folder, the file moves there first. */
  const reorder = async (source: FileEntry, row: FileEntry, side: "before" | "after", ghost?: Ghost) => {
    if (locked) return;
    // where it lands: a ghost's own line, else the line that lists the row's note
    const target = ghost
      ? { note: ghost.note, at: ghost.line }
      : await (async () => {
          const n = noteOf(row);
          return n ? placeOf(n) : null;
        })();
    if (!target) return;
    const folder = ghost ? dirOf(ghost.note) : dirOf(row.path);
    let path = source.kind === "file" ? source.path : noteOf(source);
    if (!path || !/\.md$/i.test(path)) return;
    // its own line, found before anything moves (the contents know it by its path now)
    const from = await placeOf(path);
    const was = path;
    // from another folder: the file (or folder) moves into the row's first, its line naming it where it is then
    if (dirOf(source.path) !== folder) {
      const to = `${folder ? `${folder}/` : ""}${source.name}`;
      if (!(await move(source.path, to))) return;
      path = to + path.slice(source.path.length);
    }
    // its line as the move left it (the move rewrites it to name the file where it is now); else as it was
    const now = from ? await placeIn(from.note, path) : null;
    const t = path === was ? targetFor(path, resolve) : movedTarget(was, path);
    const own = from ? from.text.split("\n")[lineAt(from.text, from.at)] : undefined;
    const words = now
      ? now.text.split("\n")[lineAt(now.text, now.at)]
      : own === undefined
        ? line(t)
        : path === was
          ? own
          : own.replace(/\[\[[^\]|#]+/, `[[${t}`);
    const changes: Change[] =
      from && from.note === target.note
        ? [{ note: target.note, change: (t) => moveLine(t, from.at, target.at, side) }]
        : [
            ...(from ? [{ note: from.note, change: (t: string) => removeLine(t, from.at) }] : []),
            // another note: taking the line out of the first leaves the second's lines where they were
            { note: target.note, change: (t: string) => insertLine(t, target.at, side, words.trim()) },
          ];
    await edit(
      changes,
      toast(from ? "malachite.msg.toc-line-moved" : "malachite.msg.toc-line-added", {
        note: target.note,
        line: words.trim(),
      }),
    );
  };

  /** After a drop onto a folder (the file moved, and the move rewrote its line to name it where it is): its line
   *  follows, to the end of that folder's index note's toctree. */
  const followed = async (from: string, to: string) => {
    if (!contents) return;
    // the note that listed it before the move (the page's contents are from before it)
    const note = listedIn(contents, from);
    if (!note) return;
    const was = await placeIn(note, to);
    if (!was) return;
    const dir = dirOf(to);
    const index = contents.order.find((p) => p.toLowerCase() === `${dir ? `${dir}/` : ""}index.md`) ?? null;
    // nothing to follow: the line names the note where it is now
    if (!index || index === note || index === to) return;
    const words = was.text.split("\n")[lineAt(was.text, was.at)].trim();
    // (a `void` return, as the tree's drag expects of this: it chains the move's promise on it)
    return void (await edit(
      [
        { note, change: (x) => removeLine(x, was.at) },
        { note: index, change: (x) => appendLine(x, words) },
      ],
      toast("malachite.msg.toc-line-moved", { note: index, line: words }),
    ));
  };

  /** Renaming a note a toctree lists: the move rewrites its line (malachite#327). A line it left naming the old
   *  place (one the server couldn't tell named the note) is offered here. */
  const renamed = async (from: string, to: string) => {
    if (locked || !/\.md$/i.test(from) || !/\.md$/i.test(to) || !contents) return;
    const note = listedIn(contents, from);
    if (!note || (await placeIn(note, to))) return; // the line names the note where it is now: nothing to ask
    const was = await placeIn(note, from);
    if (!was) return;
    const t = movedTarget(from, to);
    const words = toctreeTarget(was.text, was.at);
    if (words === undefined || words === t) return;
    setAsk({
      help: HELP["toc-line"],
      title: `Change the line in ${was.note} too?`,
      note: `It names ${line(words)}, which was ${from}: ${line(t)} names the note as it is called now.`,
      ok: "Change the line",
      run: () => change(was.note, was.at, words, t),
    });
  };

  /** A toctree line edited to name no note, where it named one: asks to rename that note to the new name. */
  const lineRenamed = (note: string, was: string, target: string) => {
    if (locked) return;
    const t = target.replace(/\\/g, "/").replace(/\.md$/i, "");
    const to = t.includes("/") ? `${t}.md` : `${dirOf(was) ? `${dirOf(was)}/` : ""}${t}.md`;
    if (to === was || !t) return;
    setAsk({
      help: HELP["rename-from-toc"],
      title: `Rename ${was} to ${to}?`,
      note: `A line in ${note} now names ${line(target)}, which is no note yet. Renaming the note it named makes the line find it.`,
      ok: "Rename",
      run: () => move(was, to),
    });
  };

  return { ghostMenu, reorder, followed, renamed, lineRenamed, create, free, change, remove, fixedTarget };
}

/** The line of the file's text at body line `at` (past the front matter). */
const lineAt = (text: string, at: number) => bodyStart(text) + at;
/** The link a body line names, as written. */
const toctreeTarget = (text: string, at: number) => lineTarget(text.split("\n")[lineAt(text, at)] ?? "");
