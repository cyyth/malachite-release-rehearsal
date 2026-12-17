// A file typed in here and changed elsewhere in the same lines (malachite#523): which lines stay. As Julix asks of a
// script changed on disk; nothing is written until it is answered.
import { Dialog, Key } from "@paperboatlab/ui";
import { baseName } from "@paperboatlab/ui/workspace";
import { HELP } from "./help.ts";
import type { Pick } from "./useDraft.ts";

export function ClashDialog({
  path,
  refused,
  answer,
  later,
}: {
  path: string;
  /** Why Keep mine, pressed before, wrote nothing. */
  refused?: string;
  answer: (pick: Pick) => void;
  later: () => void;
}) {
  return (
    <Dialog
      help={HELP["changed-on-disk"]}
      title={`${baseName(path)} changed on disk`}
      wait
      onClose={later}
      actions={
        <>
          <Key onClick={() => answer("theirs")}>Load from disk</Key>
          <Key onClick={() => answer("mine")}>Keep mine</Key>
          {/* focused, not the kit's first key: it opens as someone types, and Enter or Space must lose nothing */}
          <Key shortcut="Esc" autoFocus onClick={later}>
            Not now
          </Key>
        </>
      }
    >
      <p>
        It was changed outside this window, in lines you have typed in. Load from disk takes the other lines there; Keep
        mine saves yours over them, and the file as it is now stays in its versions. Changes in other lines are both
        kept. Not now saves neither: Malachite asks again when you save or type on.
      </p>
      {refused && <p role="alert">Yours isn't saved: {refused}. What you typed is still here.</p>}
    </Dialog>
  );
}
