// Malachite's page (agent-docs/rebrand/apps/malachite): the bar (the menu bar, the hub's workspace well, the
// keys, the window keys), the rail (Notes, Views, Graph, Log; the foot Search, Settings, Help), and on Notes the
// hub's files, the note and its Links as cards that hide to slim bars. With no hub open, the Start page (the
// one file workflow, agent-docs/rebrand/apps/files: Malachite works in hubs only). The parts are the kit's
// (@paperboatlab/ui): the menus and the command registry, the workspace parts, the file tree, the editor and
// its languages, the plot, the canvas layout; Malachite brings the hub, its notes and cells. Files are the record.
import type { EditorView } from "@codemirror/view";
import {
  commandKey,
  DocsScope,
  type Example,
  readStored,
  type Theme,
  Toasts,
  useBarFit,
  useFocusMode,
  usePanelFit,
  usePanelWidth,
  useScale,
  useTheme,
  useEngineNotices,
  useToasts,
  writeStored,
} from "@paperboatlab/ui";
import { DocStates, editorOf, editorPatch, type EditorSettings, orderTabs } from "@paperboatlab/ui/editor";
import { normalizeReaderMargin, READER_MARGINS } from "@paperboatlab/ui/reader";
import type { FileEntry, FileTreeHandle } from "@paperboatlab/ui/files";
import {
  baseName,
  fileClick,
  type LoadedSettings,
  Morph,
  type RecentEntry,
  useOpening,
  useSettings,
} from "@paperboatlab/ui/workspace";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { split } from "../shared/frontmatter.ts";
import { LANGS } from "../shared/langs.ts";
import {
  api,
  listen,
  type Entry,
  type HubConf,
  type Item,
  type KnownHub,
  type Lang,
  type Links,
  type LogEvent,
  NoAnswer,
  type NoteData,
  type Run,
  settingsIO,
  type Workspace,
} from "./api.ts";
import type { Mode } from "./commands.ts";
import { missingIn } from "./create.ts";
import { AboutDialog } from "./AboutDialog.tsx";
import { ClashDialog } from "./ClashDialog.tsx";
import { useFileActions } from "./fileActions.ts";
import { extOf, knowApps, ownerOf, type RegistryApp } from "./files.tsx";
import { FilesPanel } from "./FilesPanel.tsx";
import { useFileTree } from "./fileTree.tsx";
import { hasTocBlock, useHubContents } from "./tocLook.ts";
import { tocFixes } from "./tocFixes.ts";
import { type FilesOrder, hasToctree, NO_GHOSTS, ordered } from "./treeOrder.ts";
import { hubLinks } from "./Graph.tsx";
import { docsAt, HELP, news } from "./help.ts";
import type { MessageId } from "../shared/messages.ts";
import { Disconnected } from "./Disconnected.tsx";
import { HubBanners } from "./HubBanners.tsx";
import { HubDialogs } from "./HubDialogs.tsx";
import { opened, useHubFlow } from "./hubFlow.ts";
import { type PlainText, useHubLoad } from "./hubLoad.ts";
import { useHubNeeds } from "./hubNeeds.ts";
import { useHubPageActs } from "./hubPageActs.ts";
import { LinksPanel } from "./LinksPanel.tsx";
import type { CodeLook } from "./Note.tsx";
import { NoteBay } from "./NoteBay.tsx";
import { useNoteEditing } from "./noteEditing.tsx";
import { mergeView } from "./mergeView.ts";
import { noteSizeKeys } from "./noteSize.ts";
import { OpenDialogs } from "./OpenDialogs.tsx";
import { OtherPages } from "./OtherPages.tsx";
import { useServerEvents } from "./serverEvents.ts";
import { SharedStates } from "./sharedStates.ts";
import { appBase, guest, sharedHub } from "./guest.ts";
import { onBack, onWay, showsHub, tell, wayNow } from "./connection.ts";
import { useFocusBack } from "./focusBack.ts";
import { StartPage } from "./StartPage.tsx";
import { PageProvider, useDialogs, useLayout, useTabs } from "./state/context.tsx";
import { useNoteHistory } from "./noteHistory.ts";
import { useTabActions } from "./tabActions.ts";
import type { TemplateShelf } from "./templateWords.ts";
import { TopBar } from "./TopBar.tsx";
import { useSharedHub, HubPeople } from "@paperboatlab/ui/workspace";
import { People } from "./People.tsx";
import { peopleRows } from "./peopleRows.ts";
import { useLive } from "./useLive.ts";
import { useDraft } from "./useDraft.ts";
import { FILES_W, LINKS_W, NOTE_MIN, ROW_FIXED } from "./widths.ts";
import { useViewFiles } from "./useViewFiles.ts";
import { useWindowActions } from "./windowActions.ts";
import { useWindowCommands } from "./windowCommands.tsx";
import { WindowDialogs } from "./WindowDialogs.tsx";
import { WindowRail } from "./WindowRail.tsx";

