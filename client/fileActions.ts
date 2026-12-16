// The file tree's actions: undo in Files (a move, the trash and a new file as the window's steps), New note and From template, rename, move, trash, copy path, Open in, and a tab's menu.
import { commandKey, dialogOpen, holdKeys, type useToasts } from "@paperboatlab/ui";
import { type DocStates, tabMenu } from "@paperboatlab/ui/editor";
import {
  editUndoLabels,
  type FileEntry,
  type FileStep,
  type FileTreeHandle,
  undoFocus,
  useFileHistory,
} from "@paperboatlab/ui/files";
import { folderOf } from "@paperboatlab/ui/hub";
import { baseName, openInItem } from "@paperboatlab/ui/workspace";
import {
  createElement,
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, type Entry, fileOps, type Item, type StaleLinks, type Workspace } from "./api.ts";
import { guest } from "./guest.ts";
import type { Mode } from "./commands.ts";
import { newFilePath, newFileTypes } from "./create.ts";
import { type FileActions, fileMenu } from "./fileMenu.ts";
import type { RegistryApp } from "./files.tsx";
import type { Link } from "./Graph.tsx";
import { HELP, toast } from "./help.ts";
import { useDialogs, useLayout, useTabs } from "./state/context.tsx";
import { templateAskNote, type TemplateRow } from "./templateWords.ts";

/** The window's file actions, for the ⋯ on a link or an embed in a note (malachite#327). The editor's menus are
 *  drawn by BlockEditor, which isn't given the page's props; one window works in one hub, so the actions drawn last
 *  are the ones its links ask for. */
let drawn: FileActions | null = null;
export const linkActions = () => drawn;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What renaming `path` would rewrite, said under the Rename dialog's field: read from the server as the dialog
 *  opens, and again whenever the hub's files change (`files`: the index's items). Nothing when no link names it. */
