// The page opened from another computer, on a hub shared with `malachite --share` (server/share.ts): the server says so
// on <html>. What others can't do there isn't shown, or says why; the server refuses it all the same. In Malachite's own
// window `guest` is null.
import type { Command } from "@paperboatlab/ui";
import type { SettingsIO } from "@paperboatlab/ui/workspace";

export const appBase = typeof document === "undefined" ? "" : (document.documentElement.dataset.base ?? "");
const said = typeof document === "undefined" ? undefined : document.documentElement.dataset.guest;
/** Others' page, and whether cells run from it; null: Malachite's own window. */
export const guest: { cells: boolean } | null = said ? { cells: said === "cells" || said === "julia" } : null;

/** Others are on this hub too, here or in the window of the computer that shares it: a change that comes in is
 *  someone's typing, and not this window's to undo. */
export const sharedHub = !!guest || (typeof document !== "undefined" && "shared" in document.documentElement.dataset);

/** Why others' page can't go on as it is (Disconnected.tsx). */
export type Gone = "signed-out" | "hub-closed";
export const GONE: Record<Gone, "malachite.msg.share-sign-in" | "malachite.msg.share-hub-closed"> = {
  "signed-out": "malachite.msg.share-sign-in",
  "hub-closed": "malachite.msg.share-hub-closed",
};
/** What a refusal with this message says of it. */
export const goneBy = (id: string | undefined): Gone | undefined =>
  guest && id ? (Object.keys(GONE) as Gone[]).find((g) => GONE[g] === id) : undefined;

/** Why a cell doesn't run from here, or undefined: it does. */
export const NO_CELLS =
  guest && !guest.cells
    ? "Cells run only on the computer that shares this hub, unless Malachite is started there with --share-cells"
    : undefined;

/** Why the whole hub isn't restored from here, or undefined: it is. */
export const NO_WHOLE_HUB = guest ? "The whole hub is restored only on the computer that shares it" : undefined;

/** What the page asks for by itself and others don't get: what it goes on with instead, as if there were none. */
const NONE: Record<string, unknown> = {
  "GET /api/recent": { version: 1, recent: [] },
  "POST /api/recent": {},
  "GET /api/hubs": [],
  "GET /api/apps": [],
  "GET /api/examples": [],
  "GET /api/templates": [],
  "GET /api/sessions": [],
  "POST /api/hub/packages/open": {
    hub: "",
    author: "",
    trusted: false,
    installed: [],
    failed: [],
    ask: [],
    clash: [],
    notice: [],
  },
  // a cell can still be written
  ...(NO_CELLS
    ? { "GET /api/runtimes": { sessions: [], runtimes: ["julia", "python"].map((name) => ({ name, version: "" })) } }
    : {}),
};
/** The answer to a request others don't send, or undefined: send it. */
export const unasked = (method: string, url: string): unknown =>
  guest ? structuredClone(NONE[`${method} ${url.split("?")[0]}`]) : undefined;

/** The commands others haven't: other hubs and folders, and the computer's apps, packages and runtimes. */
const OFF =
  /^(file\.(open|openFolder|recent|connect|saveAs|closeWorkspace)|note\.(fromTemplate|makePackage|runtimes)|reader\.export|hub\.switch|example:.*)$/;
const CELL_COMMANDS = /^note\.(runall|restart\..*)$/;

/** The window's commands as others have them. */
export const guestCommands = (commands: Command[]): Command[] =>
  !guest
    ? commands
    : [
        ...commands,
        ...(appBase
          ? [
              {
                id: "file.signOut",
                label: "Sign out of shared hub",
                menu: "file",
                group: "session",
                run: () => {
                  const form = document.createElement("form");
                  form.method = "post";
                  form.action = appBase.slice(0, -"malachite".length) + "auth/sign-out";
                  document.body.append(form);
                  form.submit();
                },
              },
            ]
          : []),
      ]
        .filter((c) => (appBase && c.id === "hub.switch") || !OFF.test(c.id))
        .map((c) => (NO_CELLS && CELL_COMMANDS.test(c.id) ? { ...c, enabled: false, why: NO_CELLS } : c));

export const cellRestriction = (lang: string) =>
  said === "julia" && lang !== "julia" ? "Only Julia is enabled in this hub." : NO_CELLS;

const KEY = "malachite.guest.settings";
const kept = (): Record<string, unknown> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
/** Others' settings (the theme, the sizes, the editor): in their own browser, never the computer's settings.json. */
export const guestSettings: SettingsIO = {
  get: async () => kept(),
  put: async (patch) => {
    const was = kept(),
      { $fill: fill, ...set } = patch as Record<string, unknown>;
    const now = { ...was, ...set, ...(fill ? was : {}), rev: (Number(was.rev) || 0) + 1 };
    localStorage.setItem(KEY, JSON.stringify(now));
    return now;
  },
};
