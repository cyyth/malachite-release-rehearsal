// The one-mode editor's document: a note's Markdown as a ProseMirror document, and back. The
// file stays plain Markdown, byte for byte: each top-level block keeps the exact text it was read from, and saving
// writes an untouched block's text as it was; only a block that was edited is written again by the serializer.
// The blank lines between blocks are kept on the block before them (`gap`), the front matter and what precedes the
// first block on the document. Anything the schema doesn't understand is a `raw` block: kept as written. Inside a
// block, what the serializer would escape or change ([[links]], ![[embeds]], $math$, footnotes [^1], task boxes,
// reference links, a backslash escape) is a `lit` node holding its text, written back as it was even in an edited block.
import MarkdownIt from "markdown-it";
import { Fragment, Schema, Slice, type Node, type NodeSpec } from "prosemirror-model";
import {
  MarkdownParser,
  MarkdownSerializer,
  MarkdownSerializerState,
  defaultMarkdownSerializer,
  schema as base,
} from "prosemirror-markdown";
import { tableNodes } from "prosemirror-tables";
import { split } from "../../shared/frontmatter.ts";
import { guideLink, guideStart } from "../../shared/reader/guides.ts";
import { wikiLink } from "../../shared/wikilink.ts";
import { cells, formatTable, type Align, type Table } from "../pipeTable.ts";
/** The comment after a table that keeps its columns' widths (pipeTable.ts WIDTHS). */
const TABLE_WIDTHS = /^<!-- table widths: ([\w ]+) -->$/;

// ── the schema: prosemirror-markdown's, a display math block, a raw block, strike, and a `gap` on every block ──
let nodes = base.spec.nodes
  .addBefore("image", "math_block", {
    content: "text*",
    group: "block",
    code: true,
    marks: "",
    defining: true,
    attrs: { line: { default: false } },
    toDOM: () => ["div", { class: "math-block" }, 0],
  })
  .addBefore("image", "raw", {
    group: "block",
    atom: true,
    attrs: { src: { default: "" } },
    toDOM: (n) => ["pre", { class: "raw" }, n.attrs.src as string],
  })
  .append(
    tableNodes({
      tableGroup: "block",
      cellContent: "inline*",
      cellAttributes: {
        // a column's alignment, from the delimiter row's colons (every cell of the column carries it)
        align: {
          default: "",
          getFromDOM: (d) => ({ left: "l", center: "c", right: "r" })[(d as HTMLElement).style.textAlign] ?? "",
          setDOMAttr: (v, a) => {
            if (v)
              a.style = `text-align: ${({ l: "left", c: "center", r: "right" } as Record<string, string>)[v as string]}`;
          },
        },
      },
    }),
  )
  // a line that is only an embed: ![[file]] or ![alt](path), drawn whole (a diagram, a flow, a note's section, media);
  // `draft`: one being made (a new diagram), which writes nothing until it is
  .addBefore("image", "embed", {
    group: "block",
    atom: true,
    attrs: {
      wiki: { default: true },
      target: { default: "" },
      part: { default: "" },
      alt: { default: "" },
      title: { default: null },
      draft: { default: false },
      accept: { default: null },
    },
    toDOM: (n) => ["div", { class: "embed" }, n.attrs.target as string],
  })
  .addBefore("image", "lit", {
    group: "inline",
    inline: true,
    atom: true,
    attrs: { src: { default: "" }, kind: { default: "text" } },
    // copied as HTML: what it shows (a link's words, the escaped character), its syntax kept for a paste back
    // never read back from HTML: anyone's HTML could say anything there (our own copies paste as their Markdown)
    toDOM: (n) => [
      n.attrs.kind === "wiki" ? "a" : "span",
      { "data-lit": n.attrs.kind as string },
      litWords(n.attrs.src as string, n.attrs.kind as string),
    ],
  });
/** A link Malachite follows or keeps: http(s), mailto, a relative path (a note, a hub file), or a page of another
 *  guide (`pb:`, which is drawn as its web address: shared/reader/guides.ts). */
export function safeHref(href: string): boolean {
  const h = href.replace(/[\u0000-\u0020\u007f-\u009f]/g, ""); // what a browser ignores in a scheme (" JAVASCRIPT:")
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(h)?.[1].toLowerCase();
  if (scheme === "pb") return !!guideLink(h);
  return !scheme || scheme === "http" || scheme === "https" || scheme === "mailto";
}
/** Where a kept link goes in the page: a `pb:` link to its guide on the web (it opens in the browser); the editor
 *  has no build to say a version, so the guide's start, not a page of it. */
