// What a browser keeps from a page over plain http (a hub shared on a home network, server/share.ts) and Malachite uses:
// the clipboard and the capture of its tab. Text is copied the older way; what has none says so in plain words. On
// localhost, in Malachite's own window, the browser has them all and nothing here acts.
import type { Command } from "@paperboatlab/ui";
import { toast } from "./help.ts";

const unsafe = (what: string) => {
  const t = toast("malachite.msg.needs-safe-origin", { what });
  return `${t.title}: ${t.detail}`;
};

/** The older way to copy: the browser's copy command, its text given as it asks for it. */
function copyText(text: string) {
  const give = (e: ClipboardEvent) => {
    e.clipboardData?.setData("text/plain", text);
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  document.addEventListener("copy", give, { capture: true });
  try {
    if (!document.execCommand("copy")) throw new Error(unsafe("Copying"));
  } finally {
    document.removeEventListener("copy", give, { capture: true });
  }
}

if (typeof window !== "undefined" && !window.isSecureContext && !navigator.clipboard) {
  const no = async () => {
    throw new Error(unsafe("Copying a picture"));
  };
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text: string) => copyText(text), write: no, read: no, readText: no },
  });
  // named before `write` is called with one
  (window as { ClipboardItem?: unknown }).ClipboardItem ??= class {};
}

/** Screenshot and annotate's commands, off with why where the browser can't capture the tab. */
export const captureCommands = (commands: Command[]): Command[] =>
  typeof navigator === "undefined" || navigator.mediaDevices
    ? commands
    : commands.map((c) => ({ ...c, enabled: false, why: unsafe("The capture of this tab") }));
