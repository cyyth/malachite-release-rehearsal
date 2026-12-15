// The rail: the pages (Notes, Views, Graph, Log) and at its foot Search, Settings and Help. Notes (its key, Alt 1)
// also leaves the Files panel's trash for the hub's files.
import { Rail } from "@paperboatlab/ui";
import type { Page } from "./commands.ts";
import { HELP } from "./help.ts";
import { useDialogs, useLayout } from "./state/context.tsx";

export type WindowRailProps = {
  mdCount: number;
  nRunning: number;
  openAbout: () => void;
};

export function WindowRail(o: WindowRailProps) {
  const { mdCount, nRunning, openAbout } = o;
  const { page, setPage, wide, setWide } = useLayout();
  const { setSettings, setSearch, setTrashOpen } = useDialogs();
  return (
    <Rail
      help={HELP.rail}
      label="Malachite pages"
      wide={wide}
      onWide={setWide}
      page={page}
      onPage={(p) => {
        setPage(p as Page);
        if (p === "notes") setTrashOpen(false);
      }}
      pages={[
        { id: "notes", label: "Notes", icon: "a-notes", keys: "Alt 1", count: nRunning ? "live" : mdCount },
        { id: "views", label: "Views", icon: "a-views", keys: "Alt 2" },
        { id: "graph", label: "Graph", icon: "a-trace", keys: "Alt 3" },
        { id: "log", label: "Log", icon: "a-log", keys: "Alt 4" },
      ]}
      foot={[
        { id: "search", label: "Search", icon: "search", keys: "Ctrl K" },
        { id: "settings", label: "Settings", icon: "a-settings", keys: "Ctrl ," },
        { id: "help", label: "Help", icon: "question", keys: "F1" },
      ]}
      onFoot={(id) => {
        if (id === "search") setSearch(true);
        else if (id === "settings") setSettings("general");
        else openAbout();
      }}
    />
  );
}
