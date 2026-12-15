// The page's state given to the window's pieces: `PageProvider` around the window, `usePage()` and the parts' hooks
// inside (client/state/page.ts has the reducer).
import { createContext, type Dispatch, type ReactNode, useContext, useEffect, useMemo, useReducer } from "react";
import { dialogSetters } from "./dialogs.ts";
import { layoutSetters } from "./layout.ts";
import { tabsSetters } from "./tabs.ts";
import { isFiltered, type View } from "../viewFiles.ts";
import { currentView, isAllNotes, lostView, viewParam } from "./views.ts";
import { firstPage, type PageAction, type PageState, pageReducer } from "./page.ts";

const Page = createContext<{ state: PageState; dispatch: Dispatch<PageAction> } | null>(null);

/** `kept`: the layout as the window kept it, read once as the page opens. */
export function PageProvider({
  children,
  kept,
}: {
  children: ReactNode;
  kept?: () => Parameters<typeof firstPage>[0];
}) {
  const [state, dispatch] = useReducer(pageReducer, undefined, () =>
    firstPage({
      ...kept?.(),
      view:
        typeof location === "undefined" ? undefined : (new URLSearchParams(location.search).get("view") ?? undefined),
    }),
  );
  const value = useMemo(() => ({ state, dispatch }), [state]);
  // the current view kept in the address (?view=), so a reload opens on it; the Views page and the Graph both read it
  const param = viewParam(state.views);
  useEffect(() => {
    try {
      const u = new URL(location.href);
      if ((u.searchParams.get("view") ?? null) === param) return;
      if (param === null) u.searchParams.delete("view");
      else u.searchParams.set("view", param);
      history.replaceState(history.state, "", u);
    } catch {
      // no address to keep it in (a test, a sandboxed frame)
    }
  }, [param]);
  return <Page value={value}>{children}</Page>;
}

/** The page's state and its dispatch; inside `PageProvider` only. */
export function usePage() {
  const page = useContext(Page);
  if (!page) throw new Error("usePage outside PageProvider");
  return page;
}

/** The window's dialogs: what each holds, and its setter (`setDlg`, `setAsk`, …). */
export function useDialogs() {
  const { state, dispatch } = usePage();
  const setters = useMemo(() => dialogSetters(dispatch), [dispatch]);
  return { ...state.dialogs, ...setters };
}

/** The window's layout: the page shown, the rail wide, Files and Links hidden, and their setters (`setPage`, …). */
export function useLayout() {
  const { state, dispatch } = usePage();
  const setters = useMemo(() => layoutSetters(dispatch), [dispatch]);
  return { ...state.layout, ...setters };
}

/** The window's tabs: the open files, the shown one, the preview and the pinned, and their setters (`setTabs`, …). */
export function useTabs() {
  const { state, dispatch } = usePage();
  const setters = useMemo(() => tabsSetters(dispatch), [dispatch]);
  return { ...state.tabs, ...setters };
}

/** The current view and the view files read, shared by the Views page and the Graph: `view` is the current one, and
 *  `pick` (a view by its path, or null for the unsaved one), `showWhole` and `goBack` (the Graph's Whole hub toggle),
 *  `patch` (the current view changed, in the state only), `saved` (a new view written), `renamed` and `gone` (a view's
 *  file renamed or deleted, here or in another window) change it. */
export function useViews() {
  const { state, dispatch } = usePage();
  const v = state.views;
  const view = useMemo(() => currentView(v), [v]);
  const set = useMemo(
    () => ({
      reset: () => dispatch({ type: "views/reset" }),
      loaded: (views: View[], files: string[], home?: string) => dispatch({ type: "views/loaded", views, files, home }),
      pick: (at: string | null, draft?: View) => dispatch({ type: "views/pick", at, draft }),
      showWhole: () => dispatch({ type: "views/whole" }),
      goBack: () => dispatch({ type: "views/back" }),
      patch: (patch: Partial<View>) => dispatch({ type: "views/patch", patch }),
      saved: (view: View) => dispatch({ type: "views/saved", view }),
      renamed: (from: string, to: string, name?: string) => dispatch({ type: "views/renamed", from, to, name }),
      gone: (path: string) => dispatch({ type: "views/gone", path }),
    }),
    [dispatch],
  );
  const lost = lostView(v);
  return { ...v, view, lost, isWhole: isAllNotes(view), isFiltered: isFiltered(view), ...set };
}
