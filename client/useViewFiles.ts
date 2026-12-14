// The view files (views/<name>.toml) read into the page's shared state, and read again when one changes (anyone's
// edit): the Views page and the Graph both follow the current one, so this runs in the window, not in either page.
// A broken file says where and is left out.
import { type ToastNews, parseToml } from "@paperboatlab/ui";
import { useEffect } from "react";
import { type Item, api } from "./api.ts";
import { toast } from "./help.ts";
import { useViews } from "./state/context.tsx";
import { type View, isViewFile, readView } from "./viewFiles.ts";

export function useViewFiles(items: Item[], show: (t: ToastNews) => void, fail: (e: Error) => void) {
  const { loaded } = useViews();
  const files = items.filter((i) => isViewFile(i.path));
  const stamp = files.map((f) => `${f.path}@${f.mtime}`).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamp says when a file changed
  useEffect(() => {
    let gone = false;
    Promise.all(
      files.map((f) =>
        api.text(f.path).then((t) => {
          try {
            return readView(f.path, parseToml(t));
          } catch (e) {
            show(toast("malachite.msg.view-unreadable", { path: f.path, error: (e as Error).message }));
            return null;
          }
        }),
      ),
    ).then(
      (vs) =>
        !gone &&
        loaded(
          vs.filter((v): v is View => !!v),
          files.map((f) => f.path),
        ),
      fail,
    );
    return () => {
      gone = true;
    };
  }, [stamp]);
}