/** A note is edited in Blocks; its Markdown, raw, only from Ctrl K › Edit source. */

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

export function App({ settings }: { settings: LoadedSettings }) {
  return (
    <PageProvider kept={keptLayout}>
      <Window settings={settings} />
    </PageProvider>
  );
}

function Window({ settings: loaded }: { settings: LoadedSettings }) {
  // every app's settings ($PAPERBOAT_HOME/settings.json through the kit's schema), live: a change anywhere shows here
  const [shared, set] = useSettings(settingsIO, loaded);
  // Blocks, the one-mode editor in the making, only when Settings › Malachite › Preview asks for it
  const theme = shared.theme;
  const shown = useTheme(theme);
  useScale(shared.scale);
  // Settings › Editor: the note's editor, its cells and the other files
  // in malachite.toml (the kit's ConfigStore), so every Malachite window has them whatever its port; this browser's
  // copy (malachite.editor) paints the first frame and seeds a first file, which is how an older choice carries over
  const editor = useMemo(() => editorOf(shared), [shared]);
  const setEditor = useCallback(
    (next: EditorSettings) => {
      for (const [k, v] of Object.entries(editorPatch(next, editor))) set(k, v);
    },
    [editor, set],
  );
  const look: CodeLook = useMemo(() => ({ settings: editor, appTheme: shown }), [editor, shown]);
  const shownFiles = shared["malachite.files"],
    setShownFiles = (v: "important" | "all") => set("malachite.files", v); // Important files (the default) or All files
  const allFiles = shownFiles === "all";
  // Files' order (malachite#378): the hub's contents (index.md's toctree), or by name
  const filesOrder: FilesOrder = shared["malachite.files.order"] === "name" ? "name" : "contents",
    setFilesOrder = (v: FilesOrder) => set("malachite.files.order", v);
  const noteSize = noteSizeKeys(Number(shared["malachite.noteSize"]), (n) => set("malachite.noteSize", n)); // the note text's size (the status bar's − 100 % +, Ctrl = and Ctrl -)
  // Settings › Malachite › Margin (malachite#397): the note column's width, the same presets the reader draws
  // (Settings › Hub › Reader › Margin), as the bay's --note-doc-max
  const noteDocMax = READER_MARGINS.find((m) => m.value === normalizeReaderMargin(shared["malachite.margin"]))!.max;
  // a note's text always wraps, at the note text's size
  const prose = useMemo(
    () => ({
      ...editor,
      wrap: true,
      fontSize: editor.fontSize * noteSize.size,
      lineHeight: Math.round(editor.lineHeight * noteSize.size),
    }),
    [editor, noteSize.size],
  );
  // the window's dialogs (client/state/dialogs.ts)
  const { setAbout, setAsk, setNotHub, unsaved, setUnsaved } = useDialogs();
  const [ws, setWs] = useState<Workspace | null | undefined>(undefined); // undefined: not asked yet; null: the Start page
  const [home, setHome] = useState<string>();
  const [recent, setRecent] = useState<RecentEntry[]>([]); // $PAPERBOAT_HOME/recent.json, every app's
  const [hub, setHub] = useState<HubConf | null>(null);
  // the kit's file tree: Files' head (Collapse all), its menu (Set icon…) and the file actions (a rename) reach it
  const treeView = useRef<FileTreeHandle>(null);
  const [hubs, setHubs] = useState<KnownHub[]>([]);
  const [restored, setRestored] = useState(0);
  const [registry, setApps] = useState<RegistryApp[]>([]);
  const apps = useMemo(() => registry.filter((a) => a.installed), [registry]); // installed beside Malachite: they open their own files
  const [tree, setTree] = useState<Entry[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  // the page shown, the rail's width and the panels hidden (client/state/layout.ts)
  const { page, setPage, wide, hideL, setHideL, hideR, setHideR } = useLayout();
  // Files and Links shown or hidden, kept as the other apps keep theirs: a page loaded again (a reload, Back through a
  // morph) has them as they were, so focus mode, kept too, still holds
  useEffect(() => {
    writeStored("malachite.panels", { l: hideL, r: hideR });
  }, [hideL, hideR]);
  // Focus mode (Ctrl Shift F, View › Focus mode; Ctrl Shift Enter is Run all cells): Files and Links collapse, the note stays; the same
  // key opens them again as they were
  const panelsHidden = useMemo(() => ({ l: hideL, r: hideR }), [hideL, hideR]);
  const setPanelsHidden = useCallback((h: Record<string, boolean>) => {
    setHideL(!!h.l);
    setHideR(!!h.r);
  }, []);
  const focusMode = useFocusMode({ hidden: panelsHidden, onHidden: setPanelsHidden, remember: "malachite.focus" });
  // Files and Links as laid out: those the window has no room for folded, one opened again lying over the note. Every
  // show or hide of either goes through it (Ctrl B, Ctrl Alt B, View, the Panels key, their hide keys and slim bars);
  // the fold is never stored, so a wider window gives back what the user had
  // their widths, dragged on the inner edge (the kit's Panel `onWidth`): kept in the browser, held to the window, and
  // what the fit counts
  const [filesW, setFilesW] = usePanelWidth("malachite.files", FILES_W, { mainMin: NOTE_MIN });
  const [linksW, setLinksW] = usePanelWidth("malachite.links", LINKS_W, { mainMin: NOTE_MIN });
  const fit = usePanelFit({
    hidden: panelsHidden,
    onHidden: setPanelsHidden,
    panels: { r: linksW, l: filesW },
    main: NOTE_MIN,
    fixed: ROW_FIXED,
    rail: wide ? 208 : 52,
  });
  const [trashVersion, setTrashVersion] = useState(0);
  // the open tabs, kept per hub, the shown one, the preview and the pinned (client/state/tabs.ts)
  const { tabs, current, preview, setPreview, pinned } = useTabs();
  const [revealed, setRevealed] = useState<{ path: string } | null>(null); // Reveal in Files: the kit's tree goes to it
  const [note, setNote] = useState<NoteData | null>(null);
  const noteRef = useRef(note); // for the files event: a run card's file changed
  noteRef.current = note;
  // a text file that isn't a note, with the file it is the text of: until the shown file's own text comes none shows,
  // not the file before's (its editor would take that, and its first edit save it over this file)
  const [plainOf, setPlain] = useState<PlainText | null>(null);
  const plain = plainOf?.path === current ? plainOf.text : null;
  const [mode, setMode] = useState<Mode>("blocks");
  // the runtimes the manifest has a session for (runtimes.list): '/' offers a snippet in each, no other
  const [installed, setInstalled] = useState<string[]>([]);
  useEffect(() => {
    if (mode === "blocks")
      api.runtimes().then(
        (p) => setInstalled(p.runtimes.map((r) => r.name).filter((n) => n in LANGS)),
        () => setInstalled([]),
      );
  }, [mode]);
  const [ctx, setCtx] = useState<{ x: number; y: number; at: number | null } | null>(null);
  const [front, setFrontState] = useState<{ path: string; text: string } | null>(null); // the front matter as typed: the properties table's
  const frontRef = useRef(front);
  const setFront = (f: { path: string; text: string } | null) => {
    frontRef.current = f;
    setFrontState(f);
  };
  const [links, setLinks] = useState<Links | null>(null);
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const [peekVersion, setPeekVersion] = useState(0);
  const [log, setLog] = useState<LogEvent[]>([]);
  const [examples, setExamples] = useState<Example[]>([]);
  // New note from a template: the installed templates (yours, in every hub), asked again as the window
  // comes back (a package installed from the Launcher brings some) and as the picker opens
  const [shelf, setShelf] = useState<TemplateShelf[]>([]);
  const loadShelf = useCallback(() => api.templates().then(setShelf, () => setShelf([])), []);
  const notes = useToasts();
  const opener = useOpening(); // a hub on its way: Start, the well and Open a hub say so
  const { toasts, show, dismiss, copy } = notes;
  // what the page only read isn't said while the window waits for its server: it is read again then (connection.ts)
  const fail: typeof notes.fail = useCallback(
    (e, title) => (e instanceof NoAnswer && e.again && e.read ? -1 : notes.fail(e, title)),
    [notes.fail],
  );
  const engine = useEngineNotices(listen, { show, dismiss, app: "malachite", makeMachine: api.makeMachine });
  // A version now, whatever the idle time left pending (the server says whether anything had): when a note that was
  // typed in is left for another, and on an explicit save. Never in the way: a hub that keeps no versions says nothing.
  const checkpoint = useCallback(() => void api.checkpointHistory().catch(() => {}), []);
  const typedIn = useRef(new Set<string>()); // the files typed in since their last version
  // what is typed and not yet saved (useDraft.ts): saved 700 ms after the last key, on Ctrl S, and before what needs it
  const {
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
    refused,
    clashed,
    unsent,
    resolve: answer,
    later,
  } = useDraft({
    session: (p) => sessions.get(p),
    locked: () => lockedRef.current,
    onSaved: (p) => {
      if (extOf(p) === "md")
        api.note(p).then(
          (n) => currentRef.current === p && setNote(n),
          () => {},
        ); // the note as saved (properties, cells)
    },
    onTyped: (path, text, first) => {
      typedIn.current.add(path);
      if (first) keep(path); // the first key in this file keeps a preview, even while another file's draft still saves
      if (extOf(path) === "md") {
        // the properties table follows the front matter: redrawn only when it changes
        const m = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/.exec(text),
          f = m ? m[0] : "",
          o = frontRef.current;
        if (!o || o.path !== path || o.text !== f) setFront({ path, text: f });
      }
    },
    // another window's or program's changes, in other lines than what is typed: into the editor that shows the file
    onMerged: (path, mine, merged, step) => {
      if (step && path !== currentRef.current && docStates instanceof SharedStates) docStates.loaded(path, merged);
      if (extOf(path) !== "md") {
        if (path === currentRef.current && plainView.current) mergeView(plainView.current, merged, step);
      } else if (path === currentRef.current && noteRef.current?.path === path) {
        if (modeRef.current === "blocks") blocksApi.current?.merge(mine, merged, step);
        else if (liveView.current) mergeView(liveView.current, merged, step);
        setFront(null); // the properties table reads the note again
      }
    },
    show,
    asking: !!unsaved,
  });
  const { answerHub, hubNeeds, installNeeds, needs, needsHub } = useHubNeeds({ fail, show });
  const currentRef = useRef(current);
  currentRef.current = current;
  // each file's undo, kept while other files show: the shown, a pinned or an unsaved one never
  // dropped for room
  const [docStates] = useState(() => (sharedHub ? new SharedStates() : new DocStates()));
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const plainView = useRef<EditorView | null>(null);
  docStates.hold = (p) => p === currentRef.current || pinned.has(p) || unsavedFiles().includes(p);
  const sessionNote = useRef<Partial<Record<Lang, number>>>({});

  const wsId = ws?.hub ?? null;
  const wsRef = useRef(wsId);
  wsRef.current = wsId;
  // an example opened where it is: the server says so, with its name, however the window was opened (with or
  // without ?example=, paperboat tells it), as does this window's URL for the hub it first opened.
  // Read-only: nothing on the page changes it (the server refuses anyway); its banner copies it
  const firstHub = useRef<string | null | undefined>(undefined);
  if (firstHub.current === undefined && ws !== undefined) firstHub.current = wsId;
  const example = ws?.example ?? (opened && ws && ws.hub === firstHub.current ? { id: opened.id } : undefined);
  const exampleName = example && (opened?.id === example.id ? opened.name : (example.name ?? ws?.name ?? "It"));
  const locked = example ? `${exampleName} is an example: copy it to change it` : undefined;
  const ro = !!locked;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const { session, sessions, people } = useLive({
    hub: wsId,
    note: !ro && note?.path === current ? note : null,
    changed: (p, text) => {
      liveText(p, text);
      if (currentRef.current !== p) return;
      if (modeRef.current === "source" && liveView.current) mergeView(liveView.current, text, false);
      setFront({ path: p, text: text.slice(0, text.length - split(text).body.length) });
    },
    failed: liveFailed,
    saved: (p) => {
      savedAgain(p);
      if (textOf(p) !== undefined) {
        dropDraft(p);
        if (unsaved && (unsaved.closing ? !unsavedFiles().length : currentRef.current === p)) setUnsaved(null);
        if (currentRef.current === p) load(p, true);
      }
    },
    reload: (p) => load(p, true),
  });
  const changeTheme = (t: Theme) => set("theme", t);
  useEffect(() => writeStored("malachite.rail.wide", wide), [wide]);
  useEffect(() => {
    if (wsId) writeStored(`malachite.tabs:${wsId}`, tabs);
  }, [tabs]);
  useEffect(() => {
    if (wsId) writeStored(`malachite.tab:${wsId}`, current);
  }, [current]);
  useEffect(() => {
    if (wsId) writeStored(`malachite.preview:${wsId}`, preview);
  }, [preview]);
  // a preview is never pinned, and one closed, renamed or moved is gone (a renamed one comes back kept)
  useEffect(() => {
    if (preview && (pinned.has(preview) || !tabs.includes(preview))) setPreview(null);
  }, [preview, pinned, tabs]);
  useEffect(() => {
    if (wsId) writeStored(`malachite.pinned:${wsId}`, [...pinned]);
  }, [pinned]);
  const strip = useMemo(() => orderTabs(tabs, pinned), [tabs, pinned]);

  const reload = useCallback(() => {
    api.tree().then(setTree, fail);
    api.index().then(setItems, fail);
  }, [fail]);
  const loadRecent = useCallback(
    () =>
      api.recent().then(
        (r) => setRecent(r.recent),
        () => {},
      ),
    [],
  );
  const loadWs = useCallback(
    () =>
      api.workspace().then((r) => {
        showsHub(r.workspace);
        setWs(r.workspace);
        setHome(r.home);
        if (r.notHub) setNotHub(r.notHub);
        // what the hub has to say once it has opened (a line added to its .gitignore), as the catalogue words it
        for (const n of r.notices ?? []) show(news({ id: n.id as MessageId, title: n.title, detail: n.detail }));
      }, fail),
    [fail, show],
  );
  useEffect(() => {
    loadWs();
    api.examples().then(setExamples, () => {});
  }, [loadWs]);
  // the apps installed beside Malachite: read when the page loads, and again when the window is back in front (an app may
  // have been installed or removed in a terminal meanwhile, malachite#354) and when a file another app owns is opened
  const lastApps = useRef("");
  const readApps = useCallback((fresh: boolean) => {
    api.apps(fresh).then(
      (all) => {
        const now = JSON.stringify(all);
        if (now === lastApps.current) return;
        lastApps.current = now;
        knowApps(all);
        setApps(all);
      },
      () => {
        lastApps.current = "";
        setApps([]);
      },
    );
  }, []);
  useEffect(() => {
    readApps(false);
    const back = () => {
      if (document.visibilityState !== "hidden") readApps(true);
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [readApps]);
  useEffect(() => {
    if (current && ownerOf(current)) readApps(false); // the server keeps what it read for 10 s
  }, [current, readApps]);
  const { load, pending } = useHubLoad({
    live: (p) => sessions.has(p),
    blocksApi: () => blocksApi.current,
    currentRef,
    docStates,
    draft,
    dropAll,
    dropDraft,
    fail,
    liveView: () => liveView.current,
    loadRecent,
    modeRef,
    needs,
    needsHub,
    noteRef,
    onDisk,
    open: (p, side, view, glance) => open(p, side, view, glance),
    plainView,
    savingOf,
    reload,
    setFront,
    setHub,
    setHubs,
    setItems,
    setLinks,
    setLog,
    setNote,
    setPlain,
    setRuns,
    setTree,
    show,
    showDraft,
    fromDisk,
    wsId,
  });

  useServerEvents({
    currentRef,
    dismiss,
    draft,
    engine,
    fail,
    load,
    loadShelf,
    loadWs,
    noteRef,
    opener,
    reload,
    saved,
    sessionNote,
    setItems,
    setLinks,
    setLog,
    setPeekVersion,
    setRunning,
    setRuns,
    setTree,
    show,
  });
  useEffect(() => {
    if (page === "log") api.log().then(setLog, fail);
  }, [page, fail]);
  useFocusBack(useSyncExternalStore(onWay, wayNow) !== "here" || !!clash);
  // the server is back after a loss (malachite#558): what shows is read again, and what was typed meanwhile is saved
  useEffect(
    () =>
      onBack(() => {
        void loadWs();
        tell({ type: "views" });
        if (!guest) settingsIO.get().then((settings) => tell({ type: "settings", settings }), fail);
        setRunning({});
        setPeekVersion((v) => v + 1);
        if (page === "log") api.log().then(setLog, fail);
        if (!wsRef.current) return;
        api.hub().then(setHub, fail);
        reload();
        setRuns((m) =>
          Object.fromEntries(Object.entries(m).filter(([, r]) => r.state !== "running" && r.state !== "queued")),
        );
        load(currentRef.current, true);
        void saveAll();
      }),
    [loadWs, load, reload, saveAll, fail, page],
  );

  const { closeTabs, glance, keep, open } = useTabActions({
    currentRef,
    editor,
    loadRecent,
    saveAll,
    setMode,
    strip,
    unsavedFiles,
  });
  useEffect(() => {
    const pg = new URLSearchParams(location.search).get("page");
    if (pg === "graph" || pg === "views" || pg === "log") setPage(pg);
  }, []);
  // another note shows: the one that was typed in gets its version, once what was typed in it is saved (hubLoad.ts)
  const left = useRef(current);
  useEffect(() => {
    const was = left.current;
    left.current = current;
    if (was && was !== current && typedIn.current.delete(was))
      void (savingOf(was) ?? Promise.resolve()).then(checkpoint);
  }, [current, savingOf, checkpoint]);
  // Ctrl S, wherever the key is heard (the editor's own key, the window's Save): the save comes first, then the version
  useEffect(() => {
    const save = (e: KeyboardEvent) => {
      if (e.repeat || !commandKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "s") return;
      setTimeout(() => {
        const p = currentRef.current;
        void flush.current().then(() => {
          if (p) typedIn.current.delete(p);
          checkpoint();
        });
      }, 0);
    };
    addEventListener("keydown", save, true);
    return () => removeEventListener("keydown", save, true);
  }, [flush, checkpoint]);

  // links resolve by path and name only: the same function while only what is in files changes (a save), so a
  // note's rendering stays as it is
  const pathList = useMemo(() => items.map((i) => i.path).join("\n"), [items]);
  const resolve = useMemo(() => {
    const paths = pathList ? pathList.split("\n") : [],
      byName = new Map<string, string>();
    for (const p of paths) {
      const n = baseName(p).toLowerCase();
      byName.set(n.replace(/\.md$/, ""), p);
      byName.set(n, p);
    }
    const has = new Set(paths);
    return (l: string) => (has.has(l) ? l : has.has(`${l}.md`) ? `${l}.md` : (byName.get(l.toLowerCase()) ?? null));
  }, [pathList]);
  const allLinks = useMemo(() => hubLinks(items, resolve), [items, resolve]);
  /** The open note's links to files not written yet that Create can start (Note › Create all missing). */
  const missing = useMemo(() => (note ? missingIn(note.body, note.path, resolve) : []), [note, resolve]);

  // the hub's files as the kit's tree rows: in Important files, no minor one but the open file (and its folders),
  // which says it is hidden there. Never the hub's own .paperboat: it is not a file of the user's, and its file may
  // be open (the hub's settings) without the folder ever showing (malachite#476)
  const sharedView = useSharedHub(appBase ? "malachite" : undefined, current);
  const shownPath = revealed?.path ?? current;
  const entries = useMemo(() => {
    const out: FileEntry[] = [];
    const present = peopleRows(people);
    const conflict = new Set(hub?.conflicts ?? []); // a sync client's copy: marked so it gets looked at
    const walk = (es: Entry[], depth: number) => {
      for (const e of es) {
        const hidden = !allFiles && e.minor;
        if (hidden && (e.path === ".paperboat" || (shownPath !== e.path && !shownPath?.startsWith(`${e.path}/`))))
          continue;
        const badge = conflict.has(e.path) ? "conflict" : hidden && e.kind === "file" ? "hidden" : undefined;
        const at = out.push({
          path: e.path,
          name: e.name,
          depth,
          kind: e.kind === "dir" ? "folder" : "file",
          people: sharedView ? sharedView.files[e.path] : present.filter((p) => p.path === e.path).map((p) => p.disc),
          ...(badge ? { badge } : {}),
          ...(e.icon ? { icon: e.icon } : {}),
        });
        if (e.children) walk(e.children, depth + 1);
        if (e.children?.length && out.length === at) out.pop(); // a folder of minor files only (views/): hidden with them
      }
    };
    walk(tree, 0);
    return out;
  }, [tree, hub?.conflicts, allFiles, shownPath, people, sharedView]);
  // Rename…'s prompt for a note a toctree lists (tocFixes, set once the fixes are made below)
  const renamedRef = useRef<(from: string, to: string) => void>(() => {});
  const shownItems = useMemo(() => (allFiles ? items : items.filter((i) => !i.minor)), [items, allFiles]);
  // the hub's contents, while Files follows them or the open note has a toctree (its Contents card checks them)
  const contents = useHubContents(items, filesOrder === "contents" || hasTocBlock(note?.text));
  // the tree's rows in Files' order, with a ghost row for each toctree line to no note (treeOrder.ts)
  const treeRows = useMemo(() => ordered(entries, contents, filesOrder), [entries, contents, filesOrder]);
  const {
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
  } = useFileActions({
    treeView,
    allLinks,
    apps,
    closeTabs,
    copy,
    currentRef,
    dirty,
    docStates,
    entries,
    fail,
    glance,
    items,
    keep,
    load,
    loadShelf,
    locked,
    open,
    openApp: (app: string, p: string, copy: boolean) => openApp(app, p, copy),
    reload,
    renamed: (from: string, to: string) => renamedRef.current(from, to),
    setRevealed,
    setTrashVersion,
    show,
    dismiss,
    showFiles: () => fit.set("l", false),
    strip,
    tree,
    ws,
    wsId,
    others,
    saveAll,
    unsavedFiles,
  });
  useEffect(() => setRevealed(null), [current]);

  const {
    appFor,
    card,
    createFiles,
    onLink,
    openApp,
    openSwitcher,
    runAll,
    runCell,
    settle,
    showFiles,
    stopCell,
    switchTo,
  } = useWindowActions({
    sharedView,
    apps,
    clashed,
    draft,
    fail,
    flush,
    glance,
    hub,
    keep,
    load,
    locked,
    open,
    prune,
    recent,
    reload,
    setRuns,
    shared,
    show,
    step,
    ws,
    saveAll,
  });
  // Only deliberate file picks follow the preference. Links and tab navigation stay in this hub.
  const pickFile = (path: string, keep = false) => {
    const target = fileClick(path, { apps: registry, self: "malachite", click: shared.otherFiles ?? "preview" });
    const url = sharedView?.destination(path);
    if (url)
      void settle().then((ok) => {
        if (ok) location.assign(url);
      }, fail);
    else if (appBase && path.toLowerCase().endsWith(".psf"))
      window.open(
        appBase.slice(0, -"malachite".length) + "simplicial/?open=" + encodeURIComponent(path),
        "_blank",
        "noopener",
      );
    else if (!guest && target.go === "app") void openApp(target.app.name, path, false);
    else if (keep) open(path);
    else glance(path);
  };
  // the contents' fixes: a ghost row's menu, a drag in contents order, the rename prompts (tocFixes.ts)
  const titles = useMemo(() => new Map(items.filter((i) => i.type === "md").map((i) => [i.path, i.title])), [items]);
  const filePaths = useMemo(() => new Set(items.map((i) => i.path)), [items]);
  const noteHistory = useNoteHistory(
    wsId,
    note?.path === current || (plain !== null && current && extOf(current) !== "svg") ? current : null,
    filePaths,
    open,
  );
  const fixes = tocFixes({
    contents,
    createFiles,
    draft,
    fail,
    flush,
    locked,
    move: actions.move,
    open,
    reload,
    resolve,
    setAsk,
    show,
    titles,
  });
  renamedRef.current = fixes.renamed;
  const {
    blockRun,
    blocksApi,
    codePalette,
    dropBlocks,
    embedCreatable,
    embedCreate,
    embedTargets,
    fileKeys,
    followLink,
    keepBackup,
    linkLook,
    liveView,
    mediaFor,
    mermaidToDrawing,
    noteExt,
    noteKeys,
    noteMenu,
    renderEmbed,
    setProps,
    toc,
  } = useNoteEditing({
    appFor,
    card,
    clashed,
    createFiles,
    current,
    currentRef,
    draft,
    fail,
    flush,
    glance,
    items,
    locked,
    lockedRef,
    look,
    contents,
    fixes,
    mode,
    note,
    onLink,
    open,
    openApp,
    reload,
    resolve,
    ro,
    runAll,
    runCell,
    runs,
    show,
    stopCell,
  });

  // About asks the server for the hub format and Paperboat's version as it opens
  const openAbout = () => {
    setAbout({});
    api.about().then(
      (r) => setAbout((a) => a && r),
      () => {},
    );
  };

  const {
    closeFile,
    closeHub,
    copyExample,
    copyTo,
    exampleOfferAdapter,
    newHub,
    offerExample,
    onRecent,
    openExample,
    openFile,
    openFolder,
    openPath,
    pickFolder,
    recentItems,
    saveAs,
    switchHub,
  } = useHubFlow({
    closeTabs,
    current,
    draft,
    dropDraft,
    example,
    examples,
    fail,
    flush,
    home,
    hubs,
    loadRecent,
    locked,
    note,
    open,
    opener,
    pending,
    plain,
    recent,
    reload,
    setExamples,
    setWs,
    show,
    ws,
    wsRef,
    saveAll,
    unsavedFiles,
  });

  const {
    commands: registered,
    exampleFooter,
    searchItems: listed,
    shot,
  } = useWindowCommands({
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
    glance: pickFile,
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
  });
  // The Save command makes a version too, as Ctrl S does: after the save it asks for one. The menu bar and Settings
  // read `commands`; Ctrl K's search has the same command among its items.
  const saveWithVersion = useCallback(
    (run: () => void) => {
      run();
      const p = currentRef.current;
      void flush.current().then(() => {
        if (p) typedIn.current.delete(p);
        checkpoint();
      });
    },
    [flush, checkpoint],
  );
  const commands = useMemo(
    () => registered.map((c) => (c.id === "file.save" ? { ...c, run: () => saveWithVersion(c.run) } : c)),
    [registered, saveWithVersion],
  );
  const searchItems = useCallback(
    () => listed().map((i) => (i.id === "c:file.save" ? { ...i, run: () => saveWithVersion(i.run) } : i)),
    [listed, saveWithVersion],
  );
  const { collapseAll, describe, fileTree } = useFileTree({
    tree: treeView,
    actions,
    contentsOrder: treeRows.ghosts !== NO_GHOSTS,
    current,
    entries: treeRows.entries,
    fixes,
    ghosts: treeRows.ghosts,
    fail,
    fileSteps,
    filesIn,
    pickFile,
    hub: hub ? { id: hub.id, name: hub.name } : null,
    items,
    own,
    refuse,
    reload,
    revealed,
    ro,
  });
  const t = current ? extOf(current) : "";
  const liveProps = useMemo(
    () => (note ? split(front?.path === note.path ? front.text : note.text).props : {}),
    [note, front],
  );
  const nRunning = Object.values(running).filter(Boolean).length;
  // the Hub page of Settings: what each of its keys does
  const { hubPageActs } = useHubPageActs({ copyTo, fail, hub, installNeeds, loadWs, setHub, setHubs, show });
  // in a window too narrow for the bar's keys: icons only (the kit's useBarFit; New note's name its .bar-label)
  const bar = useBarFit();
  const mdCount = items.filter((i) => i.type === "md").length;
  useViewFiles(ws === undefined ? undefined : wsId, show, (e) => fail(e));

  return (
    <DocsScope docs={docsAt()}>
      {/* the kit's own toasts link Learn more to Malachite's docs */}
      <div
        className={`win frame${ws ? "" : " start"}`}
        data-save-notice={
          (sharedHub &&
            toasts.some(
              (t) =>
                t.msg === "malachite.msg.save-failed" ||
                t.msg === "malachite.msg.restore-unsaved" ||
                t.msg === "malachite.msg.saved-again",
            )) ||
          undefined
        }
      >
        <Morph app="malachite" label="Malachite" before={settle} />
        <TopBar
          people={
            sharedView ? (
              <HubPeople hub={sharedView} open={(path) => pickFile(path, true)} />
            ) : (
              <People people={people} open={open} />
            )
          }
          {...{
            bar,
            closeHub,
            commands,
            fit,
            fromTemplate,
            home,
            hubs,
            nRunning,
            newHub,
            newNote,
            notes,
            openFolder,
            opener,
            peekVersion,
            recentItems,
            ro,
            shelf,
            showFiles,
            switchHub,
            ws,
          }}
        />

        {ws && <WindowRail {...{ mdCount, nRunning, openAbout }} />}

        {!ws && <StartPage {...{ home, newHub, onRecent, openFile, openFolder, opener, recent, ws }} />}
        {ws && (
          <main className="pages">
            <HubBanners
              {...{ copyTo, example, exampleName, examples, fail, home, hubNeeds, installNeeds, needs, ro, show }}
            />
            {page === "notes" && (
              <div className="notes-page" data-help={HELP.notes}>
                <FilesPanel
                  {...{
                    actions,
                    allFiles,
                    collapseAll,
                    contentsStart: hasToctree(contents) ? contents.start.path : null,
                    fail,
                    fileTree,
                    filesOrder,
                    fit,
                    hub,
                    newNote,
                    reload,
                    ro,
                    setFilesOrder,
                    setShownFiles,
                    show,
                    shownItems,
                    trashVersion,
                    width: filesW,
                    onWidth: setFilesW,
                  }}
                />

                <NoteBay
                  {...{
                    others,
                    actions,
                    apps,
                    blockRun,
                    blocksApi,
                    closeTabs,
                    codePalette,
                    ctx,
                    dirty,
                    docStates,
                    draft,
                    dropBlocks,
                    embedCreatable,
                    embedCreate,
                    embedTargets,
                    fail,
                    fileKeys,
                    followLink,
                    glance,
                    hub,
                    installed,
                    items,
                    keep,
                    keepBackup,
                    linkLook,
                    links,
                    toc,
                    session,
                    editing: people
                      .filter((p) => p.note === current && p.state !== "lost")
                      .map((p) => p.name)
                      .join(", "),
                    liveProps,
                    liveView,
                    locked,
                    look,
                    made,
                    mediaFor,
                    mermaidToDrawing,
                    mode,
                    newNote,
                    note,
                    noteExt,
                    noteKeys,
                    noteMenu,
                    noteDocMax,
                    noteHistory,
                    noteSize,
                    openApp,
                    own,
                    plain,
                    plainView,
                    prose,
                    renderEmbed,
                    restored,
                    ro,
                    runAll,
                    runs,
                    setCtx,
                    setMode,
                    setPlain,
                    setProps,
                    show,
                    stopCell,
                    strip,
                    t,
                    tabItems,
                    typed,
                    notSaved: !!current && (clashed(current) || unsent.has(current)),
                    unsaved,
                  }}
                />

                <LinksPanel
                  {...{
                    allLinks,
                    current,
                    dropDraft,
                    fromDisk,
                    saveAll,
                    unsavedFiles,
                    restoreBlocked,
                    fail,
                    fit,
                    glance,
                    items,
                    links,
                    onLink,
                    reload,
                    setFront,
                    setLinks,
                    setNote,
                    setRestored,
                    t,
                    width: linksW,
                    onWidth: setLinksW,
                  }}
                />
              </div>
            )}
            {page !== "notes" && (
              <OtherPages {...{ allLinks, current, fail, glance, items, log, mdCount, ro, show, step, wsId }} />
            )}
          </main>
        )}

        <WindowDialogs
          {...{
            appFor,
            apps,
            commands,
            editor,
            example,
            exampleFooter,
            hub,
            hubPageActs,
            exampleOfferAdapter,
            locked,
            open,
            openApp,
            sharedView,
            searchItems,
            set,
            setEditor,
            shared,
            switchTo,
            ws,
          }}
        />
        {clash && (
          <ClashDialog
            path={clash}
            refused={refused}
            later={later}
            answer={(pick) => void answer(clash, pick, api.keepVersion).catch(fail)}
          />
        )}
        <OpenDialogs
          {...{
            dropAll,
            saveAll,
            unsavedFiles,
            copyExample,
            current,
            describe,
            dropDraft,
            entries,
            hubs,
            nameFromTemplate,
            newHub,
            open,
            openPath,
            opener,
            saveAs,
            shelf,
            switchHub,
            ws,
          }}
        />
        <HubDialogs {...{ answerHub, apps, fail, hub, loadShelf, pickFolder, setHubs, show }} />
        <AboutDialog />
        {shot.element}
        <Toasts toasts={toasts} onDismiss={dismiss} />
        <Disconnected
          live={!!session}
          unsaved={() => unsavedFiles().map((path) => ({ path, text: textOf(path) ?? "" }))}
        />
      </div>
    </DocsScope>
  );
}

/** The rail's width and the panels as the window kept them (client/state/layout.ts). */
const keptLayout = () => ({
  wide: readStored("malachite.rail.wide", isBool),
  panels: readStored("malachite.panels", isPanels),
});

const isPanels = (v: unknown): v is { l: boolean; r: boolean } =>
  !!v &&
  typeof v === "object" &&
  typeof (v as { l?: unknown }).l === "boolean" &&
  typeof (v as { r?: unknown }).r === "boolean";
