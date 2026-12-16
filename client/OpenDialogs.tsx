// The workflow's dialogs: Connect, Open and Save as over a hub, a typed path, Copy to, a folder that isn't a hub, the
// unsaved note before the hub or the file goes, a name or a yes, and New note from a template.
import { AskDialog, HelpScope } from "@paperboatlab/ui";
import type { FileEntry } from "@paperboatlab/ui/files";
import { ConnectHub, OpenFile, SaveFile } from "@paperboatlab/ui/hub";
import { baseName, NotAHub, TypedPath, Unsaved, type useOpening } from "@paperboatlab/ui/workspace";
import type { JSX } from "react";
import type { KnownHub, Workspace } from "./api.ts";
import type { Mode } from "./commands.ts";
import { extOf } from "./files.tsx";
import { HELP } from "./help.ts";
import { kitHub } from "./SettingsDialog.tsx";
import { useDialogs } from "./state/context.tsx";
import { TemplatePicker } from "./TemplatePicker.tsx";
import type { TemplateRow, TemplateShelf } from "./templateWords.ts";

export type OpenDialogsProps = {
  copyExample: (to: string) => void;
  current: string | null;
  describe: (e: FileEntry) => JSX.Element | undefined;
  dropAll: () => void;
  dropDraft: (path?: string) => void;
  entries: FileEntry[];
  saveAll: (paths?: string[]) => Promise<boolean>;
  unsavedFiles: () => string[];
  hubs: KnownHub[];
  nameFromTemplate: (t: TemplateRow) => void;
  newHub: () => void;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  openPath: (p: string, make?: boolean) => void;
  opener: ReturnType<typeof useOpening>;
  saveAs: (to: string) => void;
  shelf: TemplateShelf[];
  switchHub: (id: string) => void;
  ws: Workspace | null | undefined;
};

export function OpenDialogs(o: OpenDialogsProps) {
  const {
    copyExample,
    current,
    describe,
    dropAll,
    dropDraft,
    entries,
    hubs,
    nameFromTemplate,
    newHub,
    open,
    openPath,
    opener,
    saveAll,
    saveAs,
    shelf,
    switchHub,
    unsavedFiles,
    ws,
  } = o;
  const { dlg, notHub, unsaved, ask, picking, setDlg, setNotHub, setUnsaved, setAsk, setPicking } = useDialogs();
  // what Save and Don't save are about: before the hub goes every file with unsaved text, else the shown one
  const asked = () => (unsaved?.closing ? unsavedFiles() : current ? [current] : []);
  const first = asked()[0],
    more = asked().length - 1;
  return (
    <>
      {dlg === "connect" && (
        <HelpScope id={HELP["connect-hub"]}>
          <ConnectHub
            app="Malachite"
            hubOnly
            hubs={hubs.map(kitHub)}
            opening={opener.opening}
            onConnect={switchHub}
            onNew={newHub}
            onClose={() => setDlg("")}
          />
        </HelpScope>
      )}
      {dlg === "open" && ws && (
        <HelpScope id={HELP["open-from-hub"]}>
          <OpenFile
            what="a note"
            types={["md"]}
            kinds="Notes"
            hub={kitHub(
              hubs.find((h) => h.id === ws.hub) ?? { id: ws.hub, name: ws.name, shown: ws.root, place: "local" },
            )}
            list={async () => entries}
            describe={describe}
            onOpen={(p) => {
              setDlg("");
              open(p);
            }}
            onClose={() => setDlg("")}
          />
        </HelpScope>
      )}
      {dlg === "save" && ws && current && (
        <HelpScope id={HELP["save-to-hub"]}>
          <SaveFile
            what={extOf(current) === "md" ? "the note" : "the file"}
            types={[extOf(current)]}
            name={baseName(current).replace(/\.[^.]+$/, "")}
            hub={kitHub(
              hubs.find((h) => h.id === ws.hub) ?? { id: ws.hub, name: ws.name, shown: ws.root, place: "local" },
            )}
            list={async () => entries}
            onSave={saveAs}
            onClose={() => setDlg("")}
          />
        </HelpScope>
      )}
      {(dlg === "folder" || dlg === "file") && (
        <HelpScope id={HELP["typed-path"]}>
          <TypedPath
            title={dlg === "folder" ? "Open folder" : "Open a local file"}
            what={dlg}
            onOpen={(p) => openPath(p)}
            onClose={() => setDlg("")}
          />
        </HelpScope>
      )}
      {dlg === "copy" && (
        <HelpScope id={HELP["typed-path"]}>
          <TypedPath
            title="Copy the example to a folder"
            onOpen={(p) => {
              setDlg("");
              copyExample(p);
            }}
            onClose={() => setDlg("")}
          />
        </HelpScope>
      )}
      {notHub && (
        <HelpScope id={HELP["not-a-hub"]}>
          <NotAHub
            name={notHub.name}
            onMake={() => {
              openPath(notHub.path, true);
              setNotHub(null);
            }}
            onOpenHub={() => {
              setNotHub(null);
              setDlg("connect");
            }}
            onClose={() => setNotHub(null)}
          />
        </HelpScope>
      )}
      {unsaved && first && (
        <HelpScope id={HELP.unsaved}>
          <Unsaved
            name={more > 0 ? `${baseName(first)} and ${more} more` : baseName(first)}
            closing={unsaved.closing}
            onSave={() => {
              const then = unsaved.then,
                paths = asked();
              setUnsaved(null);
              // a save that failed goes no further: the text stays, its toast says why (#530)
              void saveAll(paths).then((ok) => ok && then());
            }}
            onDiscard={() => {
              const then = unsaved.then;
              setUnsaved(null);
              if (unsaved.closing) dropAll();
              else dropDraft(current ?? undefined);
              then();
            }}
            onClose={() => setUnsaved(null)}
          />
        </HelpScope>
      )}
      {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} />}
      {picking && (
        <HelpScope id={HELP["template-picker"]}>
          <TemplatePicker shelf={shelf} onNext={nameFromTemplate} onClose={() => setPicking(false)} />
        </HelpScope>
      )}
    </>
  );
}
