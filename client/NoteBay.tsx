// The notes page's middle: the tabs, the open file's path, the note in Blocks or its source (or another kind of file), and the note's foot.
import type { LiveSession } from "./liveSession.ts";
import type { Extension } from "@codemirror/state";
import { EditorView, type KeyBinding } from "@codemirror/view";
import {
  AppMark,
  CursorIndicator,
  type CursorRect,
  describe,
  Icon,
  Key,
  Menu,
  Notch,
  type MenuEntry,
  type useToasts,
} from "@paperboatlab/ui";
import {
  cursorIndicatorPropsOf,
  type DocStates,
  Editor,
  type EditorPalette,
  EditorTabs,
  markdown,
  type ThemeSpec,
  useCursorMode,
} from "@paperboatlab/ui/editor";
import { fileIconFor } from "@paperboatlab/ui/files";
import { folderOf } from "@paperboatlab/ui/hub";
import { baseName } from "@paperboatlab/ui/workspace";
import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type JSX,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { diagramPath, linkPath, toSvg } from "../shared/diagram.ts";
import { LANGS } from "../shared/langs.ts";
import { api, type Cell, type HubConf, type Item, type Links, type NoteData, type Props, type Run } from "./api.ts";
import type { Mode } from "./commands.ts";
import { DiagramFile } from "./Diagram.tsx";
import { type BlockApi, BlockEditor, type Dropped, type EmbedTarget } from "./editor/BlockEditor.tsx";
import type { TocLook } from "./editor/toctreeBlock.ts";
import type { FileActions } from "./fileMenu.ts";
import type { RegistryApp } from "./files.tsx";
import { FileView } from "./FileView.tsx";
import { HELP, toast } from "./help.ts";
import type { PlainText } from "./hubLoad.ts";
import { type CodeLook, NoteCell, PropsEditor } from "./Note.tsx";
import { NOTE_SIZES } from "./noteSize.ts";
import { useDialogs, useTabs } from "./state/context.tsx";
import type { Draft } from "./useDraft.ts";
import { valuesIn } from "./viewFiles.ts";

/** The fence languages a cell runs in, as the server reads them (its short names too). */
const CELL_LANGS = Object.keys(LANGS);

