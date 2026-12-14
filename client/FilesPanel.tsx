// The notes page's left panel: the hub's files as a tree, or the trash. Its head: the order (contents or by name,
// malachite#378), Important files, New file and New folder, and the trash.
import { Key, MenuKey, Panel, type usePanelFit, type useToasts } from "@paperboatlab/ui";
import { CollapseAllKey } from "@paperboatlab/ui/files";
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
    <Panel
      help={trashOpen ? HELP.trash : HELP.files}
      name={trashOpen ? "Trash" : "Files"}
      count={trashOpen ? (hub ? kept(hub.keep) : undefined) : `${shownItems.length}`}
      side="left"
      {...fit.panel("l")}
      icon="a-notes"
      className="mfiles"
      fill
      width={FILES_W}
      tools={
        <>
          {!trashOpen && (
            // the order: pressed while the tree follows the contents; Contents order is greyed, with why, in a hub
            // whose start note has no toctree (the tree is then by name)
            <MenuKey
              menu="Order"
              size="sm"
              kind="quiet"
              round
              icon="sort-precedence"
              label={`Order: ${contents ? `contents (${contentsStart})` : "by name"}`}
              aria-pressed={contents}
              items={[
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
              ]}
            />
          )}
          {!trashOpen && (
            <Key
              size="sm"
              kind="quiet"
              round
              icon="filter"
              label="Important files only"
              aria-pressed={!allFiles}
              onClick={() => setShownFiles(allFiles ? "important" : "all")}
            />
          )}
          {!trashOpen && !ro && (
            <>
              <Key size="sm" kind="quiet" round icon="new-file" label="New file (Ctrl N)" onClick={() => newNote("")} />
              <Key
                size="sm"
                kind="quiet"
                round
                icon="new-folder"
                label="New folder"
                onClick={() => actions.newFolder("")}
              />
            </>
          )}
          {!trashOpen && <CollapseAllKey onClick={collapseAll} />}
          {!ro && (
            <Key
              size="sm"
              kind="quiet"
              round
              icon="trash"
              label={trashOpen ? "Back to the hub" : "Trash"}
              aria-pressed={trashOpen}
              onClick={() => setTrashOpen((o) => !o)}
            />
          )}
        </>
      }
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
    </Panel>
  );
}