const shownHref = (href: string) => guideStart(href.trim()) ?? href;
/** What an inline literal reads as: a link's words (its alias, or the note › its section), an escape's character. */
export function litWords(src: string, kind: string) {
  if (kind === "escape") return src.slice(1);
  const m = kind === "wiki" && wikiLink("", { empty: true, start: true, end: true }).exec(src);
  return m ? (m[4] ?? (m[3] ? `${m[2]} › ${m[3].slice(1)}` : m[2])).trim() : src;
}
nodes = nodes.update("doc", {
  ...nodes.get("doc")!,
  attrs: {
    front: { default: "" },
    lead: { default: "" },
    tail: { default: null },
    eol: { default: "\n" },
    orig: { default: null },
  },
});
// a list keeps its marker: - * + or . ), as the author wrote it
nodes = nodes.update("bullet_list", {
  ...nodes.get("bullet_list")!,
  attrs: { ...nodes.get("bullet_list")!.attrs, bullet: { default: "-" } },
});
nodes = nodes.update("ordered_list", {
  ...nodes.get("ordered_list")!,
  attrs: { ...nodes.get("ordered_list")!.attrs, delim: { default: "." } },
});
// a heading holds any inline content (prosemirror-markdown's allows only text and images: a [[link]] or $math$ in one
// would fail to build, and the parser falls back to an empty document)
nodes = nodes.update("heading", { ...nodes.get("heading")!, content: "inline*" });
nodes = nodes.update("table", {
  ...nodes.get("table")!,
  attrs: { ...nodes.get("table")!.attrs, widths: { default: null } },
}); // its columns' widths (ch), or none
// a snippet and an equation are blocks with no line of their own around them: the gap cursor goes beside them (gap.ts)
for (const n of ["code_block", "math_block"]) nodes = nodes.update(n, { ...nodes.get(n)!, createGapCursor: true });
// none inside a table: between its rows or after a row's last cell (its cells are lines of their own)
for (const n of ["table", "table_row"]) nodes = nodes.update(n, { ...nodes.get(n)!, allowGapCursor: false });
nodes = nodes.update("list_item", { ...nodes.get("list_item")!, attrs: { number: { default: null } } }); // an ordered item's own number, as written
nodes.forEach((name, spec: NodeSpec) => {
  if (!(spec.group ?? "").split(" ").includes("block")) return;
  nodes = nodes.update(name, { ...spec, attrs: { ...spec.attrs, gap: { default: null }, eol: { default: null } } });
});
export const schema = new Schema({
  nodes,
  marks: base.spec.marks
    .update("link", {
      ...base.spec.marks.get("link")!,
      // a link only to the web, mail, or a relative (hub) path: never javascript: or the like, from pasted HTML or drawn live
      // (tabs and newlines in it dropped, as a browser drops them from a URL)
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs: (el) => {
            const href = ((el as HTMLElement).getAttribute("href") ?? "").replace(/[\t\n\r]/g, "").trim();
            return safeHref(href) ? { href, title: (el as HTMLElement).getAttribute("title") } : false;
          },
        },
      ],
      toDOM: (m) => [
        "a",
        safeHref(m.attrs.href as string)
          ? { href: shownHref(m.attrs.href as string), title: m.attrs.title as string | null }
          : { title: m.attrs.title as string | null },
      ],
    })
    .addToEnd("strike", { parseDOM: [{ tag: "s" }, { tag: "del" }], toDOM: () => ["s", 0] }),
});

// ── reading ──
/** `$$` on a line of its own up to the next `$$` line (or `$$…$$` on one line): one block, not paragraphs. */
const md = MarkdownIt("default", { html: true, linkify: false, typographer: false });
const mathBlock: Parameters<typeof md.block.ruler.before>[2] = (state, start, end, silent) => {
  const at = state.bMarks[start] + state.tShift[start],
    first = state.src.slice(at, state.eMarks[start]);
  if (!first.startsWith("$$") || state.sCount[start] - state.blkIndent >= 4) return false;
  let next = start,
    content: string;
  if (/^\$\$.*\S.*\$\$\s*$/.test(first) && first.trim().length > 4) content = first.trim().slice(2, -2);
  else {
    if (first.trim() !== "$$") return false;
    for (next = start + 1; next < end; next++)
      if (state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]).trim() === "$$") break;
    if (next >= end) return false;
    content = state.getLines(start + 1, next, state.tShift[start], true).replace(/\n$/, "");
  }
  if (silent) return true;
  const tok = state.push("math_block", "", 0);
  tok.block = true;
  tok.content = content;
  tok.map = [start, next + 1];
  tok.markup = "$$";
  tok.info = next === start ? "line" : "";
  state.line = next + 1;
  return true;
};
md.block.ruler.before("fence", "math_block", mathBlock, { alt: ["paragraph", "reference", "blockquote", "list"] });
// markdown-it cuts a row longer than the head, so the grid, writing the table again, would lose those words: they go
// into the row's last cell, as in the source's table (pipeTable.ts)
md.core.ruler.after("block", "long_rows", (state) => {
  const lines = state.src.split("\n");
  state.tokens.forEach((t, i) => {
    if (t.type !== "tr_open" || state.tokens[i + 1].type !== "td_open") return;
    let end = i + 1;
    while (state.tokens[end].type !== "tr_close") end++;
    const n = (end - i - 1) / 3, // td_open, inline, td_close
      line = lines[t.map![0]].replace(/^[\s>]*/, ""); // a quote's marks
    if (cells(line).length > n) state.tokens[end - 2].content = cells(line, n)[n - 1];
  });
});

/** Inline text the serializer must not touch, kept whole: a wikilink or an embed, inline math, a backslash escape,
 *  and any [bracketed] text that isn't an inline link (a footnote [^1], a task box [ ], a reference link [a][b]). */