function LinkImpact({ path, files }: { path: string; files: Item[] }) {
  const [words, setWords] = useState("");
  useEffect(() => {
    let live = true;
    api.linkImpact(path).then(
      (r) => live && setWords(r.links ? `Rewrites ${count(r.links, "link")} across ${count(r.notes, "note")}` : ""),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path, files]);
  return words;
}

export type FileActionsOf = {
  allLinks: Link[];
  apps: RegistryApp[];
  closeTabs: (paths: string[]) => void;
  copy: (text: string, what: string) => Promise<void>;
  currentRef: RefObject<string | null>;
  dirty: boolean;
  docStates: DocStates;
  others: ReadonlySet<string>;
  saveAll: (paths?: string[]) => Promise<boolean>;
  unsavedFiles: (under?: string) => string[];
  entries: FileEntry[];
  fail: (e: unknown, title?: string) => number;
  glance: (p: string) => void;
  items: Item[];
  keep: (p: string | null) => void;
  load: (p: string | null, disk?: boolean) => void;
  loadShelf: () => Promise<void>;
  locked: string | undefined;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  openApp: (app: string, p: string, copy: boolean) => Promise<number | void>;
  reload: () => void;
  /** After Rename… moved a file: the contents' prompt for a toctree line the move left naming the old place
   *  (tocFixes' `renamed`; the move itself rewrites the lines that named the file). */
  renamed?: (from: string, to: string) => void;
  setRevealed: Dispatch<SetStateAction<{ path: string } | null>>;
  /** Show the Files panel through the panel fit: a folded one (a narrow window) opens too. */
  showFiles: () => void;
  setTrashVersion: Dispatch<SetStateAction<number>>;
  show: ReturnType<typeof useToasts>["show"];
  /** Takes a toast off the screen (it stays in the bell). */
  dismiss: ReturnType<typeof useToasts>["dismiss"];
  strip: string[];
  tree: Entry[];
  /** The kit's tree: a rename or move (and their undo) keeps its open folders open where they went. */
  treeView: RefObject<FileTreeHandle | null>;
  ws: Workspace | null | undefined;
  wsId: string | null;
};

/** How long keys typed after New note's Enter are held at most (the kit's holdKeys lets go after it, and drops them). */
const HOLD_MS = 90_000;
/** How long after the note is made its editor may take to be ready; then what was typed is let go (the note is not
 *  coming: it failed to open, or was never shown). */
const READY_MS = 20_000;

export function useFileActions(o: FileActionsOf) {
  const {
    allLinks,
    apps,
    closeTabs,
    copy,
    currentRef,
    dirty,
    dismiss,
    docStates,
    others,
    saveAll,
    unsavedFiles,
    entries,
    fail,
    glance,
    items,
    keep,
    load,
    loadShelf,
    locked,
    open,
    openApp,
    reload,
    renamed,
    setRevealed,
    setTrashVersion,
    show,
    showFiles,
    strip,
    tree,
    treeView,
    ws,
    wsId,
  } = o;
  const { setTabs, current, setCurrent, preview, pinned, setPinned } = useTabs();
  const { page, setPage, setHideR } = useLayout();
  const { setTrashOpen, setAsk, setPicking, setMaking } = useDialogs();

  // undo in Files: a rename or move, Move to trash and a new file, note or folder are steps of the
  // window's; Ctrl Z in the tree, the toast's key and Edit › Undo (while Files has the focus) take them back
  const under = (x: string, from: string) => x === from || x.startsWith(`${from}/`);
  const moveIn = (x: string, from: string, to: string) => (under(x, from) ? to + x.slice(from.length) : x);
  /** What follows a move: tabs, pinned tabs, the shown file and the kept editor states. */
  const movedTo = (from: string, to: string) => {
    treeView.current?.moved(from, to);
    docStates.rename(from, to);
    setTabs((t) => t.map((x) => moveIn(x, from, to)));
    setPinned((s) => new Set([...s].map((x) => moveIn(x, from, to))));
    if (currentRef.current && under(currentRef.current, from)) setCurrent(moveIn(currentRef.current, from, to));
  };
  /** What follows the trash: its tabs close (remembered, to open again if it comes back) and its kept states go. */
  const wasOpen = useRef(new Set<string>());
  const trashedHere = (p: string) => {
    const gone = strip.filter((x) => under(x, p));
    gone.forEach((x) => wasOpen.current.add(x));
    docStates.drop(p);
    if (gone.length) closeTabs(gone);
    setTrashVersion((n) => n + 1);
  };
  /** Folders a created file's undo removes after it, while empty (createFiles). */
  const prune = useRef(new Map<string, string[]>());
  /** The "links left in a sealed note" toast a move showed, by the path it moved the file from (its links name it). */
  const sealedShown = useRef(new Map<string, number>());
  const fileSteps = useFileHistory(fileOps(prune.current), {
    show,
    before: () => (unsavedFiles().length ? saveAll().then(() => {}) : undefined),
    follow: {
      moved: (from, to) => {
        movedTo(from, to);
        // an undo that puts the file back where the sealed notes' links name it: nothing is left behind (QA L-a)
        const id = sealedShown.current.get(to);
        if (id === undefined) return;
        sealedShown.current.delete(to);
        dismiss(id);
      },
      trashed: trashedHere,
      restored: (p) => {
        setTrashVersion((n) => n + 1);
        for (const x of [...wasOpen.current])
          if (under(x, p)) {
            wasOpen.current.delete(x);
            open(x, true);
          }
      },
      done: reload,
    },
  });
  const step = (s: FileStep) => {
    fileSteps.record(s);
    show(fileSteps.toast(s));
  };
  useEffect(() => {
    fileSteps.clear();
    sealedShown.current.clear();
    wasOpen.current.clear();
    prune.current.clear();
  }, [wsId]); // another hub: its own steps
  // Edit › Undo follows the focus: the file tree's steps while it had it last, else the editor's
  const [focusIn, setFocusIn] = useState(undoFocus());
  useEffect(() => {
    const f = () => queueMicrotask(() => setFocusIn(undoFocus()));
    window.addEventListener("focusin", f);
    return () => window.removeEventListener("focusin", f);
  }, []);
  // the Views page has no editor, so Edit › Undo and Ctrl Z there are the window's steps: a view's rename or delete too.
  // The key is heard on the page (the file tree has its own); a text field keeps it for its own text, and behind a
  // dialog it does nothing
  useEffect(() => {
    if (page !== "views") return;
    const on = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || !commandKey(e) || e.defaultPrevented || dialogOpen()) return;
      const k = e.key.toLowerCase();
      if (k !== "z" && !(k === "y" && !e.shiftKey)) return;
      if ((e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable], .cm-editor")) return;
      e.preventDefault();
      void (k === "y" || e.shiftKey ? fileSteps.redo() : fileSteps.undo());
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [page, fileSteps]);
  const inFiles = focusIn === "files" || page === "views",
    undoWords = inFiles
      ? { files: true, undo: fileSteps.label().undo ?? "Undo", redo: fileSteps.label().redo ?? "Redo" }
      : editUndoLabels(fileSteps); // "Undo move of fit.jl", "Undo typing"

  // New file: a note (its title, id and author), or a file of Malachite's or an installed app's types, started as
  // its kind starts (shared/starters.ts); never a Simplicial flow or station (newFileTypes)
  // the note New note or a template just made: once its editor is ready, the caret goes to its title (QA M-N1: the
  // focus was left on the page, and what the user typed next went nowhere). What is typed from the name's Enter until
  // then is held (the kit's holdKeys) and typed there: meanwhile the old note's editor has the focus back, and keys
  // typed at once went into it. A file of another kind takes no caret: they are dropped.
  const made = useRef<{ path: string; release: (replay?: boolean) => void } | null>(null);
  /** The keys typed after Enter are held until the new note is ready (or the creation fails), however long that takes
   *  (malachite#272: the kit's default let go after 3 s, and what was typed went nowhere); the limit is only for a hold
   *  that nothing ends (a minute and a half: the note never came). */
  const holdTyping = () => holdKeys({ ms: HOLD_MS });
  const madeNote = (release: (replay?: boolean) => void, note: boolean) => (r: { path: string; expect?: unknown }) => {
    reload();
    made.current?.release(false);
    if (note) {
      const mine = { path: r.path, release };
      made.current = mine;
      setTimeout(() => {
        if (made.current !== mine) return;
        made.current = null;
        release(false);
      }, READY_MS);
    } else release(false);
    open(r.path);
    step({ kind: "create", items: [{ path: r.path, expect: r.expect }] });
  };
  // another file shown before the new note is ready: what was typed was for a note that is not coming
  useEffect(() => {
    if (made.current && current && current !== made.current.path) {
      made.current.release(false);
      made.current = null;
    }
  }, [current]);
  const notMade = (release: (replay?: boolean) => void) => (e: unknown) => {
    release(false);
    fail(e);
  };
  const newNote = useCallback(
    (dir = current ? folderOf(current) : "", type = ".md") =>
      setAsk({
        help: HELP["new-file"],
        title: "New file",
        label: "Name",
        ok: "Create",
        choices: { label: "Type", options: newFileTypes(apps), value: type },
        run: (name, ext = ".md") => {
          const release = holdTyping();
          return (ext === ".md" ? api.create(dir, name) : api.createFile(newFilePath(dir, name, ext))).then(
            madeNote(release, ext === ".md"),
            notMade(release),
          );
        },
      }),
    [current, open, reload, fail, apps, fileSteps],
  ); // eslint-disable-line react-hooks/exhaustive-deps

  // From a template: the picker (TemplatePicker), then its name asked as New note asks it; the note goes where New note
  // puts it (the open note's folder), made from the template by the server (its own id, time and author)
  useEffect(() => {
    if (!ws) return;
    void loadShelf();
    const again = () => {
      void loadShelf();
    };
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [!!ws]); // eslint-disable-line react-hooks/exhaustive-deps
  const fromTemplate = () => {
    void loadShelf();
    setPicking(true);
  };
  const nameFromTemplate = (t: TemplateRow) => {
    const dir = current ? folderOf(current) : "";
    setAsk({
      help: HELP["template-name"],
      title: `New note from ${t.title}`,
      note: (name) => templateAskNote(dir, { name: t.name, package: t.from }, t.title, name),
      label: "Name",
      ok: "Make the note",
      run: (name) => {
        const release = holdTyping();
        return api
          .createFrom(dir, name, { name: t.name, file: t.file })
          .then(madeNote(release, true), notMade(release));
      },
    });
  };

  // .malachite/ (All files shows hub.toml): opened to read only; the server refuses a change there too
  const own = (p?: string | null) => !!p && (p === ".malachite" || p.startsWith(".malachite/"));
  const refuse = (p: string) => {
    show(toast("malachite.msg.hub-own", { path: p }));
    return true;
  };
  /** Typing not saved yet in what a step takes (the file, or one in the folder) is saved first: the save that was
   *  waiting would otherwise write it back at the old path once the file has moved or gone to the trash. False when
   *  it can't be saved: the step doesn't happen, and the text stays. */
  const savedFirst = (p: string) => saveAll(unsavedFiles(p));
  /** How many files a folder holds, by the tree the server sent. */
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const filesIn = (p: string): number => {
    const count = (e: Entry): number => (e.kind === "file" ? 1 : (e.children ?? []).reduce((n, c) => n + count(c), 0));
    const find = (es: Entry[]): Entry | undefined => {
      for (const e of es) {
        if (e.path === p) return e;
        if (e.children && p.startsWith(`${e.path}/`)) return find(e.children);
      }
      return undefined;
    };
    const e = find(treeRef.current);
    return e ? count(e) : 0;
  };
  // the links that still name a file by an old name (renamed outside Malachite): read again when a file comes or goes
  const [stale, setStale] = useState<StaleLinks[]>([]);
  const pathList = items.map((i) => i.path).join("\n");
  const refreshStale = () =>
    api.linkImpact().then(
      (r) => setStale(r.stale),
      () => {},
    );
  useEffect(() => {
    void refreshStale();
  }, [pathList, wsId]); // eslint-disable-line react-hooks/exhaustive-deps -- a file came or went, or another hub
  // only the links in the sealed notes, which stay as they were: "1 link left in 1 sealed note" (QA M4)
  const sealedLinks = (links: { sealed: string[]; sealedLinks: number }, path: string) => {
    if (!links.sealed.length) return;
    const id = show(
      toast(guest ? "malachite.msg.links-kept" : "malachite.msg.links-sealed", {
        links: count(links.sealedLinks, "link"),
        notes: count(links.sealed.length, guest ? "note" : "sealed note"),
        path,
      }),
    );
    sealedShown.current.set(path, id);
  };
  /** A rename or a move (Rename…, a drag): one step, with what it carried (a note's diagrams) and the links it
   *  rewrote (those that named the file now name it where it is; undo takes both back). True once moved. */
  const moveFile = (from: string, to: string) =>
    savedFirst(from).then((ok) =>
      !ok
        ? false
        : api.move(from, to).then(
            (r) => {
              movedTo(from, to);
              reload();
              step({ kind: "move", items: [{ from, to, expect: r.expect }], carried: r.carried });
              if (r.links.links)
                show(
                  toast("malachite.msg.links-rewritten", {
                    links: count(r.links.links, "link"),
                    notes: count(r.links.notes.length, "note"),
                  }),
                );
              sealedLinks(r.links, from);
              return true;
            },
            (e) => {
              fail(e);
              return false;
            },
          ),
    );
  /** A folder's icon: one step of undo in Files, back to the one it had. */
  const iconTo = (p: string, icon: string | undefined) => api.setIcon(p, icon).then(() => reload());
  const actions: FileActions = {
    open,
    newNote,
    move: moveFile,
    setIcon: (p, icon, was) => {
      if (icon === was) return;
      iconTo(p, icon).then(
        () =>
          step({
            kind: "custom",
            label: `icon of ${baseName(p)}`,
            done: icon ? `Set the icon of ${baseName(p)}` : `Reset the icon of ${baseName(p)}`,
            undone: was ? `Put back the icon of ${baseName(p)}` : `Took the icon off ${baseName(p)}`,
            undo: () => iconTo(p, was),
            redo: () => iconTo(p, icon),
          }),
        (e) => fail(e, "Couldn't set the icon"),
      );
    },
    newFolder: (dir) =>
      setAsk({
        help: HELP["new-folder"],
        title: "New folder",
        label: "Name",
        ok: "Create",
        run: (n) =>
          api.folder(dir ? `${dir}/${n}` : n).then((r) => {
            reload();
            step({ kind: "create", items: [{ path: r.path, expect: r.expect }] });
          }, fail),
      }),
    rename: (p) => {
      if (own(p)) return refuse(p);
      setAsk({
        help: HELP.rename,
        title: "Rename",
        label: "Path in the hub",
        value: p,
        ok: "Rename",
        note: createElement(LinkImpact, { path: p, files: items }), // what the rename would rewrite, under the field
        run: (to) => {
          if (to !== p) void moveFile(p, to).then((ok) => ok && renamed?.(p, to));
        },
      });
    },
    // no question: it goes to the hub's trash, and the toast's Undo (or Ctrl Z in Files) brings it back
    trash: (p) =>
      own(p)
        ? refuse(p)
        : savedFirst(p).then((ok) =>
            !ok
              ? undefined
              : api.trash(p).then((r) => {
                  trashedHere(p);
                  reload();
                  step({ kind: "trash", items: [{ path: r.path, id: r.id }] });
                }, fail),
          ),
    seal: (p) =>
      setAsk({
        help: HELP.seal,
        title: `Seal ${p}?`,
        ok: "Seal",
        danger: true,
        note: "Its body is frozen and hashed; afterwards it only takes annotations, and corrections go in a new note.",
        // never sealed without what is typed in it: a sealed note takes no later save
        run: () => savedFirst(p).then((ok) => (ok ? api.seal(p).then(() => load(p), fail) : undefined)),
      }),
    copy,
    reveal: (p) => {
      api.reveal(p).catch(fail);
    },
    graph: (p) => {
      glance(p);
      setPage("graph");
    },
    backlinks: (p) => {
      glance(p);
      setHideR(false);
    },
    backlinkCount: (p) => allLinks.filter((l) => l.to === p).length,
    sealed: (p) => !!items.find((i) => i.path === p)?.props.sealed,
    makePackage: (p) => setMaking({ paths: [p] }),
    // Open in <app>: the installed app the manifests say opens it (the kit's; an example's file too, as that example)
    openIn: (p) => openInItem(p, apps, "malachite", (a) => void openApp(a.name, p, false)),
    staleLinks: (p) => stale.filter((x) => x.path === p),
    // renamed outside Malachite: the links that still name the file by an old name now name it where it is
    rewriteLinks: (p) => {
      for (const s of stale.filter((x) => x.path === p))
        void api.rewriteLinks(s.from, p).then((r) => {
          reload();
          void refreshStale();
          if (!r.links.links) return void show(toast("malachite.msg.links-nothing", { path: p }));
          const name = p.slice(p.lastIndexOf("/") + 1);
          step({
            kind: "custom",
            label: `rewrite of links to ${name}`,
            undo: () => api.rewriteLinks(s.from, p, true).then(() => void refreshStale()),
            redo: () => api.rewriteLinks(s.from, p).then(() => void refreshStale()),
          });
          sealedLinks(r.links, s.from);
        }, fail);
    },
    locked,
  };
  drawn = actions; // the ⋯ on a link or an embed in a note asks for these (blockLinks.ts)
  // a right click on a tab: the tab's group, then the file's menu without Open
  const tabItems = (p: string) => {
    const e = entries.find((x) => x.path === p);
    return tabMenu(
      p,
      { tabs: strip, pinned, preview, dirty: (t) => (t === current && dirty) || others.has(t) },
      {
        keep,
        close: closeTabs,
        pin: (t, on) =>
          setPinned((s) => {
            const n = new Set(s);
            if (on) n.add(t);
            else n.delete(t);
            return n;
          }),
        reveal: (t) => {
          setPage("notes");
          setTrashOpen(false);
          showFiles();
          setRevealed({ path: t }); // a new request each time: the kit's tree opens its folders and goes to it
        },
        file: e ? fileMenu(e, actions, true) : [],
      },
    );
  };
  return {
    actions,
    fileSteps,
    filesIn,
    fromTemplate,
    inFiles,
    made,
    nameFromTemplate,
    newNote,
    own,
    prune,
    refuse,
    step,
    tabItems,
    undoWords,
  };
}
