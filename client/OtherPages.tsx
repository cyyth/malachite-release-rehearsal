// The pages besides the notes, as the rail picks them: the hub's graph, its log and its views.
import { Key, Panel, type ToastNews } from "@paperboatlab/ui";
import type { FileStep } from "@paperboatlab/ui/files";
import { useMemo } from "react";
import type { Item, LogEvent } from "./api.ts";
import { HubGraph, type Link } from "./Graph.tsx";
import { viewGraph } from "./graphLinks.ts";
import { HELP } from "./help.ts";
import { Ev } from "./Side.tsx";
import { useDialogs, useLayout, useViews } from "./state/context.tsx";
import { useViewEdit } from "./useViewEdit.ts";
import { count } from "./viewFiles.ts";
import { LostView, ViewFilters, ViewMenu } from "./ViewFilters.tsx";
import { ViewsPage } from "./ViewsPage.tsx";

export type OtherPagesProps = {
  allLinks: Link[];
  current: string | null;
  fail: (e: unknown, title?: string) => number;
  glance: (p: string) => void;
  items: Item[];
  log: LogEvent[];
  mdCount: number;
  ro: boolean;
  step: (s: FileStep) => void;
  show: (t: ToastNews) => void;
  wsId: string | null;
};

export function OtherPages(o: OtherPagesProps) {
  const { allLinks, current, fail, glance, items, log, mdCount, ro, show, step, wsId } = o;
  const { page, setPage } = useLayout();
  const { setAsk } = useDialogs();
  const { view, lost, isFiltered, isWhole, back, showWhole, goBack } = useViews();
  const { setFilter } = useViewEdit({ readOnly: ro, fail: (e) => fail(e) });
  // the Graph follows the current view: the notes its filter matches and the links among them
  const drawn = useMemo(() => viewGraph(items, allLinks, view), [items, allLinks, view]);
  const notes = isFiltered ? drawn.nodes.length : mdCount;
  return (
    <div className="bay">
      {page === "graph" && (
        <Panel
          help={HELP.graph}
          name="Graph"
          showName={false}
          className="graphpage"
          count={<GraphCount name={view.name} notes={notes} links={drawn.links.length} />}
          tools={
            <>
              {(isFiltered || (isWhole && back !== undefined)) && (
                <Key size="sm" aria-pressed={isWhole} onClick={isWhole ? goBack : showWhole}>
                  Whole hub
                </Key>
              )}
              <ViewMenu />
            </>
          }
        >
          <LostView lost={lost} />
          <div className="vbar">
            <ViewFilters items={items} view={view} setFilter={setFilter} />
          </div>
          <div className="gbody">
            {isFiltered && drawn.nodes.length === 0 ? (
              <p className="empty-state">No note matches this view.</p>
            ) : (
              <HubGraph
                focus={current}
                links={allLinks}
                items={items}
                view={view}
                hub={wsId ?? undefined}
                onOpen={(p) => {
                  glance(p);
                  setPage("notes");
                }}
              />
            )}
          </div>
        </Panel>
      )}
      {page === "log" && (
        <Panel help={HELP.log} name="Activity log" showName={false} count={`${log.length} events · .paperboat/log`}>
          <div className="lev big">
            {log.map((e, i) => (
              <Ev key={i} e={e} path />
            ))}
          </div>
        </Panel>
      )}
      {page === "views" && (
        <ViewsPage
          help={HELP.views}
          items={items}
          onOpen={(p) => glance(p)}
          fail={fail}
          readOnly={ro}
          step={step}
          show={show}
          ask={(title, value, ok, run, note) =>
            setAsk({
              help: HELP["view-name"],
              title,
              label: "Name",
              value,
              ok,
              ...(note ? { note: (v: string) => note(v.trim()) } : {}),
              run: (n) => n.trim() && run(n.trim()),
            })
          }
        />
      )}
    </div>
  );
}

/** The Graph's head: the view it follows, in the kit's head title (`.panel-head b`, as the Views page's name; long names are cut short, the whole name in the tooltip), then its counts. */
function GraphCount({ name, notes, links }: { name: string; notes: number; links: number }) {
  return (
    <span className="gcount">
      <b className="gname" title={name} dir="auto">
        {name}
      </b>
      <span className="gnum">
        {" · "}
        {count(notes, "note")}
        {" · "}
        {count(links, "link")}
      </span>
    </span>
  );
}
