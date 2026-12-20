// The hub decides when live editing is unavailable and how source edits enter the note.
import { RichTextSession } from "@paperboatlab/collab/rich-text";
import type { LiveOptions, PresenceChannel } from "@paperboatlab/collab/session";
import { noteCodec } from "./editor/livePlugin.ts";
import { mergeStep } from "./editor/mergeDoc.ts";

export type { LiveRoute, Answer, Ask, Head, LiveStatus, LiveOptions } from "@paperboatlab/collab/session";

export class LiveSession extends RichTextSession {
  readonly socket?: PresenceChannel;
  constructor(o: LiveOptions, socket?: PresenceChannel) {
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
  /** The note's text was edited as source: the difference comes in as a change made here, one step of its own. */
  source(text: string) {
    const tr = mergeStep(this.state, this.text, text, true);
    // a live note is never reloaded from disk (livePlugin.ts): the change is this window's typing
    if (tr) this.apply(tr.setMeta("reload", false));
  }
}
