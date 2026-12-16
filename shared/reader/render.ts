// One renderer for a note: its Markdown to HTML, the same in the page and in Node (Malachite reader's pages, the site
// export: the build bundles it for Node into dist/). `marked`, plus wikilinks (`[[note]]`, `[[note|text]]`), embeds
// (`![[file]]`, `![](file)`), math (`$…$`, `$$…$$`, the kit's KaTeX, as Blocks draws it) and callouts. Every embed
// has a static form (embeds.ts) drawn from what the hub gives. A note is someone's text, maybe from a cloned hub: raw
// HTML is shown as text and a link may only go to http(s), mailto or inside the hub, or into another guide (`pb:`,
// made a web link by guides.ts) (ARCHITECTURE.md rule 10).
import { INLINE_MATH, loadMath, mathHtml } from "@paperboatlab/ui";
import { mediaOf } from "@paperboatlab/ui/files";
import { Marked, type Tokens } from "marked";
import { LANGS } from "../langs.ts";
import { highlight, highlightLang } from "./highlight.ts";
import { roleHtml, type Role } from "./roles.ts";
import { startable } from "../starters.ts";
import { wikiLink } from "../wikilink.ts";
import { calloutKind } from "./callouts.ts";
import {
  cellHtml,
  embedHtml,
  esc,
  fileLink,
  icon,
  pictureHtml,
  rawSrc,
  type ReaderHub,
  type Resolve,
} from "./embeds.ts";
import { guideBase, guideLink, guideUrl, isGuideHref, PLATFORM } from "./guides.ts";
import { createPath, decoded, dirOf, normal } from "./paths.ts";
import { slug } from "./slug.ts";
import { REFERENCE_KINDS, type ReferenceKind, readReference, referenceHtml, referenceOf } from "./reference.ts";

export { EMBED_MAX, icon, type ReaderHub, type Resolve } from "./embeds.ts";

/** KaTeX, loaded: until it resolves, math is drawn as its TeX. Await it once before the first page in Node. */
export const ready = (): Promise<unknown> => loadMath();

/** The files an embed draws as a card of its own (a flow, a note, a CSV, a Modelica file, a run card), from
 *  `![[x]]` or `![](x)` alike. */
const CARD = /\.(ps[fst]|md|csv|mo|jl|py)$/i;
type Wiki = Tokens.Generic & { embed: boolean; target: string; part: string; label: string };
type Math = Tokens.Generic & { tex: string };
const INLINE = new RegExp(`^${INLINE_MATH.source}`);

export type RenderOptions = {
  /** A link to a file not written yet offers to create it (`data-wl` to where Create makes it); never in an example
   *  or the reader. */
  create?: boolean;
  /** A note shown inside another (an embed): a picture still shows, any other embed is a link. */
  flat?: boolean;
};

