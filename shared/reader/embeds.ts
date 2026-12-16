// Every embed's static form: what `![[file]]` shows in a page made without the browser's cards (Malachite reader, the
// site export), from what the hub gives (`ReaderHub`). A cell is its code and its saved output, with no Run; a picture,
// a video or a sound is the file; a flow is the kit's FlowPreview as SVG; a CSV its plot as SVG (else its first rows);
// a Modelica file what it declares; a note or its section its text; a quick diagram its .diagram.svg. Nothing here
// trusts the file: every name and text is escaped, and a runtime's HTML output shows as its text (ARCHITECTURE.md
// rule 10). The page's own cards (EmbedCards.tsx, FlowCard.tsx, Note.tsx) draw the same with their keys.
import { ICONS, type IconName } from "@paperboatlab/ui";
import { fileIconFor, mediaOf } from "@paperboatlab/ui/files";
import { expandKey } from "@paperboatlab/ui/reader";
import { flowPreviewSvg } from "@paperboatlab/ui/flowpreview";
import { graphProblem, parseFlow, parsePss, type FlowFile, type FlowFileGraph } from "@paperboatlab/ui/flowfile";
import { baseName } from "@paperboatlab/ui/workspace";
import { cardState } from "../cells.ts";
import { split } from "../frontmatter.ts";
import type { Cell, Output, Run, StationInfo } from "../types.ts";
import { csvRows, headings, modelica, section } from "./content.ts";
import { findPart, trail, type SubsystemFile } from "./flow.ts";
import { pairOf } from "./pairs.ts";
import type { Guides } from "./guides.ts";
import { highlight, highlightLang } from "./highlight.ts";
import { csvPlotSvg, plotOf } from "./plotSvg.ts";
import { ranTime } from "./ranTime.ts";

/** `[[x]]` to a hub path, from the note `from`; null when there is none. */
export type Resolve = (link: string, from?: string) => string | null;

/** What a page knows of the hub beside the note it draws. Only `resolve` is needed: an embed whose file it can't
 *  read is named, not drawn. */
export type ReaderHub = {
  resolve: Resolve;
  /** A file: its size, and its text when it is text of 1 MB or less; undefined when the hub has no such file. */
  file?: (path: string) => { size: number; text?: string } | undefined;
  /** What a station package (.pst) holds (server/station.ts). */
  station?: (path: string) => StationInfo | undefined;
  /** The note's cells and run cards (server/note.ts) and their saved outputs (`.malachite/out/`), by hash. */
  cells?: readonly Cell[];
  outputs?: Readonly<Record<string, Run>>;
  /** Where a file's bytes are, for a picture, a video or a sound: the server's /api/raw unless given. */
  src?: (path: string) => string;
  /** Where a link to a hub file goes (the export's page); none unless given: the page opens `data-wl` itself. */
  href?: (path: string) => string | undefined;
  /** A note's title (its front matter title, else its first heading): the words of a `toctree` block's list; none given
   *  (the editor's embedded notes), the block stays the code it is in Markdown. */
  title?: (path: string) => string | undefined;
  /** Whether the reader leaves this hub path out (reader.toml's `hidden`): no link to it, no line of a toctree list. */
  hidden?: (path: string) => boolean;
  /** The app that opens a file of another kind (`Simplicial`), installed or not. */
  owner?: (path: string) => string | undefined;
  /** Where a link into another guide (`pb:`) goes in this build (guides.ts): the address given, else `next/` of an
   *  unreleased build; none otherwise (the link is its text). */
  guides?: Guides;
  /** The guide this hub is (`paperboat` for the platform's): a `pb:` link into it is a link to its page here. */
  own?: string;
  /** The hub is the platform guide (reader.toml `platform = true`): its `reference messages` blocks draw the kit's
   *  messages too, as the page every app's `kit.msg.*` help id lands on. */
  platform?: boolean;
  /** Told of each link or embed in the note `from` that names no file of the hub (`kind` "link" or "embed"), of
   *  each link into another guide (`pb:`, "guide"), and of each `reference` block whose file can't be drawn (no kind,
   *  no file, another schema: "reference", `why` says which): the site export's `--check`. */
  miss?: (m: { from: string; target: string; kind: "link" | "embed" | "guide" | "reference"; why?: string }) => void;
  /** Told of each help id a `reference messages` block gives a section (its heading's id): the export's help.json. */
  help?: (id: string) => void;
};

