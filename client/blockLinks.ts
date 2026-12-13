// What Blocks asks the page about a note's links and embeds: what the embed pickers offer (the hub's notes, their
// sections and other files; for media, From this computer… and the hub's files of that kind), files dropped or pasted
// in, Create "name" for an embed not written yet, where a link goes and what it says on hover, what a link's ⋯
// offers, and a Mermaid fence converted to a drawing. What it needs from the page comes in `BlockLinksEnv`.
import type { IconName, MenuEntry, Toast } from "@paperboatlab/ui";
import { fileIconFor } from "@paperboatlab/ui/files";
import { folderOf } from "@paperboatlab/ui/hub";
import { baseName } from "@paperboatlab/ui/workspace";
import { diagramPath, fromMermaid, isDiagram, linkPath, toSvg } from "../shared/diagram.ts";
import { split } from "../shared/frontmatter.ts";
import { api, type Item, type NoteData } from "./api.ts";
import { createIn, createPath, startable } from "./create.ts";
import type { Dropped, EmbedTarget } from "./editor/BlockEditor.tsx";
import { linkActions } from "./fileActions.ts";
import { headings } from "../shared/reader/content.ts";
import { mediaOf } from "./files.tsx";
import { toast } from "./help.ts";

export type BlockLinksEnv = {
  current: string | null;
  items: Item[];
  note: NoteData | null;
  /** Why the open hub can't change (an example), as drawn; `lockedRef` as it is now. */
  locked: string | undefined;
  lockedRef: { current: string | undefined };
  resolve: (name: string) => string | null;
  uploadBeside: (files: File[]) => Promise<string[]>;
  createFiles: (paths: string[], openIt: boolean) => Promise<(string | undefined | null)[]>;
  glance: (p: string) => void;
  onLink: (target: string, missing: boolean, embed?: boolean) => unknown;
  reload: () => void;
  show: (t: Omit<Toast, "id"> & { id?: number }) => number;
  fail: (e: unknown) => void;
};

/** What a link's or embed's ⋯ (and its right-click menu) is asked about. */
export type LinkMenuFor = {
  /** The target as written: `x` of `[[x#part|words]]`. */
  target: string;
  /** `![[…]]`: an embed; its copied link keeps the `!`. */
  embed: boolean;
  /** Opens the picker to change the link or the embed; left out where it can't be changed in place. */
  edit?: () => void;
};

/** The open note's link actions, for the ⋯ on a link or an embed (malachite#327). The page that draws last says what
 *  they do: BlockEditor and embedBlock draw the menus and aren't given the page's props; one note page in a window. */
let drawn: ((o: LinkMenuFor) => MenuEntry[]) | null = null;
export const linkMenu = (o: LinkMenuFor): MenuEntry[] => drawn?.(o) ?? [];

