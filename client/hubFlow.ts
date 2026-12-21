// The one file workflow (plans/2026-11-26_11-05_one_file_workflow.md): Malachite works in hubs only. Entering a hub
// or none, opening a path (a folder becomes a hub first), the unsaved note settled before the hub or file goes, Switch,
// Close, New hub, an example's copy and its package's offer, the recent list, Open, Save as.
import {
  type Example,
  exampleFromUrl,
  installOffer,
  type OfferedAddon,
  offeredAddons,
  type useToasts,
} from "@paperboatlab/ui";
import {
  baseName,
  type RecentEntry,
  recentFor,
  recentMenu,
  shell,
  tilde,
  type useOpening,
} from "@paperboatlab/ui/workspace";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { join, split } from "../shared/frontmatter.ts";
import { api, type Entered, type KnownHub, type NoteData, type Workspace } from "./api.ts";
import { createExampleOfferAdapter } from "./exampleOfferAdapter.ts";
import type { Mode } from "./commands.ts";
import { extOf } from "./files.tsx";
import { HELP, toast } from "./help.ts";
import { useDialogs } from "./state/context.tsx";
import type { Draft } from "./useDraft.ts";

/** The example this window opened (paperboat example open's ?example=…): read once, at load. */
export const opened = exampleFromUrl(location.search);

export type HubFlowOf = {
  closeTabs: (paths: string[]) => void;
  current: string | null;
  draft: RefObject<Draft | null>;
  dropDraft: (path?: string) => void;
  saveAll: (paths?: string[]) => Promise<boolean>;
  unsavedFiles: () => string[];
  example: { id: string; name?: string } | undefined;
  examples: Example[];
  fail: (e: unknown, title?: string) => number;
  flush: RefObject<() => Promise<void>>;
  home: string | undefined;
  hubs: KnownHub[];
  loadRecent: () => Promise<void>;
  locked: string | undefined;
  note: NoteData | null;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  opener: ReturnType<typeof useOpening>;
  pending: RefObject<{ path: string; mode: Mode } | null>;
  plain: string | null;
  recent: RecentEntry[];
  reload: () => void;
  setExamples: Dispatch<SetStateAction<Example[]>>;
  setWs: Dispatch<SetStateAction<Workspace | null | undefined>>;
  show: ReturnType<typeof useToasts>["show"];
  ws: Workspace | null | undefined;
  wsRef: RefObject<string | null>;
};

