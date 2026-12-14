// What the Views page and the Graph share of the current view: the menu that picks it, and its filter chips (set,
// changed, removed or added). The chips change the one current view, so what is set on either page shows on both.
import { Icon, MenuKey, type MenuEntry } from "@paperboatlab/ui";
import { useMemo } from "react";
import type { Item } from "./api.ts";
import { useViews } from "./state/context.tsx";
import { isAllNotes } from "./state/views.ts";
import { DEFAULT, keysIn, valuesIn, type View } from "./viewFiles.ts";

/** The Views menu: every saved view and All notes (the whole hub), the current one checked. `onNew` adds New view…. */
export function ViewMenu({ onNew }: { onNew?: () => void }) {
  const { views, view, pick, showWhole } = useViews();
  const entries: MenuEntry[] = [
    ...views.map(
      (v): MenuEntry => ({ id: v.path!, label: v.name, checked: v.path === view.path, run: () => pick(v.path) }),
    ),
    { id: "all", label: DEFAULT.name, checked: isAllNotes(view), run: showWhole },
    ...(onNew ? (["-", { id: "new", label: "New view…", run: onNew }] as MenuEntry[]) : []),
  ];
  return (
    <MenuKey plain align="end" menu="Views" className="chip" items={entries}>
      Views
      <Icon name="chevron-down" size={12} />
    </MenuKey>
  );
}

/** The current view's filter as chips, and Filter to add one; `setFilter` writes a change (client/useViewEdit.ts). */
export function ViewFilters({
  items,
  view,
  setFilter,
}: {
  items: Item[];
  view: View;
  setFilter: (k: string, v: string) => void;
}) {
  const notes = useMemo(() => items.filter((i) => i.type === "md"), [items]);
  const keys = useMemo(() => keysIn(notes), [notes]);
  return (
    <>
      {Object.entries(view.filter).map(([k, v]) => (
        <MenuKey
          plain
          align="end"
          key={k}
          menu={`Filter ${k}`}
          className="chip set"
          items={[
            ...valuesIn(notes, k).map(
              (x): MenuEntry => ({
                id: x,
                label: x,
                checked: x.toLowerCase() === v.toLowerCase(),
                run: () => setFilter(k, x),
              }),
            ),
            "-",
            { id: "rm", label: "Remove filter", run: () => setFilter(k, "") },
          ]}
        >
          <em>{k}</em>
          {v}
          <Icon name="chevron-down" size={12} />
        </MenuKey>
      ))}
      <MenuKey
        plain
        align="end"
        menu="Add a filter"
        className="chip add"
        items={keys
          .filter((k) => !(k in view.filter))
          .map(
            (k): MenuEntry => ({
              id: k,
              label: k,
              run: () => {
                const v = valuesIn(notes, k)[0];
                if (v) setFilter(k, v);
              },
            }),
          )}
      >
        Filter
      </MenuKey>
    </>
  );
}

/** Said when the view that was current is gone or can't be read: the page shows All notes meanwhile, never another view. */
export function LostView({ lost }: { lost: { path: string; why: "missing" | "broken" } | null }) {
  if (!lost) return null;
  return (
    <p className="vnote" role="status">
      {lost.why === "broken"
        ? `${lost.path} can't be read, so All notes is shown. Pick a view from Views.`
        : `${lost.path} isn't there, so All notes is shown. Pick a view from Views.`}
    </p>
  );
}
