// The view files (`.malachite/views/<name>.toml`, and any still in `views/`, malachite#477) read into the page's shared
// state, and read again when one changes (anyone's edit: the server says `views`): the Views page and the Graph both
// follow the current one, so this runs in the window, not in either page. A broken file says where and is left out.
import { type ToastNews, parseToml } from "@paperboatlab/ui";
import { useEffect, useRef, useState } from "react";
import { api, listen } from "./api.ts";
import { toast } from "./help.ts";
import { useViews } from "./state/context.tsx";
import { type View, readView } from "./viewFiles.ts";

/** `hub`: the hub the window is on (undefined until it is known, null with none). Another hub starts from its own first
 *  view, and drops the old one's ?view=; the first hub keeps the address's. */
export function useViewFiles(hub: string | null | undefined, show: (t: ToastNews) => void, fail: (e: Error) => void) {
  const { loaded, reset, renamed, gone } = useViews();
  const was = useRef(hub);
  useEffect(() => {
    if (hub === undefined) return;
    if (was.current !== undefined && was.current !== hub) reset();
    was.current = hub;
  }, [hub, reset]);
  // the files changed: a view written here or anywhere, in either place
  const [changed, setChanged] = useState(0);
  // a view renamed or deleted in the app (any window): the one that shows it follows it, before the files are read again
  useEffect(
    () =>
      listen((e) => {
        if (e.type !== "views") return;
        const r = e.renamed as { from: string; to: string } | undefined;
        if (r) renamed(r.from, r.to);
        if (typeof e.gone === "string") gone(e.gone);
        setChanged((n) => n + 1);
      }),
    [renamed, gone],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `changed` says when to read again
  useEffect(() => {
    if (!hub) return;
    let gone = false;
    api.views().then(({ home, files }) => {
      if (gone) return;
      const vs: View[] = [];
      for (const f of files)
        try {
          vs.push(readView(f.path, parseToml(f.text)));
        } catch (e) {
          show(toast("malachite.msg.view-unreadable", { path: f.path, error: (e as Error).message }));
        }
      loaded(
        vs,
        files.map((f) => f.path),
        home,
      );
    }, fail);
    return () => {
      gone = true;
    };
  }, [hub, changed]);
}
