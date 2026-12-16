// Autosave: what is typed and not yet saved, and in which file. Kept out of React state, so a key redraws the editor
// only (not the whole page); the page hears that there is some (`dirty`), and saves 700 ms after the last key, on
// Ctrl S, or before anything that needs the file as typed (`flush`). The file is the record. A text is held until a
// save of it works or it is dropped: `draft` for the shown file, `kept` for the others whose save hasn't (#530).
import type { Toast } from "@paperboatlab/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { baseName } from "@paperboatlab/ui/workspace";
import { api } from "./api.ts";
import { toast } from "./help.ts";

export type Draft = { path: string; text: string };

export function useDraft(o: {
  /** Why nothing here may be saved (an example), read as a save starts. */
  locked: () => string | undefined;
  /** A file saved by this page. */
  onSaved: (path: string) => void;
  /** A key in a file: its text, and whether it is the first key in that file since the last save or discard. */
  onTyped: (path: string, text: string, first: boolean) => void;
  show: (t: Omit<Toast, "id"> & { id?: number }) => number;
  /** Save or Don't save is being asked: the timer waits for the answer. */
  asking: boolean;
}) {
  const draft = useRef<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const kept = useRef(new Map<string, string>()); // the files not shown: their texts, not yet saved
  const [others, setOthers] = useState<ReadonlySet<string>>(new Set()); // `kept`'s paths, for the tabs' marks
  const mark = useCallback(
    () =>
      setOthers((was) =>
        was.size === kept.current.size && [...was].every((p) => kept.current.has(p))
          ? was
          : new Set(kept.current.keys()),
      ),
    [],
  );
  const on = useRef(o);
  on.current = o;
  // leaving the page (a reload, a morph, the window closing) asks while something typed isn't saved
  const unwritten = dirty || others.size > 0;
  useEffect(() => {
    if (!unwritten) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", ask);
    return () => removeEventListener("beforeunload", ask);
  }, [unwritten]);

  const saved = useRef(""); // "<path>:<mtime>" of this page's last save: its watcher event is not news
  const saveNote = useRef<number | undefined>(undefined); // a failed save's toast; the next save that works ends it
  const timer = useRef<number | undefined>(undefined);
  /** Nothing typed any more (saved, or discarded); with `path`, only what was typed there. */
  const dropDraft = useCallback(
    (path?: string) => {
      if (path !== undefined && kept.current.delete(path)) mark();
      if (path !== undefined && draft.current && draft.current.path !== path) return;
      clearTimeout(timer.current);
      draft.current = null;
      setDirty(false);
    },
    [mark],
  );
  /** Every text dropped: Don't save before the hub goes, or another hub is here. */
  const dropAll = useCallback(() => {
    kept.current.clear();
    mark();
    dropDraft();
  }, [mark, dropDraft]);
  const { show } = o;
  const save = useCallback(
    async (p: string, text: string) => {
      const locked = on.current.locked();
      if (locked) {
        dropDraft(p);
        show(toast("malachite.msg.not-saved-example", { why: locked }));
        return;
      }
      try {
        const r = await api.save(p, text);
        saved.current = `${p}:${r.mtime}`;
        if (kept.current.get(p) === text) {
          kept.current.delete(p);
          mark();
        }
        if (draft.current?.path === p && draft.current.text === text) dropDraft(); // typed on while it saved: that stays to save next
        on.current.onSaved(p);
        if (saveNote.current) show({ id: saveNote.current, ...toast("malachite.msg.saved-again", { path: p }) });
        saveNote.current = undefined;
      } catch (e) {
        saveNote.current = show({
          id: saveNote.current,
          ...toast("malachite.msg.save-failed", { name: baseName(p), error: (e as Error).message ?? String(e) }),
        });
      }
    },
    [show, mark, dropDraft],
  );
  const asking = useRef(o.asking);
  asking.current = o.asking;
  const flush = useRef(async () => {});
  const saving = useRef<{ d: Draft; done: Promise<void> } | null>(null);
  const writing = useRef(new Map<string, Promise<void>>()); // each file's save on its way
  flush.current = async () => {
    clearTimeout(timer.current);
    const d = draft.current;
    if (!d) return;
    if (saving.current?.d === d) return saving.current.done; // Ctrl S heard twice (the editor's key and the window's): one save
    const done = save(d.path, d.text);
    saving.current = { d, done };
    writing.current.set(d.path, done);
    try {
      await done;
    } finally {
      if (saving.current?.d === d) saving.current = null;
      if (writing.current.get(d.path) === done) writing.current.delete(d.path);
    }
  };
  /** Resolves once a save of `path` on its way has ended, at once when there is none. */
  const written = useCallback((path: string) => writing.current.get(path) ?? Promise.resolve(), []);
  /** The files with text not yet saved, the shown one first; `under`: those of a file or a folder only. */
  const unsavedFiles = useCallback((under?: string) => {
    const all = [...(draft.current ? [draft.current.path] : []), ...kept.current.keys()];
    return under === undefined ? all : all.filter((p) => p === under || p.startsWith(`${under}/`));
  }, []);
  /** Saves what is typed in `paths` (every file by default); false while one of them still isn't saved. */
  const saveAll = useCallback(
    async (paths = unsavedFiles()) => {
      for (const p of paths) {
        if (draft.current?.path === p) await flush.current();
        else {
          const text = kept.current.get(p);
          if (text !== undefined) await save(p, text);
        }
      }
      return !unsavedFiles().some((p) => paths.includes(p));
    },
    [save, unsavedFiles],
  );
  /** Another file shows: what was typed in the one before is saved, to that file, and held if it can't be; what was
   *  held for this one is its draft again. */
  const showDraft = useCallback(
    (path: string | null) => {
      const d = draft.current;
      if (d && d.path !== path) {
        kept.current.set(d.path, d.text);
        void flush.current();
        draft.current = null;
      }
      const text = path === null ? undefined : kept.current.get(path);
      if (path !== null && text !== undefined) {
        kept.current.delete(path);
        draft.current = { path, text };
        on.current.onTyped(path, text, false); // the properties table follows it, not the disk's
      }
      setDirty(!!draft.current);
      mark();
    },
    [mark],
  );
  const arm = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!asking.current) flush.current();
    }, 700);
  }, []);
  useEffect(() => {
    if (!o.asking && draft.current) arm();
  }, [o.asking, arm]);
  /** A key in an editor: the text is held, the save armed; the page redraws only when it becomes dirty. */
  const typed = useCallback(
    (path: string, text: string) => {
      const was = draft.current;
      draft.current = { path, text };
      if (!was) setDirty(true); // no state set on the other keys: not even one that ends up the same redraws
      on.current.onTyped(path, text, was?.path !== path);
      arm();
    },
    [arm],
  );
  return { draft, dirty, others, saved, flush, typed, dropDraft, dropAll, unsavedFiles, saveAll, showDraft, written };
}
