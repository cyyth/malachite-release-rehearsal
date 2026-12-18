// The toctree block in place: a fenced block whose info string is `toctree` (shared/reader/contents.ts), drawn as the
// Contents card while the caret is elsewhere: its icon, "Contents", the `toctree` tag, and its lines as numbered links
// to each note's title, live. A line naming no note is dashed with "no such note" (or "renamed to …", "a folder, not a
// note", as the hub's contents know it); one the hub's contents flag (a note listed in a second toctree, or a note that
// contains this one) says why. Those rows carry their fixes at their right (malachite#378): Change the line, Create,
// Pick…, Remove, each an edit of the block (one undo step) but Create. The caret in it (a click on the card, or the
// arrows) shows the fence and the lines as text, edited as text; Alt ↑ ↓ moves a line; a line edited from a note's name
// to a name no note has asks, as the caret leaves, to rename that note. Under the note's last toctree block, a line for
// each note of the folder in no toctree, with Add here, which appends its link. On disk: the fence and its lines, as
// written (an untouched block saves byte for byte).
import { keymap } from "prosemirror-keymap";
import type { Node } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { type Problem, toctreeLines } from "../../shared/reader/contents.ts";
import { esc, icon } from "../../shared/reader/embeds.ts";
import { schema } from "../../shared/noteDocument.ts";
import { isClosed, liveKey } from "./livePlugin.ts";

const C = schema.nodes.code_block;
/** Whether a node is a toctree block (its info string `toctree`, as the reader reads it). */
export const isToc = (n: Node) => n.type === C && /^\s*toctree\s*$/i.test(n.attrs.params as string);

/** What the card asks the app: a line's note, how a note's line is written, what the hub's contents flag here. */
export type TocLook = {
  /** A line's target to its note (hub path and title); null when no note is named so. */
  note: (target: string) => { path: string; title: string } | null;
  /** A note's line as Add here writes it: `[[name]]`. */
  link: (path: string) => string;
  /** The hub's contents' problems in this note (as last saved): `listed-twice`, `lists-a-parent`, `not-listed`. */
  problems: () => readonly Problem[];
  /** A line to no note as the hub's contents know it: what it is and, when the hub knows, the link it meant (the
   *  renamed note's, the folder's index note's). */
  miss?: (target: string) => { say: string; to?: string; folder?: boolean } | null;
  /** The notes in no toctree, this folder's first: Pick…'s list. */
  free?: () => readonly { path: string; title: string }[];
  /** Create: the note a line names, beside this note. */
  create?: (target: string) => void;
  /** A line edited from naming the note `path` to `target`, no note: asks to rename that note. */
  lineRenamed?: (path: string, target: string) => void;
};

/** A fix on a row: its key's words and what it does. */
type Fix = { fix: "change" | "create" | "pick" | "remove"; words: string; to?: string };
/** A line of the card: its words, where a click goes, what is wrong with it, its place in the block and its fixes. */
type Row = { text: string; target?: string; part?: string; miss?: boolean; say?: string; line?: number; fixes?: Fix[] };

/** The card's rows from the block's text, each line resolved now (what is typed counts before it is saved). */
export function tocRows(text: string, look: TocLook): Row[] {
  // a note listed before (in another toctree, or higher in this one): the first place counts
  const flagged = new Map<string, { say: string; here: boolean }>();
  for (const p of look.problems())
    if (p.kind === "listed-twice")
      flagged.set(p.path, { say: `already listed in ${p.first}`, here: p.first === p.note });
    else if (p.kind === "lists-a-parent") flagged.set(p.path, { say: "contains this note: left out", here: false });
  const seen = new Set<string>();
  return toctreeLines(`\`\`\`toctree\n${text}\n\`\`\``).map((l): Row => {
    const line = l.line - 1;
    if (l.target === undefined) return { text: l.text, say: "not a link: one [[link]] a line", line };
    const part = /#([^\]|]*)/.exec(l.text)?.[1] ?? "",
      n = look.note(l.target);
    if (!n) {
      const m = look.miss?.(l.target);
      const fixes: Fix[] = m?.to
        ? [{ fix: "change", words: m.folder ? `Make it [[${m.to}]]` : "Change the line", to: m.to }]
        : m?.folder
          ? []
          : [
              { fix: "create", words: "Create" },
              { fix: "pick", words: "Pick…" },
            ];
      return {
        text: l.target,
        target: l.target,
        part,
        miss: true,
        say: m?.say ?? "no such note",
        line,
        fixes: [...fixes, { fix: "remove", words: "Remove" }],
      };
    }
    const f = flagged.get(n.path),
      again = seen.has(n.path);
    seen.add(n.path);
    const say = again ? "already listed above" : f && !f.here ? f.say : undefined;
    const twice = again || (f && !f.here && f.say.startsWith("already"));
    return {
      text: n.title,
      target: l.target,
      part,
      say,
      line,
      ...(twice ? { fixes: [{ fix: "remove", words: "Remove" }] } : {}),
    };
  });
}

