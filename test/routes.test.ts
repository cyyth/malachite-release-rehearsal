// The API's route tables (server/routes/): each route in one table only, so none hides another when serve joins them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cellRoutes } from "../server/routes/cellRoutes.ts";
import { exampleRoutes } from "../server/routes/exampleRoutes.ts";
import { fileRoutes } from "../server/routes/fileRoutes.ts";
import { hubRoutes } from "../server/routes/hubRoutes.ts";
import { readerRoutes } from "../server/routes/readerRoutes.ts";
import { makeRoutes } from "../server/routes/makeRoutes.ts";
import { workspaceRoutes } from "../server/routes/workspaceRoutes.ts";

test("every route is in one table, and is METHOD /api/…", () => {
  const all = [workspaceRoutes, exampleRoutes, hubRoutes, readerRoutes, makeRoutes, fileRoutes, cellRoutes].flatMap(
    Object.keys,
  );
  assert.equal(new Set(all).size, all.length, "a route in two tables");
  for (const r of all) assert.match(r, /^(GET|POST|PUT) \/api\/[a-z/-]+$/);
  assert.equal(all.length, 84);
});
