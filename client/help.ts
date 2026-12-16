// Malachite's help ids and its way into the docs (paperboat-ui docs/export.md): every panel, page and dialog has a
// stable id; F1 with the focus in one opens its page in the docs' Interface reference, and a message's Learn more its
// entry in Messages, both at the docs of the version running (`next` for a build that isn't a release: __DOCS__,
// scripts/build.ts). `npm run docs:export` writes INTERFACE and the catalogue (shared/messages.ts) to
// docs/export/help-ids.json.
import { appDocs, describe } from "@paperboatlab/ui";
import type { HelpEntry } from "@paperboatlab/ui/export";
import { MESSAGES } from "../shared/messages.ts";

declare const __DOCS__: string; // scripts/build.ts: a release's version, else "next"

/** The app's name in the docs' URLs. */
export const APP = "malachite";

/** Every panel, page and dialog, by its help id, in window order: the Start page, then the window left to right and
 *  top to bottom (the rail, the notices, the Notes page and its panels, the other pages), then the dialogs.
 *  `HELP.<name>` is what the page uses. */
export const INTERFACE = [
  { id: "malachite.page.start", kind: "page", title: "Start" },
  { id: "malachite.panel.rail", kind: "panel", title: "Rail" },
  { id: "malachite.panel.example-banner", kind: "panel", title: "Example banner" },
  { id: "malachite.panel.hub-needs", kind: "panel", title: "The hub's packages" },
  { id: "malachite.page.notes", kind: "page", title: "Notes" },
  { id: "malachite.panel.files", kind: "panel", title: "Files", parent: "malachite.page.notes" },
  { id: "malachite.panel.trash", kind: "panel", title: "Trash", parent: "malachite.page.notes" },
  { id: "malachite.panel.note", kind: "panel", title: "Note", parent: "malachite.page.notes" },
  { id: "malachite.panel.links", kind: "panel", title: "Links", parent: "malachite.page.notes" },
  { id: "malachite.page.views", kind: "page", title: "Views" },
  { id: "malachite.page.graph", kind: "page", title: "Graph" },
  { id: "malachite.page.log", kind: "page", title: "Activity log" },
  { id: "malachite.page.reader", kind: "page", title: "Malachite reader" },
  { id: "malachite.dialog.search", kind: "dialog", title: "Search (Ctrl K)" },
  { id: "malachite.dialog.settings", kind: "dialog", title: "Settings" },
  { id: "malachite.dialog.about", kind: "dialog", title: "About Malachite" },
  { id: "malachite.dialog.connect-hub", kind: "dialog", title: "Connect to a hub" },
  { id: "malachite.dialog.new-hub", kind: "dialog", title: "New hub" },
  { id: "malachite.dialog.not-a-hub", kind: "dialog", title: "Not a hub" },
  { id: "malachite.dialog.server-gone", kind: "dialog", title: "Malachite stopped" },
  { id: "malachite.dialog.typed-path", kind: "dialog", title: "Type a path" },
  { id: "malachite.dialog.open-from-hub", kind: "dialog", title: "Open from the hub" },
  { id: "malachite.dialog.save-to-hub", kind: "dialog", title: "Save as, in the hub" },
  { id: "malachite.dialog.unsaved", kind: "dialog", title: "Save changes?" },
  { id: "malachite.dialog.changed-on-disk", kind: "dialog", title: "A file changed on disk" },
  { id: "malachite.dialog.new-file", kind: "dialog", title: "New file" },
  { id: "malachite.dialog.new-folder", kind: "dialog", title: "New folder" },
  { id: "malachite.dialog.template-picker", kind: "dialog", title: "New note from a template" },
  { id: "malachite.dialog.template-name", kind: "dialog", title: "Name the note from a template" },
  { id: "malachite.dialog.rename", kind: "dialog", title: "Rename" },
  { id: "malachite.dialog.move-folder", kind: "dialog", title: "Move a large folder" },
  { id: "malachite.dialog.toc-line", kind: "dialog", title: "Change the line too" },
  { id: "malachite.dialog.rename-from-toc", kind: "dialog", title: "Rename the note too" },
  { id: "malachite.dialog.seal", kind: "dialog", title: "Seal a note" },
  { id: "malachite.dialog.property-value", kind: "dialog", title: "A property's value" },
  { id: "malachite.dialog.restore-version", kind: "dialog", title: "Restore a version" },
  { id: "malachite.dialog.empty-trash", kind: "dialog", title: "Empty the trash" },
  { id: "malachite.dialog.view-name", kind: "dialog", title: "Name a view" },
  { id: "malachite.dialog.rename-hub", kind: "dialog", title: "Rename the hub" },
  { id: "malachite.dialog.remove-hub", kind: "dialog", title: "Remove a hub from your list" },
  { id: "malachite.dialog.hub-question", kind: "dialog", title: "A hub's packages" },
  { id: "malachite.dialog.make-package", kind: "dialog", title: "Make a package" },
  { id: "malachite.dialog.choose-folder", kind: "dialog", title: "Choose a folder" },
  { id: "malachite.dialog.example-offer", kind: "dialog", title: "Open an example of a package you don't have" },
  { id: "malachite.dialog.app-switcher", kind: "dialog", title: "Switch app" },
] as const satisfies readonly HelpEntry[];

/** The ids by name (`HELP.files`), the docs at this version (a release's own, else "next": __DOCS__, the kit's
 *  docsVersion in scripts/build.ts), a catalogue message as a toast with Learn more (`toast`, and `news` for one the
 *  server worded), F1 and Malachite's docs: the kit's appDocs, from Malachite's ids and messages. */
/** A message's words with its keys as this machine shows them: "Ctrl Z" is "⌘ Z" on a Mac (the kit's describe). The
 *  catalogue keeps the registry's form, which its docs page shows. */
export const keyWords = (text: string) => text.replace(/\bCtrl\b/g, () => describe("Ctrl"));
const SHOWN = MESSAGES.map((m: { title: string; detail?: string }) => ({
  ...m,
  title: keyWords(m.title),
  ...(m.detail !== undefined ? { detail: keyWords(m.detail) } : {}),
})) as unknown as typeof MESSAGES;

export const { HELP, docsAt, docsUrl, toast, news, f1Key, openDocs } = appDocs({
  app: APP,
  version: typeof __DOCS__ === "string" ? __DOCS__ : undefined,
  ids: INTERFACE,
  messages: SHOWN,
});
