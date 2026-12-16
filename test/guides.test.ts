// Links between guides (malachite#348): `pb:<guide>/<page>#<heading>` read and made the https address of that page
// for a released build, a next build (--unreleased) and a given map (--guides); the renderer draws it as a web link,
// the editor keeps it and shows its address; the guides file read, or refused with why. The renderer's tests need the
// build's dist/render.js.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parse, safeHref, serialize } from "../client/editor/noteDocument.ts";
import { readGuides } from "../server/guides.ts";
import type { HubError } from "../server/hub.ts";
import { RENDER_JS, renderModule } from "../server/reader.ts";
import { guideBase, guideHref, guideLink, guideStart, guideUrl, knownGuide } from "../shared/reader/guides.ts";
import { tempDir } from "./browser.ts";

const LINK = "pb:paperboat/reference/interface#the-bar";

test("a pb: link read: the guide, the page and the heading; one with no guide or a page that climbs is none", () => {
  assert.deepEqual(guideLink(LINK), { guide: "paperboat", page: "reference/interface", heading: "the-bar" });
  assert.deepEqual(guideLink("pb:Simplicial/blocks/"), { guide: "simplicial", page: "blocks", heading: "" });
  assert.deepEqual(guideLink("pb:julix"), { guide: "julix", page: "", heading: "" });
  assert.deepEqual(guideLink("pb:julix/run%20code#x"), { guide: "julix", page: "run code", heading: "x" });
  for (const bad of ["pb:", "pb:/reference", "pb:9x/a", "pb:paperboat/../malachite/a", "https://x.org"])
    assert.equal(guideLink(bad), null, bad);
});

test("a released build with no address for the guide has none to give: never an unversioned one", () => {
  assert.equal(guideHref(LINK), null);
  assert.equal(guideHref("pb:julix"), null);
  assert.equal(guideBase("paperboat"), null);
  assert.equal(guideBase("paperboat", { urls: { julix: "https://x.org/j/" } }), null);
  // the editor has no build: the guide's start
  assert.equal(guideStart(LINK), "https://paperboatlab.org/docs/paperboat/");
  assert.equal(guideStart("https://x.org"), null);
});

test("a next build (--unreleased): the guide's next/", () => {
  assert.equal(
    guideHref(LINK, { unreleased: true }),
    "https://paperboatlab.org/docs/paperboat/next/reference/interface.html#the-bar",
  );
});

test("a given map (--guides): its base URL for the guide it names; the others as the build is", () => {
  const g = {
    urls: { paperboat: "https://paperboatlab.org/docs/paperboat/0.4", lab: "https://lab.example.org/guide/" },
    unreleased: true,
  };
  assert.equal(guideHref(LINK, g), "https://paperboatlab.org/docs/paperboat/0.4/reference/interface.html#the-bar");
  assert.equal(guideHref("pb:lab/a/b", g), "https://lab.example.org/guide/a/b.html");
  assert.equal(guideHref("pb:julix/x", g), "https://paperboatlab.org/docs/julix/next/x.html");
  assert.equal(
    guideUrl({ guide: "develop", page: "", heading: "a b" }, { unreleased: true }),
    "https://paperboatlab.org/docs/develop/next/#a%20b",
  );
  assert.equal(guideUrl({ guide: "develop", page: "", heading: "a b" }), null);
  // the site's guides are known; another only when the map names it
  assert.ok(knownGuide("develop"));
  assert.ok(!knownGuide("lab"));
  assert.ok(knownGuide("lab", g));
  assert.ok(!knownGuide("toString", g), "an object's own keys only");
});

