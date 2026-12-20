import type { RichTextPresenceOptions } from "@paperboatlab/collab/rich-text/presence";
import { personColor, textPointers } from "@paperboatlab/ui";

export const notePresence: RichTextPresenceOptions = {
  color: personColor,
  textPointers: (layer, content) =>
    textPointers(layer, content, { viewport: content.closest(".edit.blocks") ?? layer }),
  pointTarget(target) {
    const card = target.closest(".pm-embed, .pm-inline-embed, .pm-code-head, .pm-code-out");
    return card?.closest(".pm-code") ?? card;
  },
};
