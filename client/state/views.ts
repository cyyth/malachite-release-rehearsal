// The current view, shared: the Views page and the Graph read the same one, so a view picked or a filter added on
// either shows on both. `views` are the view files read (views/<name>.toml), `at` which one is current ("": the first;
// null: the unsaved `draft`, All notes before it is saved), `back` where the Graph's Whole hub toggle goes back to.
// Pure; test/viewState.test.ts runs it.
import { DEFAULT, isFiltered, type View } from "../viewFiles.ts";

export type ViewsView = {
  views: View[];
  at: string | null;
  draft: View;
  /** The view the Graph's Whole hub toggle came from (a path, "" or null as `at`); undefined: none to go back to. */
  back: string | null | undefined;
};

export type ViewsAction =
  | { type: "views/loaded"; views: View[] }
  | { type: "views/pick"; at: string | null; draft?: View }
  | { type: "views/whole" }
  | { type: "views/back" }
  | { type: "views/patch"; patch: Partial<View> }
  | { type: "views/saved"; view: View };

/** The views as the window opens: none read yet, `at` from the address's ?view= (the first saved view if none). */
export const firstViews = (at = ""): ViewsView => ({ views: [], at, draft: DEFAULT, back: undefined });

/** The current view: the one `at` names, else the first saved one, else the draft. */
export const currentView = (s: ViewsView): View =>
  s.at === null ? s.draft : (s.views.find((v) => v.path === s.at) ?? s.views[0] ?? s.draft);

/** All notes: the unsaved view with nothing in its filter. */
export const isAllNotes = (v: View) => !v.path && v.name === DEFAULT.name && !isFiltered(v);

export function viewsReducer(s: ViewsView, a: ViewsAction): ViewsView {
  switch (a.type) {
    case "views/loaded":
      return { ...s, views: a.views };
    case "views/pick":
      return { ...s, at: a.at, draft: a.draft ?? s.draft, back: undefined };
    case "views/whole":
      return isAllNotes(currentView(s)) ? s : { ...s, back: s.at, at: null, draft: DEFAULT };
    case "views/back":
      return s.back === undefined ? s : { ...s, at: s.back, back: undefined };
    case "views/patch": {
      const v = { ...currentView(s), ...a.patch };
      if (!v.path) return { ...s, at: null, draft: v };
      return { ...s, views: s.views.map((x) => (x.path === v.path ? v : x)) };
    }
    case "views/saved":
      return { ...s, views: [...s.views, a.view], at: a.view.path, back: undefined };
  }
}
