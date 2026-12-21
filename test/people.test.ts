import assert from "node:assert/strict";
import { test } from "node:test";
import type { Presence } from "../shared/types.ts";
import { peopleRows } from "../client/peopleRows.ts";

test("desktop people rows keep actor identity, every window location, lost time, and disabled paths", () => {
  const rows = peopleRows([
    { actor: "grace-1", name: "Grace", color: 2, state: "here", note: "a.md" },
    { actor: "grace-1", name: "Grace", color: 2, state: "away", note: "Lab notes.md" },
    { actor: "grace-1", name: "Grace", color: 2, state: "here", note: "a.md" },
    { actor: "grace-2", name: "Grace", color: 5, state: "lost", since: 1_767_000_000_000 },
    { name: "Grace", color: 1, state: "here" },
    { name: "Grace", color: 1, state: "away" },
  ] satisfies Presence[]);

  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
  assert.ok(rows.slice(0, 3).every((row) => row.personId === rows[0].personId));
  assert.notEqual(rows[0].key, rows[2].key, "identical rows from separate windows stay individually addressable");
  assert.notEqual(rows[0].personId, rows[3].personId, "same names with different actors stay distinct");
  assert.equal(rows[4].personId, rows[5].personId, "unidentified desktop-owner rows retain the existing name fallback");
  assert.notEqual(rows[4].key, rows[5].key);
  assert.deepEqual(
    rows.map((row) => row.path),
    ["a.md", "Lab notes.md", "a.md", undefined, undefined, undefined],
  );
  assert.match(rows[3].place, /^Disconnected since .+ · In the hub$/);
  assert.equal(rows[3].disc.label, "Grace · " + rows[3].place);
});
