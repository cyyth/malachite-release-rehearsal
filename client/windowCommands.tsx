// The window's commands, for the menu bar, Ctrl K and the shortcuts (commands.ts registers them): their actions on
// the hub and the note, Ctrl K's items and its footer for an example, and Screenshot and annotate.
import { redo, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import {
  type Command,
  type Example,
  exampleLine,
  EXAMPLES_TO_INSTALL,
  EXAMPLES_TO_INSTALL_LABEL,
  isEnabled,
  type MenuEntry,
  type SearchItem,
  type Theme,
  type usePanelFit,
  useShortcuts,
  type useToasts,
} from "@paperboatlab/ui";
import { useScreenshot } from "@paperboatlab/ui/annotate";
import type { EditorSettings } from "@paperboatlab/ui/editor";
import type { FileHistory } from "@paperboatlab/ui/files";
import { folderOf } from "@paperboatlab/ui/hub";
import { baseName, hasShell, shell } from "@paperboatlab/ui/workspace";
import { type Dispatch, type RefObject, type SetStateAction, useEffect } from "react";
import { pageId } from "../shared/reader/book.ts";
import { api, type HubConf, type Item, type NoteData, type Workspace } from "./api.ts";
import { malachiteCommands, MENUS, type Mode } from "./commands.ts";
import type { BlockApi } from "./editor/BlockEditor.tsx";
import type { FileActions } from "./fileMenu.ts";
import { guest, guestCommands } from "./guest.ts";
import { f1Key, HELP, openDocs, toast } from "./help.ts";
import { captureCommands } from "./plainHttp.ts";
import { screenshotSave } from "./screenshot.ts";
import { useDialogs, useLayout, useTabs } from "./state/context.tsx";
import type { PackageOffer } from "./state/dialogs.ts";
import { NO_TEMPLATES, type TemplateShelf } from "./templateWords.ts";

export type WindowCommandsOf = {
  actions: FileActions;
  allFiles: boolean;
  blocksApi: RefObject<BlockApi | null>;
  changeTheme: (t: Theme) => void;
  closeFile: () => void | "" | null;
  closeHub: () => void;
  createFiles: (paths: string[], openIt: boolean) => Promise<string[]>;
  editor: EditorSettings;
  examples: Example[];
  fail: (e: unknown, title?: string) => number;
  fileSteps: FileHistory;
  fit: ReturnType<typeof usePanelFit>;
  flush: RefObject<() => Promise<void>>;
  focusMode: { on: boolean; toggle: () => void; leave: () => void };
  fromTemplate: () => void;
  glance: (p: string) => void;
  hub: HubConf | null;
  inFiles: boolean;
  items: Item[];
  keep: (p: string | null) => void;
  liveView: RefObject<EditorView | null>;
  locked: string | undefined;
  missing: string[];
  mode: Mode;
  newNote: (dir?: string, type?: string) => void;
  note: NoteData | null;
  noteMenu: (at?: number | null) => MenuEntry[];
  noteSize: { size: number; bigger: () => void; smaller: () => void; usual: () => void };
  offerExample: (o: PackageOffer) => void;
  openAbout: () => void;
  openExample: (id: string) => Promise<number | void | undefined>;
  openFile: () => void;
  openFolder: () => void;
  openSwitcher: () => void;
  /** A folder the shell picks, else one typed (hubFlow.ts). */
  pickFolder: (title: string) => Promise<string | null>;
  own: (p?: string | null) => boolean;
  recentItems: MenuEntry[];
  ro: boolean;
  runAll: () => Promise<void>;
  setEditor: (next: EditorSettings) => void;
  setMode: Dispatch<SetStateAction<Mode>>;
  setShownFiles: (v: "important" | "all") => void;
  setTrashVersion: Dispatch<SetStateAction<number>>;
  shelf: TemplateShelf[];
  show: ReturnType<typeof useToasts>["show"];
  showFiles: () => void;
  shownItems: Item[];
  theme: Theme;
  undoWords: { files: boolean; undo: string; redo: string };
  ws: Workspace | null | undefined;
};

export function useWindowCommands(o: WindowCommandsOf) {
  const {
    actions,
    allFiles,
    blocksApi,
    changeTheme,
    closeFile,
    closeHub,
    createFiles,
    editor,
    examples,
    fail,
    fileSteps,
    fit,
    flush,
    focusMode,
    fromTemplate,
    glance,
    hub,
    inFiles,
    items,
    keep,
    liveView,
    locked,
    missing,
    mode,
    newNote,
    note,
    noteMenu,
    noteSize,
    offerExample,
    openAbout,
    openExample,
    openFile,
    openFolder,
    openSwitcher,
    pickFolder,
    own,
    recentItems,
    ro,
    runAll,
    setEditor,
    setMode,
    setShownFiles,
    setTrashVersion,
    shelf,
    show,
    showFiles,
    shownItems,
    theme,
    undoWords,
    ws,
  } = o;
  const { current, preview } = useTabs();
  const { page, setPage, setHideL } = useLayout();
  const { setSettings, setSearch, setTrashOpen, setDlg, setAsk, setMaking } = useDialogs();
  // Screenshot and annotate (Alt S, the kit's): Save puts the files into the hub's screenshots/, over the ones
  // there (they go to the trash); none in an example
  const shot = useScreenshot({
    app: "malachite",
    folder: hub?.name,
    save: ws && !ro ? screenshotSave(api.upload) : null,
    // the hub's files, minor ones too: the name offered is free, and one that is there asks before it is replaced
    existing: () => items.map((i) => i.path),
    notify: show,
  });

  // ── the commands: the menu bar, the command search (Ctrl K) and the shortcuts read this one list (commands.ts) ──
  const editing = () => !ro && !!note && !note.sealed && mode === "source" && !!liveView.current;
  const all: Command[] = malachiteCommands({
    ws: ws ?? null,
    hubName: hub?.name,
    current,
    preview,
    recent: recentItems,
    locked,
    own: own(current),
    note: note ? { path: note.path, sealed: !!note.sealed, cells: note.cells.length } : null,
    undo: inFiles
      ? {
          files: true,
          undo: undoWords.undo,
          redo: undoWords.redo,
          canUndo: fileSteps.canUndo,
          canRedo: fileSteps.canRedo,
        }
      : {
          files: false,
          undo: undoWords.undo,
          redo: undoWords.redo,
          canUndo: () => (mode === "blocks" ? !!blocksApi.current?.canUndo() : editing()),
          canRedo: () => (mode === "blocks" ? !!blocksApi.current?.canRedo() : editing()),
        },
    editor,
    setEditor,
    page,
    source: mode === "source",
    shown: (side) => fit.shown(side),
    focus: { on: focusMode.on, onToggle: focusMode.toggle },
    files: allFiles ? "all" : "important",
    theme,
    templates: shelf.some((t) => t.notes.length) ? null : NO_TEMPLATES,
    missing: missing.length,
    hub: !!hub,
    examples,
    inserts: noteMenu(),
    on: {
      // Malachite reader in its own window (the Launcher makes it a Paperboat window; a browser, a tab), at the note
      // shown, else at the start of the contents
      reader: () =>
        window.open(
          `/reader/${current?.endsWith(".md") ? `?page=${encodeURIComponent(pageId(current))}` : ""}`,
          "Malachite reader",
        ),
      // the hub as a site: to the folder of its last export on this machine, else to one asked for (outside the hub);
      // the toast opens it as a static server shows it (/site/) or shows the folder
      exportSite: async () => {
        try {
          const last = (await api.siteFolder()).folder;
          const folder = last ?? (await pickFolder("Export the hub as a site to a folder"));
          if (!folder) return;
          const id = show({ ...toast("malachite.msg.site-exporting"), state: "working" });
          const r = await api.exportSite(folder).catch((e: Error) => {
            show({ id, ...toast("malachite.msg.site-export-failed", { error: e.message }), state: "failed" });
            return null;
          });
          if (!r) return;
          show({
            id,
            ...toast("malachite.msg.site-exported", { pages: r.pages, folder: r.shown }),
            actions: [
              { label: "Open in browser", primary: true, run: () => window.open("/site/", "_blank", "noreferrer") },
              ...(hasShell() ? [{ label: "Show folder", run: () => void api.revealSite().catch(fail) }] : []),
            ],
          });
        } catch (e) {
          fail(e, "Couldn't export the hub as a site");
        }
      },
      // the note shown as one page with everything inside (a report): saved where the shell asks, else downloaded
      noteHtml: async () => {
        if (!current?.toLowerCase().endsWith(".md")) return;
        try {
          await flush.current(); // the note as typed
          const sh = guest ? null : shell(), // a path is the sharing computer's: others download it
            name = `${baseName(current).replace(/\.md$/i, "")}.html`;
          if (sh) {
            const to = await sh.pickSave(name, ["html"], "Export note as HTML");
            if (!to) return;
            const r = await api.noteHtml(current, to);
            show(toast("malachite.msg.note-html-saved", { note: baseName(current), path: r.shown ?? to }));
          } else {
            const r = await api.noteHtml(current);
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([r.html ?? ""], { type: "text/html" }));
            a.download = r.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
          }
        } catch (e) {
          fail(e, "Couldn't export the note as HTML");
        }
      },
      newNote: () => newNote(),
      connect: () => setDlg("connect"),
      openFile,
      openFolder,
      save: () => {
        flush.current();
      },
      saveAs: () => setDlg("save"),
      closeFile,
      closeHub,
      settings: (pg) => setSettings(pg),
      undoFiles: () => {
        void fileSteps.undo();
      },
      redoFiles: () => {
        void fileSteps.redo();
      },
      undo: () => {
        if (mode === "blocks") blocksApi.current?.undo();
        else {
          const v = liveView.current;
          if (v) undo(v);
        }
      },
      redo: () => {
        if (mode === "blocks") blocksApi.current?.redo();
        else {
          const v = liveView.current;
          if (v) redo(v);
        }
      },
      rename: () => current && actions.rename(current),
      copyLink: () => current && actions.copy(`[[${baseName(current).replace(/\.md$/, "")}]]`, "Link"),
      copyPath: () => current && actions.copy(current, "Path"),
      trash: () => current && actions.trash(current),
      find: () => {
        if (mode === "blocks") blocksApi.current?.find();
        else {
          const v = liveView.current;
          if (v) {
            openSearchPanel(v);
          }
        }
      },
      search: () => setSearch((o) => !o),
      page: setPage,
      toggle: fit.toggle,
      setFiles: setShownFiles,
      source: () => setMode((m) => (m === "source" ? "blocks" : "source")),
      bigger: noteSize.bigger,
      smaller: noteSize.smaller,
      usual: noteSize.usual,
      setTheme: changeTheme,
      fromTemplate,
      createMissing: () => {
        createFiles(missing, false);
      },
      runAll: () => {
        runAll();
      },
      seal: () => note && actions.seal(note.path),
      graph: () => note && actions.graph(note.path),
      restart: (l) => {
        api.restart(l).catch(fail);
      },
      makePackage: () =>
        hub && !ro
          ? setMaking({})
          : show(toast("malachite.msg.make-package-unavailable", { why: locked ?? "open a hub first" })),
      runtimes: () => {
        api.manageRuntimes().catch(fail);
      },
      showTrash: () => {
        setPage("notes");
        setHideL(false);
        setTrashOpen(true);
      },
      emptyTrash: () =>
        setAsk({
          help: HELP["empty-trash"],
          title: "Empty the trash?",
          note: "Everything in it leaves the hub for good; it can't be restored.",
          danger: true,
          ok: "Empty trash",
          run: () => api.emptyTrash().then(() => setTrashVersion((n) => n + 1), fail),
        }),
      docs: openDocs,
      issue: () => {
        window.open("https://github.com/paperboatlab/malachite/issues/new", "_blank", "noopener");
      },
      keys: () => setSettings("shortcuts"),
      about: () => openAbout(),
      keep,
      openExample: (id) => {
        void openExample(id);
      },
      offerExample: (e) =>
        offerExample({
          id: e.id,
          name: e.name,
          pkg: e.package!,
          version: e.version ?? undefined,
          index: e.index ?? undefined,
        }),
      files: showFiles,
      switchApp: openSwitcher,
    },
  });
  const commands = guestCommands([...all, ...captureCommands(shot.commands)]); // from another computer: what it may do
  useShortcuts(commands);
  // F1: the docs' page of the panel, page or dialog with the focus (its help id); elsewhere, Malachite's docs
  useEffect(() => {
    const on = f1Key(openDocs);
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
  // what Search offers: built when it opens (every note and file: not on every redraw)
  const searchItems = (): SearchItem[] => [
    ...shownItems
      .filter((i) => i.type === "md")
      .map(
        (i): SearchItem => ({
          id: `n:${i.path}`,
          label: i.title,
          detail: i.path,
          group: "Notes",
          scope: "Notes",
          icon: "markdown",
          run: () => glance(i.path),
        }),
      ),
    ...shownItems
      .filter((i) => i.type !== "md")
      .map(
        (i): SearchItem => ({
          id: `f:${i.path}`,
          label: baseName(i.path),
          detail: folderOf(i.path),
          group: "Files",
          scope: "Files",
          icon: "file",
          run: () => glance(i.path),
        }),
      ),
    // a note's diagrams' labels: "Retune" finds the note whose diagram says it
    ...shownItems
      .filter((i) => i.diagrams)
      .flatMap((i) =>
        [...new Set(i.diagrams!.flatMap((d) => items.find((x) => x.path === d)?.labels ?? []))].map(
          (l): SearchItem => ({
            id: `d:${i.path}:${l}`,
            label: l,
            detail: `${i.title} · in its diagram`,
            group: "Diagrams",
            scope: "Notes",
            icon: "markdown",
            run: () => glance(i.path),
          }),
        ),
      ),
    ...[...new Set(shownItems.flatMap((i) => i.tags))].sort().map(
      (t): SearchItem => ({
        id: `t:${t}`,
        label: `#${t}`,
        detail: `${shownItems.filter((i) => i.tags.includes(t)).length} notes`,
        group: "Tags",
        scope: "Notes",
        icon: "tag",
        run: () => setPage("views"),
      }),
    ),
    ...commands
      .filter((c) => !c.quiet && !c.sub)
      .map(
        (c): SearchItem => ({
          id: `c:${c.id}`,
          label: c.label,
          shortcut: c.shortcut,
          group:
            c.group === EXAMPLES_TO_INSTALL
              ? EXAMPLES_TO_INSTALL_LABEL
              : (MENUS.find((m) => m.id === c.menu)?.label ?? "Commands"),
          scope: "Commands",
          icon: c.icon,
          disabled: !isEnabled(c),
          why: c.why,
          run: c.run,
          ...(c.meta ? { detail: c.meta } : {}),
        }),
      ),
  ];
  // Ctrl K's line over the keys for an example of a package you don't have: what Enter does
  const exampleFooter = (sel: SearchItem | undefined) => {
    const e =
      sel?.group === EXAMPLES_TO_INSTALL_LABEL
        ? examples.find((x) => `c:example:${x.id}` === sel.id && x.source === "index")
        : undefined;
    return e ? exampleLine(e) : undefined;
  };

  /** Our picker's preview of a note: its title, when it changed, its size. */
  return { commands, exampleFooter, searchItems, shot };
}
