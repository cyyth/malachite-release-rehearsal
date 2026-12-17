// The focus back where it was once the dialogs that came by themselves are gone (malachite#558): one after another, each
// gives it back to what had it as it opened, which is then a key of the one before. Typing goes on without a click.
import { dialogOpen } from "@paperboatlab/ui";
import { useEffect, useRef } from "react";

/** `asked`: such a dialog is open. */
export function useFocusBack(asked: boolean) {
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const on = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && !t.closest("[role=dialog]")) last.current = t;
    };
    document.addEventListener("focusin", on);
    return () => document.removeEventListener("focusin", on);
  }, []);
  useEffect(() => {
    if (asked) return;
    const t = setTimeout(() => {
      const at = document.activeElement;
      if ((!at || at === document.body) && !dialogOpen()) last.current?.focus({ preventScroll: true });
    });
    return () => clearTimeout(t);
  }, [asked]);
}
