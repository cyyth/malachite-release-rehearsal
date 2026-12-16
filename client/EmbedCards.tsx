// An embed of another kind of file, drawn read-only in the note: `![[note]]` its text (or
// `![[note#Heading]]` that section), `![[run.csv]]` its plot (else its first rows), `![[Rig.mo]]` what it declares
// with Open in Articula. A link to any of them stays a link; these are what an embed adds.
import { formatBytes, Icon, Key } from "@paperboatlab/ui";
import { Plot2D, type PlotSeries } from "@paperboatlab/ui/plot";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { csvRows, headings, modelica, section } from "../shared/reader/content.ts";
import { FileGlyph } from "./files.tsx";
import { renderer, type Resolve } from "../shared/reader/render.ts";

/** An embed's way out: the owning app when it is installed (Open in it, in an example as the example, or Copy to it),
 *  else here. */
export type EmbedActs = {
  app?: { name: string; label: string };
  onApp: (copy: boolean) => void;
  open: (p: string) => void;
};

const MAX = 1 << 20; // as a run card: a bigger file is named, not read into the note

/** A file's text, read again when `version` changes; null while it loads (or when the file listing's `size` is over
 *  the limit: never fetched), an Error when it can't be read or is bigger than it said. */
function useText(path: string, version?: number, size?: number): string | Error | null {
  const [text, setText] = useState<string | Error | null>(null);
  const big = size !== undefined && size > MAX;
  useEffect(() => {
    if (big) return;
    let live = true;
    fetch(api.raw(path, version))
      .then(async (r) => {
        if (!r.ok) throw new Error(`it can't be read (${r.status})`);
        const t = await r.text();
        if (t.length > MAX) throw new Error(`it is ${formatBytes(t.length)}; an embed reads files up to 1 MB`);
        return t;
      })
      .then(
        (t) => live && setText(t),
        (e: Error) => live && setText(e),
      );
    return () => {
      live = false;
    };
  }, [path, version, big]);
  return big ? null : text;
}

/** The card every embed sits in: the file (opens it), what it is, the app's Open, and the body. */
function Frame({
  path,
  title,
  crumb,
  tag,
  example,
  acts,
  children,
  bad,
}: {
  path: string;
  title?: string;
  crumb?: string;
  tag?: ReactNode;
  example: boolean;
  acts: EmbedActs;
  children: ReactNode;
  bad?: boolean;
}) {
  return (
    <div
      className={`cell runcard embedcard${bad ? " bad" : ""}`}
      role="group"
      aria-label={`Embed ${crumb ? `${path}#${crumb}` : path}`}
    >
      <div className="chd">
        <FileGlyph path={path} size={14} />
        <button type="button" className="rpath" title={`Open ${path}`} onClick={() => acts.open(path)}>
          {title ?? path}
        </button>
        {crumb && (
          <span className="fcrumb">
            <span aria-hidden="true">›</span>
            <b>{crumb}</b>
          </span>
        )}
        {tag && <span className="tag">{tag}</span>}
        <span className="row-end">
          {acts.app ? (
            <>
              <Key
                size="sm"
                icon="link-external"
                onClick={() => acts.onApp(false)}
                title={`${acts.app.label} opens this ${example ? "example" : "hub"} and this file`}
              >
                Open in {acts.app.label}
              </Key>
              {example && (
                <Key
                  size="sm"
                  icon="copy"
                  onClick={() => acts.onApp(true)}
                  title={`A copy in ${acts.app.label}'s own folder, outside the example`}
                >
                  Copy to {acts.app.label}
                </Key>
              )}
            </>
          ) : (
            <Key
              size="sm"
              kind="quiet"
              round
              icon="link-external"
              label="Open the file"
              onClick={() => acts.open(path)}
            />
          )}
        </span>
      </div>
      {children}
    </div>
  );
}
const nudge = (text: ReactNode) => (
  <div className="nudge" role="status">
    <Icon name="warning" size={14} />
    <span>{text}</span>
  </div>
);
const tooBig = (path: string, size?: number) =>
  size !== undefined && size > MAX
    ? nudge(
        <>
          <b>{path}</b> is {formatBytes(size)}; an embed reads files up to 1 MB. Open it to read it.
        </>,
      )
    : null;

/** A note in a note: its text, or the section under `part`, read-only; its own embeds are links (no note in a note in a note). */
export function NoteEmbed({
  path,
  part,
  version,
  size,
  example,
  resolve,
  acts,
}: {
  path: string;
  part?: string;
  version?: number;
  size?: number;
  example: boolean;
  resolve: Resolve;
  acts: EmbedActs;
}) {
  const [note, setNote] = useState<{ title: string; body: string } | Error | null>(null);
  useEffect(() => {
    let live = true;
    if (size === undefined || size <= MAX)
      api.note(path).then(
        (n) => live && setNote(n),
        (e: Error) => live && setNote(e),
      );
    return () => {
      live = false;
    };
  }, [path, version, size]);
  const md = useMemo(() => renderer(resolve, path, { flat: true }), [resolve, path]);
  const frame = (body: ReactNode, title?: string, bad?: boolean) => (
    <Frame path={path} title={title} crumb={part} tag="note" example={example} acts={acts} bad={bad}>
      {body}
    </Frame>
  );
  const big = tooBig(path, size);
  if (big) return frame(big, undefined, true);
  if (!note) return frame(<div className="fwait">Reading {path}…</div>);
  if (note instanceof Error)
    return frame(
      nudge(
        <>
          Can't show <b>{path}</b>: {note.message}.
        </>,
      ),
      undefined,
      true,
    );
  const text = part ? section(note.body, part) : note.body;
  if (text === null) {
    const hs = headings(note.body);
    return frame(
      <>
        {nudge(
          <>
            <b>{path}</b> has no heading “{part}”.{hs.length ? " It has:" : " It has none."}
          </>,
        )}
        {hs.length > 0 && (
          <ul className="fnames" aria-label={`Headings of ${path}`}>
            {hs.map((h, i) => (
              <li key={i}>
                <b>{h.text}</b> <small>{"#".repeat(h.level)}</small>
              </li>
            ))}
          </ul>
        )}
      </>,
      note.title,
      true,
    );
  }
  // a link inside opens what it names, here as in the note around it
  const click = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-wl]");
    if (a) {
      e.preventDefault();
      e.stopPropagation();
      acts.open(a.dataset.wl!);
    }
  };
  return frame(
    <div className="notebody doc-in" onClick={click} dangerouslySetInnerHTML={{ __html: md(text) }} />,
    note.title,
  );
}