export type NoteBayProps = {
  actions: FileActions;
  apps: RegistryApp[];
  blockRun: (c: Cell) => Promise<void>;
  blocksApi: RefObject<BlockApi | null>;
  closeTabs: (paths: string[]) => void;
  codePalette: EditorPalette;
  ctx: { x: number; y: number; at: number | null } | null;
  dirty: boolean;
  others: ReadonlySet<string>;
  docStates: DocStates;
  draft: RefObject<Draft | null>;
  dropBlocks: (files: File[]) => Promise<Dropped[]>;
  embedCreatable: (name: string) => boolean;
  embedCreate: (name: string) => Promise<string | null>;
  embedTargets: (e: { wiki: boolean; target: string; accept: string | null }) => Promise<EmbedTarget[]>;
  fail: (e: unknown, title?: string) => number;
  fileKeys: KeyBinding[];
  followLink: (t: string, _part: string, wiki?: boolean) => void;
  glance: (p: string) => void;
  hub: HubConf | null;
  installed: string[];
  items: Item[];
  keep: (p: string | null) => void;
  keepBackup: (p: string) => (text: string) => Promise<void>;
  linkLook: (t: string, wiki: boolean) => string | undefined;
  links: Links | null;
  toc: TocLook;
  session?: LiveSession;
  editing: string;
  liveProps: Props;
  liveView: RefObject<EditorView | null>;
  locked: string | undefined;
  look: CodeLook;
  made: RefObject<{ path: string; release: (replay?: boolean) => void } | null>;
  mediaFor: (path: string | null, alt: string) => JSX.Element;
  mermaidToDrawing: (src: string) => Promise<string | null>;
  mode: Mode;
  newNote: (dir?: string, type?: string) => void;
  note: NoteData | null;
  noteExt: Extension[];
  noteKeys: KeyBinding[];
  noteMenu: (at?: number | null) => MenuEntry[];
  /** The shown file waits for the answer about another's change. */
  notSaved: boolean;
  /** The note column's width (Settings › Malachite › Margin, client/App.tsx): 580px, 760px or 100%. */
  noteDocMax: string;
  noteHistory: { back: (() => void) | undefined; forward: (() => void) | undefined };
  noteSize: { size: number; bigger: () => void; smaller: () => void; usual: () => void };
  openApp: (app: string, p: string, copy: boolean) => Promise<number | void>;
  own: (p?: string | null) => boolean;
  plain: string | null;
  plainView: RefObject<EditorView | null>;
  prose: {
    wrap: boolean;
    fontSize: number;
    lineHeight: number;
    theme: string;
    font: "mono" | "system" | "serif";
    tabSize: number;
    autocomplete: boolean;
    brackets: boolean;
    lint: boolean;
    keymap: "standard" | "vim" | "helix";
    previewTabs: boolean;
    themes?: Record<string, ThemeSpec>;
  };
  renderEmbed: (
    e: {
      target: string;
      part?: string;
      alt: string;
      wiki: boolean;
      draft?: boolean;
      accept?: string | null;
      inline?: boolean;
      set?: (a: { draft?: boolean; alt?: string }) => void;
      remove?: () => void;
    },
    run: (c: Cell) => void,
  ) => ReactNode;
  restored: number;
  ro: boolean;
  runAll: () => Promise<void>;
  runs: Record<string, Run>;
  setCtx: Dispatch<SetStateAction<{ x: number; y: number; at: number | null } | null>>;
  setMode: Dispatch<SetStateAction<Mode>>;
  setPlain: Dispatch<SetStateAction<PlainText | null>>;
  setProps: (next: Props) => void;
  show: ReturnType<typeof useToasts>["show"];
  stopCell: (c: Cell) => void;
  strip: string[];
  t: string;
  tabItems: (p: string) => MenuEntry[];
  typed: (path: string, text: string) => void;
};