/** What an embed reads: as the page's cards, a bigger file is named, never read into the note. */
export const EMBED_MAX = 1 << 20;

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const rawSrc = (p: string) => `/api/raw?path=${encodeURIComponent(p)}`;

/** A registered icon as markup (the kit's <Icon>, for HTML made outside React). */
export const icon = (name: IconName, cls = "") => {
  const [box, body, line] = ICONS[name] as readonly [string, string, true?];
  return `<svg class="pb-icon${line ? " line" : ""}${cls ? ` ${cls}` : ""}" viewBox="${box}" width="16" height="16" aria-hidden="true">${body}</svg>`;
};

const sizeOf = (b: number) =>
  b < 1e3 ? `${b} B` : b < 1e6 ? `${Math.round(b / 1e3)} kB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;

/** A link to a hub file: `data-wl` for the page, `href` where the hub gives one, at `heading` when one is given (the
 *  file stays in `data-wl`, which the editor opens as a path). */
export const fileLink = (hub: ReaderHub, p: string, text: string, cls = "wl", heading?: string) => {
  const h = hub.href?.(heading ? `${p}#${heading}` : p);
  // a file the hub hides is no page and no link: its words alone, without its path (an embed's head keeps its place)
  if (hub.hidden?.(p.split("#")[0])) return cls === "rpath" ? `<span class="rpath">${text}</span>` : text;
  return `<a class="${cls}" data-wl="${esc(p)}"${h ? ` href="${esc(h)}"` : ""}>${text}</a>`;
};

/** The card an embed sits in, as the page's Frame: the file, a crumb, what it is, the body. */
function frame(
  hub: ReaderHub,
  o: { path: string; kind: string; title?: string; crumb?: string[]; tag?: string; state?: string; bad?: boolean },
  body: string,
) {
  const name = o.crumb?.length ? `${o.path}#${o.crumb.at(-1)}` : o.path;
  return (
    `<div class="cell runcard embedcard static ${o.kind}${o.bad ? " bad" : ""}" role="group" aria-label="Embed ${esc(name)}">` +
    `<div class="chd">${icon(fileIconFor(o.path, "file").icon, "rd-glyph")}${fileLink(hub, o.path, esc(o.title ?? o.path), "rpath")}` +
    (o.crumb ?? [])
      .map((c) => `<span class="fcrumb"><span aria-hidden="true">›</span><b>${esc(c)}</b></span>`)
      .join("") +
    (o.tag ? `<span class="tag">${esc(o.tag)}</span>` : "") +
    (o.state ?? "") +
    `</div>${body}</div>`
  );
}
const nudge = (html: string) => `<div class="nudge" role="status">${icon("warning")}<span>${html}</span></div>`;
const tooBig = (p: string, size: number) =>
  nudge(`<b>${esc(p)}</b> is ${sizeOf(size)}; an embed reads files up to 1 MB. Open it to read it.`);
/** The text of `p`, or the nudge that says why there is none. */
function textOf(hub: ReaderHub, p: string): { text: string } | { why: string } {
  const f = hub.file?.(p);
  if (!f) return { why: nudge(`Can't show <b>${esc(p)}</b>: it can't be read.`) };
  if (f.size > EMBED_MAX) return { why: tooBig(p, f.size) };
  if (f.text === undefined) return { why: nudge(`Can't show <b>${esc(p)}</b>: it can't be read.`) };
  return { text: f.text };
}

/** One piece of a cell's output, as the page's Out: a picture shows itself; HTML from a runtime is not trusted, its
 *  text stands in. */
