// The notes page's left panel: the hub's files as a tree, or the trash. Its head is the kit's Files head (paperboat-ui#381):
// New note and New folder, and ⋯ with Collapse all, All files, the order (contents or by name, malachite#378) and the
// trash. The panel shows the hub's important files; All files, off until the user turns it on, adds the rest. Neither
// state has a mark or a chip: the kit's filter (a chip while it hides rows) is for a filter the user sets, and this isn't.
import type { usePanelFit, useToasts } from "@paperboatlab/ui";
import { FilesPanel as Files } from "@paperboatlab/ui/files";
import type { JSX } from "react";
import type { HubConf, Item } from "./api.ts";
import type { FileActions } from "./fileMenu.ts";
import { HELP, toast } from "./help.ts";
import { useDialogs } from "./state/context.tsx";
import { HubTrash, kept } from "./Trash.tsx";
import type { FilesOrder } from "./treeOrder.ts";
import { FILES_W } from "./widths.ts";

export type FilesPanelProps = {
  actions: FileActions;
  allFiles: boolean;
  /** The note the contents start from, when it has a toctree (Contents order can follow it); else null. */
  contentsStart: string | null;
  fail: (e: unknown, title?: string) => number;
  fileTree: JSX.Element;
  /** Close every folder of the tree (the head's Collapse all). */
  collapseAll: () => void;
  filesOrder: FilesOrder;
  fit: ReturnType<typeof usePanelFit>;
  hub: HubConf | null;
  newNote: (dir?: string, type?: string) => void;
  reload: () => void;
  ro: boolean;
  setFilesOrder: (v: FilesOrder) => void;
  setShownFiles: (v: "important" | "all") => void;
  show: ReturnType<typeof useToasts>["show"];
  shownItems: Item[];
  trashVersion: number;
};

export function FilesPanel(o: FilesPanelProps) {
  const {
    actions,
    allFiles,
    collapseAll,
    contentsStart,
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
  } = o;
  const { trashOpen, setTrashOpen } = useDialogs();
  const contents = filesOrder === "contents" && !!contentsStart;
  return (
    <Files
      help={trashOpen ? HELP.trash : HELP.files}
      name={trashOpen ? "Trash" : "Files"}
      count={trashOpen ? (hub ? kept(hub.keep) : undefined) : `${shownItems.length}`}
      side="left"
      {...fit.panel("l")}
      icon="a-notes"
      className="mfiles"
      fill
      width={FILES_W}
      actions={
        trashOpen
          ? ro
            ? []
            : [{ id: "trash", label: "Back to the hub", icon: "trash", run: () => setTrashOpen(false) }]
          : [
              ...(ro
                ? []
                : [
                    { id: "new-file", label: "New note", shortcut: "Ctrl N", run: () => newNote("") },
                    { id: "new-folder", label: "New folder", run: () => actions.newFolder("") },
                  ]),
              {
                id: "all-files",
                label: "All files",
                checked: allFiles,
                run: () => setShownFiles(allFiles ? "important" : "all"),
              },
              // the order: Contents order is greyed, with why, in a hub whose start note has no toctree (the tree is
              // then by name)
              {
                id: "order",
                label: "Order",
                icon: "sort-precedence",
                meta: contents ? `contents (${contentsStart})` : "by name",
                run: () => {},
                sub: [
                  { group: "Order" },
                  {
                    id: "contents",
                    label: "Contents order",
                    checked: filesOrder === "contents",
                    ...(contentsStart
                      ? { meta: `from ${contentsStart}` }
                      : { disabled: true, why: "The hub's start note has no toctree" }),
                    run: () => setFilesOrder("contents"),
                  },
                  { id: "name", label: "By name", checked: filesOrder === "name", run: () => setFilesOrder("name") },
                ],
              },
              ...(ro ? [] : [{ id: "trash", label: "Trash", icon: "trash" as const, run: () => setTrashOpen(true) }]),
            ]
      }
      collapseAll={trashOpen ? undefined : collapseAll}
    >
      {trashOpen && !ro ? (
        <HubTrash
          version={trashVersion}
          fail={fail}
          onRestored={(p, was) => {
            reload();
            if (p !== was) show(toast("malachite.msg.restored-renamed", { was, path: p }));
          }}
        />
      ) : (
        fileTree
      )}
    </Files>
  );
}
