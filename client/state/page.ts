// The page's state, shared: one reducer over the parts the window's pieces read, each a pure module in client/state/
// with its own test; client/state/context.tsx gives it to them (`PageProvider` around the window, `usePage()` inside).
import { type DialogsAction, type DialogsView, dialogsReducer, NO_DIALOGS } from "./dialogs.ts";
import { firstLayout, type LayoutAction, type LayoutView, layoutReducer } from "./layout.ts";
import { NO_TABS, type TabsAction, type TabsView, tabsReducer } from "./tabs.ts";
import { firstViews, type ViewsAction, type ViewsView, viewsReducer } from "./views.ts";

export type PageState = {
  /** The window's dialogs and what each holds (client/state/dialogs.ts). */
  dialogs: DialogsView;
  /** The page shown, the rail's width and the panels hidden (client/state/layout.ts). */
  layout: LayoutView;
  /** The open tabs, the shown one, the preview and the pinned (client/state/tabs.ts). */
  tabs: TabsView;
  /** The view files and the current view, which the Views page and the Graph share (client/state/views.ts). */
  views: ViewsView;
};

export type PageAction = DialogsAction | LayoutAction | TabsAction | ViewsAction;

/** The page as it opens: no dialog shown, the layout as it was kept, no tab. */
export const firstPage = (kept: Parameters<typeof firstLayout>[0] & { view?: string } = {}): PageState => ({
  dialogs: NO_DIALOGS,
  layout: firstLayout(kept),
  tabs: NO_TABS,
  views: firstViews(kept.view),
});

export function pageReducer(s: PageState, a: PageAction): PageState {
  switch (a.type) {
    case "dialogs/show": {
      const dialogs = dialogsReducer(s.dialogs, a);
      return dialogs === s.dialogs ? s : { ...s, dialogs };
    }
    case "layout/set": {
      const layout = layoutReducer(s.layout, a);
      return layout === s.layout ? s : { ...s, layout };
    }
    case "tabs/set": {
      const tabs = tabsReducer(s.tabs, a);
      return tabs === s.tabs ? s : { ...s, tabs };
    }
    case "views/reset":
    case "views/loaded":
    case "views/pick":
    case "views/whole":
    case "views/back":
    case "views/patch":
    case "views/saved":
    case "views/renamed":
    case "views/gone": {
      const views = viewsReducer(s.views, a);
      return views === s.views ? s : { ...s, views };
    }
  }
}