export function outputHtml(o: Output): string {
  if (o.type === "stream") return `<pre class="stream ${esc(o.name)}">${esc(o.text)}</pre>`;
  if (o.type === "error")
    return `<pre class="err"><b>${esc(o.error.type ? `${o.error.type}: ` : "")}${esc(o.error.message)}</b>${o.error.traceback ? esc(`\n${o.error.traceback}`) : ""}</pre>`;
  const d = o.data,
    alt = esc(d["text/plain"] ?? "image");
  if (d["image/png"] && /^[A-Za-z0-9+/=\s]+$/.test(d["image/png"]))
    return `<div class="screen"><img alt="${alt}" src="data:image/png;base64,${d["image/png"].replace(/\s/g, "")}"></div>`;
  if (d["image/svg+xml"])
    return `<div class="screen paper pb-paper-light"><img alt="${alt}" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(d["image/svg+xml"])}"></div>`;
  return `<pre class="val">${esc(d["text/plain"] ?? "")}</pre>`;
}
const outputs = (r: Run | undefined, cls = "out") =>
  r?.outputs.length ? `<div class="${cls}">${r.outputs.map(outputHtml).join("")}</div>` : "";
const foot = (r: Run | undefined) =>
  r?.runtime
    ? `<div class="ofoot">${esc(`${r.runtime.name} ${r.runtime.version} · ${r.runtime.backend}`)}${r.ran ? ` · ran ${ranTime(r.ran, false, esc(r.ran.slice(0, 16).replace("T", " ")))}` : ""}${r.state === "failed" ? " · failed" : ""}</div>`
    : "";
const code = (lang: string, text: string, cls = "code static") =>
  `<pre class="${cls}"><code class="language-${esc(lang)}">${highlight(highlightLang(lang), text)}</code></pre>`;

/** A cell of the note (a fenced block in a runtime's language): its code and its saved output, no Run. */
export function cellHtml(hub: ReaderHub, lang: string, text: string): string {
  const all = (hub.cells ?? []).filter((c) => !c.file),
    i = all.findIndex((c) => c.lang === lang && c.code === text),
    cell = all[i],
    run = cell ? hub.outputs?.[cell.hash] : undefined;
  const done = run && (run.state === "done" || run.state === "failed") ? run : undefined;
  // a cell that never ran, in a page that can't run it: the code as an example, no card around nothing (malachite#436)
  if (!done) return `${code(lang, text, "code example")}\n`;
  return (
    `<div class="cell static" role="group" aria-label="Cell ${i >= 0 ? i + 1 : ""}, ${esc(lang)}">` +
    `<div class="chd"><span class="tag">${esc(lang)}</span><span>[${i >= 0 ? i + 1 : "·"}]</span>${done?.ms !== undefined ? `<span>· ${done.ms < 1000 ? `${done.ms} ms` : `${(done.ms / 1000).toFixed(1)} s`}</span>` : ""}</div>` +
    `<div class="code">${code(lang, text)}</div>${outputs(done)}${foot(done)}</div>`
  );
}

/** A run card (`![[fit.py]]`): its file, its source folded, its saved output and whether the file changed since. */
function runCardHtml(hub: ReaderHub, p: string): string {
  const cell = hub.cells?.find((c) => c.file === p);
  if (!cell) return nameCard(hub, p);
  const lang = cell.lang,
    head = (state: string) =>
      `<div class="chd">${icon("file-code")}${fileLink(hub, p, esc(p), "rpath")}<span class="tag">${icon(lang === "julia" ? "lang-julia" : "lang-python")} ${esc(lang)}</span>${state}</div>`;
  if (cell.big)
    return `<div class="cell runcard static big" role="group" aria-label="Run card ${esc(p)}">${head('<span class="rstate big">too big</span>')}<div class="rnever"><b>Too big to show in a note</b><span>${esc(baseName(p))} is ${sizeOf(cell.big)}; a run card reads files up to 1 MB.</span></div></div>`;
  const { run, good, state } = cardState(cell, {}, (hub.outputs ?? {}) as Record<string, Run>);
  const pill = {
    fresh: `<span class="rstate fresh"><span>cached · ${ranTime(run?.ran, true, esc(run?.ran?.slice(11, 16) ?? ""))}</span></span>`,
    stale: `<span class="rstate stale">${icon("warning")}stale · file changed</span>`,
    never: `<span class="rstate never">not run</span>`,
    error: `<span class="rstate error">${icon("error")}failed</span>`,
    busy: `<span class="rstate never">not run</span>`,
  }[state];
  const lines = cell.code.replace(/\n$/, "").split("\n").length;
  const shown = state === "busy" ? good : run;
  return (
    `<div class="cell runcard static ${state}" role="group" aria-label="Run card ${esc(p)}">${head(pill)}` +
    `<details class="rsrc"><summary><b>Source</b> ${lines} ${lines === 1 ? "line" : "lines"}</summary>${code(lang, cell.code)}</details>` +
    (state === "stale" && run
      ? nudge(
          `<b>${esc(baseName(p))} changed</b> after this ran. The output below is from ${ranTime(run.ran, false, esc(run.ran?.slice(0, 16).replace("T", " ") ?? "an older text"))}.`,
        )
      : "") +
    (state === "never" || (state === "busy" && !good) ? `<div class="rnever"><b>Not run yet</b></div>` : "") +
    (state !== "never" ? outputs(shown, state === "stale" ? "out prev" : "out") : "") +
    (state === "error" && good
      ? `<div class="olabel">the last good result is kept</div>${outputs(good, "out prev")}`
      : "") +
    foot(shown) +
    `</div>`
  );
}