const LITERAL: [string, RegExp][] = [
  ["wiki", /^!?\[\[[^\]\n]*\]\]/],
  // no backtick inside: `$5 and \`x$\`` is a code span after a dollar, not math
  ["math", /^\$(?![\s$])(?:\\.|[^$\\\n`])+?(?<!\s)\$(?![\d$])/],
  ["break", /^\\\n[ \t]*/],
  ["escape", /^\\[!-/:-@[-`{-~]/],
];
/** Typed LaTeX as inline math's source, `$…$`, always read back as that math: trimmed, on one line, no backtick, its
 *  dollars escaped ("" when nothing is left). */
export function mathSrc(tex: string): string {
  const t = tex
    .replace(/[\r\n]+/g, " ")
    .replace(/`/g, "")
    .replace(/(^|[^\\])\$/g, "$1\\$")
    .replace(/(^|[^\\])\$/g, "$1\\$")
    .trim()
    .replace(/\\$/, "");
  return t ? `$${t}$` : "";
}
/** The end of the balanced [ … ] at `at` (nested brackets and escapes inside), or -1. */
function bracketEnd(src: string, at: number) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i + 1;
  }
  return -1;
}
md.inline.ruler.before("newline", "literal", (state, silent) => {
  const src = state.src,
    at = state.pos,
    c = src[at];
  const push = (kind: string, text: string) => {
    if (!silent) {
      const t = state.push("lit", "", 0);
      t.content = text;
      t.info = kind;
    }
    state.pos += text.length - (kind === "break" && text.startsWith(" ") ? 0 : 0);
    return true;
  };
  if (c === "\n") {
    // a line break, exactly as written: the spaces before it (two make it hard), the indent after it
    const sp = /( *)$/.exec(state.pending)![1];
    if (sp) state.pending = state.pending.slice(0, -sp.length);
    let end = at + 1;
    while (src[end] === " " || src[end] === "\t") end++;
    if (!silent) {
      const t = state.push("lit", "", 0);
      t.content = sp + src.slice(at, end);
      t.info = "break";
    }
    state.pos = end;
    return true;
  }
  if (c !== "[" && c !== "!" && c !== "$" && c !== "\\") return false;
  if (c === "$" && at > 0 && /[\\$]/.test(src[at - 1])) return false;
  const rest = src.slice(at);
  for (const [kind, re] of LITERAL) {
    const m = re.exec(rest);
    if (m) return push(kind, m[0]);
  }
  if (c === "[") {
    // bracketed text that isn't an inline link: a footnote [^1], a task box [ ], a reference link [a][b]
    let end = bracketEnd(src, at);
    if (end < 0 || src[end] === "(" || src[end] === ":") return false;
    if (src[end] === "[") {
      const e2 = bracketEnd(src, end);
      if (e2 > 0) end = e2;
    }
    return push("bracket", src.slice(at, end));
  }
  return false;
});

const parser = new MarkdownParser(schema, md, {
  blockquote: { block: "blockquote" },
  paragraph: { block: "paragraph" },
  list_item: { block: "list_item", getAttrs: (tok) => ({ number: tok.info || null }) },
  bullet_list: {
    block: "bullet_list",
    getAttrs: (tok, toks, i) => ({ tight: listIsTight(toks, i), bullet: tok.markup || "-" }),
  },
  ordered_list: {
    block: "ordered_list",
    getAttrs: (tok, toks, i) => ({
      order: +(tok.attrGet("start") ?? 1),
      tight: listIsTight(toks, i),
      delim: tok.markup || ".",
    }),
  },
  lit: { node: "lit", getAttrs: (tok) => ({ src: tok.content, kind: tok.info }) },
  table: { block: "table" },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: "table_row" },
  th: { block: "table_header", getAttrs: (tok) => ({ align: alignOf(String(tok.attrGet("style") ?? "")) }) },
  td: { block: "table_cell", getAttrs: (tok) => ({ align: alignOf(String(tok.attrGet("style") ?? "")) }) },
  heading: { block: "heading", getAttrs: (tok) => ({ level: +tok.tag.slice(1) }) },
  code_block: { block: "code_block", noCloseToken: true },
  fence: { block: "code_block", getAttrs: (tok) => ({ params: tok.info || "" }), noCloseToken: true },
  math_block: { block: "math_block", noCloseToken: true, getAttrs: (tok) => ({ line: tok.info === "line" }) },
  hr: { node: "horizontal_rule" },
  // the alt as plain text, all of it (an escape's character, not only up to the first escape)
  image: {
    node: "image",
    getAttrs: (tok) => ({
      src: tok.attrGet("src"),
      title: tok.attrGet("title") || null,
      alt:
        (tok.children ?? [])
          .map((c) =>
            c.type === "lit" && c.info === "escape" ? c.content.slice(1) : c.type === "softbreak" ? "\n" : c.content,
          )
          .join("") || null,
    }),
  },
  hardbreak: { node: "hard_break" },
  em: { mark: "em" },
  strong: { mark: "strong" },
  s: { mark: "strike" },
  link: { mark: "link", getAttrs: (tok) => ({ href: tok.attrGet("href"), title: tok.attrGet("title") || null }) },
  code_inline: { mark: "code", noCloseToken: true },
});
const alignOf = (style: string | null): Align =>
  (({ left: "l", center: "c", right: "r" }) as Record<string, Align>)[
    /text-align:\s*(\w+)/.exec(style ?? "")?.[1] ?? ""
  ] ?? "";
function listIsTight(toks: { type: string; hidden: boolean }[], i: number) {
  while (++i < toks.length) if (toks[i].type !== "list_item_open") return toks[i].hidden;
  return false;
}

/** Each untouched block's text, by the node it was read into: a node an edit replaced isn't here any more. */
const source = new WeakMap<Node, string>();
/** The text a block was read from, while it is untouched (null once edited, or for a block made in the editor). */
export const sourceOf = (n: Node) => source.get(n) ?? null;
/** A block's shape, to know it again when an undo brings it back as a new node. */
const shape = (n: Node) => JSON.stringify(n.toJSON());
/** The document's blocks as read, by shape: an undone edit gives the block's text back byte for byte (null when two
 *  blocks of one shape were written differently: the serializer's then). */
type Orig = Map<string, string | null>;
const original = (blocks: readonly Node[]): Orig => {
  const m: Orig = new Map();
  for (const b of blocks) {
    const k = shape(b),
      src = source.get(b)!;
    m.set(k, m.has(k) && m.get(k) !== src ? null : src);
  }
  return m;
};
/** `doc`'s blocks are written as `other` read them, where one says the same (mergeDoc.ts). */
export function learn(doc: Node, other: Node) {
  const orig = doc.attrs.orig as Orig | null;
  other.forEach((b) => {
    const src = source.get(b);
    if (src !== undefined) orig?.set(shape(b), src);
  });
}
const known = (n: Node, orig: Orig | null) => source.get(n) ?? orig?.get(shape(n)) ?? undefined;

/** One block's text as a node of the schema, or a raw block when the schema can't hold it (a table, HTML, …). */
function block(src: string, gap: string | null, kind: string, tail = ""): Node {
  // its own line ending: what its lines end with, else what ends it (a mixed file keeps each block's)
  const eol = /\r\n/.test(src)
    ? "\r\n"
    : /\n/.test(src)
      ? "\n"
      : /\r(?!\n)/.test(src)
        ? "\r"
        : (/\r\n|\n|\r/.exec(gap ?? tail)?.[0] ?? null);
  let n: Node | null = null,
    widths: number[] | null = null;
  if (kind === "table") {
    // its widths comment a table attribute
    const m = /(?:\r\n|\r|\n)([ \t]*<!-- table widths: [\w ]+ -->[ \t]*)$/.exec(src),
      w = m && TABLE_WIDTHS.exec(m[1].trim());
    if (m && w) {
      widths = w[1].split(" ").map((v) => +v || 0);
    }
  }
  if (kind !== "html_block" && kind !== "raw") {
    try {
      const d = parser.parse(
        widths ? src.replace(/(?:\r\n|\r|\n)[ \t]*<!-- table widths: [\w ]+ -->[ \t]*$/, "") : src,
      );
      // the parser's fallback when a node can't be built is an empty document: never take that for the block
      if (
        d.childCount === 1 &&
        !(d.firstChild!.type === schema.nodes.paragraph && !d.firstChild!.content.size && src.trim())
      ) {
        n = d.firstChild!;
        n.check();
      }
    } catch {
      n = null;
    }
  }
  if (n) n = asEmbed(n) ?? n;
  const made = n
    ? n.type.create(
        { ...n.attrs, ...(widths && n.type === schema.nodes.table ? { widths } : {}), gap, eol },
        n.content,
        n.marks,
      )
    : schema.nodes.raw.create({ src, gap, eol });
  source.set(made, src);
  return made;
}

/** A paragraph that is only an image or only a ![[…]]: an embed block. */
export function asEmbed(n: Node): Node | null {
  if (n.type !== schema.nodes.paragraph || n.childCount !== 1) return null;
  const c = n.firstChild!;
  if (c.type === schema.nodes.image && !c.marks.length)
    return schema.nodes.embed.create({
      wiki: false,
      target: c.attrs.src as string,
      alt: (c.attrs.alt as string) ?? "",
      title: c.attrs.title,
    });
  const m =
    c.type === schema.nodes.lit && wikiLink("", { bang: "!", start: true, end: true }).exec(c.attrs.src as string);
  return m
    ? schema.nodes.embed.create({
        wiki: true,
        target: m[2].trim(),
        part: (m[3] ?? "").slice(1).trim(),
        alt: m[4] ?? "",
      })
    : null;
}

/** A note's text as a document: its front matter, then its top-level blocks, each with the blank lines after it. */
export function parse(text: string): Node {
  const body = split(text).body,
    front = text.slice(0, text.length - body.length);
  // lines as markdown-it counts them: \r\n, a lone \r and \n all end one
  const lines: string[] = [],
    starts: number[] = [];
  for (const m of body.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    starts.push(m.index);
    lines.push(m[1]);
    if (!m[2]) break;
  }
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  const endOf = (line: number) => starts[line] + lines[line].length; // the end of a line, before its newline
  const blank = (line: number) => !lines[line].trim();
  // the top-level blocks, as markdown-it finds them, cut back to their last non-blank line
  const ranges: { a: number; b: number; kind: string }[] = [];
  for (const t of md.parse(body, {})) {
    if (t.level !== 0 || !t.map || t.nesting === -1) continue;
    let [a, b] = t.map;
    while (b > a && blank(b - 1)) b--;
    if (b > a) ranges.push({ a, b, kind: t.type.replace(/_open$/, "") });
  }
  ranges.sort((x, y) => x.a - y.a);
  // lines no block claims (a link reference definition, say) are raw blocks of their own: never lost in a gap
  const all: typeof ranges = [];
  let line = 0;
  const fill = (to: number) => {
    for (let i = line; i < to; i++) {
      if (blank(i)) continue;
      let j = i;
      while (j < to && !blank(j)) j++;
      all.push({ a: i, b: j, kind: "raw" });
      i = j;
    }
  };
  for (const r of ranges) {
    if (r.a < line) continue;
    // a table's widths comment, on the line right after it (its column widths): the table's own, not a block
    if (r.kind === "table" && r.b < lines.length && TABLE_WIDTHS.test(lines[r.b].trim())) r.b++;
    fill(r.a);
    all.push(r);
    line = r.b;
  }
  fill(lines.length);
  if (!all.length) {
    // nothing but blank lines: one empty paragraph holds the place, its text all in `lead`
    const p = schema.nodes.paragraph.create({ gap: "" });
    source.set(p, "");
    return schema.nodes.doc.create({ front, lead: body, tail: "", eol, orig: original([p]) }, p);
  }
  // what follows the last block is the file's tail: the document's, so a block added after it still gets a blank line
  const children = all.map((r, k) => {
    const from = starts[r.a],
      to = endOf(r.b - 1),
      last = k + 1 === all.length,
      next = last ? body.length : starts[all[k + 1].a];
    return block(body.slice(from, to), last ? null : body.slice(to, next), r.kind, last ? body.slice(to) : "");
  });
  const lastTo = endOf(all[all.length - 1].b - 1);
  return schema.nodes.doc.create(
    { front, lead: body.slice(0, starts[all[0].a]), tail: body.slice(lastTo), eol, orig: original(children) },
    children,
  );
}

// ── writing ──
/** In a tight list, a block inside an item follows the line before it, as it was written (no blank line). */
const tightIn = (state: MarkdownSerializerState) => {
  const st = state as unknown as { inTightList: boolean; flushClose(size: number): void };
  if (st.inTightList) st.flushClose(1);
};
const serializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    paragraph(state, node) {
      tightIn(state);
      state.renderInline(node);
      state.closeBlock(node);
    },
    code_block(state, node, parent, index) {
      tightIn(state);
      defaultMarkdownSerializer.nodes.code_block(state, node, parent, index);
    },
    math_block(state, node) {
      // `$$…$$` on one line stays on one line
      tightIn(state);
      if (node.attrs.line) state.write(`$$${node.textContent}$$`);
      else {
        state.write("$$\n");
        state.text(node.textContent, false);
        state.ensureNewLine();
        state.write("$$");
      }
      state.closeBlock(node);
    },
    raw(state, node) {
      state.text(node.attrs.src as string, false);
      state.closeBlock(node);
    },
    // a table: Malachite's own pipe table (pipeTable.ts), its columns padded to line up
    table(state, node) {
      const lines = formatTable(tableOf(node)).split("\n");
      lines.forEach((l, i) => {
        if (i) state.ensureNewLine();
        state.write(l);
      });
      state.closeBlock(node);
    },
    embed(state, node) {
      const a = node.attrs as { wiki: boolean; target: string; part: string; alt: string; title: string | null };
      // a caption's brackets and a title's quotes escaped, so what was typed reads back as typed
      // a wikilink can't escape a ] (Obsidian's reader ends it there): a wiki alt's ] is left out
      const alt = a.alt.replace(/[\\[\]]/g, "\\$&"),
        title = a.title?.replace(/[\\"]/g, "\\$&"),
        walt = a.alt.replace(/\]/g, "");
      state.write(
        a.wiki
          ? `![[${a.target}${a.part ? `#${a.part}` : ""}${walt ? `|${walt}` : ""}]]`
          : `![${alt}](${a.target}${title ? ` "${title}"` : ""})`,
      );
      state.closeBlock(node);
    },
    lit(state, node, parent, index) {
      // a line break at a paragraph's edge (Enter right at one) breaks nothing: written, it would be a stray backslash
      if (node.attrs.kind === "break" && (index === 0 || index === parent.childCount - 1)) return;
      // a line break: up to its newline, then the indent, so a quote's or a list's prefix goes in between
      const src = node.attrs.src as string,
        nl = src.lastIndexOf("\n");
      if (nl < 0) {
        // a to-do's box opening its line is followed by a space: `- [ ]x` is no to-do to any other reader (QA M7)
        const next = parent.maybeChild(index + 1);
        const spaced = index === 0 && /^\[[ xX]\]$/.test(src) && next && !(next.isText && /^\s/.test(next.text!));
        state.write(spaced ? `${src} ` : src);
        return;
      }
      state.write(src.slice(0, nl + 1));
      state.write(src.slice(nl + 1));
    },
    bullet_list(state, node) {
      state.renderList(node, "  ", () => `${node.attrs.bullet as string} `);
    },
    ordered_list(state, node) {
      // each item keeps its number (1. 1. 1. stays, 8. 9. 10. isn't padded); a new item counts on from the one before,
      // or repeats it when the list repeats its numbers
      // the list's pattern, from the numbers it was written with: counting (7. 8. 9.: a new item continues it, the
      // ones after it count on), repeating (1. 1. 1.), or neither (each keeps its own, a new one counts on)
      const raw = node.content.content.map((it) => it.attrs.number as string | null),
        written = raw.filter((x) => x !== null);
      const same = written.length > 1 && written.every((x) => x === written[0]); // the list repeats its number (1. 1. 1.)
      // an item that repeats the one before it (copied, or split with its number) in a list that doesn't repeat: it counts on
      const own = raw.map((x, i) => (i > 0 && !same && x !== null && x === raw[i - 1] ? null : x)),
        known = own.filter((x): x is string => x !== null).map(Number);
      const start = known.length
        ? own[0] !== null
          ? +own[0]!
          : ((node.attrs.order as number) ?? 1)
        : ((node.attrs.order as number) ?? 1);
      const counting = known.length > 0 && known.every((x, i) => i === 0 || x === known[i - 1] + 1);
      const repeating = known.length > 1 && known.every((x) => x === known[0]);
      const nums: number[] = [];
      node.forEach((_, __, i) =>
        nums.push(
          repeating ? known[0] : counting ? start + i : own[i] !== null ? +own[i]! : i ? nums[i - 1] + 1 : start,
        ),
      );
      const label = (i: number) => `${nums[i]}${node.attrs.delim as string} `;
      state.renderList(node, " ".repeat(label(0).length), label);
    },
  },
  {
    ...defaultMarkdownSerializer.marks,
    // a link's target with whitespace in it (a space, a newline) written encoded: one link, one paragraph, read back
    link: {
      ...defaultMarkdownSerializer.marks.link,
      close: (state, mark, parent, index) =>
        (defaultMarkdownSerializer.marks.link.close as (...a: unknown[]) => string)(
          state,
          mark.type.create({
            ...mark.attrs,
            href: (mark.attrs.href as string).replace(/\s/g, (c) => encodeURIComponent(c)),
          }),
          parent,
          index,
        ),
    },
    strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
  },
);

/** Text is written as it was read: a character that stands unescaped in a text node didn't make syntax where it was
 *  written (an escaped one is a `lit`), so escaping it would change bytes the user didn't touch. Only what would turn
 *  a line into a block (# - + * > 1. at its start) is escaped: that text can only have been typed in the editor. */
/** A < that starts raw HTML where CommonMark reads it (an open or closing tag, a comment, <?…, <!X, CDATA): a<b doesn't. */
const TAG_START =
  /<(?=[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|\/[A-Za-z][A-Za-z0-9-]*\s*>|!--|\?|![A-Za-z]|!\[CDATA\[)/g;
class Writer extends MarkdownSerializerState {
  declare delim: string;
  declare out: string;
  cell = false;
  esc(str: string, startOfLine = false) {
    // a typed tag (<b>, </i>, <!--) anywhere is text, not HTML: written \<, it reads back as the < it shows
    const s = str.replace(TAG_START, "\\<");
    if (this.cell) return s; // a table cell's text starts no block: # or 1. there is just text
    const lineStart = startOfLine || this.out === this.delim || this.out.endsWith("\n" + this.delim);
    return lineStart ? escLine(s, startOfLine) : s;
  }
}
const BLOCK_TAGS =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
/** Text at a line's start that Markdown would read as a block start, escaped: at a block's start every CommonMark
 *  block start (and $$), after a line break those that can interrupt a paragraph. Leading spaces go: a paragraph
 *  can't hold them, and four would make code. */
function escLine(str: string, blockStart: boolean) {
  str = str.replace(/^[ \t]+/, "");
  const html = new RegExp(
    `^<(?:script|pre|style|textarea|!--|\\?|![A-Za-z]|!\\[CDATA\\[|/?(?:${BLOCK_TAGS})(?:[\\s/>]|$))${blockStart ? "|^<[A-Za-z/]" : ""}`,
    "i",
  );
  if (
    /^#{1,6}(?=[ \t]|$)/.test(str) ||
    /^>/.test(str) ||
    /^(`{3,}|~{3,})/.test(str) ||
    /^\$\$/.test(str) ||
    html.test(str) ||
    /^[-+*](?=[ \t]|$)/.test(str) ||
    /^(=+|-+)[ \t]*$/.test(str) ||
    /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(str) ||
    (blockStart && /^\[[^\]]+\]:/.test(str))
  )
    return "\\" + str;
  const ol = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(str);
  if (ol && (blockStart || ol[1] === "1")) return `${ol[1]}\\${str.slice(ol[1].length)}`;
  return str;
}
// the state's constructor and `out` are prosemirror-markdown's internals (MarkdownSerializer.serialize uses them)
const State = Writer as unknown as new (
  nodes: unknown,
  marks: unknown,
  options: unknown,
) => { renderContent(n: Node): void; renderInline(n: Node): void; out: string };
/** A cell's inline content as Markdown, on one line. */
const inline = (cell: Node) => {
  const w = new State(serializer.nodes, serializer.marks, serializer.options);
  (w as unknown as Writer).cell = true;
  w.renderInline(cell);
  return w.out.replace(/\n/g, " ").trim();
};
const write = (n: Node) => {
  const w = new State(serializer.nodes, serializer.marks, serializer.options);
  w.renderContent(schema.nodes.doc.create(null, n));
  return w.out;
};

/** One block's Markdown: its own text while untouched, else the serializer's, in the file's line ending. */
export function blockText(n: Node, eol = "\n", orig: Orig | null = null): string {
  const kept = known(n, orig);
  if (kept !== undefined) return kept;
  return write(n.type.create({ ...n.attrs, gap: null }, n.content, n.marks))
    .replace(/\n+$/, "")
    .replace(/\n/g, (n.attrs.eol as string | null) ?? eol);
}

/** The document as the note's text: untouched blocks byte for byte, edited ones written again, the gaps kept. */
export function serialize(doc: Node): string {
  let out = (doc.attrs.front as string) + (doc.attrs.lead as string);
  const eol = doc.attrs.eol as string,
    orig = doc.attrs.orig as Orig | null;
  // an empty paragraph made in the editor (a finished list, Enter on an empty line) has no Markdown: nothing is written
  // a draft embed (a diagram not drawn yet) writes nothing either
  const blocks = doc.content.content.filter(
    (n) =>
      !(
        doc.childCount > 1 &&
        ((n.type === schema.nodes.paragraph && !n.content.size && known(n, orig) === undefined) ||
          (n.type === schema.nodes.embed && n.attrs.draft))
      ),
  );
  blocks.forEach((n, i) => {
    const own = (n.attrs.eol as string | null) ?? eol,
      next = blocks[i + 1];
    let gap = (n.attrs.gap as string | null) ?? own + own;
    // a separator made in the editor (or a --- moved under text) has an empty line before it: `text` and `---` on
    // lines of their own would make the text a heading
    if (next?.type === schema.nodes.horizontal_rule && !BLANK.test(gap) && underlines(next, n, orig)) gap = own + own;
    out += blockText(n, eol, orig) + (i === blocks.length - 1 ? ((doc.attrs.tail as string | null) ?? own) : gap);
  });
  // a note that opens with a `---` line and has another later is read as front matter (frontmatter.ts): a separator
  // first in the note is written `***` then, which is the same separator, so what follows it stays the note's text
  if (!doc.attrs.front && /^---(?:\r\n|\r|\n)/.test(out) && split(out).body !== out) out = `***${out.slice(3)}`;
  return out;
}
/** A gap of whole empty lines (what keeps two blocks apart): two line endings with nothing but spaces between. */
const BLANK = /(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)/;
/** Whether a separator `hr` after `prev` must have an empty line before it: one made here (its text is the serializer's,
 *  `---`), or a `---` under a paragraph (read as the paragraph's underline, a heading). One as read from a file, under
 *  anything else, is left as it was written. */
const underlines = (hr: Node, prev: Node, orig: Orig | null) => {
  const src = known(hr, orig);
  return src === undefined || (prev.type === schema.nodes.paragraph && /^-+[ \t]*$/.test(src));
};

// ── a table as pipeTable.ts's model (the grid and its toolbar edit that), and back ──
/** The table node's grid: its cells' Markdown, its columns' alignment and widths; no header when the header is blank. */
export function tableOf(node: Node): Table {
  const rows: string[][] = [],
    align: Align[] = [];
  node.forEach((row) => {
    const r: string[] = [];
    row.forEach((cell) => {
      r.push(inline(cell));
      if (rows.length === 0) align.push(cell.attrs.align as Align);
    });
    rows.push(r);
  });
  // a ragged table (pasted HTML, another app's file): every row as long as the longest, no cell dropped
  const n = Math.max(0, ...rows.map((r) => r.length)),
    pad = (r: string[]) => [...r, ...Array(Math.max(0, n - r.length)).fill("")];
  const head = pad(rows[0] ?? []),
    w = (node.attrs.widths as number[] | null) ?? [];
  while (align.length < n) align.push("");
  return {
    head,
    rows: rows.slice(1).map(pad),
    align,
    width: head.map((_, c) => w[c] ?? 0),
    header: head.some(Boolean),
  };
}
/** A grid made a table node again, as its text reads (formatTable's): written back byte for byte. */
export function tableNode(t: Table, attrs?: Record<string, unknown>): Node {
  const n = parse(formatTable(t)).firstChild!,
    src = sourceOf(n);
  const made = n.type.create({ ...n.attrs, gap: attrs?.gap ?? null, eol: attrs?.eol ?? null }, n.content, n.marks);
  if (src !== null) source.set(made, src);
  return made;
}

// ── the clipboard: Markdown as text/plain, both ways ──
/** What marks a copy as this page's own (its HTML says data-malachite-copy="<this>"): unguessable, so no one else's
 *  HTML can claim to be ours and have its text/plain read as our Markdown. */
export const COPY_NONCE =
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Math.random()}${Date.now()}`;
export const isOwnCopy = (html: string) => html.includes(`data-malachite-copy="${COPY_NONCE}"`);
/** A copied slice as Markdown: whole untouched blocks byte for byte, a part of one written by the serializer. */
export function sliceText(content: Fragment): string {
  const blocks = content.firstChild?.isInline ? Fragment.from(schema.nodes.paragraph.create(null, content)) : content; // a part of one line
  try {
    return serialize(schema.nodes.doc.create(null, blocks)).replace(/\r?\n$/, "");
  } catch {
    return content.textBetween(0, content.size, "\n\n", "\ufffc");
  } // a slice that isn't whole blocks (list items)
}
/** HTML that says more than its text does: headings, lists, links, emphasis, a table, a picture, code. */
const STRUCTURE =
  /<(?:h[1-6]|[uo]l|li|blockquote|table|img|a|strong|b|em|i|del|s|strike|sub|sup|hr|input|code|details|dl)[\s/>]/i;
/** Lines that open with Markdown (a heading, a list item, a quote, a fence, a table row, a rule), or Markdown inside
 *  a line (bold, a code span, a link, a [[link]]): prose with none of them is left to the HTML that came with it. */
const MARKDOWN =
  /^ {0,3}(?:#{1,6}[ \t]+\S|[-*+][ \t]+\S|\d{1,9}[.)][ \t]+\S|>[ \t]?\S|```|~~~|\|.+\|[ \t]*$|[-*_]{3,}[ \t]*$)|\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|\[\[[^\]\n]+\]\]/m;
