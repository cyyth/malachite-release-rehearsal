// A hub as it opens (its tabs, files and settings; none: the Start page), and the shown file's note or text read from the server.
import type { EditorView } from "@codemirror/view";
import { readStored, type useToasts } from "@paperboatlab/ui";
import { type DocStates, reloadText } from "@paperboatlab/ui/editor";
import { sharedHub } from "./guest.ts";
import { mergeView } from "./mergeView.ts";
import type { Needs } from "@paperboatlab/ui/packages";
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef } from "react";
import {
  api,
  type Entry,
  type HubConf,
  type Item,
  type KnownHub,
  type Links,
  type LogEvent,
  type NoteData,
  type Run,
} from "./api.ts";
import type { Mode } from "./commands.ts";
import type { BlockApi } from "./editor/BlockEditor.tsx";
import { extOf, TEXT } from "./files.tsx";
import { news, toast } from "./help.ts";
import { clashToast, failedToast, installedToast, unreadToast } from "./hubAsk.ts";
import { NEEDS } from "./hubNeeds.ts";
import type { HubNeedRow } from "./hubNotice.ts";
import { useDialogs, useTabs } from "./state/context.tsx";
import type { Draft } from "./useDraft.ts";

/** The NeedsNotice's one key: the open hub (its name the key's context). */

const isStr = (v: unknown): v is string => typeof v === "string";
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** A text file that isn't a note: its text, and the file it is the text of. */
export type PlainText = { path: string; text: string };

export type HubLoadOf = {
  live: (path: string) => boolean;
  /** Blocks' API and the source's view, as they are when the file is read again (useNoteEditing makes them later). */
  blocksApi: () => BlockApi | null;
  currentRef: RefObject<string | null>;
  docStates: DocStates;
  draft: RefObject<Draft | null>;
  dropAll: () => void;
  showDraft: (path: string | null) => void;
  dropDraft: (path?: string) => void;
  /** The text a file's typing is made on (useDraft): `fromDisk` sets it as an editor takes the disk's. */
  onDisk: (path: string) => string | undefined;
  fromDisk: (path: string, text: string) => void;
  /** A save of the file still on its way, if one is. */
  savingOf: (path: string) => Promise<void> | undefined;
  fail: (e: unknown, title?: string) => number;
  liveView: () => EditorView | null;
  loadRecent: () => Promise<void>;
  modeRef: RefObject<Mode>;
  needs: Needs<HubNeedRow, string>;
  needsHub: RefObject<string>;
  noteRef: RefObject<NoteData | null>;
  open: (p: string, side?: boolean, view?: Mode, glance?: boolean) => void;
  plainView: RefObject<EditorView | null>;
  reload: () => void;
  setFront: (f: { path: string; text: string } | null) => void;
  setHub: Dispatch<SetStateAction<HubConf | null>>;
  setHubs: Dispatch<SetStateAction<KnownHub[]>>;
  setItems: Dispatch<SetStateAction<Item[]>>;
  setLinks: Dispatch<SetStateAction<Links | null>>;
  setLog: Dispatch<SetStateAction<LogEvent[]>>;
  setNote: Dispatch<SetStateAction<NoteData | null>>;
  setPlain: Dispatch<SetStateAction<PlainText | null>>;
  setRuns: Dispatch<SetStateAction<Record<string, Run>>>;
  setTree: Dispatch<SetStateAction<Entry[]>>;
  show: ReturnType<typeof useToasts>["show"];
  wsId: string | null;
};

const takeText = (v: EditorView, text: string) => (sharedHub ? mergeView(v, text, false) : reloadText(v, text));

