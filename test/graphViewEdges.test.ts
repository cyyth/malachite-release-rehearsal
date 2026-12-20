// The Graph's edges after QA of #426, in a browser: a saved view never takes a broken view file's name, the head at a
// narrow width, singular counts, the view kept across a reload, Whole hub off back to the unsaved filtered view, a
// missing or broken view said so, and a view that matches nothing. Needs the built page and a Chrome (set CHROME).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

const LONG = "The quarterly work board of the whole pump study, every task in it, and then some more";
const note = (title: string, kind: string, status: string, links: string[]) =>
  `---\nkind: ${kind}\nstatus: ${status}\n---\n# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;
const view = (name: string, filter: string) => `name = "${name}"\nshow = "board"\n\n[filter]\n${filter}\n`;

/** A hub of a, b (tasks, linked), c (an idea) and the views these tests pick by ?view=. */
function fixture(prefix: string) {
  const tmp = tempDir(prefix);
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_graphedges", name: "lab" });
  fs.mkdirSync(path.join(hub, ".malachite", "views"));
  fs.writeFileSync(path.join(hub, "a.md"), note("A", "task", "open", ["b", "c"]));
  fs.writeFileSync(path.join(hub, "b.md"), note("B", "task", "done", ["a"]));
  fs.writeFileSync(path.join(hub, "c.md"), note("C", "idea", "open", ["a"]));
  const v = (f: string, text: string) => fs.writeFileSync(path.join(hub, ".malachite", "views", f), text);
  v("work.toml", view("Work board", 'kind = "task"'));
  v("solo.toml", view("Solo", 'status = "done"'));
  v("nothing.toml", view("Nothing", 'kind = "nothing"'));
  v("long.toml", view(LONG, 'kind = "task"'));
  return { tmp, hub };
}

const graphPage = async (browser: import("playwright-core").Browser, url: string, at = "", width = 1400) => {
  const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
  await page.goto(`${url}?view=${at}`);
  await page.getByRole("button", { name: "Graph", exact: true }).first().click();
  return page;
};
const head = (page: Page) => page.locator(".graphpage .panel-head");
const headHas = (page: Page, re: RegExp) =>
  page.waitForFunction(
    ([src, flags]) =>
      new RegExp(src as string, flags as string).test(
        document.querySelector(".graphpage .panel-head")?.textContent ?? "",
      ),
    [re.source, re.flags],
  );
const viewsMenu = (page: Page) => page.locator("button.chip", { hasText: /^Views$/ });

test("saving a new view does not take the name of a broken view file: it is .malachite/views/<name>-2.toml", {
  skip,
  timeout: 90_000,
}, async () => {
  const { tmp, hub } = fixture("mlc-gve-save-");
  const broken = 'name = "Bad';
  fs.writeFileSync(path.join(hub, ".malachite", "views", "bad.toml"), broken);
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(`${url}?view=.malachite/views/work.toml`);
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await viewsMenu(page).click();
    await page.getByRole("menuitem", { name: "New view…" }).click();
    await page.getByRole("textbox").fill("Bad");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Save view" }).click();
    await page.getByRole("textbox").fill("Bad");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saved = path.join(hub, ".malachite", "views", "bad-2.toml");
    await page.waitForFunction(() => location.search.includes("bad-2"));
    assert.ok(fs.existsSync(saved), ".malachite/views/bad-2.toml");
    assert.match(fs.readFileSync(saved, "utf8"), /name = "Bad"/);
    assert.equal(
      fs.readFileSync(path.join(hub, ".malachite", "views", "bad.toml"), "utf8"),
      broken,
      "the broken file is kept as it was",
    );
  } finally {
    await close();
  }
});

test("at 420 px the Graph's head wraps: a long name is cut short, and the counts, Whole hub and Views stay reachable", {
  skip,
  timeout: 90_000,
}, async () => {
  const { tmp, hub } = fixture("mlc-gve-narrow-");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, ".malachite/views/long.toml", 420);
    await headHas(page, /· 2 notes · 2 links/);
    const box = async (loc: ReturnType<Page["locator"]>) => (await loc.boundingBox())!;
    const bar = await box(head(page));
    for (const loc of [page.locator(".gnum"), page.getByRole("button", { name: "Whole hub" }), viewsMenu(page)]) {
      await loc.waitFor();
      const b = await box(loc);
      assert.ok(b.x >= 0 && b.x + b.width <= 420, `inside the window: ${JSON.stringify(b)}`);
      assert.ok(b.x + b.width <= bar.x + bar.width + 1, "inside the head");
    }
    const sizes = await head(page).evaluate((h) => ({
      head: [h.scrollWidth, h.clientWidth],
      name: (() => {
        const n = h.querySelector<HTMLElement>(".gname")!;
        return [n.scrollWidth, n.clientWidth, n.title];
      })(),
    }));
    assert.ok(sizes.head[0]! <= sizes.head[1]!, `the head does not scroll sideways: ${sizes.head}`);
    assert.ok((sizes.name[0] as number) > (sizes.name[1] as number), "the long name is cut short");
    assert.equal(sizes.name[2], LONG, "and is whole in its tooltip");
    assert.equal(
      await page.locator(".gname").getAttribute("dir"),
      "auto",
      "a right-to-left name reads and cuts from its own side",
    );
    // Whole hub works from where it wrapped to
    await page.getByRole("button", { name: "Whole hub" }).click();
    await headHas(page, /All notes · 3 notes · 4 links/);
  } finally {
    await close();
  }
});

test("the Graph and Views heads draw the view name in the same face, size and weight", {
  skip,
  timeout: 90_000,
}, async () => {
  const { tmp, hub } = fixture("mlc-gve-font-");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, ".malachite/views/work.toml");
    const style = (sel: string) =>
      page
        .locator(sel, { hasText: /^Work board$/ })
        .first()
        .evaluate((n) => {
          const c = getComputedStyle(n);
          return { family: c.fontFamily, size: c.fontSize, weight: c.fontWeight, color: c.color };
        });
    await page.locator(".graphpage .gname").waitFor();
    const graph = await style(".graphpage .panel-head .gname");
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head > b").waitFor();
    const views = await style(".views .panel-head > b");
    assert.deepEqual(graph, views);
    assert.match(graph.family, /^"?Schibsted Grotesk/);
  } finally {
    await close();
  }
});

test("one note and one link are singular in the head", { skip, timeout: 90_000 }, async () => {
  const { tmp, hub } = fixture("mlc-gve-one-");
  fs.writeFileSync(path.join(hub, "e.md"), note("E", "pair", "open", ["f"]));
  fs.writeFileSync(path.join(hub, "f.md"), note("F", "pair", "open", []));
  fs.writeFileSync(path.join(hub, ".malachite", "views", "pair.toml"), view("Pair", 'kind = "pair"'));
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, ".malachite/views/solo.toml");
    await headHas(page, /Solo · 1 note · 0 links/);
    await viewsMenu(page).click();
    await page.getByRole("menuitemcheckbox", { name: "Pair", exact: true }).click();
    await headHas(page, /Pair · 2 notes · 1 link(?!s)/);
    // the Views page too
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.locator(".views .panel-head small", { hasText: /^2 notes · \.malachite\/views\/pair\.toml$/ }).waitFor();
  } finally {
    await close();
  }
});

test("the whole and local graph receive live link counts and settle at their stronger distance", {
  skip,
  timeout: 90_000,
}, async () => {
  const tmp = tempDir("mlc-link-strength-");
  const hub = makeHub(path.join(tmp, "hub"), { id: "h_linkstrength", name: "lab" });
  const source = path.join(hub, "source.md"),
    target = path.join(hub, "target.md");
  fs.writeFileSync(source, "# Source\n\n[[target]]\n");
  fs.writeFileSync(target, "# Target\n");
  for (let i = 0; i < 404; i++) fs.writeFileSync(path.join(hub, `extra-${i}.md`), `# Extra ${i}\n`);
  const { browser, url, close } = await startApp(hub, { tmp });
  const watch = async (page: Page) => {
    await page.addInitScript(() => {
      type Sample = { width: number; distances: number[] };
      const root = window as unknown as { __graphSamples?: Record<string, Sample[]> },
        samples = (root.__graphSamples ??= {}),
        pending = new WeakMap<CanvasRenderingContext2D, { last?: [number, number]; distances: number[] }>(),
        proto = CanvasRenderingContext2D.prototype,
        beginPath = proto.beginPath,
        moveTo = proto.moveTo,
        lineTo = proto.lineTo,
        stroke = proto.stroke;
      proto.beginPath = function () {
        pending.set(this, { distances: [] });
        return beginPath.call(this);
      };
      proto.moveTo = function (x, y) {
        const path = pending.get(this);
        if (path) path.last = [x, y];
        return moveTo.call(this, x, y);
      };
      proto.lineTo = function (x, y) {
        const path = pending.get(this);
        if (path?.last) path.distances.push(Math.hypot(path.last[0] - x, path.last[1] - y));
        if (path) path.last = [x, y];
        return lineTo.call(this, x, y);
      };
      proto.stroke = function (pathArg?: Path2D) {
        const label = this.canvas.getAttribute("aria-label"),
          path = pending.get(this),
          transform = this.getTransform();
        if (label && /^(Hub|Local) graph:/.test(label) && path?.distances.length) {
          const dpr = window.devicePixelRatio || 1,
            list = (samples[label] ??= []);
          list.push({ width: (this.lineWidth * transform.a) / dpr, distances: path.distances });
          if (list.length > 200) list.shift();
        }
        return Reflect.apply(stroke, this, pathArg ? [pathArg] : []);
      };
    });
  };
  const read = async (page: Page, prefix: "Hub" | "Local") =>
    page.evaluate((p) => {
      const root = window as unknown as { __graphSamples?: Record<string, { width: number; distances: number[] }[]> };
      return Object.entries(root.__graphSamples ?? {})
        .filter(([name]) => name.startsWith(`${p} graph:`))
        .flatMap(([, samples]) => samples)
        .filter((s) => s.distances.length === 1)
        .at(-1);
    }, prefix);
  try {
    const main = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await watch(main);
    await main.goto(url);
    await main.getByRole("button", { name: "Graph", exact: true }).first().click();
    const whole = main.getByRole("img", { name: /^Hub graph: 406 notes, 1 links$/ });
    await whole.waitFor();
    await main.locator(".note-graph-wait").waitFor({ state: "visible" });

    const local = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await watch(local);
    await local.goto(`${url}?open=target.md&mode=blocks`);
    const small = local.locator(".lgraph canvas[aria-label^='Local graph: 2 notes, 1 links']");
    await small.waitFor();
    await local.locator(".note-graph-wait").waitFor({ state: "detached" });
    await local.waitForFunction(() => {
      const samples = (
        window as unknown as { __graphSamples?: Record<string, { width: number; distances: number[] }[]> }
      ).__graphSamples;
      return Object.entries(samples ?? {}).some(([name, list]) => name.startsWith("Local graph:") && list.length > 0);
    });
    const beforeLocal = await read(local, "Local");
    assert.ok(beforeLocal, "the local graph draws its one edge while the whole graph is laying out");
    assert.ok(Math.abs(beforeLocal.width - 1) < 0.05, `the local graph uses base width: ${beforeLocal.width}`);

    fs.writeFileSync(source, `# Source\n\n${Array.from({ length: 80 }, () => "[[target]]").join(" ")}\n`);
    await local.waitForFunction(() => document.querySelector(".bl small")?.textContent === "80");
    await main.locator(".note-graph-wait").waitFor({ state: "detached" });
    await main.waitForFunction(() => {
      const samples = (
        window as unknown as { __graphSamples?: Record<string, { width: number; distances: number[] }[]> }
      ).__graphSamples;
      return Object.entries(samples ?? {}).some(
        ([name, list]) => name.startsWith("Hub graph:") && list.some((s) => s.width > 3.49),
      );
    });
    await local.waitForFunction(() => {
      const samples = (
        window as unknown as { __graphSamples?: Record<string, { width: number; distances: number[] }[]> }
      ).__graphSamples;
      return Object.entries(samples ?? {}).some(
        ([name, list]) => name.startsWith("Local graph:") && list.some((s) => s.width > 3.49),
      );
    });
    const afterMain = await read(main, "Hub"),
      afterLocal = await read(local, "Local");
    assert.ok(afterMain && afterLocal, "both mounted graphs drew the increased count");
    assert.ok(
      afterMain.width > 3.49 && afterMain.width <= 3.5,
      `whole graph caps visual strength only: ${afterMain.width}`,
    );
    assert.ok(
      afterLocal.width > 3.49 && afterLocal.width <= 3.5,
      `local graph caps visual strength only: ${afterLocal.width}`,
    );
    assert.ok(afterLocal.distances[0]! < beforeLocal.distances[0]!, "the local graph shortens the weighted pair");
    assert.ok(
      afterMain.distances[0]! < beforeLocal.distances[0]!,
      "the whole graph starts at the updated shorter distance",
    );
    assert.equal((await local.locator(".sh").filter({ hasText: "Backlinks" }).locator("code").innerText()).trim(), "1");
    await local.locator(".bl").click();
    await local.locator(".pm-doc").getByText("Source", { exact: true }).waitFor();
    assert.deepEqual(await main.locator(".note-graph-wait").count(), 0, "the whole graph's startup wait is cleared");
    await local.close();
    await main.close();
  } finally {
    await close();
  }
});