/** The renderer for the note at hub path `here`, with what the page knows of the hub (only `resolve` is needed). */
export function renderer(hubOrResolve: ReaderHub | Resolve, here: string, o: RenderOptions = {}) {
  const hub: ReaderHub = typeof hubOrResolve === "function" ? { resolve: hubOrResolve } : hubOrResolve;
  const { create = false, flat = false } = o;
  const resolve = (l: string) => hub.resolve(l, here);
  const dir = dirOf(here);
  const src = hub.src ?? rawSrc;
  const miss = (target: string, kind: "link" | "embed" | "guide" | "reference", why?: string) =>
    hub.miss?.({ from: here, target, kind, ...(why ? { why } : {}) });
  // a file a link names that isn't written yet: Create makes it at `to` when it is one Malachite starts
  const can = (to: string) => create && !!startable(to);
  const missCard = (to: string, label: string) =>
    can(to)
      ? `<span class="embed-card miss" data-wl="${esc(to)}" title="Create ${esc(to)}"><b>${esc(label)}</b><small>not written yet · click to create ${esc(to)}</small></span>`
      : `<span class="embed-card miss"><b>${esc(label)}</b><small>not written yet</small></span>`;
  const missLink = (to: string, text: string) =>
    `<a class="wl miss" data-wl="${esc(to)}" title="${can(to) ? `Not written yet: click to create ${esc(to)}` : "Not written yet"}">${text}</a>`;
  // an embedded note's text: its own embeds are links (no note in a note in a note)
  const nested = (md: string, at: string) => renderer(hub, at, { flat: true })(md);
  /** An embed of hub file `p`: in a flat note, a picture or a link; else its static form. */
  const embed = (p: string, part: string, alt: string, label: string) =>
    flat
      ? mediaOf(p) === "image"
        ? pictureHtml(hub, p, alt)
        : fileLink(hub, p, esc(label))
      : embedHtml(hub, p, part, alt, nested);
  /** The platform guide's page `id` ("" its start) for a reference block's line on the shared entries: this hub's own
   *  page when it is the platform's, else the guide's address in this build; null when there is none (text). */
  const platformAt = (id: string): string | null => {
    if (id && (hub.platform || hub.own === PLATFORM)) {
      const p = resolve(`${id}.md`),
        h = p && hub.href?.(p);
      if (h) return h;
    }
    const base = guideBase(PLATFORM, hub.guides);
    return base === null ? null : base + (id ? `${id}.html` : "");
  };
  /** A reference block's tables or sections; a nudge, and the check told, when its file can't be read as its kind. */
  const reference = (kind: string, file: string, info: string) => {
    const f = REFERENCE_KINDS.includes(kind as ReferenceKind) ? hub.file?.(file) : undefined;
    const d =
      f?.text === undefined
        ? readReference(kind, file, "", f ? `${file} can't be read` : `${file}: no such file in the hub`)
        : readReference(kind, file, f.text);
    if ("why" in d) {
      miss(info.trim(), "reference", d.why);
      return `<div class="nudge" role="status">${icon("warning")}<span>Can't show <code>${esc(info.trim())}</code>: ${esc(d.why)}.</span></div>\n`;
    }
    return referenceHtml(d, { help: hub.help, platformAt, kit: !!hub.platform });
  };
  /** The note a toctree line names that the hub hides (reader.toml), so neither its title nor its name is printed. */
  const hiddenLine = (raw: string) => {
    const w = wikiLink("", { bang: "", start: true, end: true }).exec(raw.trim());
    const p = w && resolve(w[2].trim());
    return !!p && !!hub.hidden?.(p);
  };
  /** A `toctree` block as the list of its notes' titles, each a link; the heading above it (a group's caption) is the
   *  note's own. A line that names no note is the check's, not drawn; one that names a hidden note is passed over. */
  const toctree = (text: string) => {
    const items = text.split("\n").flatMap((raw) => {
      const w = wikiLink("", { bang: "", start: true, end: true }).exec(raw.trim());
      const p = w && resolve(w[2].trim());
      if (!w || !p || hiddenLine(raw)) return [];
      const label = (w[4] ?? "").trim() || hub.title?.(p) || p.replace(/\.md$/i, "");
      return [`<li>${fileLink(hub, p, esc(label))}</li>`];
    });
    return items.length ? `<ul class="toctree">\n${items.join("\n")}\n</ul>\n` : "";
  };
  const m = new Marked({ gfm: true });
  m.use({
    extensions: [
      {
        name: "mathBlock",
        level: "block",
        start: (src: string) => src.match(/^\$\$/m)?.index,
        tokenizer(src: string) {
          const x = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
          if (x) return { type: "mathBlock", raw: x[0], tex: x[1].trim() } as Math;
        },
        renderer: (t) => `<div class="math-block">${mathHtml((t as Math).tex, true)}</div>`,
      },
      {
        // `{kbd}`Ctrl Shift Enter``: each key a pill, joined by +; `{menu}`Edit > Undo``: the items with › between them
        // (malachite#441). Plain inline code is never read as either.
        name: "role",
        level: "inline",
        start: (src: string) => src.match(/\{(?:kbd|menu)\}`/)?.index,
        tokenizer(src: string) {
          const x = /^\{(kbd|menu)\}(`+)(?!`)([\s\S]*?[^`])\2(?!`)/.exec(src);
          if (x) return { type: "role", raw: x[0], role: x[1], words: x[3].trim() } as Role;
        },
        renderer: (t) => roleHtml((t as Role).role, (t as Role).words),
      },
      {
        name: "math",
        level: "inline",
        start: (src: string) => src.match(/(?<![\\$])\$(?![\s$])/)?.index,
        tokenizer(src: string) {
          const x = INLINE.exec(src);
          if (x) return { type: "math", raw: x[0], tex: x[1] } as Math;
        },
        renderer: (t) => mathHtml((t as Math).tex),
      },
      {
        name: "wiki",
        level: "inline",
        start: (src: string) => src.match(/!?\[\[/)?.index,
        tokenizer(src: string) {
          const x = wikiLink("", { start: true, empty: true }).exec(src);
          // `#part`: a heading, a flow's group; a link names it in its text (`x.psf › Spin`), an embed draws only it.
          // `[[#Ports]]`, with no target, is a link to a heading of this page; an embed with none is as written
          if (!x) return;
          const part = (x[3] ?? "").slice(1).trim();
          if (!x[2].trim() && (!part || x[1])) return;
          return {
            type: "wiki",
            raw: x[0],
            embed: x[1] === "!",
            target: x[2].trim(),
            part,
            label: (x[4] ?? (part ? (x[2].trim() ? `${x[2].trim()} › ${part}` : part) : x[2])).trim(),
          } as Wiki;
        },
        renderer(t) {
          const { embed: isEmbed, target, part, label } = t as Wiki;
          if (!target) return fileLink(hub, here, esc(label), "wl", slug(part));
          const p = resolve(target);
          if (!p) {
            miss(target, isEmbed ? "embed" : "link");
            const to = createPath(target, true, here);
            if (isEmbed) return missCard(to, target);
            return missLink(can(to) ? to : target, esc(label));
          }
          if (isEmbed) return embed(p, part, label === target ? "" : label, label);
          // a note's heading (`[[page#Heading]]`, or its id): the page at that heading, and the export checks it
          return fileLink(hub, p, esc(label), "wl", part && /\.md$/i.test(p) ? slug(part) : undefined);
        },
      },
    ],
    renderer: {
      // a table's widths comment (pipeTable.ts) is not shown; any other HTML shows as text
      html: (t: Tokens.HTML | Tokens.Tag) => (/^<!-- table widths: [\w ]+ -->\s*$/.test(t.text) ? "" : esc(t.text)),
      // an embed's card is a block: a line that is only an embed is the card, not a paragraph round it, and a line
      // with one among its words is a block too (a <div> can't sit in a <p>: a browser would cut the <p> there)
      paragraph(t: Tokens.Paragraph) {
        const inner = this.parser.parseInline(t.tokens);
        if (!inner.includes("<div")) return false;
        return t.tokens.filter((x) => !(x.type === "text" && !x.raw.trim())).length === 1
          ? `${inner}\n`
          : `<div class="para">${inner}</div>\n`;
      },
      // a cell (a fenced block in a runtime's language): its code and its saved output, no Run; a `reference` block:
      // the app's keys, commands, settings or messages from its export file (reference.ts), where the hub gives files (not
      // the editor's embedded notes: there it stays code, as in Blocks)
      code(t: Tokens.Code) {
        if (/^toctree$/i.test((t.lang ?? "").trim())) {
          if (!flat && hub.title) return toctree(t.text);
          // in an embedded note it stays code, without the lines that name a hidden note
          if (hub.hidden) {
            t.text = t.text
              .split("\n")
              .filter((l) => !hiddenLine(l))
              .join("\n");
            if (!t.text.trim()) return "";
          }
        }
        const ref = referenceOf(t.lang);
        if (ref && !flat && hub.file) return reference(ref.kind, ref.file, t.lang ?? "");
        const lang = LANGS[(t.lang ?? "").trim().split(/\s/)[0].toLowerCase()];
        if (flat) return false;
        if (lang) return cellHtml(hub, lang, t.text);
        // any other language the page can colour: an example (malachite#436); the rest stays as the Markdown makes it
        const known = highlightLang(t.lang);
        if (!known) return false;
        return `<pre class="code example"><code class="language-${esc(known)}">${highlight(known, t.text)}</code></pre>\n`;
      },
      // an Obsidian callout (`> [!tip]+ Title`): its kind's icon and colour (callouts.ts); `+` or `-` makes it
      // fold (a <details>, open or closed), its title the key
      blockquote(t: Tokens.Blockquote) {
        const c = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*)(?:\n|$)/.exec(t.text);
        if (!c) return false;
        const type = c[1].toLowerCase(),
          k = calloutKind(type),
          fold = c[2];
        const title = m.parseInline(c[3].trim() || type[0].toUpperCase() + type.slice(1), { async: false });
        const body = t.text.slice(c[0].length).trim()
          ? `<div class="callout-body">${m.parse(t.text.slice(c[0].length), { async: false })}</div>`
          : "";
        const head = `${icon(k.icon, "callout-icon")}<span>${title}</span>`;
        const attrs = `class="callout ${k.role}" data-callout="${esc(k.kind)}"`;
        return fold
          ? `<details ${attrs}${fold === "+" ? " open" : ""}><summary class="callout-title">${head}${icon("chevron-right", "callout-fold")}</summary>${body}</details>`
          : `<div ${attrs}><div class="callout-title">${head}</div>${body}</div>`;
      },
      link(t: Tokens.Link) {
        const text = this.parser.parseInline(t.tokens);
        if (/^(https?:|mailto:)/i.test(t.href))
          return `<a href="${esc(t.href)}" target="_blank" rel="noreferrer">${text}</a>`;
        if (isGuideHref(t.href)) {
          // the hub's own guide: a link to its page here (the export's check looks at it as at any link)
          const l = guideLink(t.href);
          if (l && (hub.platform ? PLATFORM : hub.own) === l.guide) {
            const at = resolve(`${l.page || "index"}.md`);
            if (!at) {
              miss(t.href, "link");
              return text;
            }
            return fileLink(hub, l.heading ? `${at}#${l.heading}` : at, text);
          }
          // another guide's page: a web link, as this build places that guide; the export's check looks at it. With
          // no address for it (a released build not told where the guide is) the link is its text.
          miss(t.href, "guide");
          const url = l && guideUrl(l, hub.guides);
          return url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">${text}</a>` : text;
        }
        if (/^[a-z][\w+.-]*:/i.test(t.href)) return text; // javascript:, file:, …: not a link here
        // `[x](#ports)`: a heading of this page
        if (t.href.startsWith("#")) return fileLink(hub, here, text, "wl", decoded(t.href.slice(1)) || undefined);
        const to = normal(decoded(dir + t.href));
        const file = t.href.replace(/[#?].*$/s, ""); // a heading or a query after the file: the file is checked
        const at = file ? resolve(normal(decoded(dir + file))) : undefined;
        if (file && !at) miss(t.href, "link");
        if (startable(to) && !resolve(to)) return missLink(to, text);
        // the file resolved, with its #heading (or query) kept after it
        return fileLink(hub, resolve(to) ?? (at ? at + t.href.slice(file.length) : decoded(dir + t.href)), text);
      },
      image(t: Tokens.Image) {
        if (/^https?:/i.test(t.href)) return `<img src="${esc(t.href)}" alt="${esc(t.text)}">`;
        if (/^[a-z][\w+.-]*:/i.test(t.href)) return esc(t.text);
        const p = normal(decoded(dir + t.href));
        const found = resolve(p);
        if (!found) miss(t.href, "embed");
        if (startable(p) && !found) return missCard(p, t.text || p); // a diagram not drawn yet
        if (flat || !(CARD.test(p) || mediaOf(p)))
          return found === p && mediaOf(p) === "image"
            ? pictureHtml(hub, p, t.text)
            : `<img src="${esc(src(p))}" alt="${esc(t.text)}">`;
        return embedHtml(hub, found ?? p, "", t.text, nested); // as Blocks draws ![](x.csv)
      },
    },
  });
  return Object.assign((md: string) => m.parse(md, { async: false }) as string, {
    /** A line's Markdown (a table's cell, say). */
    inline: (md: string) => m.parseInline(md, { async: false }) as string,
  });
}

/** A note's body as HTML (its front matter left out by the caller): `renderer(hub, here, o)(body)`. */
export const renderNote = (hub: ReaderHub, here: string, body: string, o: RenderOptions = {}) =>
  renderer(hub, here, o)(body);