/** The notes of the folder in no toctree, less those the block lists now (as typed): Add here's lines. */
export function unlisted(text: string, look: TocLook): string[] {
  const here = new Set(
    toctreeLines(`\`\`\`toctree\n${text}\n\`\`\``).flatMap((l) => {
      const n = l.target === undefined ? null : look.note(l.target);
      return n ? [n.path] : [];
    }),
  );
  return look
    .problems()
    .flatMap((p) => (p.kind === "not-listed" && !here.has(p.path) ? [p.path] : []))
    .filter((p, i, all) => all.indexOf(p) === i);
}

const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** The toctree block the selection is in, as [from, node], or null. */
const editingIn = (state: EditorState): [number, Node] | null => {
  const $f = state.selection.$from;
  return isToc($f.parent) ? [$f.before(), $f.parent] : null;
};

export class TocView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  card: HTMLElement;
  warns: HTMLElement;
  node: Node;
  view: EditorView;
  getPos: () => number | undefined;
  look: () => TocLook | undefined;
  closed = false;
  constructor(
    node: Node,
    view: EditorView,
    getPos: () => number | undefined,
    decorations: readonly Decoration[],
    look: () => TocLook | undefined,
    follow: (target: string, part: string) => void,
  ) {
    this.follow = follow;
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.look = look;
    this.dom = document.createElement("div");
    this.dom.className = "pm-toc";
    const src = document.createElement("div");
    src.className = "pm-toc-src";
    const fence = (t: string) => {
      const f = document.createElement("div");
      f.className = "pm-toc-fence";
      f.contentEditable = "false";
      f.textContent = t;
      return f;
    };
    const pre = document.createElement("pre");
    this.contentDOM = document.createElement("code");
    pre.appendChild(this.contentDOM);
    src.append(fence("```toctree"), pre, fence("```"));
    this.card = document.createElement("div");
    this.card.className = "pm-toc-card";
    this.card.contentEditable = "false";
    this.warns = document.createElement("div");
    this.warns.className = "pm-toc-warns";
    this.warns.contentEditable = "false";
    this.dom.append(src, this.card, this.warns);
    // a link on the card follows it; anywhere else on it opens the lines, the caret at their end
    this.card.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const k = (e.target as Element).closest<HTMLElement>("button[data-fix], button[data-pick]");
      if (k) {
        this.fix(k);
        return;
      }
      if (this.card.querySelector(".pm-toc-pick")) {
        this.card.querySelector(".pm-toc-pick")!.remove(); // a press elsewhere closes Pick…'s list
        return;
      }
      const a = (e.target as Element).closest<HTMLElement>("a[data-target]");
      if (a) {
        this.follow(a.dataset.target!, a.dataset.part ?? "");
        return;
      }
      const at = this.getPos();
      if (at === undefined || !view.editable || this.closed) return; // read-only or closed: the card only
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + 1 + this.node.content.size)));
      view.focus();
    });
    this.warns.addEventListener("mousedown", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("button[data-add]");
      if (!b || e.button !== 0) return;
      e.preventDefault();
      this.add(b.dataset.add!);
    });
    this.refresh(node, decorations, true);
  }
  /** Where a click on a line's link goes (the app's). */
  follow: (target: string, part: string) => void;
  /** The note's last toctree block: the one Add here's lines go under. */
  last() {
    const at = this.getPos();
    if (at === undefined) return false;
    let last = -1;
    this.view.state.doc.descendants((n, pos) => {
      if (isToc(n)) last = pos;
      return !n.isTextblock;
    });
    return last === at;
  }
  draw() {
    const look = this.look();
    if (!look) {
      this.card.innerHTML = "";
      this.warns.innerHTML = "";
      return;
    }
    const rows = tocRows(this.node.textContent, look);
    const editable = this.view.editable && !this.closed;
    const li = (r: Row) => {
      const words = r.target
        ? `<a class="wl${r.miss ? " miss" : ""}" data-target="${esc(r.target)}" data-part="${esc(r.part ?? "")}">${esc(r.text)}</a>`
        : `<span class="pm-toc-bad">${esc(r.text)}</span>`;
      // its fixes at the right of the row, in a note that can change
      const keys =
        editable && r.fixes?.length
          ? `<span class="pm-toc-keys">${r.fixes
              .map(
                (f) =>
                  `<button type="button" class="key sm" data-fix="${f.fix}" data-line="${r.line}" data-target="${esc(r.target ?? "")}"${f.to ? ` data-to="${esc(f.to)}"` : ""}>${esc(f.words)}</button>`,
              )
              .join("")}</span>`
          : "";
      return `<li${r.say ? ' class="pm-toc-flag"' : ""}>${keys}${words}${r.say ? ` <span class="pm-toc-say">${esc(r.say)}</span>` : ""}</li>`;
    };
    this.card.innerHTML =
      `<div class="chd">${icon("outline")}<span>Contents</span><span class="row-end"><span class="tag">toctree</span></span></div>` +
      (rows.length
        ? `<ol>${rows.map(li).join("")}</ol>`
        : '<p class="pm-toc-empty">No pages yet: one [[link]] a line, in reading order</p>');
    const add = this.last() ? unlisted(this.node.textContent, look) : [];
    this.warns.innerHTML = add
      .map(
        (p) =>
          `<div class="pm-toc-warn" data-path="${esc(p)}">${icon("warning")}<span>${esc(nameOf(p))} is in no toctree; the reader lists it under Other pages</span>${editable ? `<button type="button" class="key sm" data-add="${esc(p)}">Add here</button>` : ""}</div>`,
      )
      .join("");
  }
  /** A row's fix (Change the line, Create, Pick… and its note, Remove): an edit of the block, one undo step. */
  fix(k: HTMLElement) {
    const look = this.look();
    if (!look || !this.view.editable || this.closed) return;
    const line = Number(k.dataset.line),
      target = k.dataset.target ?? "";
    if (k.dataset.pick !== undefined) return this.setLine(line, k.dataset.pick);
    switch (k.dataset.fix) {
      case "change":
        return this.setLine(line, k.dataset.to!);
      case "remove":
        return this.setLine(line, null);
      case "create":
        return look.create?.(target);
      case "pick": {
        const open = this.card.querySelector(".pm-toc-pick");
        open?.remove();
        if (open?.getAttribute("data-line") === String(line)) return;
        const notes = look.free?.() ?? [];
        const menu = document.createElement("div");
        menu.className = "menu pm-toc-pick";
        menu.setAttribute("role", "menu");
        menu.dataset.line = String(line);
        menu.innerHTML =
          `<div class="menu-note">The note [[${esc(target)}]] meant: notes in no toctree, this folder's first</div>` +
          (notes.length
            ? notes
                .map(
                  (n) =>
                    `<button type="button" class="menu-item" role="menuitem" data-pick="${esc(look.link(n.path).slice(2, -2))}" data-line="${line}"><span>${esc(n.title || nameOf(n.path))}</span><span class="menu-meta">${esc(n.path)}</span></button>`,
                )
                .join("")
            : '<div class="menu-note">Every note is in the contents</div>');
        k.closest("li")?.appendChild(menu);
        return;
      }
    }
  }
  /** The block's line `line` (from 0) with its link set to `to`, its label and part kept; or removed (null). */
  setLine(line: number, to: string | null) {
    const at = this.getPos();
    if (at === undefined || this.closed) return;
    const lines = this.node.textContent.split("\n");
    if (line >= lines.length) return;
    const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0),
      base = at + 1;
    const tr = this.view.state.tr;
    if (to === null) {
      // the line and one of its line breaks
      const from = line === lines.length - 1 && line > 0 ? start - 1 : start,
        end = line === lines.length - 1 ? start + lines[line].length : start + lines[line].length + 1;
      tr.delete(base + from, base + end);
    } else
      tr.insertText(lines[line].replace(/\[\[[^\]|#]+/, `[[${to}`), base + start, base + start + lines[line].length);
    this.view.dispatch(tr);
  }
  /** As the caret leaves the block: a line that named a note and now names none asks to rename that note to it. */
  left(was: string, now: string) {
    const look = this.look();
    if (!look?.lineRenamed || was === now || this.closed) return;
    const before = toctreeLines(`\`\`\`toctree\n${was}\n\`\`\``),
      after = toctreeLines(`\`\`\`toctree\n${now}\n\`\`\``);
    if (before.length !== after.length) return;
    // a line whose name changed, not lines moved: the old name gone from the block, the new one new to it
    const had = new Set(before.map((l) => l.target)),
      has = new Set(after.map((l) => l.target));
    for (let i = 0; i < before.length; i++) {
      const t0 = before[i].target,
        t1 = after[i].target;
      if (!t0 || !t1 || t0 === t1 || has.has(t0) || had.has(t1)) continue;
      const n = look.note(t0);
      if (n && !look.note(t1)) return look.lineRenamed(n.path, t1);
    }
  }
  /** The block's text as the caret went in (the rename prompt compares with it as the caret leaves). */
  editFrom?: string;
  /** Add here: the note's line appended to the block (one undo step), the caret where it was. */
  add(p: string) {
    const look = this.look(),
      at = this.getPos();
    if (!look || at === undefined || !this.view.editable || this.closed) return;
    const text = this.node.textContent,
      end = at + 1 + this.node.content.size;
    this.view.dispatch(
      this.view.state.tr.insertText(`${text && !text.endsWith("\n") ? "\n" : ""}${look.link(p)}`, end),
    );
  }
  update(node: Node, decorations: readonly Decoration[]) {
    if (!isToc(node)) return false;
    this.refresh(node, decorations, false);
    return true;
  }
  refresh(node: Node, decorations: readonly Decoration[], first: boolean) {
    const was = this.node,
      wasClosed = this.closed;
    this.node = node;
    this.closed = isClosed(decorations);
    const editing =
      this.view.editable && !this.closed && decorations.some((d) => (d.spec as { editing?: boolean }).editing);
    this.dom.classList.toggle("pm-editing", editing);
    if (editing && this.editFrom === undefined) this.editFrom = node.textContent;
    else if (!this.closed && !editing && this.editFrom !== undefined) {
      const before = this.editFrom;
      this.editFrom = undefined;
      queueMicrotask(() => this.left(before, node.textContent));
    }
    // drawn again as its text changes, when the connection closes or comes back, and when the hub's files or contents do
    const seen = decorations.map((d) => (d.spec as { seen?: number }).seen).find((s) => s !== undefined);
    if (first || node.textContent !== was.textContent || seen !== this.seen || this.closed !== wasClosed) {
      this.seen = seen;
      this.draw();
    }
  }
  seen?: number;
  /** A press on the card or on Add here is ours, not ProseMirror's (which would select the node). */
  stopEvent(e: Event) {
    return !this.contentDOM.contains(e.target as globalThis.Node) && e.type !== "dragstart";
  }
  ignoreMutation(m: { target: globalThis.Node; type: string }) {
    return !this.contentDOM.contains(m.target) && m.type !== "selection";
  }
}

/** Ask every Contents card to draw again (the hub's files or contents changed). */
export const tocKey = new PluginKey<number>("toctree");
/** Each toctree block decorated: `editing` while the caret is in it (its lines show), `seen` the redraw's count. */
export const tocPlugin = new Plugin<number>({
  key: tocKey,
  state: { init: () => 0, apply: (tr, n) => (tr.getMeta(tocKey) ? n + 1 : n) },
  props: {
    decorations(state) {
      const at = editingIn(state),
        seen = tocKey.getState(state),
        out: Decoration[] = [];
      state.doc.descendants((n, pos) => {
        if (isToc(n)) out.push(Decoration.node(pos, pos + n.nodeSize, {}, { editing: at?.[0] === pos, seen }));
        return !n.isTextblock;
      });
      return out.length ? DecorationSet.create(state.doc, out) : DecorationSet.empty;
    },
  },
});

/** Alt ↑ and Alt ↓ in a toctree block: the caret's line swapped with the one above or below, the caret with it. */
const moveLine =
  (dir: 1 | -1): Command =>
  (state, dispatch) => {
    const at = editingIn(state);
    if (!at) return false;
    if (liveKey.getState(state)?.closed) return true; // closed: the lines stay as they are
    const text = at[1].textContent,
      base = at[0] + 1,
      off = state.selection.$from.parentOffset;
    const start = text.lastIndexOf("\n", off - 1) + 1,
      nl = text.indexOf("\n", off),
      end = nl < 0 ? text.length : nl;
    if (dir < 0 ? start === 0 : end === text.length) return true; // the first (or last) line stays
    const [a, b] =
      dir < 0
        ? [text.lastIndexOf("\n", start - 2) + 1, end]
        : [start, text.indexOf("\n", end + 1) < 0 ? text.length : text.indexOf("\n", end + 1)];
    const line = text.slice(start, end),
      other = dir < 0 ? text.slice(a, start - 1) : text.slice(end + 1, b);
    const swapped = dir < 0 ? `${line}\n${other}` : `${other}\n${line}`;
    if (dispatch) {
      const tr = state.tr.replaceWith(base + a, base + b, schema.text(swapped));
      const caret = base + (dir < 0 ? a : a + other.length + 1) + (off - start);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView());
    }
    return true;
  };
export const tocKeys = keymap({ "Alt-ArrowUp": moveLine(-1), "Alt-ArrowDown": moveLine(1) });