export function useHubLoad(o: HubLoadOf) {
  const {
    blocksApi,
    currentRef,
    docStates,
    draft,
    dropAll,
    dropDraft,
    fail,
    liveView,
    loadRecent,
    modeRef,
    needs,
    needsHub,
    noteRef,
    onDisk,
    open,
    plainView,
    reload,
    savingOf,
    setFront,
    setHub,
    setHubs,
    setItems,
    setLinks,
    setLog,
    setNote,
    setPlain,
    setRuns,
    setTree,
    show,
    showDraft,
    fromDisk,
    wsId,
  } = o;
  const live = useRef(o.live);
  live.current = o.live;
  const { setTabs, current, setCurrent, setPreview, setPinned } = useTabs();
  const { setTrashOpen, setHubAsk } = useDialogs();
  // a file to open once its hub is open: a deep link (/?open=<path in the hub>&mode=edit), a file opened from outside
  const pending = useRef<{ path: string; mode: Mode } | null>(
    (() => {
      const u = new URLSearchParams(location.search),
        p = u.get("open"),
        m = u.get("mode");
      return p ? { path: p, mode: m === "edit" || m === "source" ? "source" : "blocks" } : null; // ?mode=edit, as links said it
    })(),
  );
  // a hub opens: its tabs, its files, its settings; none: the Start page
  useEffect(() => {
    api.hubs().then(setHubs, () => setHubs([]));
    loadRecent();
    setTabs(wsId ? (readStored(`malachite.tabs:${wsId}`, isList) ?? []) : []);
    setCurrent(wsId ? (readStored(`malachite.tab:${wsId}`, isStr) ?? null) : null);
    setPreview(wsId ? (readStored(`malachite.preview:${wsId}`, isStr) ?? null) : null);
    setPinned(new Set(wsId ? (readStored(`malachite.pinned:${wsId}`, isList) ?? []) : []));
    dropAll();
    setLog([]);
    setRuns({});
    setTrashOpen(false);
    docStates.clear(); // another hub: none of the last one's histories (a note at the same path would take one)
    if (!wsId) {
      setHub(null);
      setTree([]);
      setItems([]);
      document.title = "Malachite";
      return;
    }
    const go = pending.current;
    pending.current = null;
    if (go) open(go.path, false, go.mode);
    api.hub().then(
      (v) => {
        setHub(v);
        document.title = `${v.name} · Malachite`;
        const files = `${v.conflicts.slice(0, 3).join(", ")}${v.conflicts.length > 3 ? ", …" : ""}`;
        if (v.conflicts.length === 1) show(toast("malachite.msg.conflict-copy", { hub: v.name, files }));
        else if (v.conflicts.length)
          show(toast("malachite.msg.conflict-copies", { count: v.conflicts.length, hub: v.name, files }));
        // its packages: its own installed for you when it is yours, else asked; none without the CLI
        needs.keep([]);
        api.hubPackagesOpen().then(
          (o) => {
            needsHub.current = o.hub;
            needs.put(NEEDS, o.hub, o.notice);
            o.installed.forEach((x) => show(news(installedToast(o.hub, x))));
            o.failed.forEach((x) => show(news(failedToast(o.hub, x))));
            o.clash.forEach((x) => show(news(clashToast(o.hub, x))));
            if (o.ask.length) setHubAsk(o);
          },
          (e: { status?: number }) => {
            // no CLI (501), no packages; the CLI's refusal (502: a range it can't read) is said
            if (e.status === 502) show(news(unreadToast(v.name, e)));
          },
        );
      },
      (e) => show(toast("malachite.msg.hub-not-opened", { error: (e as Error).message ?? String(e) })),
    );
    reload();
  }, [wsId]);

  const textShown = useRef<string | null>(null); // the text file whose editor is on screen
  /** The file's note or text, read again; `disk`: it changed on disk while it shows, so the editor takes the new text
   *  in place, as one step Ctrl Z takes back (its key doesn't change, so it wouldn't be drawn again); in a hub others
   *  are on, as no step of this window's. */
  const load = useCallback(
    (p: string | null, disk = false) => {
      if (!p) {
        setNote(null);
        setPlain(null);
        setLinks(null);
        return;
      }
      // shown again while it is still being saved: read once it is, else its editor would hold the text from before
      const unsaved = !disk && savingOf(p);
      if (unsaved) return void unsaved.then(() => currentRef.current === p && load(p));
      const t = extOf(p),
        was = onDisk(p);
      if (textShown.current !== p) textShown.current = null;
      if (t === "md") {
        api.note(p).then((n) => {
          if (currentRef.current !== p) return;
          // typed in while the disk's text was on its way (a note just made: its own file event): the typing wins, as
          // when it came before the event, and is merged with it as it saves
          if (disk && draft.current?.path === p) return;
          // saved while it was on its way: what was read may be from before
          if (disk && onDisk(p) !== was) return load(p, true);
          const same = noteRef.current?.path === p;
          if (disk && same && !live.current(p)) {
            if (modeRef.current !== "blocks") {
              const v = liveView();
              if (v) takeText(v, n.text);
            } else if (sharedHub && was !== undefined) blocksApi()?.merge(was, n.text, false);
            else blocksApi()?.reload(n.text);
            dropDraft(p); // Edit source heard the new text as typing
          }
          // the disk's text is what typing here is made on once an editor takes it: a note read again keeps its own
          if (disk || !same) fromDisk(p, n.text);
          setNote(n);
          if (draft.current?.path !== p) setFront(null);
          setPlain(null);
        }, fail);
        api.links(p).then(
          (l) => currentRef.current === p && setLinks(l),
          () => setLinks(null),
        );
      } else {
        setNote(null);
        setLinks(null);
        if (TEXT.has(t) || t === "svg")
          api.text(p).then((s) => {
            if (currentRef.current !== p || (disk && draft.current?.path === p)) return;
            if (disk && onDisk(p) !== was) return load(p, true);
            if (disk && plainView.current) {
              takeText(plainView.current, s);
              dropDraft(p); // the editor heard the new text as typing
            }
            if (disk || textShown.current !== p) fromDisk(p, s);
            textShown.current = p;
            setPlain({ path: p, text: s });
          }, fail);
        else setPlain(null);
      }
    },
    [fail],
  );
  useEffect(() => {
    setRuns({});
    load(current);
  }, [current, load]);
  // another file shows: what was typed in the one before is saved now, to that file
  useEffect(() => showDraft(current), [current]);
  return { load, pending };
}