test("the view stays across a reload; so does All notes", { skip, timeout: 90_000 }, async () => {
  const { tmp, hub } = fixture("mlc-gve-reload-");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, "");
    await viewsMenu(page).click();
    await page.getByRole("menuitemcheckbox", { name: "Solo" }).click();
    await headHas(page, /Solo · 1 note/);
    await page.reload();
    await page.getByRole("button", { name: "Graph", exact: true }).first().click();
    await headHas(page, /Solo · 1 note/);
    await viewsMenu(page).click();
    await page.getByRole("menuitemcheckbox", { name: "All notes" }).click();
    await headHas(page, /All notes · 3 notes/);
    await page.reload();
    await page.getByRole("button", { name: "Graph", exact: true }).first().click();
    await headHas(page, /All notes · 3 notes/);
  } finally {
    await close();
  }
});

test("Whole hub off returns to the unsaved filtered view", { skip, timeout: 90_000 }, async () => {
  const { tmp, hub } = fixture("mlc-gve-draft-");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, ".malachite/views/work.toml");
    await viewsMenu(page).click();
    await page.getByRole("menuitemcheckbox", { name: "All notes" }).click();
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: "kind" }).click();
    await page.getByRole("button", { name: /^kind/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "idea" }).click();
    await headHas(page, /All notes · 1 note · 0 links/);
    const whole = page.getByRole("button", { name: "Whole hub" });
    await whole.click();
    await headHas(page, /All notes · 3 notes · 4 links/);
    await whole.click();
    await headHas(page, /All notes · 1 note · 0 links/);
    await page.getByRole("button", { name: /^kind/ }).waitFor();
  } finally {
    await close();
  }
});

