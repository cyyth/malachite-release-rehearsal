// The open note's editing: its keys (Ctrl S, Ctrl Enter, Ctrl Shift Enter), Edit source's tables and drops, Blocks' pickers, links and embeds, its properties, and the note's menu (Insert cell, table, diagram).
import { EditorView, type KeyBinding } from "@codemirror/view";
import type { MenuEntry, useToasts } from "@paperboatlab/ui";
import { paletteOf } from "@paperboatlab/ui/editor";
import { folderOf } from "@paperboatlab/ui/hub";
import { baseName } from "@paperboatlab/ui/workspace";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { cellAt } from "../shared/cells.ts";
import { webCellHash } from "./cellHash.ts";
import { backupPath } from "../shared/diagram.ts";
import { patch, split } from "../shared/frontmatter.ts";
import type { MessageId, Values } from "../shared/messages.ts";
import { api, type Cell, type Item, type Lang, type NoteData, type Props, type Run } from "./api.ts";
import { blockLinks } from "./blockLinks.ts";
import type { Mode } from "./commands.ts";
import type { BlockApi } from "./editor/BlockEditor.tsx";
import { embedViews } from "./embedViews.tsx";
import { mediaOf, type RegistryApp } from "./files.tsx";
import { toast } from "./help.ts";
import { renderer } from "../shared/reader/render.ts";
import type { CardActs, CodeLook } from "./Note.tsx";
import { tableEdit } from "./sourceTable.tsx";
import { insertTable } from "./SourceTableBar.tsx";
import type { Draft } from "./useDraft.ts";
import { useTocLook } from "./tocLook.ts";
import type { Contents } from "../shared/reader/contents.ts";
import type { tocFixes } from "./tocFixes.ts";

export type NoteEditingOf = {
  appFor: (p: string) => RegistryApp | undefined;
  card: Pick<CardActs, "open" | "clear">;
  /** Whether a file waits for the answer about another's change (useDraft). */
  clashed: (path: string) => boolean;
  /** The hub's contents (useHubContents), for the Contents card's checks. */
  contents: Contents | null;
  /** The contents' fixes (tocFixes.ts): the Contents card's Create, Pick… and the rename prompt. */
  fixes: ReturnType<typeof tocFixes>;
  createFiles: (paths: string[], openIt: boolean) => Promise<string[]>;
  current: string | null;
  currentRef: RefObject<string | null>;
  draft: RefObject<Draft | null>;
  fail: (e: unknown, title?: string) => number;
  flush: RefObject<() => Promise<void>>;
  glance: (p: string) => void;
  items: Item[];
  locked: string | undefined;
  lockedRef: RefObject<string | undefined>;
  look: CodeLook;
  mode: Mode;
  note: NoteData | null;
  onLink: (target: string, missing: boolean, embed?: boolean) => number | void;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  openApp: (app: string, p: string, copy: boolean) => Promise<number | void>;
  reload: () => void;
  resolve: (l: string) => string | null;
  ro: boolean;
  runAll: () => Promise<void>;
  runCell: (c: Cell) => void;
  runs: Record<string, Run>;
  show: ReturnType<typeof useToasts>["show"];
  stopCell: (c: Cell) => void;
};

