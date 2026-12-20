// The server's events, live: the hub switched here or in another window, files changed by anyone, cells, sessions and the log.
import type { useEngineNotices, useToasts } from "@paperboatlab/ui";
import type { useOpening } from "@paperboatlab/ui/workspace";
import { type Dispatch, type RefObject, type SetStateAction, useEffect } from "react";
import type { MessageId } from "../shared/messages.ts";
import {
  api,
  type Entry,
  type Item,
  type Lang,
  type Links,
  listen,
  type LogEvent,
  type NoteData,
  patchItems,
  type Run,
} from "./api.ts";
import { extOf } from "./files.tsx";
import { news, toast } from "./help.ts";
import { openFileAfter, packagesNews, sessionNews } from "./hubEvents.ts";
import type { Draft } from "./useDraft.ts";

export type ServerEventsOf = {
  currentRef: RefObject<string | null>;
  dismiss: ReturnType<typeof useToasts>["dismiss"];
  draft: RefObject<Draft | null>;
  engine: ReturnType<typeof useEngineNotices>;
  fail: (e: unknown, title?: string) => number;
  load: (p: string | null, disk?: boolean) => void;
  loadShelf: () => Promise<void>;
  loadWs: () => Promise<number | void>;
  noteRef: RefObject<NoteData | null>;
  opener: ReturnType<typeof useOpening>;
  reload: () => void;
  saved: RefObject<string>;
  sessionNote: RefObject<Partial<Record<Lang, number>>>;
  setItems: Dispatch<SetStateAction<Item[]>>;
  setLinks: Dispatch<SetStateAction<Links | null>>;
  setLog: Dispatch<SetStateAction<LogEvent[]>>;
  setPeekVersion: Dispatch<SetStateAction<number>>;
  setRunning: Dispatch<SetStateAction<Record<string, boolean>>>;
  setRuns: Dispatch<SetStateAction<Record<string, Run>>>;
  setTree: Dispatch<SetStateAction<Entry[]>>;
  show: ReturnType<typeof useToasts>["show"];
};

export function useServerEvents(o: ServerEventsOf) {
  const {
    currentRef,
    dismiss,
    draft,
    engine,
    fail,
    load,
    loadShelf,
    loadWs,
    noteRef,
    opener,
    reload,
    saved,
    sessionNote,
    setItems,
    setLinks,
    setLog,
    setPeekVersion,
    setRunning,
    setRuns,
    setTree,
    show,
  } = o;
  // live: the hub (switched here or in another tab), files (anyone's changes), cells, sessions and the log
  useEffect(
    () =>
      listen((e) => {
        if (e.type === "workspace") loadWs();
        else if (e.type === "notices")
          for (const n of e.notices as { id: MessageId; title: string; detail?: string }[]) show(news(n));
        else if (e.type === "opening")
          opener.detail(e.detail as string); // what the server is doing: "Indexing 4 812 files"
        else if (e.type === "files") {
          // the server says what changed: the index is patched, the tree asked for only when a file came or went
          const upd = e.items as Item[] | undefined,
            gone = e.gone as string[] | undefined;
          if (!upd || !gone) reload();
          else {
            if (e.tree) api.tree().then(setTree, fail);
            if (upd.length || gone.length) setItems((its) => patchItems(its, upd, gone));
          }
          const c = currentRef.current,
            after = openFileAfter(
              { changed: e.changed as string[], items: upd, tree: !!e.tree },
              { current: c, typing: draft.current?.path, saved: saved.current, note: noteRef.current },
            );
          if (c && extOf(c) === "md" && (e.changed as string[]).length)
            api.links(c).then(
              (l) => currentRef.current === c && setLinks(l),
              () => {},
            );
          if (c && after) load(c, after === "again");
        } else if (e.type === "cell") {
          const r = e.run as Run;
          if (e.path === currentRef.current) setRuns((m) => ({ ...m, [r.hash]: r }));
          setRunning((m) => ({ ...m, [r.lang]: r.state === "running" || r.state === "queued" }));
          setPeekVersion((v) => v + 1);
        } else if (e.type === "packages") {
          const n = packagesNews(e);
          if (n.templates) void loadShelf();
          show({
            ...news({ id: e.id as MessageId, title: String(e.title), detail: String(e.detail) }),
            actions: n.restart.length
              ? [
                  {
                    label: n.label,
                    primary: true,
                    run: () => {
                      for (const l of n.restart) api.restart(l).catch(fail);
                    },
                  },
                  { label: "Later", run: () => {} },
                ]
              : undefined,
          });
        } else if (e.type === "session") {
          if (e.state === "stopped") setRunning((m) => ({ ...m, [e.lang]: false }));
          // a session starting is background work (a container may be pulled): one toast, working, then its end
          const lang = e.lang as Lang,
            said = sessionNews(e, sessionNote.current[lang]);
          // a download that failed is already on the kit's toast, in plain words: the session's own goes (one toast)
          if (said?.id && e.state === "failed" && engine.said(String(e.error))) dismiss(said.id);
          else if (said) {
            const id = show({
              ...(said.id && { id: said.id }),
              ...toast(said.msg, said.values),
              ...(said.working && { state: "working" as const }),
            });
            if (e.state === "starting") sessionNote.current[lang] = id;
          }
          if (e.state !== "starting") delete sessionNote.current[lang];
          setPeekVersion((v) => v + 1);
        } else if (e.type === "log") {
          setLog((l) => [e.event, ...l].slice(0, 300));
          const c = currentRef.current;
          if (c && extOf(c) === "md")
            api.links(c).then(
              (l) => currentRef.current === c && setLinks(l),
              () => {},
            );
        }
      }),
    [reload, load, show, loadWs],
  );
  return {};
}
