// The Files panel's tree: the kit's FileTree over the hub's rows, with the file menu, drag and drop (a big folder asks
// first) and undo; `describe`, a row's title and when it changed. In contents order (malachite#378) a ghost row's menu
// holds its line's fixes, a drop between rows moves a toctree line, and a file dropped onto a folder takes its line.
import { describe as describeKeys, formatBytes } from "@paperboatlab/ui";
import { type FileEntry, type FileHistory, FileTree, type FileTreeHandle } from "@paperboatlab/ui/files";
import { baseName } from "@paperboatlab/ui/workspace";
import { useCallback, useMemo, useRef } from "react";
import type { Item } from "./api.ts";
import { OWN } from "./commands.ts";
import { type FileActions, fileMenu } from "./fileMenu.ts";
import { HELP } from "./help.ts";
import type { tocFixes } from "./tocFixes.ts";
import type { Ghost } from "./treeOrder.ts";
import { useDialogs } from "./state/context.tsx";

export type FileTreeOf = {
  actions: FileActions;
  /** The tree follows the contents: a drop between rows moves a toctree line, a moved note's line follows it. */
  contentsOrder: boolean;
  current: string | null;
  entries: FileEntry[];
  fixes: ReturnType<typeof tocFixes>;
  /** Each ghost row's line (treeOrder.ts). */
  ghosts: ReadonlyMap<string, Ghost>;
  fail: (e: unknown, title?: string) => number;
  fileSteps: FileHistory;
  filesIn: (p: string) => number;
  pickFile: (p: string, keep?: boolean) => void;
  /** The hub: its id keeps which folders are open on this machine, its name heads the tree's crumbs. */
  hub: { id: string; name: string } | null;
  items: Item[];
  own: (p?: string | null) => boolean;
  refuse: (p: string) => boolean;
  reload: () => void;
  revealed: { path: string } | null;
  ro: boolean;
  /** The kit's tree, shared with the file actions (a rename keeps its open folders open). */
  tree: React.RefObject<FileTreeHandle | null>;
};

export function useFileTree(o: FileTreeOf) {
  const {
    actions,
    contentsOrder,
    current,
    entries,
    fail,
    fileSteps,
    filesIn,
    ghosts,
    hub,
    items,
    own,
    refuse,
    reload,
    revealed,
    ro,
  } = o;
  const { setAsk } = useDialogs();
  const describe = (e: FileEntry) => {
    const it = items.find((i) => i.path === e.path),
      size = it?.size;
    return (
      it && (
        <>
          {it.title !== baseName(e.path) && <small>{it.title}</small>}
          <small>
            changed {new Date(it.mtime).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            {size === undefined ? "" : ` · ${formatBytes(size)}`}
          </small>
        </>
      )
    );
  };

  // the hub's tree (thousands of rows) redraws when its rows or the open file change, not with the rest of the
  // page; its keys reach the actions as they are now
  const pick = useRef(o.pickFile);
  pick.current = o.pickFile;
  const act = useRef(actions);
  act.current = actions;
  const fix = useRef(o.fixes);
  fix.current = o.fixes;
  // a .paperboat row never drags (the kit's rows all drag or none do)
  const noOwnDrag = (e: React.DragEvent) => {
    if (own((e.target as HTMLElement).closest?.(".file-row")?.getAttribute("data-path"))) e.preventDefault();
  };
  // Set icon…: the kit's emoji picker under the folder's row; the head's Collapse all
  const { tree } = o;
  const pickIcon = (e: FileEntry) => tree.current?.pickIcon(e);
  const collapseAll = useCallback(() => tree.current?.collapseAll(), []);
  const fileTree = useMemo(
    () => (
      <div style={{ display: "contents" }} onDragStartCapture={noOwnDrag}>
        <FileTree
          ref={tree}
          entries={entries}
          keep={hub?.id}
          rootName={hub?.name}
          active={current ?? undefined}
          reveal={revealed ?? undefined}
          ariaLabel="Hub"
          menu={(e) => {
            const g = e?.ghost ? ghosts.get(e.path) : undefined;
            if (g) return fix.current.ghostMenu(g);
            const a = { ...act.current, pickIcon };
            return fileMenu(e, own(e?.path) ? { ...a, locked: OWN } : ro ? { ...a, setIcon: undefined } : a);
          }}
          actions={{
            onOpen: (e, how) => pick.current(e.path, how?.keep),
            onCopyPath: (e) => act.current.copy(e.path, "Path"),
            // an example: no rename, no delete, no drag and drop (its menu greys them, with why)
            ...(ro
              ? {}
              : {
                  onRename: (e: FileEntry) => act.current.rename(e.path),
                  onSetIcon: (e: FileEntry, icon: string | undefined) => act.current.setIcon?.(e.path, icon, e.icon),
                  onDelete: (e: FileEntry) => act.current.trash(e.path),
                  onMove: (src: FileEntry, target?: FileEntry) => {
                    if (own(src.path) || own(target?.path)) return void refuse(src.path);
                    const to = target ? `${target.path}/${src.name}` : src.name;
                    if (to === src.path) return;
                    // a folder of over 100 files asks first: a drag is easy to make by mistake
                    const n = src.kind === "folder" ? filesIn(src.path) : 0;
                    // in contents order a note's toctree line follows it
                    if (n <= 100)
                      return void act.current
                        .move(src.path, to)
                        .then((ok) => ok && contentsOrder && fix.current.followed(src.path, to));
                    setAsk({
                      help: HELP["move-folder"],
                      title: `Move ${src.name} to ${target ? `${target.path}/` : "the top of the hub"}?`,
                      note: `It holds ${n} files. Undo or ${describeKeys("Ctrl Z")} in Files brings it back.`,
                      ok: "Move",
                      run: () => act.current.move(src.path, to),
                    });
                  },
                  // in contents order: a drop between rows puts the note's toctree line there
                  ...(contentsOrder
                    ? {
                        onReorder: (src: FileEntry, row: FileEntry, side: "before" | "after") => {
                          if (own(src.path)) return void refuse(src.path);
                          void fix.current.reorder(src, row, side, row.ghost ? ghosts.get(row.path) : undefined);
                        },
                      }
                    : {}),
                  onUndo: () => {
                    void fileSteps.undo();
                  },
                  onRedo: () => {
                    void fileSteps.redo();
                  },
                }),
          }}
        />
      </div>
    ),
    [entries, revealed, current, reload, fail, ro, fileSteps, ghosts, contentsOrder, hub?.id, hub?.name],
  );
  return { collapseAll, describe, fileTree };
}
