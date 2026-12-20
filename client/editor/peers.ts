import type { RichTextPresenceOptions } from "@paperboatlab/collab/rich-text/presence";
import { personColor } from "@paperboatlab/ui";

export const notePresence: RichTextPresenceOptions = {
  color: personColor,
  pointTarget(target) {
    const card = target.closest(".pm-embed, .pm-inline-embed, .pm-code-head, .pm-code-out");
    return card?.closest(".pm-code") ?? card;
  },
};
