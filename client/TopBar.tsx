// The window's top bar: the mark, the menus, the hub's well, and at its end Split, the runtimes, the notifications, Panels and the window's keys.
import {
  AppMark,
  type Command,
  MenuBar,
  type MenuEntry,
  Notifications,
  PanelsKey,
  SplitKey,
  type usePanelFit,
  type useToasts,
  WindowKeys,
} from "@paperboatlab/ui";
import { type useOpening, WorkspaceWell } from "@paperboatlab/ui/workspace";
import type { KnownHub, Workspace } from "./api.ts";
import { MENUS } from "./commands.ts";
import { guest, NO_CELLS } from "./guest.ts";
import { kitHub } from "./SettingsDialog.tsx";
import { Runtimes } from "./Side.tsx";
import { useDialogs, useLayout } from "./state/context.tsx";
import { NO_TEMPLATES, templateCount, type TemplateShelf } from "./templateWords.ts";

// the window's sketch for the Panels key's previews (64 × 44)
const LAYOUT = { l: [4, 4, 14, 36], m: [20, 4, 26, 36], r: [48, 4, 12, 36] } as const satisfies Record<
  string,
  [number, number, number, number]
>;

export type TopBarProps = {
  people: React.ReactNode;
  bar: (bar: HTMLElement | null) => void;
  closeHub: () => void;
  commands: Command[];
  fit: ReturnType<typeof usePanelFit>;
  fromTemplate: () => void;
  home: string | undefined;
  hubs: KnownHub[];
  nRunning: number;
  newHub: () => void;
  newNote: (dir?: string, type?: string) => void;
  notes: ReturnType<typeof useToasts>;
  openFolder: () => void;
  opener: ReturnType<typeof useOpening>;
  peekVersion: number;
  recentItems: MenuEntry[];
  ro: boolean;
  shelf: TemplateShelf[];
  showFiles: () => void;
  switchHub: (id: string) => void;
  ws: Workspace | null | undefined;
};

export function TopBar(o: TopBarProps) {
  const {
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
  } = o;
  const { page } = useLayout();
  const { setDlg } = useDialogs();
  return (
    <header ref={bar} className="bar">
      <span className="lk">
        <AppMark app="malachite" size={26} idle label="Malachite" />
        <span className="wm">Malachite</span>
      </span>
      <MenuBar commands={commands} menus={MENUS} />
      {ws && (
        <WorkspaceWell
          workspace={ws}
          home={home}
          recent={recentItems}
          hubs={hubs.map(kitHub)}
          opening={opener.opening}
          onOpenFolder={openFolder}
          onConnect={guest ? undefined : () => setDlg("connect")}
          onClose={closeHub}
          onSwitchHub={guest ? undefined : switchHub}
          onNewHub={guest ? undefined : newHub}
          onFiles={showFiles}
          onHubFiles={guest ? showFiles : undefined}
        />
      )}
      <span className="bend">
        {/* New note (the kit's SplitKey): its press a blank note; its caret Blank note and
              From a template…, greyed with why when there is none */}
        {ws && page === "notes" && !ro && (
          <SplitKey
            kind="primary"
            icon="new-file"
            menu="New note"
            aria-label="New note"
            data-tip-keys="Ctrl N"
            onClick={() => newNote()}
            items={[
              { id: "blank", label: "Blank note", shortcut: "Ctrl N", run: () => newNote() },
              ...(guest
                ? []
                : [
                    shelf.some((t) => t.notes.length)
                      ? { id: "template", label: "From a template…", meta: templateCount(shelf), run: fromTemplate }
                      : { id: "template", label: "From a template…", disabled: true, why: NO_TEMPLATES, run: () => {} },
                  ]),
            ]}
          >
            <span className="bar-label">New note</span>
          </SplitKey>
        )}
        {ws && o.people}
        {!NO_CELLS && <Runtimes running={nRunning} version={peekVersion} />}
        <Notifications {...notes} />
        {ws && page === "notes" && (
          <PanelsKey
            layout={LAYOUT}
            onToggle={fit.toggle}
            panels={[
              { id: "l", label: "Files", keys: "Ctrl B", shown: fit.shown("l") },
              { id: "r", label: "Links", keys: "Ctrl Alt B", shown: fit.shown("r") },
            ]}
          />
        )}
        <WindowKeys />
      </span>
    </header>
  );
}
