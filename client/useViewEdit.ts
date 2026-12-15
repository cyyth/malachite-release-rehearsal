// Changing the current view, from either page: a saved view is rewritten in its file, an unsaved one only changes in
// the page (a new view never takes the name of a view file there is, a broken one too); a filter set or removed shows on the Views page and the Graph alike. `readOnly` (an example): never saved.
import { api } from "./api.ts";
import { useViews } from "./state/context.tsx";
import { DEFAULT, type View, viewPath, viewToml } from "./viewFiles.ts";

export function useViewEdit(o: { readOnly?: boolean; fail: (e: Error) => void }) {
  const v = useViews();
  const { view, files, home, patch } = v;
  const update = (change: Partial<View>) => {
    patch(change);
    if (view.path && !o.readOnly) api.saveView(view.path, viewToml({ ...view, ...change })).catch(o.fail);
  };
  const setFilter = (k: string, value: string) => {
    const f = { ...view.filter };
    if (value) f[k] = value;
    else delete f[k];
    update({ filter: f });
  };
  const save = (name: string) => {
    const path = viewPath(name, (p) => files.includes(p), home),
      next = { ...view, name, path };
    api.saveView(path, viewToml(next)).then(() => v.saved(next), o.fail);
  };
  const startNew = (name: string) => v.pick(null, { ...DEFAULT, name });
  return { view, update, setFilter, save, startNew };
}
