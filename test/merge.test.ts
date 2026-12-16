// Two texts typed from one, merged in their lines (client/merge.ts, malachite#523).
import assert from "node:assert/strict";
import test from "node:test";
import { diff, merge3 } from "../client/merge.ts";

const base = "# T\n\nalpha\n\nmiddle\n\nbeta\n";

test("changes in different places are both kept", () => {
  const mine = base.replace("alpha", "alpha A"),
    theirs = base.replace("beta", "beta B");
  assert.deepEqual(merge3(base, mine, theirs), { text: mine.replace("beta", "beta B"), clashes: 0 });
  // lines next to each other, one each
  assert.deepEqual(merge3("- a\n- b\n", "- a A\n- b\n", "- a\n- b B\n"), { text: "- a A\n- b B\n", clashes: 0 });
  // a new line above a changed one
  assert.deepEqual(merge3("a\nb\n", "a\nnew\nb\n", "a\nb B\n"), { text: "a\nnew\nb B\n", clashes: 0 });
  // one side removed a block, the other added at the end
  assert.deepEqual(merge3(base, base.replace("middle\n\n", ""), `${base}\nend\n`), {
    text: "# T\n\nalpha\n\nbeta\n\nend\n",
    clashes: 0,
  });
});

test("the same line changed on both sides clashes, mine there and their other changes kept", () => {
  const mine = base.replace("middle", "middle A"),
    theirs = base.replace("middle", "middle B").replace("beta", "beta B");
  assert.deepEqual(merge3(base, mine, theirs), { text: mine.replace("beta", "beta B"), clashes: 1 });
  // two new lines at one spot: whose goes first isn't known
  assert.equal(merge3(base, `${base}A\n`, `${base}B\n`).clashes, 1);
});

test("the same change on both sides, or one side unchanged, asks nothing", () => {
  const mine = base.replace("middle", "middle A");
  assert.deepEqual(merge3(base, mine, mine), { text: mine, clashes: 0 });
  assert.deepEqual(merge3(base, base, mine), { text: mine, clashes: 0 });
  assert.deepEqual(merge3(base, mine, base), { text: mine, clashes: 0 });
  assert.deepEqual(merge3(base, mine, mine.replace("beta", "beta B")), {
    text: mine.replace("beta", "beta B"),
    clashes: 0,
  });
});

test("a file with CRLF lines typed over with LF ones (Edit source) is not all changed", () => {
  const crlf = base.replaceAll("\n", "\r\n");
  assert.deepEqual(merge3(crlf, base.replace("alpha", "alpha A"), crlf.replace("beta", "beta B")), {
    text: base.replace("alpha", "alpha A").replace("beta", "beta B"),
    clashes: 0,
  });
});

test("diff: the hunks make a into b, whatever the two are", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 500; i++) {
    const a = Array.from({ length: rnd(12) }, () => "abc"[rnd(3)]),
      b = Array.from({ length: rnd(12) }, () => "abc"[rnd(3)]),
      out: string[] = [];
    let at = 0;
    for (const h of diff(a, b)) {
      assert.ok(h.from >= at && h.to >= h.from, `in order: ${a} → ${b}`);
      out.push(...a.slice(at, h.from), ...h.with);
      at = h.to;
    }
    out.push(...a.slice(at));
    assert.deepEqual(out, b, `${a} → ${b}`);
  }
});