/** A CSV's numeric columns against its first, or null when it has none to plot. */
function plotOf(text: string): { series: PlotSeries[]; xlabel: string } | null {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 3) return null;
  const head = lines[0].split(",").map((h) => h.trim());
  const rows = lines.slice(1).map((l) => l.split(",").map(Number));
  const x = rows.map((r) => r[0]);
  if (!x.every(Number.isFinite)) return null;
  const series: PlotSeries[] = head
    .slice(1)
    .map((label, i) => ({ label, x, y: rows.map((r) => r[i + 1]) }))
    .filter((s) => s.y.every(Number.isFinite));
  return series.length ? { series, xlabel: head[0] } : null;
}

/** A CSV's numeric columns against its first: what a run left behind, at a glance. */
export function CsvPlot({ text }: { text: string }) {
  const plot = useMemo(() => plotOf(text), [text]);
  if (!plot) return null;
  return (
    <div className="fplot">
      <Plot2D
        series={plot.series}
        // a column name is plain text: sleep_h is not a subscript (malachite#111)
        axes={{ interpreter: "none", xlabel: { text: plot.xlabel }, legend: { show: plot.series.length > 1 } }}
      />
    </div>
  );
}

/** A CSV in a note: its plot when its columns are numbers, else its first rows. */
export function CsvEmbed({
  path,
  version,
  size,
  example,
  acts,
}: {
  path: string;
  version?: number;
  size?: number;
  example: boolean;
  acts: EmbedActs;
}) {
  const big = tooBig(path, size),
    text = useText(path, version, size);
  const t = typeof text === "string" ? csvRows(text) : null;
  const tag = t ? `${t.count} ${t.count === 1 ? "row" : "rows"} · ${t.head.length} columns` : "table";
  return (
    <Frame path={path} tag={tag} example={example} acts={acts} bad={!!big || text instanceof Error}>
      {big ??
        (text === null ? (
          <div className="fwait">Reading {path}…</div>
        ) : text instanceof Error ? (
          nudge(
            <>
              Can't show <b>{path}</b>: {text.message}.
            </>,
          )
        ) : (
          <Plotted text={text} rows={t!} />
        ))}
    </Frame>
  );
}
function Plotted({ text, rows }: { text: string; rows: ReturnType<typeof csvRows> }) {
  return useMemo(() => plotOf(text), [text]) ? (
    <div className="csvplot">
      <CsvPlot text={text} />
    </div>
  ) : (
    <div className="csvrows">
      <table className="table dense mono">
        <thead>
          <tr>
            {rows.head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.count > rows.rows.length && (
        <div className="ofoot">
          the first {rows.rows.length} of {rows.count} rows
        </div>
      )}
    </div>
  );
}

/** A Modelica file in a note: the class it declares, its description, the classes inside; Articula opens and draws it. */
export function ModelicaEmbed({
  path,
  version,
  size,
  example,
  acts,
}: {
  path: string;
  version?: number;
  size?: number;
  example: boolean;
  acts: EmbedActs;
}) {
  const big = tooBig(path, size),
    text = useText(path, version, size),
    m = typeof text === "string" ? modelica(text) : null;
  return (
    <Frame
      path={path}
      tag={m ? m.kind : "Modelica"}
      example={example}
      acts={acts}
      bad={!!big || text instanceof Error || (typeof text === "string" && !m)}
    >
      {big ??
        (text === null ? (
          <div className="fwait">Reading {path}…</div>
        ) : text instanceof Error ? (
          nudge(
            <>
              Can't show <b>{path}</b>: {text.message}.
            </>,
          )
        ) : !m ? (
          nudge(
            <>
              <b>{path}</b> declares no Modelica class Malachite can find.
              {acts.app ? ` ${acts.app.label} says what is wrong with it.` : ""}
            </>,
          )
        ) : (
          <div className="mocard">
            <div className="moname">
              <b>
                {m.within ? `${m.within}.` : ""}
                {m.name}
              </b>
              {m.description && <span>{m.description}</span>}
            </div>
            {m.classes.length > 0 && (
              <div className="fmeta">
                <span>
                  <b>Classes</b>{" "}
                  {m.classes.map((c, i) => (
                    <span key={c.name}>
                      {i ? ", " : ""}
                      <code>{c.name}</code> {c.kind}
                    </span>
                  ))}
                </span>
              </div>
            )}
            <div className="ofoot">
              {acts.app
                ? `${acts.app.label} draws its diagram and runs it`
                : "Articula draws its diagram and runs it, once it is installed"}
            </div>
          </div>
        ))}
    </Frame>
  );
}
