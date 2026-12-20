// One event stream for the shared hub. Keep a note's history across tab changes and keep sending
// what was typed in it even when the window has gone to another note.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Presence } from "../shared/types.ts";
import type { NoteData } from "./api.ts";
import { ask, listen, look, onBack, onWay, refusedAs, wayNow, windowId } from "./connection.ts";
import { goneBy, guest, sharedHub } from "./guest.ts";
import { LiveSocket } from "./liveSocket.ts";
import { LiveSession, type Ask } from "./liveSession.ts";

const request: Ask = async (route, body, keepalive) => {
  const r = await ask("/api/live/" + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive,
  });
  const result = await r.json();
  refusedAs(goneBy(result.id));
  return { status: r.status, body: result };
};
const connected = () => wayNow() === "here";

export function useLive(o: {
  hub: string | null;
  note: NoteData | null;
  changed: (path: string, text: string) => void;
  saved: (path: string) => void;
  failed: (path: string, text: string, why: string, shown: boolean) => void;
  reload: (path: string) => void;
}) {
  const current = useRef(o);
  current.current = o;
  const [people, setPeople] = useState<Presence[]>([]);
  const [, redraw] = useState(0);
  const sessions = useMemo(() => new Map<string, LiveSession>(), [o.hub]);
  const socket = useMemo(
    () =>
      new LiveSocket(request, () => {
        for (const session of sessions.values()) session.again();
      }),
    [sessions],
  );
  const path = sharedHub && o.hub ? o.note?.path : undefined;
  const sealed = o.note?.sealed;
  const session = useMemo(() => {
    if (!path || !o.note) return;
    const known = sessions.get(path);
    if (known && !known.status().gone && !known.status().off && known.status().sealed === !!sealed) return known;
    return new LiveSession(
      { path, window: windowId, text: o.note.text, ask: socket.ask, connected },
      guest ? socket : undefined,
    );
  }, [path, sealed, sessions, socket]);

  useEffect(() => {
    if (!sharedHub) return;
    const again = () => {
      for (const s of sessions.values()) s.again();
    };
    const away = () => {
      if (!connected()) {
        socket.close();
        for (const s of sessions.values()) s.away();
      }
    };
    const off = listen((e) => {
      if (e.type === "who") setPeople(e.people);
      else if (e.type === "alive") void request("here", { window: windowId }).catch(() => {});
      else if (e.type === "joined") again();
      else sessions.get(e.path)?.event(e);
    });
    const back = onBack(again),
      way = onWay(away);
    const offline = () => void look();
    const leave = (e: PageTransitionEvent) => {
      if (!e.persisted && connected()) void request("leave", { window: windowId, closing: true }, true).catch(() => {});
    };
    addEventListener("offline", offline);
    addEventListener("pagehide", leave);
    return () => {
      removeEventListener("offline", offline);
      removeEventListener("pagehide", leave);
      socket.close();
      off();
      back();
      way();
      for (const s of sessions.values()) void s.close();
      sessions.clear();
    };
  }, [sessions, socket]);

  useEffect(() => {
    if (!session) return;
    const p = session.path;
    if (sessions.get(p) !== session) {
      sessions.set(p, session);
      session.watch((text) => {
        if (sessions.get(p) === session) current.current.changed(p, text);
      });
      session.subscribe((status) => {
        if (sessions.get(p) !== session) return;
        if (status.gone || status.off) {
          sessions.delete(p);
          if (current.current.note?.path === p) current.current.reload(p);
        } else if (status.head === "saved" && status.joined) current.current.saved(p);
        else if (status.joined && status.why)
          current.current.failed(p, session.text, status.why, current.current.note?.path === p);
        if (current.current.note?.path === p) redraw((n) => n + 1);
      });
    }
    session.show();
    return () => void session.part();
  }, [sessions, session]);
  return { session: session?.status().off || session?.status().gone ? undefined : session, sessions, people };
}
