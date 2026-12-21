// The window's dialogs: Switch app (Alt A), Ctrl K's search, the offer of an example's package, and Settings.
import {
  type Command,
  ExampleOffer,
  type ExampleOfferAdapter,
  HelpScope,
  Search,
  type SearchItem,
} from "@paperboatlab/ui";
import type { EditorSettings } from "@paperboatlab/ui/editor";
import { AppSwitcher, type SharedSettings, type SwitchItem, type useSettings } from "@paperboatlab/ui/workspace";
import type { HubConf, Workspace } from "./api.ts";
import type { Mode } from "./commands.ts";
import type { RegistryApp } from "./files.tsx";
import { HELP } from "./help.ts";
import { type HubPageActs, SettingsDialog } from "./SettingsDialog.tsx";
import { useDialogs } from "./state/context.tsx";
import type { PackageOffer } from "./state/dialogs.ts";

export type WindowDialogsProps = {
  appFor: (p: string) => RegistryApp | undefined;
  apps: RegistryApp[];
  commands: Command[];
  editor: EditorSettings;
  example: { id: string; name?: string } | undefined;
  exampleFooter: (sel: SearchItem | undefined) => string | undefined;
  hub: HubConf | null;
  hubPageActs: HubPageActs;
  exampleOfferAdapter: (o: PackageOffer) => ExampleOfferAdapter;
  locked: string | undefined;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  openApp: (app: string, p: string, copy: boolean) => Promise<number | void>;
  searchItems: () => SearchItem[];
  set: ReturnType<typeof useSettings>[1];
  setEditor: (next: EditorSettings) => void;
  shared: SharedSettings;
  sharedView?: import("@paperboatlab/ui/workspace").SharedHub;
  switchTo: (it: Extract<SwitchItem, { kind: "app" }>) => Promise<number | void>;
  ws: Workspace | null | undefined;
};

export function WindowDialogs(o: WindowDialogsProps) {
  const {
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
    searchItems,
    set,
    setEditor,
    shared,
    switchTo,
    ws,
  } = o;
  const { settings, search, switcher, offer, setSettings, setSearch, setSwitcher, setOffer } = useDialogs();
  return (
    <>
      {switcher && (
        <HelpScope id={HELP["app-switcher"]}>
          <AppSwitcher
            items={switcher}
            example={!!example}
            labels={o.sharedView?.labels ?? Object.fromEntries(apps.map((a) => [a.name, a.label]))}
            onClose={() => setSwitcher(null)}
            onApp={(it) => {
              setSwitcher(null);
              void switchTo(it);
            }}
            onFile={(p) => {
              setSwitcher(null);
              const app = appFor(p);
              if (app) void openApp(app.name, p, false);
              else open(p);
            }}
          />
        </HelpScope>
      )}
      {search && (
        <HelpScope id={HELP.search}>
          <Search
            items={searchItems()}
            footer={exampleFooter}
            scopes={["All", "Notes", "Files", "Commands"]}
            placeholder={ws ? `Search ${hub?.name ?? "the hub"} or run a command` : "Run a command or open an example"}
            onClose={() => setSearch(false)}
          />
        </HelpScope>
      )}
      {offer && (
        <HelpScope id={HELP["example-offer"]}>
          <ExampleOffer
            name={offer.name}
            pkg={offer.pkg}
            version={offer.version}
            index={offer.index}
            adds={offer.adds}
            adapter={exampleOfferAdapter(offer)}
            onClose={() => setOffer(null)}
          />
        </HelpScope>
      )}
      {settings && (
        <HelpScope id={HELP.settings}>
          <SettingsDialog
            key={settings}
            page={settings}
            onClose={() => setSettings(null)}
            shared={shared}
            set={set}
            editor={editor}
            setEditor={setEditor}
            commands={commands}
            hub={hub}
            locked={locked}
            on={hubPageActs}
          />
        </HelpScope>
      )}
    </>
  );
}