test("the guides file: each guide's https base URL and its export, else refused with why", () => {
  const dir = tempDir("malachite-guides-");
  const file = (name: string, text: string) => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  assert.deepEqual(readGuides(undefined), { unreleased: false, exports: {} });
  const good = file(
    "good.json",
    JSON.stringify({
      paperboat: "https://example.org/p/0.4/",
      julix: { url: "https://example.org/j/", export: "out/julix" },
      develop: { export: "/srv/develop" },
    }),
  );
  assert.deepEqual(readGuides(good, true), {
    urls: { paperboat: "https://example.org/p/0.4/", julix: "https://example.org/j/" },
    unreleased: true,
    exports: { julix: path.join(dir, "out/julix"), develop: "/srv/develop" }, // relative to the file
  });
  const refused = (f: string, why: RegExp) =>
    assert.throws(
      () => readGuides(f),
      (e: HubError) => e.status === 400 && why.test(e.message),
    );
  refused(path.join(dir, "none.json"), /none\.json: no such file/);
  refused(file("bad.json", "{"), /bad\.json: /);
  refused(file("list.json", "[]"), /isn't a JSON object of guides/);
  refused(file("http.json", '{"paperboat":"http://example.org/"}'), /paperboat: its base URL must be an https/);
  refused(file("js.json", '{"paperboat":"javascript:alert(1)"}'), /must be an https/);
  refused(file("abs.json", '{"paperboat":"/docs/paperboat/"}'), /must be an https/);
  refused(file("file.json", '{"paperboat":"file:///srv/paperboat/"}'), /must be an https/);
  refused(file("host.json", '{"paperboat":"http://localhost.example.org/"}'), /must be an https/);
  // a localhost preview and a path from the export's folder link the guides too
  assert.deepEqual(
    readGuides(
      file(
        "local.json",
        JSON.stringify({
          paperboat: "http://localhost:8000/docs/paperboat/next/",
          julix: "http://127.0.0.1:8001/julix/",
          develop: "http://localhost",
          simplicial: "../simplicial/next/",
          articula: "articula/",
        }),
      ),
    ).urls,
    {
      paperboat: "http://localhost:8000/docs/paperboat/next/",
      julix: "http://127.0.0.1:8001/julix/",
      develop: "http://localhost",
      simplicial: "../simplicial/next/",
      articula: "articula/",
    },
  );
  refused(file("name.json", '{"Paper Boat":"https://example.org/"}'), /Paper Boat: a guide's name/);
  refused(file("empty.json", '{"julix":{}}'), /julix: give its base URL, or/);
  refused(file("num.json", '{"julix":4}'), /julix: give its base URL, or/);
  refused(file("export.json", '{"julix":{"export":3}}'), /julix: its export must be a folder/);
});

test("the editor keeps a pb: link as written and shows its address; any other scheme still isn't a link", () => {
  assert.ok(safeHref(LINK));
  assert.ok(!safeHref("pb:"));
  assert.ok(!safeHref("javascript:alert(1)"));
  const text = `# Links\n\nSee [the bar](${LINK}) there.\n`;
  const doc = parse(text);
  assert.equal(serialize(doc), text, "saved unchanged, byte for byte");
  let mark: { href: string } | undefined;
  doc.descendants((n) => {
    const m = n.marks.find((x) => x.type.name === "link");
    if (m) mark = m.attrs as { href: string };
  });
  assert.equal(mark?.href, LINK);
  const dom = doc.type.schema.marks.link.spec.toDOM!(doc.type.schema.marks.link.create({ href: LINK }), true) as [
    string,
    { href?: string },
  ];
  assert.equal(dom[1].href, "https://paperboatlab.org/docs/paperboat/");
});

const skip = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";

test("the renderer: a pb: link is a web link to the page, as the build places the guide", { skip }, async () => {
  const r = await renderModule();
  const misses: string[] = [];
  const hub = {
    resolve: () => null,
    miss: (m: { target: string; kind: string }) => misses.push(`${m.kind} ${m.target}`),
  };
  const md = `[the bar](${LINK}) and [blocks](pb:simplicial/blocks) and [odd](pb:) and [js](javascript:x)`;
  const html = r.renderNote(hub, "a.md", md);
  // a released build told no address: the text, not a link to a page no version holds
  assert.match(html, /<p>the bar and blocks and odd and js<\/p>/);
  assert.ok(!html.includes("paperboatlab.org"));
  // (a paragraph is drawn twice to see whether it holds a card: the check counts each link once)
  assert.deepEqual([...new Set(misses)], [`guide ${LINK}`, "guide pb:simplicial/blocks", "guide pb:"]);
  const next = r.renderNote(
    { ...hub, guides: { unreleased: true, urls: { simplicial: "https://x.org/s/1.0/" } } },
    "a.md",
    md,
  );
  assert.match(next, /href="https:\/\/paperboatlab\.org\/docs\/paperboat\/next\/reference\/interface\.html#the-bar"/);
  assert.match(next, /href="https:\/\/x\.org\/s\/1\.0\/blocks\.html"/);
  // the hub's own guide: a link to its page, not to the web
  const own = r.renderNote(
    {
      ...hub,
      own: "paperboat",
      resolve: (l: string) => (l === "reference/interface.md" ? l : null),
      href: (p: string) => p.replace(".md", ".html"),
    },
    "a.md",
    "[the bar](pb:paperboat/reference/interface#the-bar) and [gone](pb:paperboat/nowhere)",
  );
  assert.match(
    own,
    /<a class="wl" data-wl="reference\/interface\.md#the-bar" href="reference\/interface\.html#the-bar">the bar<\/a> and gone/,
  );
});
