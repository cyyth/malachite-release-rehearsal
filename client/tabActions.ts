// Opening and closing tabs: a file opened in a tab or the preview tab, the preview kept, tabs closed with their neighbour shown.
import { afterClose, type EditorSettings, openTab } from "@paperboatlab/ui/editor";
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef } from "react";
import { api } from "./api.ts";
import type { Mode } from "./commands.ts";
import { useLayout, useTabs } from "./state/context.tsx";

export type TabActionsOf = {
  currentRef: RefObject<string | null>;
  editor: EditorSettings;
  loadRecent: () => Promise<void>;
  saveAll: (paths?: string[]) => Promise<boolean>;
  setMode: Dispatch<SetStateAction<Mode>>;
  strip: string[];
  unsavedFiles: () => string[];
};

export function useTabActions(o: TabActionsOf) {
  const { currentRef, editor, loadRecent, saveAll, setMode, strip, unsavedFiles } = o;
  const { tabs, setTabs, current, setCurrent, preview, setPreview, pinned, setPinned } = useTabs();
  const { setPage } = useLayout();
  /** Opens a file in a tab (to the side: kept, beside the current one, not shown); a note opens in Blocks unless asked
   *  (its source). `glance`: in the preview tab (Settings › Editor › Preview tabs off: kept). At most 12 kept tabs. */
  const strip_ = useRef({ tabs, current, preview, pinned, previews: true });
  strip_.current = { tabs, current, preview, pinned, previews: editor.previewTabs };
  const open = useCallback(
    (p: string, side = false, view: Mode = "blocks", glance = false) => {
      setPage("notes");
      if (!side) {
        setMode(view);
        api.opened(p).then(loadRecent, () => {});
      } // Open recent's files
      const was = strip_.current;
      const next = openTab(was, p, { keep: side || !glance || !was.previews, pinned: was.pinned, limit: 12 });
      strip_.current = { ...was, ...next, current: side ? was.current : p };
      setTabs(next.tabs);
      setPreview(next.preview);
      if (!side) setCurrent(p);
    },
    [loadRecent],
  );
  /** A look: the file in the preview tab. */
  const glance = useCallback((p: string) => open(p, false, "blocks", true), [open]);
  /** The preview becomes a normal tab, where it is. */
  const keep = useCallback((p: string | null) => {
    setPreview((v) => (p !== null && v === p ? null : v));
  }, []);
  // a diagram file has no keystroke and its drawing waits for Save: a press in it keeps the preview, so the next look
  // never takes a drawing away
  useEffect(() => {
    const press = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.(".dg-file")) keep(currentRef.current);
    };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [keep]);
  /** Closes tabs (kit tabs.ts): what is typed in them is saved first, a tab whose text can't be saved stays, and a
   *  closed shown one's neighbour shows. */
  const shown = useRef({ strip, current });
  shown.current = { strip, current };
  const closeTabs = (paths: string[]) => {
    const close = (gone: string[]) => {
      const { strip, current } = shown.current;
      const next = afterClose(strip, current, gone);
      setTabs(next.tabs);
      setCurrent(next.current);
      setPinned((s) => new Set([...s].filter((t) => !gone.includes(t))));
    };
    const typed = unsavedFiles().filter((p) => paths.includes(p));
    if (!typed.length) return close(paths);
    void saveAll(typed).then(() => {
      const left = unsavedFiles();
      const gone = paths.filter((p) => !left.includes(p));
      if (gone.length) close(gone);
    });
  };
  return { closeTabs, glance, keep, open };
}