export function useHubFlow(o: HubFlowOf) {
  const {
    closeTabs,
    current,
    draft,
    dropDraft,
    saveAll,
    unsavedFiles,
    example,
    examples,
    fail,
    flush,
    home,
    hubs,
    loadRecent,
    locked,
    note,
    open,
    opener,
    pending,
    plain,
    recent,
    reload,
    setExamples,
    setWs,
    show,
    ws,
    wsRef,
  } = o;
  const { setDlg, setNotHub, setUnsaved, setAsk, offer, setOffer } = useDialogs();
  // ── the one file workflow (plans/2026-11-26_11-05_one_file_workflow.md): Malachite works in hubs only ──
  /** A hub opened (or none): its file, when one was asked for, opens in it. */
  const enter = (r: Entered) => {
    // the hub may be open here already (this hub, or the server's event came first): then the file opens now
    if (r.open) {
      if ((r.workspace?.hub ?? null) === wsRef.current) open(r.open);
      else pending.current = { path: r.open, mode: "blocks" };
    }
    setWs(r.workspace);
    setDlg("");
    loadRecent();
  };
  /** A folder or a file by its path: its hub opens; a plain folder asks to become one (NotAHub). Start, the
   *  well and Open a hub show it opening until it is open (a big hub indexes first), and a failure in place. */
  const openPath = (p: string, make = false) => {
    const go = () =>
      opener
        .open({ name: baseName(p), path: p }, () => api.enter({ path: p, make }).then(enter))
        .catch((e) => {
          const nh = (e as { body?: { notHub?: { name: string; path: string } } }).body?.notHub;
          if (nh) {
            opener.clear();
            setDlg("");
            setNotHub(nh);
          } else fail(e);
        });
    if (!unsavedFiles().length) return void go();
    void saveAll().then((ok) => (ok ? go() : setDlg(""))); // a text that can't be saved keeps this hub open
  };
  /** What is typed and not yet saved asks first (Save, Don't save, Cancel), then `then` runs. */
  const guard = (closing: string | undefined, then: () => void) => {
    const typed = unsavedFiles();
    if (closing ? typed.length : current && typed.includes(current)) setUnsaved({ closing, then });
    else then();
  };
  const switchHub = (id: string) =>
    guard("the hub", () => {
      opener
        .open({ name: hubs.find((h) => h.id === id)?.name ?? "the hub", hub: id }, () => api.enter({ id }).then(enter))
        .catch(fail);
    });
  const closeHub = () => guard("the hub", () => api.enter({}).then(enter, fail));
  const closeFile = () =>
    current &&
    guard(undefined, () => {
      dropDraft(current);
      closeTabs([current]);
    });
  const newHub = () =>
    setAsk({
      help: HELP["new-hub"],
      title: "New hub",
      label: "Name",
      ok: "Create",
      note: "It goes in ~/Documents/paperboat, and Malachite works in it.",
      run: (n) =>
        guard("the hub", () => {
          opener.open({ name: n }, () => api.hubNew(n).then(enter)).catch(fail);
        }),
    });
  // the system's dialogs in a Paperboat window; in a browser, the path typed
  // the example banner's Copy: to the folder it was opened from, else one asked for as Open folder… asks
  const copyExample = (to: string) => {
    if (example)
      api
        .copyExample(example.id, to)
        .then((r) => show(toast("malachite.msg.example-copied", { path: tilde(r.path, home) })), fail);
  };
  /** A folder the shell picks, else one typed (a page in a plain browser). */
  const pickFolder = (title: string) => {
    const sh = shell();
    return sh
      ? sh.pickFolder(title)
      : new Promise<string | null>((done) =>
          setAsk({
            help: HELP["choose-folder"],
            title,
            label: "Folder",
            placeholder: "/home/you/packages",
            ok: "Choose",
            run: (p) => done(p.trim() || null),
          }),
        );
  };
  // Open example: where it is, in a new window (paperboat example open). One of a package you don't have, from the
  // indexes or a link, is offered first (the kit's ExampleOffer: what the package adds, from its
  // install's dry run); Install and open installs it for you, then opens it.
  type Offer = NonNullable<typeof offer>;
  const offerExample = (o: Offer) => {
    setOffer(o);
    const said = (adds: OfferedAddon[]) => setOffer((x) => (x && x.id === o.id ? { ...x, adds } : x));
    api.examplePlan(o.pkg).then(
      (plan) => said(offeredAddons(plan)),
      () => said([]),
    );
  };
  const openExample = (id: string) =>
    api.openExample(id, opened ? (opened.to ?? null) : undefined).then(
      () => {},
      (e) => {
        const i = installOffer(e);
        if (!i) return fail(e);
        offerExample({
          id,
          name: examples.find((x) => x.id === id)?.name ?? id.split("/").pop()!,
          pkg: i.package,
          version: i.version || undefined,
        });
      },
    );
  const exampleOfferAdapter = (o: Offer) =>
    createExampleOfferAdapter(o, {
      install: (offer) => api.installExamplePackage(offer.pkg, offer.version),
      open: (offer) => api.openExample(offer.id, opened ? (opened.to ?? null) : undefined),
      installing: (offer) =>
        show({
          ...toast("malachite.msg.example-installing", { package: offer.pkg, example: offer.name }),
          state: "working",
        }),
      installed: (offer, toastId, list) => {
        setExamples(list);
        show({
          id: toastId,
          ...toast("malachite.msg.example-installed", {
            package: `${offer.pkg}${offer.version ? ` ${offer.version}` : ""}`,
            example: offer.name,
          }),
        });
      },
      failed: (offer, toastId, cause) =>
        show({
          id: toastId,
          ...toast("malachite.msg.example-not-installed", {
            package: offer.pkg,
            error: cause instanceof Error ? cause.message : String(cause),
          }),
        }),
      openFailed: (cause) => void fail(cause),
    });
  const copyTo = () => {
    if (opened?.to) return copyExample(opened.to);
    const sh = shell();
    if (sh) sh.pickFolder("Copy the example to a folder").then((p) => p && copyExample(p), fail);
    else setDlg("copy");
  };
  const openFolder = () => {
    const sh = shell();
    if (sh) sh.pickFolder("Open a hub or a folder").then((p) => p && openPath(p), fail);
    else setDlg("folder");
  };
  const openFile = () => {
    if (ws) return setDlg("open"); // in a hub: our picker over it
    const sh = shell();
    if (sh) sh.pickFile(["md"], "Open a note").then((p) => p && openPath(p), fail);
    else setDlg("file");
  };
  const onRecent = (e: RecentEntry) =>
    e.kind === "hub" && e.hub && hubs.some((h) => h.id === e.hub && !h.missing) ? switchHub(e.hub) : openPath(e.path);
  const recentItems = recentMenu(recentFor({ version: 1, recent }, "malachite", { folders: false }), onRecent, () => {
    api.clearRecent().then(loadRecent, fail);
  });
  /** Save as…: the text into another file in the hub (a note without the old one's id and seal: it is another
   *  note), then that file shows. Onto itself it is Save. */
  const saveAs = (to: string) => {
    if (!current) return;
    if (locked) {
      setDlg("");
      show(toast("malachite.msg.not-saved", { why: locked }));
      return;
    }
    if (to === current) {
      setDlg("");
      flush.current();
      return;
    }
    let text = draft.current?.text ?? note?.text ?? plain ?? "";
    if (extOf(current) === "md") {
      const { props, body } = split(text);
      for (const k of ["id", "sealed", "sealed_by", "hash"]) delete props[k];
      text = join(props, body);
    }
    setDlg("");
    api.save(to, text).then(() => {
      dropDraft(current); // saved as another file: a question about this one's text goes with it
      reload();
      open(to);
    }, fail);
  };
  return {
    closeFile,
    closeHub,
    copyExample,
    copyTo,
    exampleOfferAdapter,
    newHub,
    offerExample,
    onRecent,
    openExample,
    openFile,
    openFolder,
    openPath,
    pickFolder,
    recentItems,
    saveAs,
    switchHub,
  };
}
