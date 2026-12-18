// An embed in place: a line that is only ![[file]] or ![alt](path) is drawn whole by the
// app: a diagram (its surface opens in place to edit), a flow card, a note's section, a run card,
// media; a draft (a new diagram from '/') is the drawing surface until Done writes the file.
import type { MenuEntry } from "@paperboatlab/ui";
import type { Node } from "prosemirror-model";
import { closeHistory } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import type { Decoration, EditorView, NodeView } from "prosemirror-view";
import { linkMenu } from "../blockLinks.ts";
import { asEmbed, schema } from "../../shared/noteDocument.ts";
import { wikiLink } from "../../shared/wikilink.ts";
import { isClosed, liveKey } from "./livePlugin.ts";

/** Where a link's or embed's ⋯ and its right-click menu are drawn (the editor's React tree: BlockEditor), and what
 *  they offer (the page's `linkMenu`). A note that can't change has neither. */
export type LinkActs = {
  /** The ⋯ in `el`; its entries are made when its menu opens. */
  mount: (el: HTMLElement, get: () => MenuEntry[], title: string, embed: boolean) => void;
  unmount: (el: HTMLElement) => void;
  /** The same menu at the pointer (a right-click). */
  open: (get: () => MenuEntry[], point: { x: number; y: number }, title: string, embed: boolean) => void;
};

/** An embed's ⋯ at its corner and its menu at a right-click, in `dom` (a block or one drawn in its line). `get`:
 *  what its menu offers, or nothing when the embed has no actions. */
function embedActs(dom: HTMLElement, acts: LinkActs | undefined, get: () => MenuEntry[], title: string) {
  if (!acts) return () => {};
  const key = document.createElement("span");
  key.className = "pm-eacts";
  dom.append(key);
  acts.mount(key, get, title, true);
  dom.addEventListener("contextmenu", (e) => {
    if (!get().length) return;
    e.preventDefault();
    e.stopPropagation();
    acts.open(get, { x: e.clientX, y: e.clientY }, title, true);
  });
  return () => acts.unmount(key);
}

/** `accept`: a new media embed's kind ("image", "video", "audio"), what its picker offers; never written. */
export type EmbedAttrs = {
  wiki: boolean;
  target: string;
  part: string;
  alt: string;
  title: string | null;
  draft: boolean;
  accept: string | null;
};
/** What the app draws: the embed's parts, and how it changes it (a draft written, a caption) or takes it out. */
/** `inline`: a picture, a video or a sound embedded mid-sentence (drawn in its line; no caption field). */
export type EmbedSlot = EmbedAttrs & {
  set: (attrs: Partial<EmbedAttrs>) => void;
  remove: () => void;
  inline?: boolean;
};
/** `pick`: the picker opened under the block (a new embed from '/', or a click on one that links a note or a file). */
export type EmbedSlots = {
  mount: (el: HTMLElement, e: EmbedSlot) => void;
  unmount: (el: HTMLElement) => void;
  pick?: (el: HTMLElement, e: EmbedSlot) => void;
};

export class EmbedView implements NodeView {
  dom: HTMLElement;
  node: Node;
  view: EditorView;
  getPos: () => number | undefined;
  slots?: EmbedSlots;
  /** Takes the ⋯ out again (the editor's React tree drew it). */
  private unkey?: () => void;
  closed = false;
  constructor(
    node: Node,
    view: EditorView,
    getPos: () => number | undefined,
    slots?: EmbedSlots,
    acts?: LinkActs,
    decorations: readonly Decoration[] = [],
  ) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.slots = slots;
    this.closed = isClosed(decorations) || !!liveKey.getState(view.state)?.closed;
    this.dom = document.createElement("div");
    this.dom.className = "pm-embed";
    this.dom.contentEditable = "false";
    this.mount();
    // the ⋯ at its corner and the same menu at a right-click (malachite#327): a `![[…]]` embed, never a draft
    this.unkey = embedActs(
      this.dom,
      acts,
      () => {
        const a = this.node.attrs as EmbedAttrs;
        if (!this.view.editable || this.closed || !a.wiki || a.draft || !a.target.trim()) return [];
        return linkMenu({ target: a.target, embed: true, edit: () => this.slots?.pick?.(this.dom, this.slot()) });
      },
      (node.attrs.target as string).trim(),
    );
    if (this.picking() && !this.closed)
      setTimeout(() => {
        if (!this.closed) this.slots?.pick?.(this.dom, this.slot());
      });
    // a click on an embed (not on what is in it: a button, a link, a player, the caption, a diagram) picks another
    this.dom.addEventListener("click", (e) => {
      const a = this.node.attrs as EmbedAttrs;
      if (
        !this.view.editable ||
        this.closed ||
        a.draft ||
        (e.target as Element).closest(
          "button, a, input, textarea, select, video, audio, iframe, .dg-fig, .dg-surf, .media:not(.img)",
        )
      )
        return;
      this.slots?.pick?.(this.dom, this.slot());
    });
  }
  /** A new note-or-file or media embed: nothing picked yet. */
  picking() {
    const a = this.node.attrs as EmbedAttrs;
    return a.draft && !a.target && (a.wiki || !!a.accept);
  }
  mount() {
    this.slots?.mount(this.dom, this.slot());
  }
  slot(): EmbedSlot {
    const at = () => this.getPos();
    return {
      ...(this.node.attrs as EmbedAttrs),
      // a draft written is no step of its own: one undo takes back the '/' pick that made it, as any kind's. Another
      // pick for one drawn is a step (Ctrl Z brings back what it embedded)
      set: (attrs) => {
        const p = at();
        if (p !== undefined && !this.closed)
          this.view.dispatch(
            this.view.state.tr
              .setNodeMarkup(p, undefined, { ...this.node.attrs, ...attrs })
              .setMeta("addToHistory", !this.node.attrs.draft),
          );
      },
      // a draft taken away (nothing drawn or picked) isn't a step either: the undo of its '/' pick leaves the '/'
      remove: () => {
        const p = at();
        if (p !== undefined && !this.closed)
          this.view.dispatch(
            this.view.state.tr.delete(p, p + this.node.nodeSize).setMeta("addToHistory", !this.node.attrs.draft),
          );
        if (!this.closed) this.view.focus();
      },
    };
  }
  update(node: Node, decorations: readonly Decoration[]) {
    if (node.type !== schema.nodes.embed) return false;
    const wasClosed = this.closed;
    this.closed = isClosed(decorations);
    const changed = JSON.stringify(node.attrs) !== JSON.stringify(this.node.attrs);
    this.node = node;
    if (changed || wasClosed !== this.closed) this.mount();
    return true;
  }
  /** What is in it is the app's (a player, a drawing surface, its keys): ProseMirror leaves its events alone. */
  stopEvent() {
    return true;
  }
  ignoreMutation() {
    return true;
  }
  destroy() {
    this.slots?.unmount(this.dom);
    this.unkey?.();
  }
}

