// Links in a note look like links (2026-12-15): the app's accent colour for the text, an underline in a matching one,
// ≥ 4.5:1 on the note's surface, light and dark; a link to something missing keeps looking different (muted, dashed).
// Every kind: [[note]], [[note|label]], [[file.jl]], [text](note.md), [text](src/file.jl), a heading link, a web
// address, a missing one; every place: the editor, a sealed note, an embedded note, a callout, a table, and Malachite
// reader's export; the pointer (hand) over each, the editor included, where a click opens it. Needs the built page (npm run build) and a Chrome (set CHROME). PB_SHOTS=<dir> keeps screenshots.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { makeHub, skip, startApp, tempDir } from "./browser.ts";

/** The kinds of link: its Markdown (`$` is the label it shows where it has one) and, where it shows other than its
 *  label, what it shows. Missing ones are muted, the rest the accent. */
const KINDS: { kind: string; md: (l: string) => string; text?: string; missing?: boolean }[] = [
  { kind: "wikilink", md: (l) => `[[other|${l}]]` },
  { kind: "wikilink to a file", md: (l) => `[[fold.jl|${l}]]` },
  { kind: "wikilink to a heading", md: (l) => `[[other#Part|${l}]]` },
  { kind: "Markdown link to a note", md: (l) => `[${l}](other.md)` },
  { kind: "Markdown link to a file", md: (l) => `[${l}](../src/fold.jl)` },
  { kind: "heading link", md: (l) => `[${l}](#target)` },
  { kind: "web address", md: (l) => `[${l}](https://example.org/page)` },
  { kind: "wikilink to nothing", md: (l) => `[[nowhere|${l}]]`, missing: true },
  { kind: "Markdown link to nothing", md: (l) => `[${l}](gone.md)`, missing: true },
];
const label = (k: string, place: string) => `${k.replace(/ /g, "-")}-${place}`;
const line = (place: string) => KINDS.map((k) => k.md(label(k.kind, place))).join(" and ");
// the bare forms too, in the paragraph: [[note]] and [[file.jl]]
const BARE = ["[[other]]", "[[fold.jl]]", "[[nowhere]]"];
// in a table cell a wikilink's label bar is escaped, as Obsidian and GFM have it
const cell = (k: (typeof KINDS)[number]) => k.md(label(k.kind, "table")).replace(/\|/g, "\\|");
const NOTE = [
  "# Target",
  "",
  `${line("para")} and ${BARE.join(" and ")}.`,
  "",
  "> [!note] A callout",
  `> ${line("callout")}`,
  "",
  "| a | b |",
  "| - | - |",
  `| ${KINDS.slice(0, 5).map(cell).join(" and ")} | ${KINDS.slice(5).map(cell).join(" and ")} |`,
  "",
].join("\n");
const PLACES = ["para", "callout", "table"];
const FILES: Record<string, string> = {
  "notes/t.md": NOTE,
  "notes/other.md": "# Other\n\n## Part\n\nText.\n",
  "notes/sealed.md": `---\nid: n_sealed\nsealed: 2026-11-29T10:00:00Z\n---\n${NOTE}`,
  "notes/embed.md": "Before.\n\n![[t]]\n\nAfter.\n",
  "src/fold.jl": "fold() = 1\n",
};

