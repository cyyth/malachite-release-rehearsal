// What others may ask of a hub shared with --share (server/shareRoutes.ts): every route of the server is in one of its
// three lists. A new route in none fails here, and is refused to others until someone decides.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { cellRoutes } from "../server/routes/cellRoutes.ts";
import { exampleRoutes } from "../server/routes/exampleRoutes.ts";
import { fileRoutes } from "../server/routes/fileRoutes.ts";
import { hubRoutes } from "../server/routes/hubRoutes.ts";
import { liveRoutes } from "../server/routes/liveRoutes.ts";
import { makeRoutes } from "../server/routes/makeRoutes.ts";
import { readerRoutes } from "../server/routes/readerRoutes.ts";
import { siteRoutes } from "../server/routes/siteRoutes.ts";
import { workspaceRoutes } from "../server/routes/workspaceRoutes.ts";
import { HubError } from "../server/hub.ts";
import { CELLS, CLOSED, OPEN, openRoute } from "../server/shareRoutes.ts";

const tables = {
  workspaceRoutes,
  exampleRoutes,
  hubRoutes,
  readerRoutes,
  siteRoutes,
  makeRoutes,
  fileRoutes,
  cellRoutes,
  liveRoutes,
};
// what main.ts answers itself, outside the tables
const OWN = ["GET page", "GET /events", "POST /api/upload", "GET /page/", "GET /site/"];

test("every route of the server is open to others, open with --share-cells, or closed: one of them", () => {
  const lists = [...Object.keys(OPEN), ...Object.keys(CELLS), ...CLOSED];
  assert.deepEqual(
    lists.filter((r, i) => lists.indexOf(r) !== i),
    [],
    "a route in two lists",
  );
  const all = [...new Set([...Object.values(tables).flatMap((t) => Object.keys(t)), ...OWN])];
  assert.deepEqual(
    all.filter((r) => !lists.includes(r)),
    [],
    "a route in no list of server/shareRoutes.ts: say there whether someone on another computer may use it",
  );
  assert.deepEqual(
    lists.filter((r) => !all.includes(r)),
    [],
    "a route in a list that the server doesn't have",
  );
});

test("the tables above are the ones main.ts serves, and main.ts answers no other route itself", () => {
  const main = fs.readFileSync(new URL("../server/main.ts", import.meta.url), "utf8");
  const imported = [...main.matchAll(/import \{ (\w+Routes) \} from "\.\/routes\//g)].map((m) => m[1]);
  assert.deepEqual(imported.sort(), Object.keys(tables).sort());
  const named = [...main.matchAll(/url\.pathname (?:=== |!== )"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(named)].sort(), ["/api/upload", "/events"]);
});

test("a route in no list is refused, as a closed one is; a cell's needs --share-cells", () => {
  const refused = (r: string, cells: boolean, id: string) =>
    assert.throws(
      () => openRoute(r, cells),
      (e) => e instanceof HubError && e.status === 403 && e.id === id,
      r,
    );
  for (const r of [...CLOSED, "GET /api/new-one", "DELETE /api/note", "GET toString", "GET __proto__"])
    for (const cells of [false, true]) refused(r, cells, "malachite.msg.share-closed");
  for (const r of Object.keys(CELLS)) {
    refused(r, false, "malachite.msg.share-cells-off");
    assert.equal(openRoute(r, true), CELLS[r]);
  }
});
