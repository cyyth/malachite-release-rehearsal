// A code example in a guide reads as code (malachite#436, #441): a fenced block in a known language is coloured by the
// renderer itself (no script, no network), a runtime block with no saved run is a plain example and not a result card,
// and {kbd}`Ctrl Z` / {menu}`File > Open` are pills where plain inline code stays code. The search text keeps the key
// names and drops the role's markup.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { RENDER_JS, renderModule } from "../server/reader.ts";
import { searchPage } from "../shared/reader/book.ts";
import { highlight, highlightLang } from "../shared/reader/highlight.ts";

const built = fs.existsSync(RENDER_JS) ? false : "no dist/render.js (npm run build)";
const hub = { cells: [], outputs: {}, resolve: () => null };
const r = built ? null : await renderModule();
const render = (body: string) => r!.renderNote(hub, "a.md", body);

test("a fenced block in a known language is coloured, escaped and left as text", { skip: built }, () => {
  const html = render("```julia\nfunction f(x)\n  return x < 2 # <b>\nend\n```\n");
  assert.match(html, /<pre class="code example"><code class="language-julia">/);
  assert.match(html, /<span class="tok-k">function<\/span>/);
  assert.match(html, /<span class="tok-c"># &lt;b&gt;<\/span>/);
  assert.match(html, /x &lt; <span class="tok-n">2<\/span>/);
  assert.doesNotMatch(html, /<b>/);
  assert.equal(html.replace(/<[^>]*>/g, "").includes("function f(x)"), true);
});

test("a runtime block with no saved run is an example, not a card; other and unknown languages stay plain code", {
  skip: built,
}, () => {
  assert.doesNotMatch(render("```julia\nx = 1\n```\n"), /class="cell|data-cell/);
  for (const [info, cls] of [
    ["python", "tok-k"],
    ["sh", "tok-s"],
    ["json", "tok-s"],
    ["toml", "tok-n"],
  ] as const) {
    const html = render(
      `\`\`\`${info}\n${info === "python" ? "import os" : info === "sh" ? 'echo "a"' : info === "json" ? '{"a": 1}' : "a = 1"}\n\`\`\`\n`,
    );
    assert.match(html, new RegExp(`language-${info === "sh" ? "(sh|shell|bash)" : info}`), info);
    assert.match(html, /tok-/, info);
    void cls;
  }
  const plain = render("```weird\nnot a language\n```\n");
  assert.doesNotMatch(plain, /tok-/);
  assert.match(plain, /not a language/);
});

test("highlight: a language by its names, the text kept, an unknown one is null", { skip: built }, () => {
  assert.equal(highlightLang("jl"), "julia");
  assert.equal(highlightLang("py"), "python");
  assert.equal(highlightLang("weird"), null);
  const text = 'a = "x" # y\nb = 2';
  assert.equal(
    highlight("toml", text)
      .replace(/<[^>]*>/g, "")
      .replace(/&quot;/g, '"'),
    text,
  );
});

test("{kbd} and {menu} are pills; plain inline code stays code", { skip: built }, () => {
  const html = render("Press {kbd}`Ctrl Shift Enter`, or {kbd}`F5`; pick {menu}`Edit > Undo`. Plain `Ctrl Z` stays.\n");
  assert.match(
    html,
    /<span class="keys"><kbd class="kbd">Ctrl<\/kbd><span class="role-sep">\+<\/span><kbd class="kbd">Shift<\/kbd><span class="role-sep">\+<\/span><kbd class="kbd">Enter<\/kbd><\/span>/,
  );
  assert.match(html, /<span class="keys"><kbd class="kbd">F5<\/kbd><\/span>/);
  assert.match(
    html,
    /<span class="menu-path"><span class="kbd role-item">Edit<\/span><span class="role-sep">›<\/span><span class="kbd role-item">Undo<\/span><\/span>/,
  );
  assert.match(html, /<code>Ctrl Z<\/code>/);
});

test("a role's words are escaped, a role in a code block or without its code is left as written", {
  skip: built,
}, () => {
  assert.match(render("{kbd}`<b>`\n"), /<kbd class="kbd">&lt;b&gt;<\/kbd>/);
  assert.match(render("```md\n{kbd}`F5`\n```\n"), /\{kbd\}/);
  assert.doesNotMatch(render("a {kbd} b\n"), /class="keys"/);
});

test("search keeps a key's name and not the role's markup", { skip: built }, () => {
  const page = searchPage("a.md", "A", "# A\n\nPress {kbd}`Ctrl Z` or {menu}`Edit > Undo`.\n");
  assert.equal(page.text.includes("{kbd}"), false);
  assert.equal(page.text.includes("{menu}"), false);
  assert.match(page.text, /Ctrl Z/);
  assert.match(page.text, /Edit Undo/);
});