/** What the page draws for each link, by its label: colour, underline colour and style, and the contrast on its surface. */
const read = (page: Page, root: string, labels: string[]) =>
  page.evaluate(
    ([root, labels]) => {
      const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
      const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const lum = (c: number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
      const token = (v: string) => {
        const p = document.createElement("i");
        p.style.color = `var(${v})`;
        (document.querySelector(root) ?? document.body).append(p);
        const c = getComputedStyle(p).color;
        p.remove();
        return c;
      };
      const surface = (el: Element) => {
        for (let e: Element | null = el; e; e = e.parentElement) {
          const c = rgb(getComputedStyle(e).backgroundColor);
          if (c.length >= 3 && (c[3] ?? 1) > 0.99) return c;
        }
        return [255, 255, 255];
      };
      const out: Record<string, unknown> = {
        accent: token("--accent-text"),
        muted: token("--text-muted"),
        text: token("--text"),
        strong: token("--line-strong"),
      };
      for (const l of labels) {
        // the link: the smallest a / .wl / .cm-lp-wiki whose text is the label (the editor shows a wikilink's words)
        const el = [...document.querySelectorAll(`${root} a, ${root} .wl, ${root} .cm-lp-wiki`)].find((e) =>
          (e.textContent ?? "").replace(/^\[\[|\]\]$/g, "").includes(l),
        );
        if (!el) {
          out[l] = null;
          continue;
        }
        // a note's link to nothing is drawn by a span inside the link (the editor's decoration): what shows is its colour
        const s = getComputedStyle(el.querySelector(".miss") ?? el);
        const fg = rgb(s.color),
          bg = surface(el);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        out[l] = {
          color: s.color,
          cursor: s.cursor,
          line: getComputedStyle(el).textDecorationColor,
          style: getComputedStyle(el).textDecorationStyle,
          under: getComputedStyle(el).textDecorationLine.includes("underline"),
          contrast: (a + 0.05) / (b + 0.05),
        };
      }
      return out;
    },
    [root, labels] as const,
  ) as Promise<Record<string, any>>;

const check = (seen: Record<string, any>, where: string, scheme: string, places = PLACES) => {
  for (const place of places)
    for (const k of KINDS) {
      const l = label(k.kind, place),
        v = seen[l];
      const at = `${where}, ${scheme}, ${k.kind}${places.length > 1 ? ` in the ${place}` : ""}`;
      assert.ok(v, `${at}: not found`);
      assert.ok(v.under, `${at}: underlined`);
      assert.equal(v.cursor, "pointer", `${at}: the pointer over it (a click opens it), not ${v.cursor}`);
      if (k.missing) {
        assert.notEqual(v.color, seen.accent, `${at}: a missing link looks different from a link`);
        assert.equal(v.color, seen.muted, `${at}: muted, ${v.color}`);
        assert.equal(v.style, "dashed", `${at}: dashed`);
      } else {
        assert.equal(v.color, seen.accent, `${at}: the accent token ${seen.accent}, not ${v.color}`);
        assert.notEqual(v.line, seen.strong, `${at}: the underline is not the grey line, ${v.line}`);
        assert.notEqual(v.line, seen.text, `${at}: the underline is not the text colour`);
        assert.ok(v.contrast >= 4.5, `${at}: contrast ${v.contrast.toFixed(2)}:1 on the note's surface`);
      }
    }
};

const labelsOf = (places: string[]) => places.flatMap((p) => KINDS.map((k) => label(k.kind, p)));
const shots = process.env.PB_SHOTS;

test("Links: the accent colour in the editor, a sealed note, an embedded note, a callout and a table, light and dark", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-linkcol-");
  const hub = path.join(tmp, "hub");
  makeHub(hub, { id: "h_linkcol", name: "linkcol" });
  for (const [f, t] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(hub, f)), { recursive: true });
    fs.writeFileSync(path.join(hub, f), t);
  }
  const { browser, url, close } = await startApp(hub, { tmp });
  try {
    for (const scheme of ["light", "dark"] as const) {
      const page = await (
        await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: scheme })
      ).newPage();
      const go = async (note: string, ready: string) => {
        await page.goto(`${url}?open=notes/${note}&mode=blocks`);
        await page.locator(ready).first().waitFor();
        await page.waitForTimeout(400);
      };
      await go("t.md", ".pm-doc");
      if (shots) await page.screenshot({ path: path.join(shots, `links-editor-${scheme}.png`) });
      check(await read(page, ".pm-doc", labelsOf(PLACES)), "editor", scheme);
      // hover: the underline goes full accent
      const a = page.locator(".pm-doc a", { hasText: label("Markdown link to a file", "para") });
      const before = await a.evaluate((e) => getComputedStyle(e).textDecorationColor);
      await a.hover();
      await page.waitForTimeout(400);
      const hot = await a.evaluate((e) => getComputedStyle(e).textDecorationColor);
      assert.notEqual(hot, before, `editor, ${scheme}: hover changes the underline`);
      assert.equal(
        hot,
        (await read(page, ".pm-doc", []))["accent"],
        `editor, ${scheme}: hover underline is the accent`,
      );

      await go("sealed.md", ".pm-doc");
      assert.equal(await page.locator('.pm-doc[contenteditable="true"]').count(), 0, "read only");
      if (shots) await page.screenshot({ path: path.join(shots, `links-sealed-${scheme}.png`) });
      check(await read(page, ".pm-doc", labelsOf(PLACES)), "sealed note", scheme);

      await go("embed.md", ".notebody");
      check(await read(page, ".notebody", labelsOf(PLACES)), "embedded note", scheme);
      await page.context().close();
    }
  } finally {
    await close();
  }
});

