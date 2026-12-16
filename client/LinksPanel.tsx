// The notes page's right panel: the open note's links, its versions (Restore) and its place in the graph.
import { Panel, type Toast, type usePanelFit } from "@paperboatlab/ui";
import { baseName } from "@paperboatlab/ui/workspace";
import { useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { api, type Item, type Links, type NoteData, type Version } from "./api.ts";
import { createPath } from "./create.ts";
import { HubGraph, type Link } from "./Graph.tsx";
import { HELP, toast } from "./help.ts";
import { LinksCard, RestoreDialog } from "./Side.tsx";
import { LINKS_W } from "./widths.ts";

export type LinksPanelProps = {
  allLinks: Link[];
  current: string | null;
  dropDraft: (path?: string) => void;
  fromDisk: (path: string, text: string) => void;
  fail: (e: unknown, title?: string) => number;
  fit: ReturnType<typeof usePanelFit>;
  glance: (p: string) => void;
  items: Item[];
  links: Links | null;
  onLink: (target: string, missing: boolean, embed?: boolean) => number | void;
  reload: () => void;
  setFront: (f: { path: string; text: string } | null) => void;
  setLinks: Dispatch<SetStateAction<Links | null>>;
  setNote: Dispatch<SetStateAction<NoteData | null>>;
  setRestored: Dispatch<SetStateAction<number>>;
  t: string;
  /** Its width, and the drag of its inner edge that changes it (the kit's Panel `onWidth`). */
  width: number;
  onWidth: (width: number) => void;
  saveAll: (paths?: string[]) => Promise<boolean>;
  unsavedFiles: () => string[];
  show: (t: Omit<Toast, "id">) => number;
};

export function LinksPanel(o: LinksPanelProps) {
  const {
    allLinks,
    current,
    dropDraft,
    fromDisk,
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
    width,
    onWidth,
    saveAll,
    show,
    unsavedFiles,
  } = o;
  /** What is typed and not yet saved in the files a restore writes over is saved first, so that the version it keeps
   *  holds it; false, and nothing is restored, when it can't be (malachite#541). */
  const saveFirst = async (over: (path: string) => boolean) => {
    if (await saveAll(unsavedFiles().filter(over))) return true;
    const left = unsavedFiles().find(over);
    if (left) show(toast("malachite.msg.restore-unsaved", { name: baseName(left) }));
    return !left;
  };
  // the version Restore was asked for, and what it would bring back (the note, or "" for the whole hub)
  const [restore, setRestore] = useState<{ v: Version; path: string } | null>(null);
  /** The restore is done and brought back these files: the note shown is read again when it is one of them, as it
   *  was before; a note that stayed as it is keeps what is typed in it. */
  const restored = (files: string[]) => {
    if (!current || !files.includes(current)) return reload();
    api.note(current).then((n) => {
      setNote(n);
      setFront(null);
      dropDraft(current);
      fromDisk(current, n.text);
      setRestored((k) => k + 1);
      reload();
      api.links(current).then(setLinks, () => {});
    }, fail);
  };
  return (
    <Panel
      help={HELP.links}
      name="Links"
      side="right"
      {...fit.panel("r")}
      icon="references"
      width={width}
      onWidth={onWidth}
      defaultWidth={LINKS_W}
    >
      <LinksCard
        links={links}
        self={current ?? ""}
        onOpen={glance}
        onCreate={(n) => onLink(createPath(n, true, current ?? ""), true)}
        onRestore={(v, path) => setRestore({ v, path })}
        graph={
          current && t === "md" ? (
            <HubGraph focus={current} links={allLinks} items={items} local onOpen={glance} />
          ) : undefined
        }
      />
      {/* over the page, not inside the panel: a panel that hides or scrolls takes what is in it along */}
      {restore &&
        createPortal(
          <RestoreDialog
            key={`${restore.v.id}:${restore.path}`}
            version={restore.v}
            path={restore.path}
            onClose={() => setRestore(null)}
            onRestored={restored}
            saveFirst={saveFirst}
            fail={fail}
          />,
          document.body,
        )}
    </Panel>
  );
}