/** A picture, a video or a sound: the file itself (a picture with its twin, the pair). */
export function mediaHtml(hub: ReaderHub, p: string, alt: string): string {
  const kind = mediaOf(p);
  const src = kind === "video" || kind === "audio" ? esc((hub.src ?? rawSrc)(p)) : "";
  if (kind === "video")
    // a click plays a video, so its corner has the kit's expand key: the lightbox, still playing (malachite#442)
    return `<span class="rd-video" data-pb-media><video class="rd-media" controls preload="metadata" src="${src}"${alt ? ` title="${esc(alt)}"` : ""}></video>${expandKey()}</span>`;
  if (kind === "audio")
    return `<audio class="rd-media" controls preload="metadata" src="${src}"${alt ? ` title="${esc(alt)}"` : ""}></audio>`;
  return pictureHtml(hub, p, alt, "rd-media");
}

/** A picture: the file, or the light and dark pair it is one of (pairs.ts), each shown in its theme by app.css. */
export function pictureHtml(hub: ReaderHub, p: string, alt: string, cls = ""): string {
  const img = (f: string, side?: "light" | "dark") => {
    const c = [cls, side && `pair-${side}`].filter(Boolean).join(" ");
    return `<img${c ? ` class="${c}"` : ""} src="${esc((hub.src ?? rawSrc)(f))}" alt="${esc(alt)}">`;
  };
  const pair = pairOf(p, (t) => hub.resolve(t) === t);
  return pair ? img(pair.light, "light") + img(pair.dark, "dark") : img(p);
}