test("Links: the accent colour in the hub's site export, light and dark, with a visible keyboard focus", {
  skip,
  timeout: 180_000,
}, async () => {
  const tmp = tempDir("malachite-linkcolsite-");
  const root = path.join(tmp, "hub"),
    home = path.join(tmp, "home"),
    out = path.join(tmp, "site");
  makeHub(root, { id: "h_linkcolsite", name: "Link hub" });
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "fold.jl"), FILES["src/fold.jl"]);
  fs.writeFileSync(path.join(root, "other.md"), FILES["notes/other.md"]);
  // the note sits at the hub's root: its links are to ../src from notes/, here src/ and other.md
  fs.writeFileSync(path.join(root, "index.md"), NOTE.replaceAll("../src/", "src/").replace("[[nowhere|", "[[nowhere|"));
  const bin = path.join(import.meta.dirname, "..", "bin", "malachite");
  const cli = (...a: string[]) =>
    spawnSync(bin, ["hub", ...a], { env: { ...process.env, PAPERBOAT_HOME: home, HOME: home }, encoding: "utf8" });
  assert.equal(cli("add", root).status, 0);
  const r = cli("site", "Link hub", out);
  assert.equal(r.status, 0, r.stderr);
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".woff2": "font/woff2",
    ".png": "image/png",
  };
  const server = http.createServer((q, s) => {
    const p = path.join(out, decodeURIComponent(new URL(q.url!, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!p.startsWith(out) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return void s.writeHead(404).end();
    s.writeHead(200, { "content-type": types[path.extname(p)] ?? "application/octet-stream" }).end(fs.readFileSync(p));
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const { chromium } = await import("playwright-core");
  const { chrome } = await import("./browser.ts");
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    for (const scheme of ["light", "dark"] as const) {
      const page = await (
        await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: scheme })
      ).newPage();
      await page.goto(`${base}index.html`);
      await page.locator(".reader-doc").waitFor();
      if (shots) await page.screenshot({ path: path.join(shots, `links-site-${scheme}.png`) });
      check(await read(page, ".reader-doc", labelsOf(PLACES)), "site export", scheme);
      // the keyboard: a link taking focus is outlined
      const a = page.locator(".reader-doc a[href]", { hasText: label("web address", "para") });
      await page.keyboard.press("Tab");
      await a.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      assert.ok(await a.evaluate((e) => e === document.activeElement), `site, ${scheme}: the link has focus`);
      const o = await a.evaluate((e) => {
        const s = getComputedStyle(e);
        return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
      });
      assert.ok(o.style !== "none" && o.width >= 1, `site, ${scheme}: a focused link is outlined ${JSON.stringify(o)}`);
      await page.context().close();
    }
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((res) => server.close(res));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
