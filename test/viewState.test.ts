// The current view, shared by the Views page and the Graph (client/state/views.ts), and what the Graph draws of it
// (client/graphLinks.ts viewGraph, which filters with the board's own `itemsOf`).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item } from "../client/api.ts";
import { hubLinks, viewGraph } from "../client/graphLinks.ts";
import { firstPage, pageReducer } from "../client/state/page.ts";
import { currentView, firstViews, isAllNotes, lostView, viewParam, viewsReducer } from "../client/state/views.ts";
import { DEFAULT, count, itemsOf, readView, type View } from "../client/viewFiles.ts";

const item = (path: string, props: Record<string, string>, links: string[] = [], type = "md"): Item => ({
  path,
  name: path.replace(/^.*\//, ""),
  type,
  title: path.replace(/^.*\//, "").replace(/\.md$/, ""),
  props,
  tags: [],
  links,
  cells: 0,
  mtime: 0,
  size: 0,
});
const items = [
  item("a.md", { kind: "task" }, ["b", "c", "data.csv"]),
  item("b.md", { kind: "task" }, ["a", "c"]),
  item("c.md", { kind: "note" }, ["a"]),
  item("d.md", { kind: "task" }, ["c"]),
  item("data.csv", {}, [], "csv"),
];
const resolve = (l: string) => items.find((i) => i.path === l || i.path === `${l}.md`)?.path ?? null;
const links = hubLinks(items, resolve);
const board = readView("views/work.toml", { name: "Work board", filter: { kind: "task" } });
const edges = (ls: { from: string; to: string }[]) => ls.map((l) => `${l.from}>${l.to}`).sort();

test("whole and filtered graphs keep weighted directed edges as counts change", () => {
  const weighted = [
    { ...item("a.md", { kind: "task" }), links: ["b"], linkOccurrences: ["b", "b", "b"] },
    { ...item("b.md", { kind: "task" }), links: ["a"], linkOccurrences: ["a"] },
    item("c.md", { kind: "note" }),
  ];
  const all = hubLinks(weighted, (l) => (l === "a" || l === "b" ? `${l}.md` : null));
  assert.deepEqual(all, [
    { from: "a.md", to: "b.md", count: 3 },
    { from: "b.md", to: "a.md" },
  ]);
  assert.deepEqual(viewGraph(weighted, all, undefined).links, all, "whole graph keeps both directions and counts");
  const filtered = viewGraph(weighted, all, board);
  assert.deepEqual(filtered.links, all, "the existing view filter preserves weighted edges");
});

test("a view with a filter: the Graph draws only the notes that match it and the links among them", () => {
  const g = viewGraph(items, links, board);
  assert.deepEqual(
    g.nodes.sort(),
    itemsOf(items, board)
      .map((i) => i.path)
      .sort(),
  );
  assert.deepEqual(g.nodes.sort(), ["a.md", "b.md", "d.md"]);
  // a>b and b>a stay; every link to c.md (a note of another kind) and to data.csv goes
  assert.deepEqual(edges(g.links), ["a.md>b.md", "b.md>a.md"]);
});

test("a filter added on the page narrows the Graph too, and removed it widens it again", () => {
  const narrower = { ...board, filter: { ...board.filter, status: "open" } };
  assert.deepEqual(viewGraph(items, links, narrower).nodes, []);
  const some = [{ ...items[0]!, props: { kind: "task", status: "open" } }, ...items.slice(1)];
  assert.deepEqual(viewGraph(some, links, narrower).nodes, ["a.md"]);
  assert.deepEqual(viewGraph(some, links, { ...narrower, filter: { kind: "task" } }).nodes.sort(), [
    "a.md",
    "b.md",
    "d.md",
  ]);
});

test("All notes (or a view with an empty filter) draws the whole hub: every note and every file a note links to", () => {
  const whole = viewGraph(items, links, undefined);
  assert.deepEqual(whole.nodes.sort(), ["a.md", "b.md", "c.md", "d.md", "data.csv"]);
  assert.deepEqual(whole.links, links);
  assert.deepEqual(viewGraph(items, links, DEFAULT), whole);
  assert.deepEqual(viewGraph(items, links, { ...board, filter: { kind: "" } }), whole);
});

test("the current view is the one picked, else the first saved one, else All notes", () => {
  const other = readView("views/other.toml", { name: "Other", filter: { kind: "note" } });
  let s = viewsReducer(firstViews(), {
    type: "views/loaded",
    views: [board, other],
    files: [board, other].map((v) => v.path!),
  });
  assert.equal(currentView(s), board);
  s = viewsReducer(s, { type: "views/pick", at: "views/other.toml" });
  assert.equal(currentView(s), other);
  s = viewsReducer(s, { type: "views/pick", at: "views/gone.toml" });
  assert.ok(isAllNotes(currentView(s)), "a view that is not there is All notes (and says so), not another view");
  assert.equal(currentView(firstViews("views/other.toml")).name, "All notes", "before the files are read");
  assert.equal(currentView(viewsReducer(firstViews(), { type: "views/pick", at: null })).name, "All notes");
});

test("Whole hub: All notes from any view, and back to the view it came from", () => {
  const other = readView("views/other.toml", { name: "Other", filter: { kind: "note" } });
  let s = viewsReducer(firstViews(), {
    type: "views/loaded",
    views: [board, other],
    files: [board, other].map((v) => v.path!),
  });
  s = viewsReducer(s, { type: "views/pick", at: "views/other.toml" });
  s = viewsReducer(s, { type: "views/whole" });
  assert.ok(isAllNotes(currentView(s)));
  assert.equal(s.back, "views/other.toml");
  assert.equal(viewsReducer(s, { type: "views/whole" }), s, "already whole: the way back is kept");
  s = viewsReducer(s, { type: "views/back" });
  assert.equal(currentView(s), other);
  assert.equal(viewsReducer(s, { type: "views/back" }), s, "nothing to go back to");
  // picking a view on the Views page while whole drops the way back
  s = viewsReducer(viewsReducer(s, { type: "views/whole" }), { type: "views/pick", at: "views/work.toml" });
  assert.equal(currentView(s), board);
  assert.equal(s.back, undefined);
});

test("a change to the current view is the same on both pages: a saved view in its place, an unsaved one in the draft", () => {
  let s = viewsReducer(firstViews(), { type: "views/loaded", views: [board], files: [board].map((v) => v.path!) });
  s = viewsReducer(s, { type: "views/patch", patch: { filter: { kind: "task", status: "open" } } });
  assert.deepEqual(currentView(s).filter, { kind: "task", status: "open" });
  assert.deepEqual(s.views[0]!.filter, { kind: "task", status: "open" });
  s = viewsReducer(s, { type: "views/whole" });
  s = viewsReducer(s, { type: "views/patch", patch: { filter: { kind: "note" } } });
  assert.deepEqual(s.draft.filter, { kind: "note" });
  assert.equal(s.views[0]!.filter.status, "open", "the saved view is not touched by a draft");
  const saved = { ...currentView(s), name: "Notes", path: "views/notes.toml" };
  s = viewsReducer(s, { type: "views/saved", view: saved });
  assert.equal(currentView(s), saved);
});

test("the page's reducer routes the views' actions to them and leaves the layout be", () => {
  const first = firstPage({ view: "views/work.toml" });
  assert.equal(first.views.at, "views/work.toml");
  const s = pageReducer(first, { type: "views/loaded", views: [board], files: [board].map((v) => v.path!) });
  assert.equal(currentView(s.views), board);
  assert.equal(s.layout, first.layout);
  assert.equal(pageReducer(s, { type: "views/back" }), s);
});

const loaded = (views: View[], files = views.map((v) => v.path!)) =>
  viewsReducer(firstViews(), { type: "views/loaded", views, files });

test("Whole hub off returns to the unsaved filtered draft it left", () => {
  let s = loaded([board]);
  s = viewsReducer(s, { type: "views/pick", at: null });
  s = viewsReducer(s, { type: "views/patch", patch: { filter: { kind: "idea" } } });
  const draft = currentView(s);
  assert.equal(draft.name, "All notes");
  assert.deepEqual(draft.filter, { kind: "idea" });
  s = viewsReducer(s, { type: "views/whole" });
  assert.ok(isAllNotes(currentView(s)));
  s = viewsReducer(s, { type: "views/back" });
  assert.equal(currentView(s), draft);
  assert.equal(s.back, undefined);
});

test("a current view that is missing or broken is said so, and shows All notes, not another view", () => {
  const s = loaded([board], ["views/work.toml", "views/bad.toml"]);
  assert.equal(lostView(s), null);
  assert.equal(lostView(firstViews("views/work.toml")), null, "nothing is lost before the files are read");
  const gone = viewsReducer(s, { type: "views/pick", at: "views/gone.toml" });
  assert.deepEqual(lostView(gone), { path: "views/gone.toml", why: "missing" });
  assert.ok(isAllNotes(currentView(gone)));
  const bad = viewsReducer(s, { type: "views/pick", at: "views/bad.toml" });
  assert.deepEqual(lostView(bad), { path: "views/bad.toml", why: "broken" });
  assert.ok(isAllNotes(currentView(bad)));
  // the first saved view, when none is asked for, is not a loss
  assert.equal(lostView(viewsReducer(s, { type: "views/pick", at: "" })), null);
  // the file comes back (an edit, an undo): the view with it
  assert.equal(
    currentView(
      viewsReducer(bad, {
        type: "views/loaded",
        views: [board, { ...board, path: "views/bad.toml" }],
        files: ["views/bad.toml"],
      }),
    ).path,
    "views/bad.toml",
  );
});

test("the current view is kept in the address: a saved view's path, All notes, or nothing for the first", () => {
  const s = loaded([board]);
  assert.equal(viewParam(s), null);
  assert.equal(viewParam(viewsReducer(s, { type: "views/pick", at: "views/work.toml" })), "views/work.toml");
  assert.equal(viewParam(viewsReducer(s, { type: "views/whole" })), "all");
  assert.equal(firstViews("all").at, null, "a reload on All notes opens All notes");
  assert.equal(firstViews("views/work.toml").at, "views/work.toml");
});

test("a saved view's file joins the files, so the next new view does not take its name", () => {
  const s = viewsReducer(loaded([board]), { type: "views/saved", view: { ...board, path: "views/new.toml" } });
  assert.deepEqual(s.files, ["views/work.toml", "views/new.toml"]);
});

test("counts are singular for one", () => {
  assert.deepEqual(
    [0, 1, 2].map((n) => count(n, "note")),
    ["0 notes", "1 note", "2 notes"],
  );
  assert.equal(count(1, "link"), "1 link");
});

test("another hub starts over: no view of the old hub's current, no way back, no loss to report", () => {
  let s = loaded([board], ["views/work.toml", "views/bad.toml"]);
  s = viewsReducer(s, { type: "views/pick", at: "views/work.toml" });
  s = viewsReducer(s, { type: "views/whole" });
  s = viewsReducer(s, { type: "views/pick", at: "views/gone.toml" });
  assert.ok(lostView(s));
  s = viewsReducer(s, { type: "views/reset" });
  assert.deepEqual(s, firstViews());
  assert.equal(lostView(s), null);
  assert.equal(viewParam(s), null, "the old hub's ?view= is dropped");
  // the new hub's files, read: its first view
  const other = readView("views/other.toml", { name: "Other", filter: { kind: "note" } });
  assert.equal(currentView(viewsReducer(s, { type: "views/loaded", views: [other], files: [other.path!] })), other);
  assert.equal(pageReducer(firstPage({ view: "views/work.toml" }), { type: "views/reset" }).views.at, "");
});

// a view's file renamed or deleted (malachite#480), here or in another window: the window that shows it follows
test("a view renamed: the window on it follows to its new file, the address too; the others stay", () => {
  const a = readView(".malachite/views/a.toml", { name: "A", filter: { kind: "task" } });
  const b = readView(".malachite/views/b.toml", { name: "B", filter: { kind: "note" } });
  let s = loaded([a, b], [a.path!, b.path!]);
  s = viewsReducer(s, { type: "views/pick", at: a.path });
  s = viewsReducer(s, { type: "views/whole" }); // the Graph's way back names it too
  assert.equal(s.back, a.path);
  const after = viewsReducer(s, {
    type: "views/renamed",
    from: a.path!,
    to: ".malachite/views/tasks.toml",
    name: "Tasks",
  });
  assert.deepEqual(after.files, [".malachite/views/tasks.toml", b.path]);
  assert.equal(after.back, ".malachite/views/tasks.toml");
  assert.equal(after.views[0].name, "Tasks");
  assert.equal(lostView(after), null);
  const on = viewsReducer(viewsReducer(s, { type: "views/back" }), {
    type: "views/renamed",
    from: a.path!,
    to: ".malachite/views/tasks.toml",
    name: "Tasks",
  });
  assert.equal(currentView(on).name, "Tasks");
  assert.equal(viewParam(on), ".malachite/views/tasks.toml", "the ?view= follows");
  // another window on B is not moved, and a second event for the same rename (the one that did it hears it too) changes nothing
  const onB = viewsReducer(loaded([a, b], [a.path!, b.path!]), { type: "views/pick", at: b.path });
  assert.equal(
    viewsReducer(onB, { type: "views/renamed", from: a.path!, to: ".malachite/views/tasks.toml" }).at,
    b.path,
  );
  assert.deepEqual(viewsReducer(on, { type: "views/renamed", from: a.path!, to: ".malachite/views/tasks.toml" }), on);
});

test("a view deleted: the window on it shows the next one, else the one before, else All notes; not a lost view", () => {
  const mk = (n: string) => readView(`.malachite/views/${n}.toml`, { name: n, filter: { kind: n } });
  const [a, b, c] = ["a", "b", "c"].map(mk);
  const all = loaded(
    [a, b, c],
    [a, b, c].map((v) => v.path!),
  );
  const gone = (s: typeof all, path: string) => viewsReducer(s, { type: "views/gone", path });
  const on = (p: string) => viewsReducer(all, { type: "views/pick", at: p });
  assert.equal(currentView(gone(on(b.path!), b.path!)).name, "c", "the next");
  assert.equal(currentView(gone(on(c.path!), c.path!)).name, "b", "else the one before");
  assert.equal(currentView(gone(on(a.path!), b.path!)).name, "a", "another view's delete leaves this one");
  const one = loaded([a], [a.path!]);
  const empty = gone(viewsReducer(one, { type: "views/pick", at: a.path }), a.path!);
  assert.ok(isAllNotes(currentView(empty)), "the last one: All notes");
  assert.equal(lostView(empty), null, "and nothing is said to be lost");
  assert.deepEqual(empty.files, []);
  assert.equal(viewParam(empty), "all");
  // the first view, when `at` is "" (none picked): the next is first
  assert.equal(currentView(gone(all, a.path!)).name, "b");
  // the Graph's way back to a view that is gone is dropped
  const whole = viewsReducer(on(a.path!), { type: "views/whole" });
  assert.equal(gone(whole, a.path!).back, undefined);
  assert.equal(pageReducer(firstPage(), { type: "views/gone", path: "x" }).views.views.length, 0);
});
