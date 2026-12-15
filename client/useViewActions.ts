// Delete and rename a view, on the Views page (malachite#480). Both are steps of the window's undo in Files (a custom
// step of the kit's history): the toast's Undo, Ctrl Z in Files and Edit › Undo take them back. A delete puts the file in
// the hub's trash, so Trash lists it and Restore brings it back; a rename changes the view's name and its file, and
// never takes the name of another view (its display name, or its file's).
import type { ToastNews } from "@paperboatlab/ui";
import type { FileStep } from "@paperboatlab/ui/files";
import { api } from "./api.ts";
import { toast } from "./help.ts";
import { useViews } from "./state/context.tsx";
import { type View, viewPath } from "./viewFiles.ts";

/** The place a renamed view goes back to (an undo): where it was, in the views' home (a view that was still in the
 *  other place goes back to its name in the home). */
const backTo = (from: string, home: string) =>
  from.startsWith(`${home}/`) ? from : `${home}/${from.replace(/^.*\//, "")}`;

/** The view that already has `name` (any letters' case), other than `except`. */
export const nameTaken = (views: View[], name: string, except?: string | null) =>
  views.some((v) => v.path !== except && v.name.trim().toLowerCase() === name.trim().toLowerCase());

export function useViewActions(o: {
  step: (s: FileStep) => void;
  show: (t: ToastNews) => void;
  fail: (e: Error) => void;
}) {
  const { views, files, home, renamed, gone, pick } = useViews();
  const { step, show, fail } = o;

  /** `view`'s new name: its file follows (`.malachite/views/<name>.toml`, numbered where that is taken). */
  const rename = (view: View, name: string) => {
    const from = view.path;
    if (!from || !name || name === view.name) return;
    if (nameTaken(views, name, from)) return show(toast("malachite.msg.view-name-taken", { name }));
    const to = viewPath(name, (p) => p !== from && files.includes(p), home);
    const old = view.name;
    const back = backTo(from, home);
    let at = to;
    // the server changes the name and the file and nothing else the view holds then, so an undo or a redo keeps what
    // was changed after the rename (a filter, the grouping)
    api.renameView(from, to, name).then(() => {
      renamed(from, to, name);
      step({
        kind: "custom",
        label: `rename of view ${old}`,
        done: `Renamed the view ${old} to ${name}`,
        undone: `Renamed the view back to ${old}`,
        undo: () =>
          api.renameView(at, back, old).then(() => {
            renamed(at, back, old);
            at = back;
          }),
        redo: () =>
          api.renameView(at, to, name).then(() => {
            renamed(at, to, name);
            at = to;
          }),
      });
    }, fail);
  };

  /** Delete: no question, it goes to the hub's trash, and the toast's Undo brings it back. Another view is shown. */
  const remove = (view: View) => {
    const path = view.path;
    if (!path) return;
    api.trashView(path).then((r) => {
      gone(path);
      let id = r.id,
        now = path; // where it is when it is back (its name may have been taken)
      step({
        kind: "custom",
        label: `delete of view ${view.name}`,
        done: `Deleted the view ${view.name}`,
        undone: `Put the view ${view.name} back`,
        undo: () =>
          api.restore(id, undefined, true).then((back) => {
            now = back.path;
            if (now !== path) show(toast("malachite.msg.restored-renamed", { was: path, path: now }));
            pick(now);
          }),
        redo: () =>
          api.trashView(now).then((again) => {
            id = again.id;
            gone(now);
          }),
      });
    }, fail);
  };

  return { rename, remove };
}