/** A flow (.psf), a subsystem or story (.pss), a station package's starter flow (.pst), or one part of any. */
function flowHtml(hub: ReaderHub, p: string, part: string): string {
  const t = p.toLowerCase().slice(p.lastIndexOf(".") + 1);
  let graph: FlowFileGraph | undefined,
    tag = t === "pst" ? "station" : t === "pss" ? "subsystem" : "flow",
    on = ""; // what the foot says it is: the station a flow is on, a subsystem's name, a station package's
  const bad = (why: string) =>
    frame(
      hub,
      { path: p, kind: "flowcard", tag, bad: true, state: '<span class="rstate error">can\'t read</span>' },
      nudge(why),
    );
  if (t === "pst") {
    const s = hub.station?.(p);
    if (!s) return bad(`Can't draw <b>${esc(p)}</b>: it can't be read.`);
    const problem = s.graph === undefined ? null : graphProblem(s.graph);
    if (problem)
      return bad(`Can't draw the starter flow of <b>${esc(p)}</b>: it is damaged: <code>${esc(problem)}</code>.`);
    graph = s.graph as FlowFileGraph | undefined;
    on = s.name;
    if (!graph)
      return frame(
        hub,
        { path: p, kind: "flowcard", tag },
        `<div class="fmeta"><span><b>${esc(s.name)}</b>${s.version ? ` ${esc(s.version)}` : ""}</span>${s.objects.length ? `<span>${s.objects.length} objects</span>` : ""}</div>`,
      );
  } else {
    const r = textOf(hub, p);
    if ("why" in r) return frame(hub, { path: p, kind: "flowcard", tag, bad: true }, r.why);
    try {
      if (t === "pss") {
        const f = parsePss<SubsystemFile>(r.text);
        graph = f.flow;
        tag = `${f.kind === "story" ? "story" : "subsystem"}${f.version ? ` · ${f.version}` : ""}`;
        on = f.name;
      } else {
        const f = parseFlow<FlowFile>(r.text);
        graph = f.flow;
        tag = `${f.flow.flow ?? (f.flow.edges.some((e) => e.from[1] === "next") ? "step" : "signal")} flow`;
        on = `on ${typeof f.station === "string" ? f.station : `${f.station.name}${f.station.version ? ` ${f.station.version}` : ""}`}`;
      }
    } catch (e) {
      return bad(`Can't draw <b>${esc(p)}</b>: ${esc((e as Error).message)}.`);
    }
  }
  const found = part && graph ? findPart(graph, part) : null;
  if (part && (!found || Array.isArray(found)))
    return frame(
      hub,
      { path: p, kind: "flowcard", tag, crumb: [part], bad: true },
      nudge(
        Array.isArray(found)
          ? `Several parts of <b>${esc(p)}</b> are called “${esc(part)}”: the link must name one by its id.`
          : `<b>${esc(p)}</b> has no group, subsystem or story “${esc(part)}”.`,
      ),
    );
  const scope = found && !Array.isArray(found) ? found : undefined;
  const svg = graph ? flowPreviewSvg(graph, { scope, label: part ? `${p}#${part}` : p }) : "";
  return frame(
    hub,
    {
      path: p,
      kind: "flowcard",
      tag,
      title: part ? baseName(p) : p,
      crumb: scope && graph ? trail(graph, scope).map((g) => g.label ?? g.id) : undefined,
    },
    (svg ? `<div class="fp-static">${svg}</div>` : `<div class="rnever"><b>No block to draw</b></div>`) +
      (graph
        ? `<div class="ofoot">${esc(on ? `${on} · ` : "")}${
            scope
              ? `${scope.nodes.length} of ${graph.nodes.length} blocks · dashed: wires to the rest of the flow`
              : `${graph.nodes.length} ${graph.nodes.length === 1 ? "block" : "blocks"} · ${graph.edges.length} ${graph.edges.length === 1 ? "wire" : "wires"}`
          } · read-only</div>`
        : ""),
  );
}

/** A CSV: its plot when its columns are numbers, else its first rows. */
function csvHtml(hub: ReaderHub, p: string): string {
  const r = textOf(hub, p);
  if ("why" in r) return frame(hub, { path: p, kind: "csvcard", tag: "table", bad: true }, r.why);
  const t = csvRows(r.text);
  const tag = `${t.count} ${t.count === 1 ? "row" : "rows"} · ${t.head.length} columns`;
  if (plotOf(r.text))
    return frame(
      hub,
      { path: p, kind: "csvcard", tag },
      `<div class="csvplot">${csvPlotSvg(r.text, { label: p })}</div>`,
    );
  return frame(
    hub,
    { path: p, kind: "csvcard", tag },
    `<div class="csvrows"><table class="table dense mono"><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${t.rows
      .map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
      .join(
        "",
      )}</tbody></table>${t.count > t.rows.length ? `<div class="ofoot">the first ${t.rows.length} of ${t.count} rows</div>` : ""}</div>`,
  );
}

