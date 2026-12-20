import { socketChannel, WebSocketAsk } from "@paperboatlab/collab/websocket";
import type { Ask } from "@paperboatlab/collab/session";
import { tell, wayNow, windowId } from "./connection.ts";
import { appBase, guest } from "./guest.ts";

// A single edit transport belongs to this page's authenticated stream. A failed
// upgrade leaves the HTTP/SSE pair usable on older servers and proxies.
export class LiveSocket {
  private readonly presence = new Set<(event?: Record<string, unknown>) => void>();
  listenPresence(f: (event?: Record<string, unknown>) => void) {
    this.presence.add(f);
    return () => void this.presence.delete(f);
  }
  publish(data: Record<string, unknown>) {
    return wayNow() === "here" && !!this.socket && this.socket.bufferedAmount < 65536 && !!this.link?.presence(data);
  }
  private generation = 0;
  private oversized = false;
  private socket?: WebSocket;
  private link?: WebSocketAsk;
  private retry?: ReturnType<typeof setTimeout>;
  private readonly fallback: Ask;
  private readonly recover: () => void;
  constructor(fallback: Ask, recover: () => void) {
    this.fallback = fallback;
    this.recover = recover;
  }

  ask: Ask = async (route, body, keepalive) => {
    if (route === "join") {
      const generation = this.generation;
      const result = await this.fallback(route, body, keepalive);
      if (generation === this.generation && result.status === 200 && result.body?.session) this.open();
      return result;
    }
    const link = this.link;
    if (!link || route !== "steps" || this.socket?.readyState !== WebSocket.OPEN || wayNow() !== "here")
      return this.fallback(route, body, keepalive);
    try {
      return await link.ask(route, body, keepalive);
    } catch (error) {
      // A timeout may follow acceptance. Rejoin for the receipt before sending more.
      if (this.link === link) this.reconnect();
      throw error;
    }
  };

  private open() {
    if (!guest || this.oversized || this.socket || wayNow() !== "here" || typeof WebSocket === "undefined") return;
    const url = new URL(appBase + "/api/live/socket", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("window", windowId);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      return;
    }
    this.socket = socket;
    // A large paste can exceed the frame limit. Let the ordinary HTTP size
    // check answer it after rejoin instead of reconnecting in a loop.
    socket.addEventListener("close", (e) => {
      if (e.code === 1009) this.oversized = true;
    });
    const link = (this.link = new WebSocketAsk(socketChannel(socket), this.fallback));
    let opened = false;
    link.onOpen(() => {
      opened = true;
      for (const f of this.presence) f();
    });
    link.onEvent((e) => {
      if (e.type === "live-presence") {
        for (const f of this.presence) f(e);
      } else tell(e);
    });
    link.onClose(() => {
      if (opened) this.reconnect();
      else this.close();
    });
  }

  private reconnect() {
    this.close();
    // Rejected requests mark their sessions offline first. A successful
    // authenticated join opens the replacement socket.
    this.retry = setTimeout(this.recover, 250);
  }

  close() {
    this.generation++;
    for (const f of this.presence) f();
    clearTimeout(this.retry);
    this.link?.dispose();
    this.link = undefined;
    this.socket?.close();
    this.socket = undefined;
  }
}