export function blockLinks(env: BlockLinksEnv) {
  const {
    current,
    items,
    note,
    locked,
    lockedRef,
    resolve,
    uploadBeside,
    createFiles,
    glance,
    onLink,
    reload,
    show,
    fail,
  } = env;
  /** What Blocks' embed picker offers: the hub's notes (by name, as a wikilink finds them), their sections, its other
   *  files (a flow, a run card's .jl, a table); not this note, and not diagrams ('/' Diagram draws those). */
  const embedTargets = async (e: { wiki: boolean; target: string; accept: string | null }): Promise<EmbedTarget[]> => {
    if (!e.wiki) return mediaTargets(e.accept ?? mediaOf(e.target) ?? "image");
    const here = current,
      files = items.filter((i) => i.path !== here && !isDiagram(i.path) && !i.path.startsWith("."));
    // a file as a wikilink names it: its shortest unique name, or as the embed asked about writes it when that names it
    // too (![[flows/mix.psf]]: from the hub's root), so the picker's "Embedded now" finds it
    const asked = e.target.split("#")[0].trim(),
      byPath = asked.includes("/") && here ? createPath(asked, true, here) : null;
    const link = (p: string, short: string) =>
      byPath === p
        ? asked
        : files.some((x) => x.path !== p && baseName(x.path).replace(/\.md$/, "") === short)
          ? p.replace(/\.md$/, "")
          : short;
    const notes = files.filter((i) => i.type === "md");
    // a note's sections from its text: fetched as the picker opens (shortcut: every note's text, the first 200; an index of headings when hubs grow)
    const texts = await Promise.all(notes.slice(0, 200).map((n) => api.text(n.path).catch(() => "")));
    const out: EmbedTarget[] = [];
    notes.forEach((n) =>
      out.push({
        id: n.path,
        label: n.title || baseName(n.path).replace(/\.md$/, ""),
        group: "Notes",
        icon: "note",
        detail: n.path,
        target: link(n.path, baseName(n.path).replace(/\.md$/, "")),
        part: "",
        wiki: true,
      }),
    );
    notes.slice(0, 200).forEach((n, k) => {
      for (const h of headings(split(texts[k]).body))
        out.push({
          id: `${n.path}#${h.text}`,
          label: `${baseName(n.path).replace(/\.md$/, "")} › ${h.text}`,
          group: "Sections",
          icon: "list-flat",
          detail: n.path,
          target: link(n.path, baseName(n.path).replace(/\.md$/, "")),
          part: h.text,
          wiki: true,
        });
    });
    files
      .filter((i) => i.type !== "md")
      .forEach((f) =>
        out.push({
          id: f.path,
          label: baseName(f.path),
          group: "Files",
          icon: fileIconFor(baseName(f.path), "file", false).icon,
          detail: f.path,
          target: link(f.path, baseName(f.path)),
          part: "",
          wiki: true,
        }),
      );
    return out;
  };
  /** A hub path as a Markdown link from this note's folder (../ where it is elsewhere), encoded. */
  const linkFromNote = (p: string) => {
    const from = folderOf(current!).split("/").filter(Boolean),
      to = p.split("/");
    let k = 0;
    while (k < from.length && k < to.length - 1 && from[k] === to[k]) k++;
    return linkPath([...from.slice(k).map(() => ".."), ...to.slice(k)].join("/"));
  };
  /** A media embed's picker: From this computer… (copied in beside the note), then the hub's files of its kind. */
  const mediaTargets = (kind: string): EmbedTarget[] => [
    {
      id: "pc",
      label: "From this computer…",
      group: "Add",
      icon: "desktop-download",
      detail: "copied into the hub, beside the note",
      target: "",
      part: "",
      wiki: false,
      choose: () =>
        new Promise<string | null>((done) => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = `${kind}/*`;
          input.onchange = () => {
            const f = [...(input.files ?? [])];
            if (!f.length) return done(null);
            uploadBeside(f).then(
              (ps) => {
                reload();
                done(linkFromNote(ps[0]));
              },
              (err) => {
                fail(err);
                done(null);
              },
            );
          };
          input.oncancel = () => done(null);
          input.click();
        }),
    },
    ...items
      .filter((i) => mediaOf(i.path) === kind)
      .map((f) => ({
        id: f.path,
        label: baseName(f.path),
        group: "Files",
        icon: (kind === "audio" ? "volume" : "file-media") as IconName,
        detail: f.path,
        target: linkFromNote(f.path),
        part: "",
        wiki: false,
      })),
  ];
  /** Files pasted or dropped into the note in Blocks: copied in beside it; media an embed block, others a link. */
  const dropBlocks = async (files: File[]): Promise<Dropped[]> => {
    if (lockedRef.current) {
      show(toast("malachite.msg.not-added", { why: lockedRef.current }));
      return [];
    }
    const id = show({
      ...toast("malachite.msg.adding", {
        what: files.length === 1 ? files[0].name || "a file" : `${files.length} files`,
      }),
      state: "working",
    });
    try {
      const paths = await uploadBeside(files);
      reload();
      show({
        id,
        ...toast("malachite.msg.added", {
          what: paths.length === 1 ? "a file" : `${paths.length} files`,
          where: folderOf(current!) || "the hub's root",
        }),
      });
      // another file: a [[link]] by its name, or its path where another file has that name
      return paths.map((p) =>
        mediaOf(p)
          ? { target: linkFromNote(p), embed: true }
          : {
              target: items.some((x) => x.path !== p && baseName(x.path) === baseName(p)) ? p : baseName(p),
              embed: false,
            },
      );
    } catch (e) {
      show({ id, ...toast("malachite.msg.not-added-error", { error: (e as Error).message ?? String(e) }) });
      return [];
    }
  };
  /** Blocks' picker offers Create “name” only for a name no file in the hub has (this note's, a diagram's) that
   *  stays in the hub (createIn), and not in an example. */
  const embedCreatable = (name: string) => {
    const p = current && createIn(name, current),
      n = name.trim().toLowerCase(),
      stem = (x: string) => baseName(x).replace(/\.md$/i, "").toLowerCase();
    return (
      !!p &&
      !locked &&
      !items.some((i) => i.path === p || baseName(i.path).toLowerCase() === n || stem(i.path) === stem(p))
    );
  };
  /** The file made, then the name its line is written with (resolved: never a path climbing out); null when it wasn't. */
  const embedCreate = async (name: string) => {
    const p = current && embedCreatable(name) ? createIn(name, current) : null;
    const made = p ? await createFiles([p], false) : [];
    if (!made[0]) return null;
    const short = baseName(made[0]).replace(/\.md$/i, "");
    return items.some(
      (x) => x.path !== made[0] && baseName(x.path).replace(/\.md$/i, "").toLowerCase() === short.toLowerCase(),
    )
      ? made[0].replace(/\.md$/i, "")
      : short;
  };
  /** A link in the note: where it goes, or what a click would create (null: nothing, a web or mail link). */
  const linkTarget = (t: string, wiki: boolean): { path: string } | { create: string } | null => {
    if (!current || (!wiki && /^[a-z][\w+.-]*:/i.test(t))) return null;
    const p = wiki ? resolve(t) : resolve(createPath(t, false, current));
    return p ? { path: p } : { create: createPath(t, wiki, current) };
  };
  /** What a link not written yet says on hover (a Markdown link only when it names a file Malachite starts). */
  const linkLook = (t: string, wiki: boolean) => {
    const to = linkTarget(t, wiki);
    if (!to || "path" in to || (!wiki && !startable(to.create))) return undefined;
    return startable(to.create) && !locked ? `Not written yet: click to create ${to.create}` : "Not written yet";
  };
  /** A click on a link: the web in a new tab, a note or file opened, one not written yet created (and opened). */
  const followLink = (t: string, _part: string, wiki = true) => {
    if (!wiki && /^(https?:|mailto:)/i.test(t)) {
      window.open(t, "_blank", "noopener");
      return;
    }
    const to = linkTarget(t, wiki);
    if (!to) return;
    if ("path" in to) glance(to.path);
    else onLink(to.create, true);
  };
  /** What a link's ⋯ offers (the editor's ActionKey and its menu at a right-click): Open, Rename…, Copy link, Edit
   *  link, Move to trash; a link to what isn't written yet: Create & open, Edit link, Copy link. */
  const menu = (o: LinkMenuFor): MenuEntry[] => {
    const a = linkActions(),
      to = linkTarget(o.target, true);
    if (!a || !to) return [];
    const ro = locked ? { disabled: true, why: locked } : {},
      bang = o.embed ? "!" : "",
      edit: MenuEntry[] = o.edit
        ? [{ id: "edit", label: o.embed ? "Edit embed" : "Edit link", icon: "edit", run: o.edit }]
        : [];
    if ("create" in to) {
      const link = `[[${o.target.trim()}]]`;
      return [
        { id: "create", label: "Create & open", icon: "new-file", run: () => onLink(to.create, true), ...ro },
        ...edit,
        { id: "copy", label: `Copy link  ${link}`, icon: "copy", run: () => a.copy(link, "Link") },
      ];
    }
    const p = to.path,
      note = /\.md$/i.test(p),
      // as the embed picker writes it: the file's name, or its path where another file has that name
      short = baseName(p).replace(/\.md$/i, ""),
      clash = items.some(
        (x) => x.path !== p && baseName(x.path).replace(/\.md$/i, "").toLowerCase() === short.toLowerCase(),
      ),
      link = `${bang}[[${clash ? p.replace(/\.md$/i, "") : short}]]`,
      stale = a.staleLinks?.(p) ?? [];
    return [
      { id: "open", label: note ? "Open note" : "Open file", icon: note ? "note" : "file", run: () => glance(p) },
      { id: "rename", label: "Rename…", icon: "rename", run: () => a.rename(p), ...ro },
      { id: "copy", label: `Copy link  ${link}`, icon: "copy", run: () => a.copy(link, "Link") },
      ...edit,
      // renamed outside Malachite: the links that still name it by an old name
      ...(stale.length
        ? [
            {
              id: "rewrite",
              label: note ? "Rewrite links to this note" : "Rewrite links to this file",
              icon: "references" as IconName,
              meta: `${stale.reduce((n, x) => n + x.links, 0)} in ${stale.reduce((n, x) => n + x.notes, 0)}`,
              run: () => a.rewriteLinks?.(p),
              ...ro,
            },
          ]
        : []),
      "-",
      { id: "trash", label: "Move to trash", icon: "trash", run: () => a.trash(p), ...ro },
    ];
  };
  drawn = menu;
  /** A Mermaid fence's Convert to a drawing: its flowchart a .diagram.svg beside the
   *  note; the link to put in the fence's place, or null (refused, or not a flowchart). */
  const mermaidToDrawing = async (src: string): Promise<string | null> => {
    if (!current) return null;
    if (lockedRef.current || note?.sealed) {
      show(toast("malachite.msg.not-converted", { why: lockedRef.current ?? "the note is sealed" }));
      return null;
    }
    const d = fromMermaid(src);
    if (!d) {
      show(toast("malachite.msg.not-a-flowchart"));
      return null;
    }
    const p = diagramPath(current, (x) => items.some((i) => i.path === x)),
      dir = folderOf(current);
    try {
      await api.save(p, toSvg(d));
    } catch (e) {
      fail(e);
      return null;
    }
    reload();
    show(toast("malachite.msg.converted", { path: p, shapes: d.shapes.length, arrows: d.arrows.length }));
    return linkPath(dir ? p.slice(dir.length + 1) : p);
  };
  return { embedTargets, dropBlocks, embedCreatable, embedCreate, linkLook, followLink, mermaidToDrawing };
}