export function useNoteEditing(o: NoteEditingOf) {
  const {
    appFor,
    card,
    clashed,
    contents,
    createFiles,
    fixes,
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
  } = o;
  // the note editor's own keys, ahead of Vim's or Helix's mode: Ctrl S (what :w runs), Ctrl Enter the cell at the
  // cursor, Ctrl Shift Enter every cell
  const keyAct = useRef({ save: () => {}, run: (_v: EditorView): boolean => false, runAll: () => {} });
  keyAct.current = {
    save: () => {
      if (lockedRef.current) show(toast("malachite.msg.not-saved-read-only", { why: lockedRef.current }));
      else if (!draft.current && note?.sealed && note.path === currentRef.current)
        show(toast("malachite.msg.not-saved-sealed"));
      else flush.current();
    },
    run: (v) => {
      const c = cellAt(v.state.doc.toString(), v.state.selection.main.head);
      if (!c && note && !note.sealed) {
        // a run card's line: its file runs
        const w = /!\[\[([^\]|#]+)/.exec(v.state.doc.lineAt(v.state.selection.main.head).text),
          p = w && resolve(w[1].trim());
        const card = p ? note.cells.find((x) => x.file === p) : undefined;
        if (card) {
          liveAct.current.run(card);
          return true;
        }
      }
      if (!c || !note || note.sealed) return false;
      webCellHash(c.lang, c.code).then((hash) => liveAct.current.run({ ...c, hash }));
      return true;
    },
    runAll: () => {
      if (note?.cells.length && !note.sealed) runAll();
    },
  };
  const noteKeys = useMemo<KeyBinding[]>(
    () => [
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          keyAct.current.save();
          return true;
        },
      },
      { key: "Mod-Enter", preventDefault: true, run: (v) => keyAct.current.run(v) },
      {
        key: "Mod-Shift-Enter",
        preventDefault: true,
        run: () => {
          keyAct.current.runAll();
          return true;
        },
      },
    ],
    [],
  );
  const fileKeys = useMemo<KeyBinding[]>(() => [noteKeys[0]], [noteKeys]);

  // Edit source: the note's Markdown in CodeMirror; Ctrl Enter runs the cell at the caret, after a save
  const liveView = useRef<EditorView | null>(null);
  const liveAct = useRef({ run: (_c: Cell) => {} });
  liveAct.current = {
    run: async (cell) => {
      if (!current || !cell.hash) return;
      if (liveView.current && draft.current) await flush.current();
      if (!clashed(current)) runCell(cell); // which lines run waits for the answer
    },
  };
  // the source's tables: a pipe table kept aligned as it is typed in
  const tableAct = useRef({
    inline: (_s: string): string => "",
    say: (_id: MessageId, _v?: Values) => {},
    locked: (): string | undefined => undefined,
  });
  const inline = useMemo(() => renderer(resolve, current ?? "").inline, [resolve, current]);
  tableAct.current = { inline, say: (id, values) => show(toast(id, values)), locked: () => lockedRef.current };
  const editTables = useMemo(
    () =>
      tableEdit({
        inline: (s) => tableAct.current.inline(s),
        say: (id, v) => tableAct.current.say(id, v),
        locked: () => tableAct.current.locked(),
      }),
    [],
  );

  /** Files dropped, pasted or picked into a note, uploaded beside it (a pasted picture named by the time): their paths. */
  const uploadBeside = async (files: File[]) => {
    const dir = folderOf(current!),
      stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-"),
      paths: string[] = [];
    for (const [i, f] of files.entries()) {
      const ext = f.name.includes(".")
        ? ""
        : `.${(f.type.split("/")[1] ?? "bin").replace("jpeg", "jpg").replace(/\W.*/, "")}`;
      const name =
        !f.name || f.name === "image.png"
          ? `pasted-${stamp}${files.length > 1 ? `-${i + 1}` : ""}.${f.type.split("/")[1]?.replace("jpeg", "jpg") ?? "png"}`
          : f.name + ext;
      paths.push((await api.upload(dir ? `${dir}/${name}` : name, f)).path);
    }
    return paths;
  };
  // files dropped or pasted into a note: uploaded beside it, embedded on the line where they fell
  const dropAct = useRef(async (_files: File[], _at: number | null) => {});
  dropAct.current = async (files, at) => {
    const v = liveView.current;
    if (!v || !current || note?.sealed) return;
    if (lockedRef.current) {
      show(toast("malachite.msg.not-added", { why: lockedRef.current }));
      return;
    }
    const dir = folderOf(current),
      lines: string[] = [];
    const id = show({
      ...toast("malachite.msg.adding", {
        what: files.length === 1 ? files[0].name || "a file" : `${files.length} files`,
      }),
      state: "working",
    });
    try {
      for (const p of await uploadBeside(files)) {
        const short = baseName(p),
          clash = items.some((x) => x.path !== p && baseName(x.path) === short);
        lines.push(`${mediaOf(p) ? "!" : ""}[[${clash ? p : short}]]`);
      }
      const text0 = v.state.doc.toString(),
        front = text0.length - split(text0).body.length;
      const want = at ?? v.state.selection.main.head,
        line = v.state.doc.lineAt(want < front ? v.state.doc.length : want);
      const insert = `${line.text.trim() ? "\n" : ""}${lines.join("\n")}\n`;
      v.dispatch({ changes: { from: line.to, insert }, selection: { anchor: line.to + insert.length } });
      reload();
      show({
        id,
        ...toast("malachite.msg.added", {
          what: lines.length === 1 ? "a file" : `${lines.length} files`,
          where: dir || "the hub's root",
        }),
      });
    } catch (e) {
      show({ id, ...toast("malachite.msg.not-added-error", { error: (e as Error).message ?? String(e) }) });
    }
  };
  const dropExt = useMemo(
    () =>
      EditorView.domEventHandlers({
        drop(e, view) {
          const files = [...(e.dataTransfer?.files ?? [])];
          if (!files.length) return false;
          e.preventDefault();
          dropAct.current(files, view.posAtCoords({ x: e.clientX, y: e.clientY }));
          return true;
        },
        paste(e) {
          const files = [...(e.clipboardData?.files ?? [])];
          if (!files.length) return false;
          e.preventDefault();
          dropAct.current(files, null);
          return true;
        },
      }),
    [],
  );
  /** A diagram Malachite can't read, kept beside itself before Start over (Diagram.tsx `Unreadable`). */
  const keepBackup = (p: string) => (text: string) => {
    const b = backupPath(p);
    return api.save(b, text).then(
      () => {
        reload();
        show(toast("malachite.msg.backup-kept", { path: b }));
      },
      (e) => {
        fail(e);
        throw e;
      },
    );
  };
  const fixed = !!note?.sealed || ro;
  // what Blocks' pickers offer, files dropped into it, its links and Convert to a drawing (blockLinks.ts)
  const { embedTargets, dropBlocks, embedCreatable, embedCreate, linkLook, followLink, mermaidToDrawing } = blockLinks({
    current,
    items,
    note,
    locked,
    lockedRef,
    resolve,
    uploadBeside,
    createFiles,
    glance,
    onLink,
    reload,
    show,
    fail,
  });
  useEffect(() => {
    blocksApi.current?.refresh();
  }, [items]); // a file made or gone: links looked at again
  // a snippet's code in the editor's theme, light or dark as the app (as the Editor and a cell's code draw it)
  const codePalette = useMemo(
    () => paletteOf(look.settings.theme, look.appTheme, look.settings.themes),
    [look.settings.theme, look.settings.themes, look.appTheme],
  );
  /** A run from Blocks: the note as typed is saved first, so the cell runs what shows. */
  const blockRun = async (c: Cell) => {
    if (draft.current) await flush.current();
    if (!current || !clashed(current)) runCell(c); // which lines run waits for the answer
  };
  // how an embed is drawn (embedViews.tsx): media, another kind of file, a run card, a diagram, a draft
  const { mediaFor, renderEmbed } = embedViews({
    note,
    current,
    items,
    ro,
    fixed,
    locked,
    runs,
    look,
    card,
    stopCell,
    resolve,
    appFor,
    openApp,
    open,
    onLink,
    keepBackup,
    reload,
    show,
    fail,
  });
  const editExt = useMemo(() => [editTables, dropExt], [editTables, dropExt]);
  const noteExt = editExt;
  /** The properties table's change, made in the editor (so it undoes, and saves like typing). */
  const blocksApi = useRef<BlockApi | null>(null);
  // a toctree block's Contents card: its notes, titles and checks (tocLook.ts)
  const toc = useTocLook({ items, note, resolve, blocksApi, contents, fixes });
  const setProps = (next: Props) => {
    if (mode === "blocks" && note) {
      // a step in Blocks' own history: Ctrl Z takes it back like typing
      const text = draft.current?.path === note.path ? draft.current.text : note.text,
        joined = patch(text, next);
      blocksApi.current?.setFront(joined.slice(0, joined.length - split(joined).body.length));
      return;
    }
    const v = liveView.current;
    if (!v) return;
    const text = v.state.doc.toString(),
      { body } = split(text),
      joined = patch(text, next);
    v.dispatch({
      changes: { from: 0, to: text.length - body.length, insert: joined.slice(0, joined.length - body.length) },
    });
  };
  /** A new cell below the line at `at` (where the menu was opened; else the caret), the caret in it; never
   *  inside the front matter (the caret starts there). */
  const insertCell = (lang: Lang, at?: number | null) => {
    if (mode === "blocks") {
      blocksApi.current?.insert(`snippet-${lang}`);
      return;
    } // the '/' menu's, where the caret is
    const v = liveView.current;
    if (!v || ro) return;
    const text0 = v.state.doc.toString(),
      front = text0.length - split(text0).body.length;
    const want = at ?? v.state.selection.main.head,
      pos = want < front ? v.state.doc.length : want; // no caret in the text yet: at its end
    const line = v.state.doc.lineAt(pos),
      blank = !line.text.trim();
    const from = blank ? line.from : line.to,
      lead = blank ? "" : "\n\n",
      text = `${lead}\`\`\`${lang}\n\n\`\`\`\n`;
    v.dispatch({
      changes: { from, to: blank ? line.to : from, insert: text },
      selection: { anchor: from + lead.length + 4 + lang.length },
    });
    v.focus();
  };
  /** A table of `rows` (its header row counted) × `cols` on the line at `at` (else the caret's); in Blocks, '/' Table's. */
  const tableHere = (at?: number | null, rows = 3, cols = 3) => {
    if (mode === "blocks") {
      blocksApi.current?.insert("table");
      return;
    }
    const v = liveView.current;
    if (!v || ro || note?.sealed) return;
    const text0 = v.state.doc.toString(),
      front = text0.length - split(text0).body.length,
      want = at ?? v.state.selection.main.head;
    insertTable(v, want < front ? v.state.doc.length : want, rows, cols); // never inside the (hidden) front matter
  };
  const noteMenu = (at?: number | null): MenuEntry[] => [
    {
      id: "jl",
      label: "Insert Julia cell",
      icon: "add",
      disabled: !!note?.sealed || ro,
      why: locked ?? "It is sealed",
      run: () => insertCell("julia", at),
    },
    {
      id: "py",
      label: "Insert Python cell",
      icon: "add",
      disabled: !!note?.sealed || ro,
      why: locked ?? "It is sealed",
      run: () => insertCell("python", at),
    },
    {
      id: "table",
      label: "Insert table",
      icon: "table",
      disabled: !!note?.sealed || ro,
      why: locked ?? "It is sealed",
      run: () => tableHere(at),
    },
    {
      id: "diagram",
      label: "Insert diagram",
      icon: "edit",
      disabled: !!note?.sealed || ro || mode !== "blocks",
      why: locked ?? (note?.sealed ? "It is sealed" : "In the note, not its source"),
      run: () => blocksApi.current?.insert("diagram"),
    },
  ];
  return {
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
  };
}