/** An embed block in place of the empty line the caret is on (else under the line), the caret after it. */
export function insertEmbed(view: EditorView, attrs: Partial<EmbedAttrs>) {
  const E = schema.nodes.embed,
    { $from } = view.state.selection,
    para = $from.parent,
    at = $from.before();
  const node = E.create(attrs),
    empty = !para.content.size;
  const tr = empty
    ? view.state.tr.replaceWith(at, at + para.nodeSize, [node, schema.nodes.paragraph.create()])
    : view.state.tr.insert($from.after(), [node, schema.nodes.paragraph.create()]);
  const after = (empty ? at : $from.after()) + node.nodeSize + 1;
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after)));
  view.focus();
}

/** `![[target]]` picked where `![` was typed (`from` to `to`): the line it makes alone is the card, written as it is
 *  read back (`asEmbed`), the caret on a fresh line under it; anywhere else (in a sentence, a list item, a table
 *  cell, a quote) the embed stays in its text, drawn as the reader draws one there. Its own step in the history. */
export function pickEmbed(view: EditorView, from: number, to: number, target: string) {
  const P = schema.nodes.paragraph,
    $from = view.state.doc.resolve(from),
    lit = schema.nodes.lit.create({ src: `![[${target}]]`, kind: "wiki" }),
    card =
      $from.depth === 1 && $from.parent.type === P && $from.parent.content.size === to - from
        ? asEmbed(P.create(null, lit))
        : null;
  view.dispatch(closeHistory(view.state.tr)); // apart from the typing before it
  const tr = card
    ? view.state.tr.replaceWith($from.before(), $from.after(), [card, P.create()])
    : view.state.tr.replaceWith(from, to, lit);
  const after = card ? $from.before() + card.nodeSize + 1 : from + lit.nodeSize;
  view.dispatch(closeHistory(tr.setSelection(TextSelection.create(tr.doc, after))).scrollIntoView());
  view.focus();
}

/** A media file a line names mid-sentence (`![[pic.png]]`, `![alt](clip.mp4)`): drawn there by the app. */
export function inlineMedia(
  slots: EmbedSlots | undefined,
  e: { wiki: boolean; target: string; alt: string },
  acts?: LinkActs,
  editable = false,
): NodeView {
  const dom = document.createElement("span");
  dom.className = "pm-inline-embed";
  dom.contentEditable = "false";
  let closed = false;
  // the view may be built without its decorations: ProseMirror's pm-closed class is there when they come
  const shut = () => closed || dom.classList.contains("pm-closed");
  const slot = (): EmbedSlot => ({
    wiki: e.wiki,
    target: e.target,
    part: "",
    alt: e.alt,
    title: null,
    draft: false,
    accept: null,
    set: () => {},
    remove: () => {},
    inline: true,
  });
  // a picture, a video or a sound written as `![[pic.png]]`: its ⋯ offers Open, Rename…, Copy link, Move to trash
  const unkey = embedActs(
    dom,
    acts,
    () => (e.wiki && editable && !shut() ? linkMenu({ target: e.target, embed: true }) : []),
    e.target,
  );
  slots?.mount(dom, slot());
  return {
    dom,
    update(node, decorations) {
      const wasClosed = closed;
      closed = isClosed(decorations);
      const media =
        node.type.name === "image"
          ? node.attrs.src === e.target && ((node.attrs.alt as string) ?? "") === e.alt
          : node.type.name === "lit" &&
            node.attrs.kind === "wiki" &&
            (() => {
              const m = wikiLink("", { empty: true, start: true, end: true }).exec(node.attrs.src as string);
              return !!m?.[1] && m[2].trim() === e.target && (m[4] ?? "").trim() === e.alt;
            })();
      if (!media) return false;
      if (closed !== wasClosed) slots?.mount(dom, slot()); // the app and the ⋯ draw again: closed offers nothing to change
      return true;
    },
    stopEvent: () => true,
    ignoreMutation: () => true,
    destroy: () => {
      slots?.unmount(dom);
      unkey();
    },
  };
}
