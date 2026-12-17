// What a window keeps of a file while others show (its text, its undo), on a hub others are on too (malachite#559): a
// file changed meanwhile comes back with that change in it and left out of the history, as a change that comes in while
// the file shows (hubLoad.ts). Ctrl Z would take back another person's words else.
import { history, historyField } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { DocStates } from "@paperboatlab/ui/editor";
import type { EditorState as BlocksState } from "prosemirror-state";
import { mergeStep } from "./editor/mergeDoc.ts";
import { mergeSpec } from "./mergeView.ts";

/** As BlockEditor.tsx keeps a note, and the kit's Editor a text (its state as JSON). */
type KeptDoc = { state?: BlocksState; json?: unknown };

function withText(kept: KeptDoc, was: string, text: string, step: boolean): KeptDoc {
  if (kept.state) {
    const tr = mergeStep(kept.state, was, text, step);
    return { state: tr ? kept.state.apply(tr) : kept.state };
  }
  const fields = { history: historyField },
    state = EditorState.fromJSON(kept.json, { extensions: [history({ minDepth: 200 })] }, fields),
    spec = mergeSpec(state, text, step);
  return { json: (spec ? state.update(spec).state : state).toJSON(fields) };
}

export class SharedStates extends DocStates {
  override take<T = unknown>(key: string, text: string) {
    return this.brought<T>(key, text, false);
  }

  /** "Load from disk" for a file that isn't shown: `text` is in it as a step, so Ctrl Z gives back what was typed. */
  loaded(path: string, text: string) {
    for (const key of [path, `${path}#blocks`]) this.brought(key, text, true);
  }

  private brought<T>(key: string, text: string, step: boolean) {
    const kept = super.take<T>(key, text),
      data = kept?.data as KeptDoc | undefined;
    // a diagram's is its own: it has no text to merge into
    if (!kept || kept.same || !(data?.state || data?.json)) return kept;
    try {
      this.keep(key, text, withText(data, kept.text, text, step));
    } catch {
      return undefined; // a kept state that no longer reads: the file starts afresh, without its undo
    }
    return super.take<T>(key, text);
  }
}
