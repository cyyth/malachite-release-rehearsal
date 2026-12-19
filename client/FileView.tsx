// A file that isn't a note, shown in its tab: another app's (open it there; in an example, or copy it out), a picture,
// a video or a sound, a CSV's plot, and its text in the kit's editor.
import { isWebPage, Key, WebPageBar } from "@paperboatlab/ui";
import { type DocStates, Editor, languageFor, type Session } from "@paperboatlab/ui/editor";
import { baseName } from "@paperboatlab/ui/workspace";
import { EditorView, type KeyBinding } from "@codemirror/view";
import { type ReactNode, useMemo } from "react";
import type { Lang } from "../shared/langs.ts";
import { api } from "./api.ts";
import { CsvPlot } from "./EmbedCards.tsx";
import { FileGlyph, extOf, mediaOf, ownerOf } from "./files.tsx";
import { guest } from "./guest.ts";
import type { CodeLook } from "./Note.tsx";

// the editor asks the hub's running session (lint, complete): /api/ask answers only while one runs
const SESSIONS: Record<Lang, Session> = {
  julia: { request: (op, args) => api.ask("julia", op, args) },
  python: { request: (op, args) => api.ask("python", op, args) },
};

/** A file that isn't a note: another app's (its name and type), an image, or text in the kit's editor
 *  with its language, linted and completed by the hub's session for Julia and Python. */
export function FileView({
  path,
  text,
  look,
  readOnly,
  keys,
  onChange,
  media,
  apps,
  onApp,
  example = false,
  states,
  onView,
  onLines,
}: {
  states?: DocStates;
  onLines?: (lines: number) => void;
  onView?: (v: EditorView | null) => void;
  path: string;
  text: string | null;
  look: CodeLook;
  readOnly?: boolean;
  keys: readonly KeyBinding[];
  onChange: (t: string) => void;
  media: (p: string, alt: string) => ReactNode;
  apps: { name: string; label: string }[];
  onApp: (app: string, copy: boolean) => void;
  /** An example: its app's Copy to as well, as an embed's card has (a hub's file only opens there: opening never
   *  makes a file, and a copy beside Open in took a click meant for it). */
  example?: boolean;
}) {
  const lines = useMemo(() => {
    if (!onLines) return;
    const count = (view: EditorView) => {
      const doc = view.state.doc;
      onLines(doc.lines - (doc.line(doc.lines).length === 0 ? 1 : 0));
    };
    return {
      count,
      extension: EditorView.updateListener.of((u) => {
        if (u.docChanged) count(u.view);
      }),
    };
  }, [onLines]);
  const t = extOf(path),
    o = ownerOf(path),
    owner = o?.label,
    language = languageFor(path);
  const app = o && apps.find((a) => a.name === o.name);
  const session =
    language.runtime === "julia" || language.runtime === "python" ? SESSIONS[language.runtime] : undefined;
  return (
    <div className="fileview">
      {(owner || mediaOf(path) || text === null) && (
        <div className="fcard">
          <FileGlyph path={path} size={20} />
          <b>{baseName(path)}</b>
          <small>
            {app
              ? example
                ? `${owner}'s file: open it there as the example, or copy it out to work on it alone.`
                : `${owner}'s file: open it there on this hub.`
              : owner && guest
                ? `${owner}'s file: Malachite shows its text.`
                : owner
                  ? `${owner} draws this once it is installed (paperboat app install ${owner.toLowerCase()}); until then Malachite shows its text.`
                  : mediaOf(path)
                    ? `a ${mediaOf(path) === "image" ? "picture" : mediaOf(path)} in the hub`
                    : "a file in the hub"}
          </small>
          {app && (
            <span className="fcard-keys">
              <Key
                size="sm"
                icon="link-external"
                onClick={() => onApp(app.name, false)}
                title={
                  example
                    ? `${owner} opens this example and this file`
                    : `${owner} opens this hub and this file; what you change is in the hub`
                }
              >
                Open in {owner}
              </Key>
              {example && (
                <Key
                  size="sm"
                  icon="copy"
                  onClick={() => onApp(app.name, true)}
                  title={`A copy in ${owner}'s own folder, outside the example`}
                >
                  Copy to {owner}
                </Key>
              )}
            </span>
          )}
        </div>
      )}
      {mediaOf(path) && media(path, "")}
      {t === "csv" && text !== null && <CsvPlot text={text} />}
      {isWebPage(path) && !guest && <WebPageBar path={path} />}
      {text !== null && (
        <div className="fedit">
          <Editor
            key={path}
            path={path}
            states={states}
            extra={lines?.extension}
            onView={(v) => {
              onView?.(v);
              if (v) lines?.count(v);
            }}
            value={text}
            language={language}
            session={session}
            settings={look.settings}
            appTheme={look.appTheme}
            ariaLabel={`${baseName(path)}, ${language.label}`}
            readOnly={readOnly}
            keys={keys}
            onChange={onChange}
          />
        </div>
      )}
    </div>
  );
}