export function NoteBay(o: NoteBayProps) {
  const {
    actions,
    apps,
    blockRun,
    blocksApi,
    closeTabs,
    codePalette,
    ctx,
    dirty,
    others,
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
    editing,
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
    notSaved,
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
  } = o;
  const { current, preview, pinned, setPinned } = useTabs();
  const [lines, setLines] = useState(0);
  const icon = fileIconFor(current ?? "", "file").icon;
  const typeLabel = note ? "Markdown" : t.toUpperCase();
  const words = note?.body.split(/\s+/).filter(Boolean).length ?? 0;
  const info = note ? `${words} words · ${note.cells.length} cells` : `${lines} LOC`;
  const counts = `${links?.backlinks.length ?? 0} backlinks · ${links?.links.length ?? 0} links`;
  const status = session?.status();
  const sourceLock = session && (editing || status?.away || !status?.joined);
  const sourceModal = mode === "source" && !!note && prose.keymap !== "standard";
  const cursorMode = useCursorMode(sourceModal ? prose.keymap : "standard");
  // CodeMirror forbids coordsAtPos synchronously inside ViewPlugin.update (cursorModeBridge catches it and emits
  // anchor: null), so measure the caret on the next animation frame when modal mode is focused.
  const [sourceAnchor, setSourceAnchor] = useState<CursorRect | null>(null);
  const measureSourceCaret = useMemo(() => {
    let raf = 0;
    return (v: EditorView | null) => {
      if (raf) cancelAnimationFrame(raf);
      if (!v) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!v.hasFocus) {
          setSourceAnchor(null);
          return;
        }
        try {
          const c = v.coordsAtPos(v.state.selection.main.head);
          const sr = v.scrollDOM.getBoundingClientRect();
          const off =
            !c ||
            (sr.width > 0 &&
              sr.height > 0 &&
              (c.bottom < sr.top || c.top > sr.bottom || c.right < sr.left || c.left > sr.right));
          setSourceAnchor(off ? null : { top: c.top, bottom: c.bottom, left: c.left, right: c.right });
        } catch {
          setSourceAnchor(null);
        }
      });
    };
  }, []);
  useEffect(() => {
    if (!sourceModal || !cursorMode.snapshot.focused) {
      setSourceAnchor(null);
      return;
    }
    if (!cursorMode.snapshot.anchor) measureSourceCaret(liveView.current);
  }, [sourceModal, cursorMode.snapshot, liveView, measureSourceCaret]);
  const sourceExt = useMemo(
    () => [
      ...noteExt,
      cursorMode.extension,
      ...(sourceModal
        ? [
            EditorView.updateListener.of((u) => {
              if (u.docChanged || u.selectionSet || u.focusChanged || u.geometryChanged || u.viewportChanged)
                measureSourceCaret(u.view);
            }),
          ]
        : []),
    ],
    [noteExt, cursorMode.extension, sourceModal, measureSourceCaret],
  );
  const sourceCursorSnapshot =
    cursorMode.snapshot.anchor || !sourceAnchor
      ? cursorMode.snapshot
      : { ...cursorMode.snapshot, anchor: sourceAnchor };
  const { unsaved, setAsk } = useDialogs();
  return (
    <div className="bay">
      <section
        className="panel note"
        aria-label="Note"
        data-help={HELP.note}
        data-focus
        style={{ "--note-scale": noteSize.size, "--note-doc-max": noteDocMax } as React.CSSProperties}
      >
        <EditorTabs
          label="Open notes"
          current={current}
          onShow={glance}
          onClose={(p) => closeTabs([p])}
          menu={tabItems}
          onKeep={keep}
          onUnpin={(p) => setPinned((s) => new Set([...s].filter((x) => x !== p)))}
          tabs={strip.map((p) => ({
            id: p,
            label: baseName(p).replace(/\.md$/, ""),
            pinned: pinned.has(p),
            dirty: (p === current && dirty) || others.has(p),
            preview: p === preview,
          }))}
        />
        {current && (
          <div className="crumb">
            <span>
              {hub?.name} /{" "}
              {current
                .split("/")
                .slice(0, -1)
                .map((d) => `${d} / `)
                .join("")}
              <b>{baseName(current)}</b>
            </span>
            <span className="row-end">
              {(note || plain !== null) && (
                <span title={locked ?? status?.why}>
                  {ro
                    ? "read-only"
                    : mode === "source" && sourceLock
                      ? editing
                        ? "Read-only · " + editing + " editing"
                        : "read-only"
                      : status && !note?.sealed
                        ? status.away
                          ? "not sent"
                          : status.head === "saving"
                            ? "saving…"
                            : status.head
                        : unsaved || notSaved
                          ? "not saved"
                          : dirty
                            ? "saving…"
                            : note?.sealed
                              ? "sealed"
                              : "saved"}
                </span>
              )}
              {note && !note.sealed && !ro && (
                <Key
                  size="sm"
                  icon="lock"
                  onClick={() => actions.seal(note.path)}
                  title="Seal: freeze the body and record its hash"
                >
                  Seal…
                </Key>
              )}
            </span>
          </div>
        )}
        <div className="body">
          {!current && (
            <div className="empty">
              <AppMark app="malachite" size={72} idle label="" />
              {ro ? (
                <p>Open a note from the example.</p>
              ) : (
                <>
                  <p>Open a note from the hub, or make one.</p>
                  <Key kind="primary" icon="new-file" onClick={() => newNote("")}>
                    New note
                  </Key>
                </>
              )}
            </div>
          )}
          {note && mode === "blocks" && (
            <div
              className="edit blocks"
              onContextMenu={(e) => {
                // the note's own words (not a card, a cell or a picture in it): the Note menu, the caret where it was opened
                const t = e.target as HTMLElement;
                // (a sealed note or an example: the menu all the same, its inserts greyed with why, as 0.1.7's)
                const fixedNote = note.sealed || ro;
                if (!t.closest(".pm-doc") || (!fixedNote && t.closest('[contenteditable="false"]'))) return;
                e.preventDefault();
                if (!fixedNote) blocksApi.current?.caretAt(e.clientX, e.clientY);
                setCtx({ x: e.clientX, y: e.clientY, at: null });
              }}
            >
              {ctx && (
                <div className="ctxmenu" style={{ left: ctx.x, top: ctx.y }}>
                  <Menu label="Note" items={noteMenu(null)} onClose={() => setCtx(null)} />
                </div>
              )}
              <div className="livecol">
                <PropsEditor
                  props={liveProps}
                  sealed={note.sealed || ro}
                  onChange={setProps}
                  choices={(k) =>
                    valuesIn(
                      items.filter((i) => i.type === "md"),
                      k,
                    )
                  }
                  ask={(title, value, ok, run) =>
                    setAsk({
                      help: HELP["property-value"],
                      title,
                      label: "Value",
                      value,
                      ok,
                      run: (v) => v.trim() && run(v.trim()),
                    })
                  }
                />
                <BlockEditor
                  key={`${note.path}:${note.sealed}:${restored}:${!!session}`}
                  session={session}
                  path={note.path}
                  states={docStates}
                  onReady={(a) => {
                    blocksApi.current = a;
                    if (made.current?.path === note.path) {
                      const { release } = made.current;
                      made.current = null;
                      a.start();
                      release();
                    }
                  }}
                  onRunAll={() => {
                    if (note.cells.length && !note.sealed) runAll();
                  }}
                  say={(id, values) => show(toast(id, values))}
                  palette={codePalette}
                  text={draft.current?.path === note.path ? draft.current.text : note.text}
                  readOnly={note.sealed || ro}
                  ariaLabel={`${note.title}, the note`}
                  onChange={(text) => typed(note.path, text)}
                  links={{
                    targets: () => embedTargets({ wiki: true, target: "", accept: null }),
                    creatable: embedCreatable,
                    create: embedCreate,
                    look: linkLook,
                    follow: followLink,
                  }}
                  toc={toc}
                  embeds={{
                    render: (e) => renderEmbed(e, blockRun),
                    targets: embedTargets,
                    creatable: embedCreatable,
                    create: embedCreate,
                    upload: dropBlocks,
                    newDiagram: () => {
                      const p = diagramPath(note.path, (x) => items.some((i) => i.path === x)),
                        dir = folderOf(note.path);
                      return linkPath(dir ? p.slice(dir.length + 1) : p);
                    },
                  }}
                  cells={{
                    langs: CELL_LANGS,
                    names: installed,
                    convert: mermaidToDrawing,
                    render: (lang, code) => (
                      <NoteCell
                        lang={lang}
                        code={code}
                        note={note}
                        runs={runs}
                        look={look}
                        onStop={stopCell}
                        onRun={blockRun}
                      />
                    ),
                  }}
                />
              </div>
            </div>
          )}
          {note &&
            mode === "source" &&
            (() => {
              const editor = (
                <Editor
                  key={`${note.path}:${note.sealed}:${mode}:${restored}`}
                  path={`${note.path}#source`}
                  states={docStates}
                  value={session?.text ?? (draft.current?.path === note.path ? draft.current.text : note.text)}
                  language={markdown}
                  settings={prose}
                  appTheme={look.appTheme}
                  readOnly={note.sealed || ro || !!sourceLock}
                  ariaLabel={`${note.title}, Markdown`}
                  keys={noteKeys}
                  onChange={(text) => {
                    if (session) {
                      if (sourceLock || session.text === text) return;
                      session.source(text);
                      if (!session.pending) return;
                    }
                    typed(note.path, text);
                  }}
                  extra={sourceExt}
                  onView={(v) => {
                    liveView.current = v;
                  }}
                />
              );
              return (
                <div
                  className={`edit ${mode}`}
                  onContextMenu={(e) => {
                    if ((e.target as HTMLElement).closest(".cm-editor")) {
                      e.preventDefault();
                      setCtx({
                        x: e.clientX,
                        y: e.clientY,
                        at: liveView.current?.posAtCoords({ x: e.clientX, y: e.clientY }) ?? null,
                      });
                    }
                  }}
                >
                  {editor}
                  {sourceModal && <CursorIndicator {...cursorIndicatorPropsOf(sourceCursorSnapshot)} />}
                  {ctx && (
                    <div className="ctxmenu" style={{ left: ctx.x, top: ctx.y }}>
                      <Menu label="Note" items={noteMenu(ctx.at)} onClose={() => setCtx(null)} />
                    </div>
                  )}
                </div>
              );
            })()}
          {current && t === "svg" && (
            <DiagramFile
              states={docStates}
              path={current}
              text={plain}
              readOnly={ro || own(current)}
              backup={keepBackup(current)}
              save={(d) => {
                const svg = toSvg(d);
                return api.save(current, svg).then(() => {
                  setPlain({ path: current, text: svg });
                  show(toast("malachite.msg.drawing-saved", { path: current }));
                }, fail);
              }}
              plain={
                <FileView
                  path={current}
                  text={null}
                  look={look}
                  keys={fileKeys}
                  onChange={() => {}}
                  media={mediaFor}
                  apps={apps}
                  onApp={() => {}}
                />
              }
            />
          )}
          {current && t !== "md" && t !== "svg" && (
            <FileView
              states={docStates}
              onLines={setLines}
              onView={(v) => {
                plainView.current = v;
              }}
              path={current}
              text={plain !== null && draft.current?.path === current ? draft.current.text : plain}
              look={look}
              readOnly={ro || own(current)}
              keys={fileKeys}
              onChange={(text) => typed(current, text)}
              media={mediaFor}
              apps={apps}
              onApp={(app, copy) => openApp(app, current, copy)}
              example={ro}
            />
          )}
        </div>
        {current && (note?.path === current || (plain !== null && t !== "svg")) && (
          <Notch
            edge="bottom"
            drops={["links"]}
            label="Note controls"
            shortcut={null}
            peek={{ icon, text: String(note ? words : lines), unit: note ? "words" : "LOC" }}
          >
            <div className="efoot">
              <Key
                size="sm"
                kind="quiet"
                className="note-back"
                round
                icon="arrow-right"
                label="Back"
                title="Back"
                disabled={!noteHistory.back}
                onClick={noteHistory.back}
              />
              <span
                className="note-info"
                data-notch-fit
                title={note ? `Markdown · ${info} · ${counts}` : `${typeLabel} · ${lines} lines of code`}
              >
                <Icon name={icon} label={typeLabel} size={16} /> {info}
                {note && <span className="note-links"> · {counts}</span>}
              </span>
              {note && mode === "source" && (
                <Key
                  size="sm"
                  kind="quiet"
                  onClick={() => setMode("blocks")}
                  title={`Back to the note (${describe("Ctrl K")} › Back to the note)`}
                >
                  Back to the note
                </Key>
              )}

              {note && (
                <span className="note-size" role="group" aria-label="Note text size">
                  <Key
                    size="sm"
                    kind="quiet"
                    onClick={noteSize.smaller}
                    disabled={noteSize.size === NOTE_SIZES[0]}
                    title={`Smaller note text (${describe("Ctrl -")})`}
                    aria-label="Smaller note text"
                  >
                    −
                  </Key>
                  <button
                    type="button"
                    className="note-size-now"
                    onClick={noteSize.usual}
                    title={`Note text at its usual size (${describe("Ctrl 0")})`}
                  >
                    {Math.round(noteSize.size * 100)} %
                  </button>
                  <Key
                    size="sm"
                    kind="quiet"
                    onClick={noteSize.bigger}
                    disabled={noteSize.size === NOTE_SIZES.at(-1)}
                    title={`Bigger note text (${describe("Ctrl =")})`}
                    aria-label="Bigger note text"
                  >
                    +
                  </Key>
                </span>
              )}
              <Key
                size="sm"
                kind="quiet"
                round
                icon="arrow-right"
                label="Forward"
                title="Forward"
                disabled={!noteHistory.forward}
                onClick={noteHistory.forward}
              />
            </div>
          </Notch>
        )}
      </section>
    </div>
  );
}