/** Whether a paste that brings HTML as well as text is Markdown as text: another app's copy of Markdown source (a code
 *  editor's coloured lines, a terminal's or a text page's `<pre>`, a chat's plain `<p>`s) carries HTML that only
 *  styles its characters, so the text, written as Markdown, is what was copied. HTML with a structure of its own (a
 *  heading, a list, a link, emphasis, code) is a rendered copy and is read as HTML. `mode`: the language a code editor
 *  says the text is in, when it says (VS Code's `vscode-editor-data`): another language's code is not Markdown. */
export const pastedMarkdown = (html: string, text: string, mode = ""): boolean =>
  !!html && !STRUCTURE.test(html) && MARKDOWN.test(text) && (!mode || mode === "markdown" || mode === "plaintext");
/** Whole blocks as Markdown, each with the blank lines it had after it. */
export function blocksText(blocks: readonly Node[]): string {
  return blocks
    .map((n, i) => blockText(n) + (i < blocks.length - 1 ? ((n.attrs.gap as string | null) ?? "\n\n") : ""))
    .join("");
}
/** Pasted Markdown as a slice: its blocks, a paragraph at either end merged into the line the caret is on. `own`: this
 *  page's own copy, its blocks kept byte for byte; anyone else's text is written afresh (a tag escaped, \<), its raw
 *  HTML made text, so the file holds no HTML or unsafe link another reader of it would run. */
