// The Links card (backlinks with their line, the note's links, its history from the log), its Versions (Restore, asked
// with the diff of what a version would bring back) and the runtimes key (the kit's RuntimesKey, fed from paperboatd
// through the server).
import {
  Dialog,
  Icon,
  Key,
  RuntimesKey,
  Segmented,
  sessionRuntime,
  useRuntimesPeek,
  type Runtime,
  shortWhen,
} from "@paperboatlab/ui";
import { DiffView } from "@paperboatlab/ui/diff";
import { baseName } from "@paperboatlab/ui/workspace";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { VersionDiffFile, VersionDiffResponse } from "../shared/types.ts";
import { wikiLink } from "../shared/wikilink.ts";
import { api, type LogEvent, type Links, type Version } from "./api.ts";
import { guest, NO_WHOLE_HUB } from "./guest.ts";
import { FileGlyph } from "./files.tsx";
import { HELP } from "./help.ts";
import { groupBursts } from "./versionBursts.ts";

/** A backlink's line, its wikilinks shown as their text, the ones naming this note highlighted. */
function Context({ text, self }: { text: string; self: string }) {
  const me = baseName(self).replace(/\.md$/i, "").toLowerCase();
  return (
    <p>
      {text.split(/(\[\[[^\]]+\]\])/).map((part, i) => {
        const m = wikiLink("", { bang: "", start: true, end: true }).exec(part);
        if (!m) return part.replace(/(\*\*|__|\*|`)(.+?)\1/g, "$2"); // the line as read, not its Markdown marks
        const words = m[4] || m[2],
          target = baseName(m[2]).replace(/\.md$/i, "").trim().toLowerCase();
        return target === me ? (
          <mark key={i} className="me">
            {words}
          </mark>
        ) : (
          <b key={i}>{words}</b>
        );
      })}
    </p>
  );
}

export function LinksCard({
  links,
  self,
  graph,
  onOpen,
  onCreate,
  onRestore,
}: {
  links: Links | null;
  self: string;
  graph?: ReactNode;
  onOpen: (p: string) => void;
  onCreate: (name: string) => void;
  /** Restore a version of `path` ("" for the whole hub). */
  onRestore: (v: Version, path: string) => void;
}) {
  if (!links) return <p className="empty-state">No note open.</p>;
  return (
    <>
      {graph && (
        <>
          <div className="sh">
            <b>Local graph</b>
          </div>
          <div className="lgraph">{graph}</div>
        </>
      )}
      <div className="sh">
        <b>Backlinks</b>
        <code>{links.backlinks.length}</code>
      </div>
      {links.backlinks.length === 0 && <p className="empty-note">Nothing links here yet.</p>}
      {links.backlinks.map((b) => (
        <button key={b.path} type="button" className="bl" onClick={() => onOpen(b.path)}>
          <div>
            <FileGlyph path={b.path} />
            {b.title}
            <small aria-label={`${b.count} links`}>{b.count}</small>
          </div>
          {b.context && <Context text={b.context} self={self} />}
        </button>
      ))}
      <div className="sh hr">
        <b>Links</b>
        <code>{links.links.length}</code>
      </div>
      {links.links.length === 0 && <p className="empty-note">This note links to nothing yet.</p>}
      <div className="ol">
        {links.links.map((l) =>
          l.path ? (
            <button key={l.link} type="button" onClick={() => onOpen(l.path!)}>
              <FileGlyph path={l.path} />
              {l.link}
            </button>
          ) : (
            <button
              key={l.link}
              type="button"
              className="miss"
              onClick={() => onCreate(l.link)}
              title="Not written yet: click to create"
            >
              <Icon name="file" size={16} />
              {l.link}
              <small>not yet</small>
            </button>
          ),
        )}
      </div>
      <div className="sh hr">
        <b>History</b>
        <code>log/</code>
      </div>
      {links.history.length === 0 && <p className="empty-note">Nothing logged for this note yet.</p>}
      <div className="lev">
        {links.history.map((e, i) => (
          <Ev key={i} e={e} />
        ))}
      </div>
      <Versions path={self} changed={links} onRestore={onRestore} />
    </>
  );
}

/** When a version was, as the list shows it: the time today, the day otherwise. */
const whenShown = (v: Version) =>
  new Date(v.time).toDateString() === new Date().toDateString() ? v.time.slice(11, 16) : v.time.slice(5, 10);

/** One version's row: when, who, what, Restore (not on the newest: it is what is there now; `off`: why it can't). */
function Ver({ v, newest, off, onRestore }: { v: Version; newest: boolean; off?: string; onRestore: () => void }) {
  return (
    <div className="ver">
      <time title={v.time}>{whenShown(v)}</time>
      <span>
        {v.what} <em>{v.author}</em>
      </span>
      {!newest && (
        <Key size="sm" kind="quiet" disabled={!!off} title={off} onClick={onRestore}>
          Restore
        </Key>
      )}
    </div>
  );
}

/** The note's versions, or the whole hub's (the switch in its head): when, who, what, Restore. A run of versions made
 *  seconds apart by an older Malachite is one row that opens to show each of them (versionBursts.ts). */
function Versions({
  path,
  changed,
  onRestore,
}: {
  path: string;
  changed: unknown;
  onRestore: (v: Version, path: string) => void;
}) {
  const [whole, setWhole] = useState(false);
  const [open, setOpen] = useState<readonly string[]>([]);
  const [vs, setVs] = useState<(Awaited<ReturnType<typeof api.versions>> & { p: string }) | null>(null);
  const p = whole ? "" : path;
  useEffect(() => {
    let live = true;
    api.versions(p).then(
      (v) => live && setVs({ ...v, p }),
      () => live && setVs(null),
    );
    return () => {
      live = false;
    };
  }, [p, changed]);
  if (!vs || vs.p !== p) return null;
  const newest = vs.versions[0]?.id,
    off = whole ? NO_WHOLE_HUB : undefined;
  return (
    <>
      <div className="sh hr">
        <b>Versions</b>
        <Segmented
          size="sm"
          label="Versions of"
          options={[
            { value: "note", label: "This note" },
            { value: "hub", label: "Whole hub" },
          ]}
          value={whole ? "hub" : "note"}
          onChange={(v) => setWhole(v === "hub")}
        />
        <code>{vs.versions.length || ""}</code>
      </div>
      {!vs.ok && (
        <p className="empty-note">
          {vs.example
            ? "An example keeps no versions: a copy of it does."
            : vs.full
              ? `No versions: the disk ${guest ? "of the computer that shares this hub" : "of your settings"} is full. Free some room${guest ? " there" : ""}, then open the hub again.`
              : "History needs Git on this computer."}
        </p>
      )}
      {off && <p className="empty-note">{off}.</p>}
      {vs.ok && vs.versions.length === 0 && <p className="empty-note">Saved changes become versions here.</p>}
      <div className="vers">
        {groupBursts(vs.versions.slice(0, 30)).map((row) =>
          row.kind === "one" ? (
            <Ver
              key={row.version.id}
              v={row.version}
              newest={row.version.id === newest}
              off={off}
              onRestore={() => onRestore(row.version, p)}
            />
          ) : (
            <Fragment key={row.id}>
              <div className="ver">
                <time title={row.versions[0].time}>{whenShown(row.versions[0])}</time>
                <span>
                  <Key
                    size="sm"
                    kind="quiet"
                    aria-expanded={open.includes(row.id)}
                    onClick={() =>
                      setOpen((was) => (was.includes(row.id) ? was.filter((x) => x !== row.id) : [...was, row.id]))
                    }
                  >
                    {row.versions.length} rapid edits
                  </Key>{" "}
                  <em>{row.versions[0].author}</em>
                </span>
              </div>
              {open.includes(row.id) &&
                row.versions.map((v) => (
                  <Ver key={v.id} v={v} newest={v.id === newest} off={off} onRestore={() => onRestore(v, p)} />
                ))}
            </Fragment>
          ),
        )}
      </div>
    </>
  );
}

/** A file a version would change, with what: a file with no line added or removed is not text (a picture, an export). */
const isText = (f: VersionDiffFile) => f.added + f.removed > 0;

/** Restore, asked with what the version would bring back: the kit's DiffView (Unified or Split) of the file, and for
 *  a folder or the whole hub the files it changes, each one to look at. The current version stays in its versions. */
export function RestoreDialog({
  version,
  path,
  onClose,
  onRestored,
  saveFirst,
  fail,
}: {
  version: Version;
  /** What is restored: a file, a folder, or "" for the whole hub. */
  path: string;
  onClose: () => void;
  /** The restore is done: the files that came back (what the version changed). */
  onRestored: (files: string[]) => void;
  /** Saves what is typed in the files it writes over; false: one couldn't be, and nothing is restored. */
  saveFirst: (over: (path: string) => boolean) => Promise<boolean>;
  fail: (e: unknown, title?: string) => number;
}) {
  const when = version.time.slice(0, 16).replace("T", " ");
  const [sum, setSum] = useState<VersionDiffResponse | null>(null); // the files this version changes
  const [shown, setShown] = useState<VersionDiffResponse | null>(null); // the one file's diff drawn
  const [file, setFile] = useState<string | null>(null); // the file picked in the list (a folder or the hub)
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  // one answer at a time: the one for an earlier pick is dropped when another was asked for
  const seq = useRef(0);
  const ask = useCallback(
    (p: string | undefined) => {
      const n = ++seq.current;
      setLoading(true);
      setProblem("");
      return api.versionDiff(version.id, p).then(
        (d) => (seq.current === n ? d : null),
        (e) => {
          if (seq.current !== n) return null;
          setProblem((e as Error)?.message ?? String(e));
          setLoading(false);
          return null;
        },
      );
    },
    [version.id],
  );
  useEffect(() => {
    void ask(path || undefined).then((s) => {
      if (!s) return;
      setSum(s);
      // one file (a note, or a folder with one change): what came back is that file's diff; several: the first
      // one with text is picked, as the server picks it
      const first = s.files.length > 1 ? s.files.find(isText) : undefined;
      if (s.files.length <= 1) {
        setFile(null);
        setShown(s);
        setLoading(false);
      } else if (!first) {
        setFile(null);
        setShown(null);
        setLoading(false);
      } else {
        setFile(first.path);
        void ask(first.path).then((d) => {
          if (!d) return;
          setShown(d);
          setLoading(false);
        });
      }
    });
  }, [ask, path]);
  const pick = (f: VersionDiffFile) => {
    setFile(f.path);
    void ask(f.path).then((d) => {
      if (!d) return;
      setShown(d);
      setLoading(false);
    });
  };
  const restore = async () => {
    setBusy(true);
    // the files it writes over: the version's, or all under `path` while their list is still being asked for
    const over = (p: string) =>
      p === path || (sum ? sum.files.some((f) => f.path === p) : !path || p.startsWith(`${path}/`));
    if (!(await saveFirst(over))) return setBusy(false);
    api.restoreVersion(version.id, path).then(
      () => {
        onClose();
        onRestored([...(path ? [path] : []), ...(sum?.files.map((f) => f.path) ?? [])]);
      },
      (e) => {
        setBusy(false);
        fail(e, "Couldn't restore this version");
      },
    );
  };
  const text = !!shown && (shown.before !== null || shown.after !== null);
  return (
    <Dialog
      help={HELP["restore-version"]}
      className="restore-diff-dialog"
      title={`Restore ${path ? baseName(path) : "the whole hub"} as it was ${when}?`}
      tags={[version.what, version.author]}
      onClose={onClose}
      actions={
        <>
          <Key kind="primary" busy={busy} onClick={restore}>
            Restore this version
          </Key>
          <Key shortcut="Esc" onClick={onClose}>
            Cancel
          </Key>
        </>
      }
    >
      {sum && sum.files.length > 1 && (
        <ul className="restore-diff-files" aria-label="Files this version changes">
          {sum.files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                className={f.path === file ? "on" : undefined}
                aria-current={f.path === file ? "true" : undefined}
                onClick={() => pick(f)}
              >
                <span className="rd-path">{f.path}</span>
                <span className="rd-status">{f.status}</span>
                <span className="rd-count">
                  <span className="add">+{f.added}</span> <span className="del">-{f.removed}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {file && <p className="restore-diff-file">{file}</p>}
      {problem ? (
        <p className="restore-diff-quiet" role="alert">
          {problem}
        </p>
      ) : loading ? (
        <p className="restore-diff-quiet">Looking at what changed…</p>
      ) : text ? (
        <DiffView
          className="restore-diff"
          before={shown?.before ?? ""}
          after={shown?.after ?? ""}
          labels={{ before: when, after: "Current" }}
          emptyText="No changes from current copy"
        />
      ) : (
        <p className="restore-diff-quiet">
          {sum?.files.length ? "Binary or non-text file — no text diff" : "No changes from current copy"}
        </p>
      )}
      <p className="restore-diff-note">The current version stays in its versions; you can come back to it.</p>
    </Dialog>
  );
}

export function Ev({ e, path }: { e: LogEvent; path?: boolean }) {
  if ("damaged" in e)
    return (
      <>
        <time>!</time>
        <span className="bad">damaged line · {e.damaged}</span>
      </>
    );
  return (
    <>
      <time title={e.time}>{shortWhen(e.time, { date: "month-day" })}</time>
      <span>
        {e.action}
        {path && e.target ? <> · {e.target}</> : null} <em>{e.actor}</em>
      </span>
    </>
  );
}

/** The hub's runtimes on the kit's key: asked from paperboatd when the peek opens and on news while open (the kit's
 *  useRuntimesPeek), each session a row by the kit's sessionRuntime. */
export function Runtimes({ running, version }: { running: number; version: number }) {
  const { peek, error, act, onOpenChange } = useRuntimesPeek(api.runtimes, version);
  const started = new Set<string>(peek?.sessions.map((s) => s.lang));
  const rows: Runtime[] | undefined = peek
    ? [
        ...peek.sessions.map((s) =>
          sessionRuntime(s, {
            name: s.runtime,
            lang: s.lang,
            busy: s.running.length > 0,
            now: s.running[0] && `running a cell in ${s.running[0].title ?? s.running[0].note}`,
            onInterrupt: () => act(() => api.interrupt(s.lang)),
            onRestart: () => act(() => api.restart(s.lang)),
          }),
        ),
        ...peek.runtimes
          .filter((r) => !started.has(r.name))
          .map((r): Runtime => ({ id: r.name, name: `${r.name} ${r.version}`, lang: r.name, state: "off" })),
      ]
    : undefined;
  return (
    <RuntimesKey
      scope="this hub"
      live={running > 0}
      count={running}
      runtimes={rows}
      error={error || undefined}
      onOpenChange={onOpenChange}
      footer={<span>Each cell names its runtime by its language.</span>}
    />
  );
}
