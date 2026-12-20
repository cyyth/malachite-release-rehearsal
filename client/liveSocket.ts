import { SessionSocket, type Ask } from "@paperboatlab/collab/session";
import { tell, wayNow, windowId } from "./connection.ts";
import { appBase, guest } from "./guest.ts";

export function liveSocket(fallback: Ask, recover: () => void) {
  return new SessionSocket({
    fallback,
    recover,
    onEvent: tell,
    online: () => wayNow() === "here",
    connect() {
      if (!guest || typeof WebSocket === "undefined") return;
      const url = new URL(appBase + "/api/live/socket", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("window", windowId);
      return new WebSocket(url);
    },
  });
}
