// The Settings dialog: General, Malachite, Editor, Hub and Shortcuts. The page owns what each page changes; this
// file lays the pages out and says what is fixed.
import {
  describe,
  AppSettings,
  GeneralSettings,
  Key,
  SettingRow,
  Settings,
  type SettingsPage,
  SettingsSection,
  ShortcutList,
  type Command,
} from "@paperboatlab/ui";
import { EditorSettingsPane, type EditorSettings } from "@paperboatlab/ui/editor";
import { HubSettings, type Hub as KitHub } from "@paperboatlab/ui/hub";
import type { SharedSettings, useSettings } from "@paperboatlab/ui/workspace";
import type { HubConf, Place } from "./api.ts";
import { EDITOR_KEYS, MENUS } from "./commands.ts";
import { guest } from "./guest.ts";
import { HubPackagesSettings } from "./HubPackagesSettings.tsx";
import { ReaderSettings } from "./ReaderSettings.tsx";
import type { HubNeedRow } from "./hubNotice.ts";

/** What the Hub page does, each in the page's hands: copy an example out, connect to a hub, make a package, a hub
 *  setting set, its rename, move and removal, a package installed, a failure shown. */
export type HubPageActs = {
  copy: () => void;
  connect: () => void;
  make: () => void;
  hubSet: (key: "author" | "keep" | "ignore", value: string) => void;
  rename: () => void;
  move: () => void;
  remove: () => void;
  install: (row: HubNeedRow) => Promise<boolean>;
  fail: (e: unknown) => void;
};

/** From another computer (guest.ts): without the hub's settings, the sharing computer's. */
const forPage = (pages: SettingsPage[]) => (guest ? pages.filter((p) => p.id !== "hub") : pages);

/** Settings open on `page`. `locked`: why the open hub can't be changed (an example), else undefined. */
export function SettingsDialog({
  page,
  onClose,
  shared,
  set,
  editor,
  setEditor,
  commands,
  hub,
  locked,
  on,
}: {
  page: string;
  onClose: () => void;
  shared: SharedSettings;
  set: ReturnType<typeof useSettings>[1];
  editor: EditorSettings;
  setEditor: (next: EditorSettings) => void;
  commands: Command[];
  hub: HubConf | null;
  locked: string | undefined;
  on: HubPageActs;
}) {
  return (
    <Settings
      app="Malachite"
      page={page}
      onClose={onClose}
      pages={forPage([
        {
          id: "general",
          label: "General",
          icon: "settings-gear",
          body: <GeneralSettings settings={shared} set={set} preview />,
        },
        {
          id: "malachite",
          label: "Malachite",
          icon: "mark-malachite",
          body: (
            <>
              <AppSettings app="malachite" settings={shared} set={set} />
              <SettingsSection title="Notes">
                <SettingRow
                  label="A note opens in"
                  hint={`Its Markdown is in View › Edit source, also in ${describe("Ctrl K")}`}
                >
                  <span className="set-fact">Blocks</span>
                </SettingRow>
                <SettingRow
                  label="Lines"
                  hint="A note's text always wraps; Editor › Wrap lines is for its cells and other files"
                >
                  <span className="set-fact">Wrapped</span>
                </SettingRow>
                <SettingRow
                  label="Cells run"
                  hint="In the hub's Julia or Python session, one each, started by the first cell; the Runtimes key shows them"
                >
                  <span className="set-fact">In the note's folder</span>
                </SettingRow>
              </SettingsSection>
              {!guest && (
                <SettingsSection title="New hubs">
                  <SettingRow label="Folder" hint="New hub makes them here; Connect to a hub… opens one anywhere">
                    <span className="set-fact">~/Documents/paperboat</span>
                  </SettingRow>
                </SettingsSection>
              )}
              <p className="settings-note">Nothing here to change yet: this is how Malachite works today.</p>
            </>
          ),
        },
        {
          id: "editor",
          label: "Editor",
          icon: "file-code",
          body: (
            <EditorSettingsPane
              settings={editor}
              onSettings={setEditor}
              lintNote="Julia and Python, by the hub's running session"
            />
          ),
        },
        {
          id: "hub",
          label: "Hub",
          icon: "hub",
          body:
            hub && locked ? (
              <>
                <SettingsSection title={hub.name}>
                  <SettingRow
                    label="An example"
                    hint={`${locked}: its settings are the example's own, and it keeps no versions`}
                  >
                    <Key
                      size="sm"
                      onClick={() => {
                        onClose();
                        on.copy();
                      }}
                    >
                      Copy it…
                    </Key>
                  </SettingRow>
                </SettingsSection>
                <ReaderSettings readOnly onFail={on.fail} />
              </>
            ) : hub ? (
              <>
                <HubSettings
                  hub={kitHub({ ...hub, shown: hub.shown })}
                  values={{ author: hub.author, keep: hub.keep, ignore: hub.ignore }}
                  onSet={(k, v) => on.hubSet(k as "author" | "keep" | "ignore", String(v))}
                  onRename={on.rename}
                  onMove={on.move}
                  onRemove={on.remove}
                />
                <HubPackagesSettings
                  hub={hub.name}
                  onMake={() => {
                    onClose();
                    on.make();
                  }}
                  onInstall={on.install}
                  onFail={on.fail}
                />
                <ReaderSettings onFail={on.fail} />
              </>
            ) : (
              <SettingsSection title="The hub">
                <SettingRow
                  label="No hub open"
                  hint="A hub's name, author, history and folder are set here once one is open"
                >
                  <Key
                    size="sm"
                    onClick={() => {
                      onClose();
                      on.connect();
                    }}
                  >
                    Connect to a hub…
                  </Key>
                </SettingRow>
              </SettingsSection>
            ),
        },
        {
          id: "shortcuts",
          label: "Shortcuts",
          icon: "keys",
          body: <ShortcutList commands={[...commands, ...EDITOR_KEYS]} menus={MENUS} />,
        },
      ])}
    />
  );
}

/** A hub as the kit draws it. */
export const kitHub = (h: {
  id: string;
  name: string;
  shown: string;
  place: Place;
  missing?: boolean;
  notHub?: boolean;
  problem?: string;
  conflicts?: string[];
  notes?: number;
}): KitHub => ({
  id: h.id,
  name: h.name,
  place: h.place,
  path: h.shown,
  missing: h.missing,
  notHub: h.notHub,
  problem: h.problem,
  conflicts: h.conflicts?.length,
  holds: h.notes === undefined ? undefined : `${h.notes} note${h.notes === 1 ? "" : "s"}`,
});
