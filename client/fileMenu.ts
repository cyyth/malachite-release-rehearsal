// The file menu, given to the kit's FileTree: the same groups in the same order in
// every app; Malachite's own group under its name; the owner's group for the other apps' files, greyed
// with why: run there (Open in), or not installed yet. No entry: the tree's empty space (new things at the root).
import { type MenuEntry, type MenuItem, webPageItem } from "@paperboatlab/ui";
import type { FileEntry } from "@paperboatlab/ui/files";
import type { StaleLinks } from "./api.ts";
import { ownerOf, extOf } from "./files.tsx";
import { guest } from "./guest.ts";
import { MAKE_ITEM } from "./makeWords.ts";

export type FileActions = {
  open: (p: string, side?: boolean) => void;
  newNote: (dir: string) => void;
  newFolder: (dir: string) => void;
  rename: (p: string) => void;
  /** A drag in the tree: a move, one step of undo in Files; true once moved. */
  move: (from: string, to: string) => Promise<boolean>;
  trash: (p: string) => void;
  seal: (p: string) => void;
  copy: (text: string, what: string) => void;
  reveal: (p: string) => void;
  graph: (p: string) => void;
  backlinks: (p: string) => void;
  backlinkCount: (p: string) => number;
  sealed: (p: string) => boolean;
  /** Make a package from these…: the note, or the folder's files. */
  makePackage: (p: string) => void;
  /** Open in <app>: the kit's item for the installed app that opens it (openInItem), or null. */
  openIn: (p: string) => MenuItem | null;
  /** The links that still name this file by an old name (renamed outside Malachite): what Rewrite links rewrites. */
  staleLinks?: (p: string) => StaleLinks[];
  /** Rewrite links to this note: those that still name it by an old name now name it where it is; one step of undo. */
  rewriteLinks?: (p: string) => void;
  /** A folder's icon, an emoji (undefined: Reset icon); one step of undo in Files. */
  setIcon?: (p: string, icon: string | undefined, was: string | undefined) => void;
  /** Set icon…: the kit's emoji picker under the folder's row (fileTree.tsx gives it). */
  pickIcon?: (e: FileEntry) => void;
  /** Why nothing in the hub can change (an example where it is: copy it to change it), or undefined. */
  locked?: string;
};

/** `tab`: for a tab's menu, which leaves out the Open group (the tab is open). */
export function fileMenu(e: FileEntry | undefined, a: FileActions, tab = false): MenuEntry[] {
  const ro = a.locked ? { disabled: true, why: a.locked } : {}; // a change greyed with why
  if (!e)
    return [
      { id: "new", label: "New file…", shortcut: "Ctrl N", icon: "new-file", run: () => a.newNote(""), ...ro },
      { id: "folder", label: "New folder", icon: "new-folder", run: () => a.newFolder(""), ...ro },
    ];
  const dir = e.kind === "folder",
    t = extOf(e.path),
    owner = ownerOf(e.path)?.label,
    name = e.name.replace(/\.md$/, "");
  const items: MenuEntry[] = [];
  if (!dir && !tab) {
    items.push({ id: "open", label: "Open", shortcut: "Enter", run: () => a.open(e.path) });
    items.push({ id: "side", label: "Open to the side", shortcut: "Ctrl Enter", run: () => a.open(e.path, true) });
    const there = a.openIn(e.path); // its app, installed; an app the manifests name but isn't here says so
    const page = guest ? null : webPageItem(e.path); // a web page: Malachite shows its source, the browser the page
    if (page) items.push(page);
    if (there) items.push(there);
    else if (owner && !guest)
      items.push({
        id: "in",
        label: `Open in ${owner}`,
        icon: "link-external",
        disabled: true,
        why: `${owner} isn't installed yet`,
        run: () => {},
      });
  } else if (dir) {
    items.push({ id: "new", label: "New file here…", shortcut: "Ctrl N", run: () => a.newNote(e.path), ...ro });
    items.push({ id: "folder", label: "New folder here", run: () => a.newFolder(e.path), ...ro });
  }
  if (t === "md") {
    items.push(
      "-",
      { group: "Malachite" },
      {
        id: "seal",
        label: "Seal…",
        icon: "lock",
        disabled: a.sealed(e.path),
        why: "It is sealed",
        run: () => a.seal(e.path),
        ...ro,
      },
    );
  } else if (owner && !guest) {
    items.push(
      "-",
      { group: owner },
      {
        id: "app",
        label: owner === "Simplicial" ? "Run the station" : owner === "Julix" ? "Run all cells" : "Simulate",
        // Malachite can't have another app run a file: greyed, saying where it runs, or why not yet
        disabled: true,
        why: a.openIn(e.path) ? `${owner} runs it: Open in ${owner} first` : `${owner} isn't installed yet`,
        run: () => {},
      },
    );
  }
  // a package of it: notes become templates; the dialog greys what nothing takes
  if (!guest)
    items.push("-", { id: "make", label: MAKE_ITEM, icon: "package", run: () => a.makePackage(e.path), ...ro });
  items.push("-", { id: "rename", label: "Rename…", shortcut: "F2", run: () => a.rename(e.path), ...ro });
  // a folder's own emoji (paperboat-ui#358): drawn by the kit's tree, kept in .paperboat/icons.toml
  if (dir && !e.ghost && a.pickIcon && a.setIcon) {
    const { pickIcon, setIcon } = a;
    items.push({ id: "set-icon", label: "Set icon…", run: () => pickIcon(e), ...ro });
    if (e.icon)
      items.push({ id: "reset-icon", label: "Reset icon", run: () => setIcon(e.path, undefined, e.icon), ...ro });
  }
  // renamed outside Malachite: the links that still name it by an old name, rewritten here (malachite#327)
  const stale = dir ? [] : (a.staleLinks?.(e.path) ?? []);
  if (stale.length) {
    const links = stale.reduce((n, x) => n + x.links, 0),
      notes = stale.reduce((n, x) => n + x.notes, 0);
    items.push({
      id: "rewrite",
      label: /\.md$/i.test(e.path) ? "Rewrite links to this note" : "Rewrite links to this file",
      icon: "references",
      meta: `${links} in ${notes}`,
      run: () => a.rewriteLinks?.(e.path),
      ...ro,
    });
  }
  items.push("-");
  if (!dir)
    items.push({ id: "link", label: `Copy link  [[${name}]]`, icon: "copy", run: () => a.copy(`[[${name}]]`, "Link") });
  items.push({ id: "path", label: "Copy path", icon: "copy", run: () => a.copy(e.path, "Path") });
  if (!guest) items.push({ id: "reveal", label: "Reveal in file manager", run: () => a.reveal(e.path) });
  if (!dir)
    items.push(
      "-",
      { id: "graph", label: "Show in graph", run: () => a.graph(e.path) },
      { id: "back", label: `Backlinks  ${a.backlinkCount(e.path)}`, run: () => a.backlinks(e.path) },
    );
  items.push("-", { id: "trash", label: "Move to trash", shortcut: "Del", run: () => a.trash(e.path), ...ro });
  return items[0] === "-" ? items.slice(1) : items;
}
