// The current view, shared: the Views page and the Graph read the same one, so a view picked or a filter added on
// either shows on both. `views` are the view files read (views/<name>.toml), `at` which one is current ("": the first;
// null: the unsaved `draft`, All notes before it is saved), `back` where the Graph's Whole hub toggle goes back to
// (and `backDraft`, the unsaved view it left). `files` are every view file there is, a broken one too, and `ready`
// says they have been read; another hub starts over (`views/reset`). A current view that is not there is said so (`lostView`), never swapped for another.
// Pure; test/viewState.test.ts runs it.
import { DEFAULT, isFiltered, VIEWS, type View } from "../viewFiles.ts";

export type ViewsView = {
  views: View[];
  files: string[];
  /** Where a view is saved (the server's `viewsHome`): `.paperboat/views`, or `views`. */
  home: string;
  ready: boolean;
  at: string | null;
  draft: View;
  /** The view the Graph's Whole hub toggle came from (a path, "" or null as `at`); undefined: none to go back to. */
  back: string | null | undefined;
  backDraft: View | undefined;
};

/** What the address's ?view= says for a view kept across a reload: a view file's path, or this for All notes. */
export const ALL_NOTES = "all";

export type ViewsAction =
  | { type: "views/reset" }
  | { type: "views/loaded"; views: View[]; files: string[]; home?: string }
  | { type: "views/pick"; at: string | null; draft?: View }
  | { type: "views/whole" }
  | { type: "views/back" }
  | { type: "views/patch"; patch: Partial<View> }
  | { type: "views/saved"; view: View }
  /** A view's file renamed (here or in another window): the one that shows it follows to its new path. */
  | { type: "views/renamed"; from: string; to: string; name?: string }
  /** A view's file deleted (here or in another window): the one that shows it shows another, or All notes. */
  | { type: "views/gone"; path: string };

/** The views as the window opens: none read yet, `at` from the address's ?view= (the first saved view if none). */
export const firstViews = (at = ""): ViewsView => ({
  views: [],
  files: [],
  home: VIEWS,
  ready: false,
  at: at === ALL_NOTES ? null : at,
  draft: DEFAULT,
  back: undefined,
  backDraft: undefined,
});

/** The view file the current view names that is not there (missing, or broken and left out), once they are read. */
export function lostView(s: ViewsView): { path: string; why: "missing" | "broken" } | null {
  if (!s.ready || !s.at || s.views.some((v) => v.path === s.at)) return null;
  return { path: s.at, why: s.files.includes(s.at) ? "broken" : "missing" };
}

/** The current view: the one `at` names, else the first saved one, else the draft; All notes when `at` is lost. */
export const currentView = (s: ViewsView): View =>
  s.at === null ? s.draft : (s.views.find((v) => v.path === s.at) ?? (lostView(s) ? DEFAULT : (s.views[0] ?? s.draft)));

/** The address's ?view= for the current view: a saved one's path, All notes, or none (the first saved view). */
export const viewParam = (s: ViewsView): string | null => (s.at === null ? ALL_NOTES : s.at || null);

/** All notes: the unsaved view with nothing in its filter. */
export const isAllNotes = (v: View) => !v.path && v.name === DEFAULT.name && !isFiltered(v);

export function viewsReducer(s: ViewsView, a: ViewsAction): ViewsView {
  switch (a.type) {
    case "views/reset":
      return firstViews();
    case "views/loaded": {
      // a view named by its old place (a bookmark's ?view=views/x.toml) that has moved to .paperboat/views/
      const moved = s.at && !a.files.includes(s.at) && a.files.includes(`.paperboat/${s.at}`);
      return {
        ...s,
        views: a.views,
        files: a.files,
        home: a.home ?? s.home,
        ready: true,
        ...(moved ? { at: `.paperboat/${s.at}` } : {}),
      };
    }
    case "views/pick":
      return { ...s, at: a.at, draft: a.draft ?? s.draft, back: undefined, backDraft: undefined };
    case "views/whole":
      return isAllNotes(currentView(s)) ? s : { ...s, back: s.at, backDraft: s.draft, at: null, draft: DEFAULT };
    case "views/back":
      return s.back === undefined
        ? s
        : { ...s, at: s.back, draft: s.backDraft ?? s.draft, back: undefined, backDraft: undefined };
    case "views/patch": {
      const v = { ...currentView(s), ...a.patch };
      if (!v.path) return { ...s, at: null, draft: v };
      return { ...s, views: s.views.map((x) => (x.path === v.path ? v : x)) };
    }
    case "views/renamed": {
      const at = (p: string | null | undefined) => (p === a.from ? a.to : p);
      return {
        ...s,
        views: s.views.map((v) => (v.path === a.from ? { ...v, path: a.to, name: a.name ?? v.name } : v)),
        files: s.files.map((f) => at(f)!),
        at: at(s.at) as string | null,
        back: at(s.back),
      };
    }
    case "views/gone": {
      const i = s.views.findIndex((v) => v.path === a.path),
        next = s.views[i + 1] ?? s.views[i - 1]; // the one after it, else the one before
      const views = s.views.filter((v) => v.path !== a.path),
        files = s.files.filter((f) => f !== a.path);
      const here = s.at === a.path;
      return {
        ...s,
        views,
        files,
        ...(here ? { at: next?.path ?? null, ...(next ? {} : { draft: DEFAULT }) } : {}),
        ...(s.back === a.path ? { back: undefined, backDraft: undefined } : {}),
      };
    }
    case "views/saved":
      return {
        ...s,
        views: [...s.views, a.view],
        files: [...s.files, a.view.path!],
        at: a.view.path,
        back: undefined,
        backDraft: undefined,
      };
  }
}
