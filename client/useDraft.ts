// Autosave: what is typed and not yet saved, and in which file. Kept out of React state, so a key redraws the editor
// only (not the whole page); the page hears that there is some (`dirty`), and saves 700 ms after the last key, on
// Ctrl S, or before anything that needs the file as typed (`flush`). The file is the record. A text is held until a
// save of it works or it is dropped: `draft` for the shown file, `kept` for the others whose save hasn't (#530).
//
// A save names the text it was made on. A file that moved on meanwhile (another window or program wrote it) refuses
// it (malachite#523): the two are merged in their lines and saved again, and where both changed the same lines the
// window asks which stays (`clash`), writing nothing until it is told. A text whose save failed keeps the text it was
// typed on, so this holds for it too, shown or not.
import type { LiveSession } from "./liveSession.ts";
import type { Toast } from "@paperboatlab/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { baseName } from "@paperboatlab/ui/workspace";
import { api, movedOn, NoAnswer } from "./api.ts";
import { toast } from "./help.ts";
import { merge3 } from "./merge.ts";

export type Draft = { path: string; text: string };
/** What the window picks for lines changed on both sides: its own, or the file's; changes elsewhere are both kept
 *  either way. */
export type Pick = "mine" | "theirs";

export function useDraft(o: {
  session?: (path: string) => LiveSession | undefined;
  /** Why nothing here may be saved (an example), read as a save starts. */
  locked: () => string | undefined;
  /** A file saved by this page. */
  onSaved: (path: string) => void;
  /** A key in a file: its text, and whether it is the first key in that file since the last save or discard. */
  onTyped: (path: string, text: string, first: boolean) => void;
  /** The file read `mine` and now reads `merged`: its editor takes the difference, if one shows it, the caret and
   *  the history kept; `step`: as a step Ctrl Z takes back (else it takes back only what was typed here). */
  onMerged: (path: string, mine: string, merged: string, step: boolean) => void;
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
  /** The files whose last save didn't work, or got no answer, their text still held: the note's head says so. */
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(new Set());
  const markUnsent = useCallback(
    (p: string, is: boolean) =>
      setUnsent((was) => {
        if (was.has(p) === is) return was;
        const next = new Set(was);
        if (is) next.add(p);
        else next.delete(p);
        return next;
      }),
    [],
  );
  const on = useRef(o);
  on.current = o;
  /** Each file's text as this page last had it from disk or wrote it: what its typing is made on. */
  const disk = useRef(new Map<string, string>());
  /** The texts sent for a file and never answered: each may be in it all the same. */
  const unsure = useRef(new Map<string, string[]>());
  /** The files changed elsewhere in lines also typed here, and what each held then: written once that is answered. */
  const held = useRef(new Map<string, string>());
  /** The file asked about now (Not now: none, until the next save). */
  const [clash, setClash] = useState<string | null>(null);
  /** Why Keep mine wrote nothing the last time, for each file still held. */
  const refused = useRef(new Map<string, string>());
  /** The files with an answer being carried out: their saves wait for it, and ask nothing meanwhile. */
  const answering = useRef(new Map<string, Promise<void>>());
  // leaving the page (a reload, a morph, the window closing) asks while something typed isn't saved
  const unwritten = dirty || others.size > 0;
  useEffect(() => {
    if (!unwritten) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", ask);
    return () => removeEventListener("beforeunload", ask);
  }, [unwritten]);

  const saved = useRef(""); // "<path>:<mtime>" of this page's last save: its watcher event is not news
  const failures = useRef(new Map<string, { id: number; detail?: string }>());
  const timer = useRef<number | undefined>(undefined);
  /** Saves go one at a time, so none is taken for another's change. */
  const chain = useRef(Promise.resolve());
  /** The files with a save waiting its turn: it takes what is typed by then, so no older text is written after a newer
   *  one. */
  const queued = useRef(new Set<string>());
  const saving = useRef<string | null>(null);
  /** What is typed in `p` and not yet saved, shown or not. */
  const textOf = useCallback((p: string) => (draft.current?.path === p ? draft.current.text : kept.current.get(p)), []);
  /** Nothing typed any more (saved, or discarded); with `path`, only what was typed there, and a question about it. */
  const dropDraft = useCallback(
    (path?: string) => {
      if (path !== undefined) {
        held.current.delete(path);
        unsure.current.delete(path);
        refused.current.delete(path);
        markUnsent(path, false);
        setClash((c) => (c === path ? null : c));
        if (kept.current.delete(path)) mark();
        if (draft.current && draft.current.path !== path) return;
      }
      clearTimeout(timer.current);
      draft.current = null;
      setDirty(false);
    },
    [mark, markUnsent],
  );
  /** Every text dropped: Don't save before the hub goes, or another hub is here. */
  const dropAll = useCallback(() => {
    kept.current.clear();
    held.current.clear();
    unsure.current.clear();
    refused.current.clear();
    disk.current.clear();
    failures.current.clear();
    setClash(null);
    setUnsent(new Set());
    mark();
    dropDraft();
  }, [mark, dropDraft]);
  const { show } = o;
  // One notification per file, whether the server's timer, a key or an action tried the save.
  const failed = useCallback(
    (p: string, error: string) => {
      const message = toast("malachite.msg.save-failed", { name: baseName(p), error });
      const id = show({ id: failures.current.get(p)?.id, ...message });
      failures.current.set(p, { id, detail: message.detail });
    },
    [show],
  );
  const restoreBlocked = (p: string) => {
    const previous = failures.current.get(p);
    const id = show({ ...previous, ...toast("malachite.msg.restore-unsaved", { name: baseName(p) }) });
    failures.current.set(p, { ...previous, id });
  };
  const savedAgain = useCallback(
    (p: string) => {
      const said = failures.current.get(p);
      if (said) show({ id: said.id, ...toast("malachite.msg.saved-again", { path: p }) });
      failures.current.delete(p);
    },
    [show],
  );
  // A window joining after the failure has no local keystrokes. Protect the shared text
  // from Close, Delete and Restore here too, and let Ctrl S retry it.
  const liveFailed = (p: string, text: string, why: string, shown: boolean) => {
    if (textOf(p) === undefined) {
      if (shown && !draft.current) {
        draft.current = { path: p, text };
        setDirty(true);
      } else {
        kept.current.set(p, text);
        mark();
      }
    }
    failed(p, why);
  };
  /** `mine` merged with what the file holds (`theirs`): the editor and the text held take it, on `theirs` from now. */
  const take = useCallback((p: string, mine: string, merged: string, theirs: string, step: boolean) => {
    disk.current.set(p, theirs);
    on.current.onMerged(p, mine, merged, step);
    if (draft.current?.path === p) draft.current = { path: p, text: merged };
    else kept.current.set(p, merged);
  }, []);
  const write = useCallback(
    async (p: string) => {
      let text = textOf(p); // none: saved or dropped meanwhile
      if (text === undefined || held.current.has(p)) return;
      const locked = on.current.locked();
      if (locked) {
        dropDraft(p);
        show(toast("malachite.msg.not-saved-example", { why: locked }));
        return;
      }
      const session = on.current.session?.(p);
      if (session) {
        await session.save();
        const { why } = session.status();
        if (why && textOf(p) !== undefined) failed(p, why);
        return;
      }
      saving.current = p;
      try {
        // again after each merge; one that keeps moving is said, and typing or Ctrl S tries once more
        for (let tries = 0; ; tries++) {
          const base = disk.current.get(p);
          try {
            const r = await api.save(p, text, base);
            saved.current = `${p}:${r.mtime}`;
            unsure.current.delete(p);
            break;
          } catch (e) {
            if (e instanceof NoAnswer) unsure.current.set(p, [text, ...(unsure.current.get(p) ?? [])]);
            const theirs = movedOn(e);
            if (theirs === undefined || base === undefined || tries === 5) throw e;
            const mine = textOf(p); // the newest typed in it
            if (mine === undefined) return;
            // a save whose answer was lost did arrive when the file has all that it changed: typing went on from there
            const arrived = unsure.current.get(p)?.find((t) => {
              const m = merge3(base, t, theirs);
              return !m.clashes && m.text === theirs;
            });
            unsure.current.delete(p);
            if (arrived !== undefined) disk.current.set(p, arrived);
            const m = merge3(arrived ?? base, mine, theirs);
            if (m.clashes) {
              held.current.set(p, theirs);
              setClash(p);
              return;
            }
            take(p, mine, m.text, theirs, false);
            text = m.text;
          }
        }
        disk.current.set(p, text);
        markUnsent(p, false);
        if (kept.current.get(p) === text) {
          kept.current.delete(p);
          mark();
        }
        if (draft.current?.path === p && draft.current.text === text) dropDraft(); // typed on while it saved: that stays to save next
        on.current.onSaved(p);
        savedAgain(p);
      } catch (e) {
        markUnsent(p, textOf(p) !== undefined); // not: dropped while it was on its way
        if (e instanceof NoAnswer && e.again) return; // held: the window says so, and saves it once the server is back
        const error = (e as Error).message ?? String(e);
        failed(p, error);
      } finally {
        saving.current = null;
      }
    },
    [show, mark, markUnsent, dropDraft, take, textOf, failed, savedAgain],
  );
  /** Saves `p` when its turn comes; a file that waits for an answer is asked about again instead. */
  const send = useCallback(
    (p: string) => {
      const answer = answering.current.get(p);
      if (answer) return answer;
      if (held.current.has(p)) setClash(p);
      else if (!queued.current.has(p)) {
        queued.current.add(p); // Ctrl S heard twice (the editor's key and the window's): one save
        chain.current = chain.current.then(() => {
          queued.current.delete(p);
          return write(p);
        });
      }
      return chain.current;
    },
    [write],
  );
  const asking = useRef(o.asking);
  asking.current = o.asking;
  const flush = useRef(async () => {});
  flush.current = () => {
    clearTimeout(timer.current);
    return draft.current ? send(draft.current.path) : chain.current;
  };
  /** While `p` is being saved (or waits to be): until every save has ended, so it isn't read from before that. */
  const savingOf = useCallback(
    (p: string) => (saving.current === p || queued.current.has(p) ? chain.current : undefined),
    [],
  );
  /** The files with text not yet saved, the shown one first; `under`: those of a file or a folder only. */
  const unsavedFiles = useCallback((under?: string) => {
    const all = [...(draft.current ? [draft.current.path] : []), ...kept.current.keys()];
    return under === undefined ? all : all.filter((p) => p === under || p.startsWith(`${under}/`));
  }, []);
  /** Saves what is typed in `paths` (every file by default); false while one of them still isn't saved. */
  const saveAll = useCallback(
    async (paths = unsavedFiles()) => {
      for (const p of paths) await (draft.current?.path === p ? flush.current() : send(p));
      return !unsavedFiles().some((p) => paths.includes(p));
    },
    [send, unsavedFiles],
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
    if (!o.asking && draft.current && !o.session?.(draft.current.path)) arm();
  }, [o.asking, arm]);
  /** A key in an editor: the text is held, the save armed; the page redraws only when it becomes dirty. */
  const typed = useCallback(
    (path: string, text: string) => {
      const was = draft.current;
      draft.current = { path, text };
      if (!was) setDirty(true); // no state set on the other keys: not even one that ends up the same redraws
      on.current.onTyped(path, text, was?.path !== path);
      if (!on.current.session?.(path)) arm();
    },
    [arm],
  );
  /** A file is shown as the disk has it (`text`): its typing is made on that. Not while something typed in it is
   *  unsaved: that stays on the text it was typed on, and its editor shows it. */
  const fromDisk = useCallback(
    (p: string, text: string) => {
      if (textOf(p) === undefined) disk.current.set(p, text);
    },
    [textOf],
  );
  /** The text `p`'s typing is made on. */
  const onDisk = useCallback((p: string) => disk.current.get(p), []);
  /** Whether `p` waits for an answer: what needs the file as typed waits too. */
  const clashed = useCallback((p: string) => held.current.has(p), []);
  /** The answer. Before the file's lines are written over, it is kept as a version (`keep`): when it can't be, nothing
   *  is written, and the file is asked about again with the reason. */
  const resolve = useCallback(
    async (p: string, pick: Pick, keep: (p: string) => Promise<unknown>) => {
      const theirs = held.current.get(p),
        base = disk.current.get(p);
      setClash(null);
      refused.current.delete(p);
      if (theirs === undefined || base === undefined || answering.current.has(p)) return;
      let done = () => {};
      answering.current.set(p, new Promise((r) => (done = r)));
      try {
        if (pick === "mine")
          try {
            await keep(p);
          } catch (e) {
            if (!held.current.has(p)) return; // dropped meanwhile
            refused.current.set(p, (e as Error).message ?? String(e));
            return setClash(p);
          }
        const mine = textOf(p); // the newest typed in it
        if (mine === undefined || !held.current.has(p)) return;
        const m = pick === "mine" ? merge3(base, mine, theirs) : merge3(base, theirs, mine);
        held.current.delete(p);
        // the file's lines come in as a step: Ctrl Z brings this window's back
        take(p, mine, m.text, theirs, pick === "theirs");
        answering.current.delete(p); // this save is the answer's own
        if (m.text === theirs) dropDraft(p);
        else await send(p);
      } finally {
        answering.current.delete(p);
        done();
      }
    },
    [take, textOf, dropDraft, send],
  );
  // A live edit from elsewhere can change a draft before its own steps have been confirmed.
  const liveText = (path: string, text: string) => {
    if (draft.current?.path === path) draft.current.text = text;
    if (kept.current.has(path)) kept.current.set(path, text);
  };
  return {
    liveText,
    liveFailed,
    savedAgain,
    restoreBlocked,
    draft,
    dirty,
    others,
    saved,
    flush,
    typed,
    dropDraft,
    dropAll,
    unsavedFiles,
    textOf,
    saveAll,
    showDraft,
    fromDisk,
    onDisk,
    savingOf,
    clash,
    refused: clash === null ? undefined : refused.current.get(clash),
    clashed,
    unsent,
    resolve,
    later: useCallback(() => setClash(null), []),
  };
}