test("a view that is missing or broken is said so, with All notes shown, not another view", {
  skip,
  timeout: 90_000,
}, async () => {
  const { tmp, hub } = fixture("mlc-gve-lost-");
  fs.writeFileSync(path.join(hub, ".malachite", "views", "bad.toml"), 'name = "Bad');
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, ".malachite/views/gone.toml");
    await page.getByRole("status").filter({ hasText: ".malachite/views/gone.toml isn't there" }).waitFor();
    await headHas(page, /All notes · 3 notes · 4 links/);
    // another view picked: the notice goes
    await viewsMenu(page).click();
    await page.getByRole("menuitemcheckbox", { name: "Work board", exact: true }).click();
    await headHas(page, /Work board · 2 notes/);
    assert.equal(await page.getByRole("status").filter({ hasText: "isn't there" }).count(), 0);
    // a broken one
    await page.goto(`${url}?view=.malachite/views/bad.toml`);
    await page.getByRole("button", { name: "Graph", exact: true }).first().click();
    await page.getByRole("status").filter({ hasText: ".malachite/views/bad.toml can't be read" }).waitFor();
    await headHas(page, /All notes · 3 notes/);
    // the Views page says it too
    await page.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.getByRole("status").filter({ hasText: ".malachite/views/bad.toml can't be read" }).waitFor();
    // the active view's file deleted while it shows: said so, and back with the file
    const gone = path.join(hub, ".malachite", "views", "work.toml"),
      text = fs.readFileSync(gone, "utf8");
    await page.goto(`${url}?view=.malachite/views/work.toml`);
    await page.getByRole("button", { name: "Graph", exact: true }).first().click();
    await headHas(page, /Work board · 2 notes/);
    fs.unlinkSync(gone);
    await page.getByRole("status").filter({ hasText: ".malachite/views/work.toml isn't there" }).waitFor();
    fs.writeFileSync(gone, text);
    await headHas(page, /Work board · 2 notes/);
  } finally {
    await close();
  }
});

