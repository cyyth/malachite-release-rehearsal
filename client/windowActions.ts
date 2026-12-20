// The window's actions on cells and files: running a cell or all of them, opening a file in its app or Switch app, a run card's links, creating linked files and following a link.
import type { useToasts } from "@paperboatlab/ui";
import type { FileStep } from "@paperboatlab/ui/files";
import {
  baseName,
  focusFiles,
  openInApp,
  type RecentEntry,
  type SharedSettings,
  type SwitchItem,
  switchItems,
} from "@paperboatlab/ui/workspace";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { api, type Cell, type HubConf, type Run, type Workspace } from "./api.ts";
import type { Mode } from "./commands.ts";
import { startable } from "./create.ts";
import { ownerOf, type RegistryApp } from "./files.tsx";
import { toast } from "./help.ts";
import type { CardActs } from "./Note.tsx";
import { useDialogs, useLayout, useTabs } from "./state/context.tsx";
import type { Draft } from "./useDraft.ts";

export type WindowActionsOf = {
  sharedView?: import("@paperboatlab/ui/workspace").SharedHub;
  apps: RegistryApp[];
  clashed: (path: string) => boolean;
  draft: RefObject<Draft | null>;
  fail: (e: unknown, title?: string) => number;
  flush: RefObject<() => Promise<void>>;
  saveAll: () => Promise<boolean>;
  glance: (p: string) => void;
  hub: HubConf | null;
  keep: (p: string | null) => void;
  load: (p: string | null, disk?: boolean) => void;
  locked: string | undefined;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  prune: RefObject<Map<string, string[]>>;
  recent: RecentEntry[];
  reload: () => void;
  setRuns: Dispatch<SetStateAction<Record<string, Run>>>;
  shared: SharedSettings;
  show: ReturnType<typeof useToasts>["show"];
  step: (s: FileStep) => void;
  ws: Workspace | null | undefined;
};

export function useWindowActions(o: WindowActionsOf) {
  const {
    apps,
    clashed,
    draft,
    fail,
    flush,
    saveAll,
    glance,
    hub,
    keep,
    load,
    locked,
    open,
    prune,
    recent,
    reload,
    setRuns,
    shared,
    show,
    step,
    ws,
  } = o;
  const { current } = useTabs();
  const { setPage, setHideL } = useLayout();
  const { setTrashOpen, setSwitcher } = useDialogs();
  // the runs' states come from the `cell` events only: the reply is the run as queued, and may come after its end
  const runCell = (c: Cell) => {
    if (current) {
      keep(current);
      api.run(current, c.hash).catch(fail);
    }
  };
  const stopCell = (c: Cell) => {
    api.interrupt(c.lang).catch(fail);
  };
  /** An app's own file opened in it (it works in the hub; an example's, as that example), or copied out to its folder:
   *  this window morphs into it, or it opens in a new one (Settings › General), once what is typed here is saved; a
   *  save that didn't go through keeps the window here (its toast says why). The kit's openInApp: a double click is
   *  one opening. */
  const openApp = (app: string, p: string, copy: boolean) => {
    const label = apps.find((a) => a.name === app)?.label ?? app;
    let r: Awaited<ReturnType<typeof api.openIn>> | undefined;
    return openInApp({ app, label, file: baseName(p) }, async () => (r = await api.openIn(app, p, copy)), {
      mode: shared.open,
      before: settle,
      path: `${copy ? "copy:" : ""}${p}`,
    })
      .then(() => {
        if (r && shared.open === "window")
          show(
            copy
              ? toast("malachite.msg.copied-to-app", { app: label, path: `${r.folder}/${r.file}` })
              : toast("malachite.msg.opened-in-app", { app: label, hub: hub?.name ?? "the hub" }),
          );
      })
      .catch(fail);
  };
  // the well's Files key (Show files): the Files panel shown and its tree focused; Switch app… (Alt A): this hub's
  // running apps and recent files
  const showFiles = () => {
    setPage("notes");
    setTrashOpen(false);
    setHideL(false);
    focusFiles();
  };
  const openSwitcher = () => {
    if (o.sharedView) return setSwitcher(o.sharedView.targets);
    if (ws)
      void api
        .sessions()
        .catch(() => [])
        .then((s) => setSwitcher(switchItems(s, recent, ws.root, "malachite")));
  };
  /** What is typed saved first (Switch app…, Back through a morph); a save that didn't go through stays here. */
  const settle = () => saveAll();
  const switchTo = (it: Extract<SwitchItem, { kind: "app" }>) =>
    o.sharedView
      ? settle().then((ok) => {
          if (ok) location.assign(it.url);
        })
      : openInApp(
          { app: it.app, label: apps.find((a) => a.name === it.app)?.label ?? it.app, file: it.file },
          async () => ({ url: it.url }),
          { mode: shared.open, before: settle, path: "" },
        ).catch(fail);
  /** The installed app that opens a file, if another does. */
  const appFor = (p: string) => {
    const o = ownerOf(p);
    return o && apps.find((a) => a.name === o.name);
  };
  /** A run card's Open (a .jl in Julix when it is installed, else a tab here) and Clear output. */
  const card: Pick<CardActs, "open" | "clear"> = {
    open: (p) => {
      const app = appFor(p);
      if (app) void openApp(app.name, p, false);
      else open(p);
    },
    clear: (c) => {
      if (current && c.file)
        api.clear(current, c.file).then(() => {
          setRuns((m) => Object.fromEntries(Object.entries(m).filter(([, r]) => r.file !== c.file)));
          load(current);
        }, fail);
    },
  };
  /** Note › Run all cells: what is typed saved first, then every cell in order, whatever its language. */
  const runAll = async () => {
    if (!current) return;
    if (draft.current) await flush.current();
    if (clashed(current)) return; // which lines run waits for the answer
    keep(current);
    api.runAll(current).catch(fail);
  };
  /** Files links name that aren't written yet, made from their starters; a link's opens, an embed's
   *  draws in place. One that can't be made says why, and the rest are still made. Undo moves them to the trash and
   *  removes the folders made for them while they are empty. */
  const createFiles = async (paths: string[], openIt: boolean) => {
    const made: { path: string; expect?: unknown }[] = [];
    for (const p of paths) {
      // its undo removes the folders made for it, deepest first, while they are empty
      try {
        const r = await api.createFile(p);
        made.push({ path: r.path, expect: r.expect });
        prune.current.set(r.path, r.dirs);
      } catch (e) {
        fail(e);
      }
    }
    if (!made.length) return [];
    reload();
    if (openIt && made.length === 1) open(made[0].path);
    step({ kind: "create", items: made });
    return made.map((m) => m.path);
  };
  const onLink = (target: string, missing: boolean, embed = false) => {
    if (!missing) return glance(target);
    if (locked) return show(toast("malachite.msg.not-in-example", { target, why: locked }));
    if (!startable(target)) return show(toast("malachite.msg.not-written-here", { target }));
    createFiles([target], !embed);
  };

  return {
    appFor,
    card,
    createFiles,
    onLink,
    openApp,
    openSwitcher,
    runAll,
    runCell,
    settle,
    showFiles,
    stopCell,
    switchTo,
  };
}