export function textSlice(text: string, own = false): Slice {
  // a link to anything but the web, mail or a path ([x](javascript:…), <javascript:…>) pasted: its words only, as
  // other readers of the file would make it a link
  // (a destination may hold balanced parentheses, or be in <>; a title may follow it)
  // the href as a reader takes it: entities and escapes decoded (&#106;avascript: is javascript:); a picture too
  const safe = (href: string) => safeHref(md.utils.unescapeAll(href.replace(/^<|>$/g, "")));
  text = text
    .replace(
      /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g,
      (all, _bang: string, words: string, href: string) => (safe(href) ? all : words),
    )
    .replace(/<([a-z][a-z\d+.-]*:[^>\s]*)>/gi, (all, href: string) => (safe(href) ? all : href.replace(/^[^:]*:/, "")));
  const doc = parse(text),
    P = schema.nodes.paragraph;
  let content = doc.content;
  if (!own) {
    const blocks: Node[] = [];
    content.forEach((n) => {
      // raw HTML (a <script>, an <img onerror>): its lines as text, which is written escaped
      if (n.type === schema.nodes.raw && /<[A-Za-z!/?]/.test(n.attrs.src as string))
        for (const line of (n.attrs.src as string).split(/\r?\n|\r/)) {
          if (line.trim()) blocks.push(P.create(null, schema.text(line.trim())));
        }
      else blocks.push(n.copy(n.content)); // a new node: no source of its own, so it is written by the serializer
    });
    content = Fragment.fromArray(blocks);
  }
  // a merged end keeps the spaces around the words (" and [[b]]" typed after "a."), which Markdown drops from a paragraph
  const lead = /^[ \t]+/.exec(text)?.[0],
    trail = /[ \t]+$/.exec(text)?.[0];
  const pad = (n: Node, before?: string, after?: string) =>
    n.copy(
      Fragment.from(before ? schema.text(before) : [])
        .append(n.content)
        .append(Fragment.from(after ? schema.text(after) : [])),
    );
  if (content.firstChild?.type === P && lead) content = content.replaceChild(0, pad(content.firstChild, lead));
  if (content.lastChild?.type === P && trail)
    content = content.replaceChild(content.childCount - 1, pad(content.lastChild, undefined, trail));
  return new Slice(content, content.firstChild?.type === P ? 1 : 0, content.lastChild?.type === P ? 1 : 0);
}