test("a view that matches nothing says so", { skip, timeout: 90_000 }, async () => {
  const { tmp, hub } = fixture("mlc-gve-empty-");
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    const page = await graphPage(browser, url, ".malachite/views/nothing.toml");
    await headHas(page, /Nothing · 0 notes · 0 links/);
    await page.locator(".graphpage .empty-state", { hasText: "No note matches this view." }).waitFor();
    assert.equal(await page.getByRole("img", { name: /^Hub graph/ }).count(), 0);
    // widened again, the graph is back
    await viewsMenu(page).click();
    await page.getByRole("menuitemcheckbox", { name: "Work board", exact: true }).click();
    await page.getByRole("img", { name: /^Hub graph: 2 notes/ }).waitFor();
  } finally {
    await close();
  }
});

test("switching hubs starts from the new hub's first view and drops the old ?view=", {
  skip,
  timeout: 90_000,
}, async () => {
  const { tmp, hub } = fixture("mlc-gve-hubs-");
  const two = makeHub(path.join(tmp, "two"), { id: "h_graphedges2", name: "second" });
  fs.mkdirSync(path.join(two, ".malachite", "views"));
  fs.writeFileSync(path.join(two, "x.md"), note("X", "idea", "open", ["y"]));
  fs.writeFileSync(path.join(two, "y.md"), note("Y", "task", "open", []));
  fs.writeFileSync(path.join(two, ".malachite", "views", "other.toml"), view("Other", 'kind = "idea"'));
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    // this machine knows both hubs: open the second, then the first again
    const call = (body: object) =>
      fetch(`${url}api/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: url.replace(/\/$/, "") },
        body: JSON.stringify(body),
      });
    assert.equal((await call({ path: two })).status, 200);
    assert.equal((await call({ path: hub })).status, 200);
    const page = await graphPage(browser, url, ".malachite/views/solo.toml");
    await headHas(page, /Solo · 1 note/);
    assert.match(page.url(), /view=\.malachite(%2F|\/)views(%2F|\/)solo\.toml/);
    await page.getByRole("button", { name: "lab" }).first().click();
    await page.getByText("second", { exact: true }).click();
    // the new hub's first view, no notice, and the old address dropped
    await headHas(page, /Other · 1 note · 0 links/);
    assert.equal(await page.getByRole("status").filter({ hasText: "isn't there" }).count(), 0);
    await page.waitForFunction(() => !location.search.includes("view="));
    await page.reload();
    await page.getByRole("button", { name: "Graph", exact: true }).first().click();
    await headHas(page, /Other · 1 note · 0 links/);
  } finally {
    await close();
  }
});
