// The window while its Malachite doesn't answer (connection.ts, malachite#558), and others' page whose sign-in ended or
// whose hub was closed. It goes on by itself once its own hub answers, so there is nothing to choose: the dialog says
// what it waits for and whether something typed isn't saved, and gives that to read and to copy.
import { Dialog, Key, windowControls } from "@paperboatlab/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { look, lostSince, onWay, type Way, wayNow } from "./connection.ts";
import { guest } from "./guest.ts";
import { HELP } from "./help.ts";

/** A start again takes a moment: a loss is said once it lasts this long, and as Malachite stopped after a minute. */
const SAY_MS = 700,
  STOPPED_MS = 60_000;

const TITLE: Record<Exclude<Way, "here">, string> = {
  lost: "Malachite isn't answering",
  other: "Malachite stopped",
  "signed-out": "Sign in again",
  "hub-closed": "The hub is closed",
};
const WORDS: Record<Exclude<Way, "here">, string> = {
  lost: "This window keeps trying, and goes on by itself once Malachite answers.",
  other:
    "Another hub, or another app, answers at this window's address now. The window can't go on with it: copy what you need, then reload.",
  "signed-out":
    "Your sign-in here ended. Sign in in a new tab, and this one goes on by itself: what you typed is still here, and is saved then.",
  "hub-closed":
    "The computer that shares this hub closed it, or opened another. Once it is open there again, this window goes on by itself.",
};

/** `unsaved`: what is typed and not yet in its file, the shown one's first. */
export function Disconnected({ unsaved, live }: { live?: boolean; unsaved: () => { path: string; text: string }[] }) {
  const way = useSyncExternalStore(onWay, wayNow);
  const [closed, setClosed] = useState<Way | null>(null); // by who reads it: it isn't opened again for each save
  const [, redraw] = useState(0);
  const [tried, setTried] = useState(false);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    setTried(false);
    setCopied("");
    if (way === "here") return setClosed(null);
    const at = [SAY_MS, STOPPED_MS].map((ms) =>
      setTimeout(() => redraw((n) => n + 1), Math.max(0, lostSince() + ms - Date.now()) + 1),
    );
    return () => at.forEach(clearTimeout);
  }, [way]);
  const lasted = Date.now() - lostSince();
  if (way === "here" || way === closed || (way === "lost" && lasted < SAY_MS)) return null;
  if (live && way === "lost")
    return (
      <div className="live-offline" role="status">
        No connection · You can keep typing{" "}
        <Key size="sm" onClick={() => void look()}>
          Try now
        </Key>
      </div>
    );
  const ended = way === "signed-out" || way === "hub-closed",
    stopped = way === "lost" && lasted >= STOPPED_MS,
    texts = unsaved(),
    win = windowControls();
  const copy = (path: string, text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(path),
      () => setCopied(""),
    );
  return (
    <Dialog
      help={HELP["server-gone"]}
      className="disconnected"
      title={stopped ? TITLE.other : TITLE[way]}
      wait
      onClose={() => ended && setClosed(way)}
      actions={
        <>
          {way === "signed-out" && <Key onClick={() => window.open("/", "_blank")}>Sign in, in a new tab</Key>}
          {win && !guest && <Key onClick={() => win.close()}>Close window</Key>}
          {way === "other" ? (
            <Key kind="primary" onClick={() => location.reload()}>
              Reload
            </Key>
          ) : (
            <Key kind="primary" onClick={() => void look().then(() => setTried(true))}>
              Try now
            </Key>
          )}
        </>
      }
    >
      <p>
        {stopped && "Nothing has answered at this window's address for a minute. "}
        {WORDS[way]}
        {way === "lost" && guest && " The computer that shares this hub may be off, or this one off its network."}
      </p>
      {tried && way !== "other" && (
        <p role="alert">
          {way === "signed-out"
            ? "Not signed in yet: sign in in the new tab first."
            : way === "hub-closed"
              ? "The hub isn't open there yet."
              : "Still no answer."}
        </p>
      )}
      {texts.length ? (
        <>
          <p>
            <b>Not saved yet</b>
            {way === "other" ? ":" : ", and saved as soon as the window goes on:"}
          </p>
          {texts.map(({ path, text }) => (
            <div key={path} className="unsaved-text">
              <div>
                <span>{path}</span>
                <Key onClick={() => void copy(path, text)}>{copied === path ? "Copied" : "Copy"}</Key>
              </div>
              <textarea readOnly aria-label={`What you typed in ${path}`} value={text} />
            </div>
          ))}
        </>
      ) : (
        <p>Everything you typed is saved.</p>
      )}
    </Dialog>
  );
}