/** A Modelica file: the class it declares, its description, the classes inside. */
function modelicaHtml(hub: ReaderHub, p: string): string {
  const r = textOf(hub, p);
  if ("why" in r) return frame(hub, { path: p, kind: "mocard-embed", tag: "Modelica", bad: true }, r.why);
  const m = modelica(r.text);
  if (!m)
    return frame(
      hub,
      { path: p, kind: "mocard-embed", tag: "Modelica", bad: true },
      nudge(`<b>${esc(p)}</b> declares no Modelica class Malachite can find.`),
    );
  const app = hub.owner?.(p) ?? "Articula";
  return frame(
    hub,
    { path: p, kind: "mocard-embed", tag: m.kind },
    `<div class="mocard"><div class="moname"><b>${esc(m.within ? `${m.within}.` : "")}${esc(m.name)}</b>${m.description ? `<span>${esc(m.description)}</span>` : ""}</div>` +
      (m.classes.length
        ? `<div class="fmeta"><span><b>Classes</b> ${m.classes.map((c) => `<code>${esc(c.name)}</code> ${esc(c.kind)}`).join(", ")}</span></div>`
        : "") +
      `<div class="ofoot">${esc(app)} draws its diagram and runs it</div></div>`,
  );
}

/** A note, or its section under `part`, read-only: its text drawn by `draw` (the renderer, its own embeds links). */
function noteHtml(hub: ReaderHub, p: string, part: string, draw: (md: string, here: string) => string): string {
  const r = textOf(hub, p);
  if ("why" in r)
    return frame(hub, { path: p, kind: "notecard", tag: "note", crumb: part ? [part] : undefined, bad: true }, r.why);
  const { props, body } = split(r.text);
  const title =
    typeof props.title === "string"
      ? props.title
      : (/^#\s+(.+)$/m.exec(body)?.[1].trim() ?? baseName(p).replace(/\.md$/i, ""));
  const text = part ? section(body, part) : body;
  if (text === null) {
    const hs = headings(body);
    return frame(
      hub,
      { path: p, kind: "notecard", tag: "note", title, crumb: [part], bad: true },
      nudge(`<b>${esc(p)}</b> has no heading “${esc(part)}”.${hs.length ? " It has:" : " It has none."}`) +
        (hs.length
          ? `<ul class="fnames" aria-label="Headings of ${esc(p)}">${hs.map((h) => `<li><b>${esc(h.text)}</b> <small>${"#".repeat(h.level)}</small></li>`).join("")}</ul>`
          : ""),
    );
  }
  return frame(
    hub,
    { path: p, kind: "notecard", tag: "note", title, crumb: part ? [part] : undefined },
    `<div class="notebody doc-in">${draw(text, p)}</div>`,
  );
}

/** A file of a kind no form draws: its name, and what opens it. */
function nameCard(hub: ReaderHub, p: string): string {
  const owner = hub.owner?.(p);
  return `<span class="embed-card">${fileLink(hub, p, `<b>${esc(baseName(p))}</b>`, "wl")}<small>${owner ? `opens in ${esc(owner)}` : "a file in the hub"}</small></span>`;
}

/** How each type an embed names is drawn without the page. A type not here is a name card. */
const FORMS: Record<
  string,
  (hub: ReaderHub, p: string, part: string, draw: (md: string, here: string) => string) => string
> = {
  jl: (hub, p) => runCardHtml(hub, p),
  py: (hub, p) => runCardHtml(hub, p),
  psf: (hub, p, part) => flowHtml(hub, p, part),
  pss: (hub, p, part) => flowHtml(hub, p, part),
  pst: (hub, p, part) => flowHtml(hub, p, part),
  csv: (hub, p) => csvHtml(hub, p),
  mo: (hub, p) => modelicaHtml(hub, p),
  md: noteHtml,
  // pbr: a results file (hub "Platform and packages/Results format.md", stage 14) is drawn here by the kit's
  // `resultsSvg`, its head the source, the time it ran, its status and *stale*; until then it is a name card.
};

/** The static form of the embed of hub file `p` (`#part`: a section, a flow's part; `alt`: a picture's text). */
export function embedHtml(
  hub: ReaderHub,
  p: string,
  part: string,
  alt: string,
  draw: (md: string, here: string) => string,
): string {
  if (mediaOf(p)) return mediaHtml(hub, p, alt); // a quick diagram's .diagram.svg is a picture too
  const form = FORMS[p.toLowerCase().slice(p.lastIndexOf(".") + 1)];
  return form ? form(hub, p, part, draw) : nameCard(hub, p);
}
