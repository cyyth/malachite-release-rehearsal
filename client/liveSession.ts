// The hub decides when live editing is unavailable and how source edits enter the note.
import { RichTextSession } from "@paperboatlab/collab/rich-text";
import type { LiveOptions } from "@paperboatlab/collab/session";
import type { LiveSocket } from "./liveSocket.ts";
import { noteCodec } from "./editor/livePlugin.ts";
import { mergeStep } from "./editor/mergeDoc.ts";

export type { LiveRoute, Answer, Ask, Head, LiveStatus, LiveOptions } from "@paperboatlab/collab/session";

export class LiveSession extends RichTextSession {
  readonly socket?: LiveSocket;
  constructor(o: LiveOptions, socket?: LiveSocket) {
    super(
      {
        ...o,
        refusal(r) {
          const id = r.body?.id;
          if (id === "malachite.msg.live-off" || r.status === 413) return "off";
          if (id === "malachite.msg.file-not-found") return "gone";
        },
      },
      noteCodec,
    );
    this.socket = socket;
  }
  override event(e: Record<string, unknown>) {
    if (e.type !== "live-head") return super.event(e);
    const { epoch, version } = e;
    if (typeof epoch !== "number" || typeof version !== "number") return;
    const live = this.live;
    // The writer's reply may still be on its way. Its own steps already
    // check the base version, and a later head can catch any remaining gap.
    if (live.unconfirmed.length) return;
    // An empty interval at the server's head lets the shared session detect
    // a gap with its usual session checks, even on a read-only window.
    if (epoch > live.epoch || (epoch === live.epoch && version > live.version))
      return super.event({ ...e, type: "live-steps", from: version + 1, steps: [] });
    if (e.saved && epoch === live.epoch && version === live.version && version > live.written)
      return super.event({ ...e, type: "live-saved" });
  }
  /** The note's text was edited as source: the difference comes in as a change made here, one step of its own. */
  source(text: string) {
    const tr = mergeStep(this.state, this.text, text, true);
    // a live note is never reloaded from disk (livePlugin.ts): the change is this window's typing
    if (tr) this.apply(tr.setMeta("reload", false));
  }
}
