// Inline formatting triggers and caret/selection UI helpers for the one-mode editor:
// typing *, **, ***, and ~~ enters italic, bold, bold italic, and strikethrough modes until the
// matching closing delimiter or Esc; '*' followed by a space at a line's start stays a bulleted list.
import type { CursorBadge, CursorTone } from "@paperboatlab/ui";
import { toggleMark } from "prosemirror-commands";
import { closeHistory } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Mark, MarkType } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { canJoin, findWrapping } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";
import { schema } from "../../shared/noteDocument.ts";
import { registerBlock } from "./blocks.ts";
import { undo } from "./ownUndo.ts";

export type InlineFormatKind = "bold" | "italic" | "bold-italic" | "strike" | "code";
export type ToggleableMarkKind = "bold" | "italic" | "strike" | "code";

export type InlineModeState = {
  /** Empty star formatting just opened via '*': 1 = italic (*), 2 = bold (**), 3 = bold italic (***). */
  emptyStars: 0 | 1 | 2 | 3;
  /** True when emptyStars === 1 was opened at the start of a line (optional leading whitespace only). */
  starAtLineStart: boolean;
  /** Trailing closing '*' characters already inserted while closing bold (2) or bold italic (3). */
  closingStars: 0 | 1 | 2;
  /** True right after '* ' made a bulleted list, so Backspace reverts it to literal '* '. */
  justMadeStarBullet: boolean;
};

export const EMPTY_INLINE_MODE: InlineModeState = {
  emptyStars: 0,
  starAtLineStart: false,
  closingStars: 0,
  justMadeStarBullet: false,
};

export const inlineModeKey = new PluginKey<InlineModeState>("inline-format");

const M = schema.marks;
const N = schema.nodes;
const INLINE_MARK_TYPES = new Set<MarkType>([M.strong, M.em, M.strike, M.code]);

const activeMarksOf = (state: EditorState): readonly Mark[] => state.storedMarks ?? state.selection.$from.marks();

/** Whether `markType` is active in `marks`. */
const hasMark = (marks: readonly Mark[], markType: MarkType) => !!markType.isInSet(marks);

/** Whether `before` ends with an unescaped backslash (`\\` is escaped, `\` is not). */
const endsEscaped = (before: string): boolean => {
  let n = 0;
  for (let i = before.length - 1; i >= 0 && before[i] === "\\"; i--) n++;
  return n % 2 === 1;
};

/** Applies `kind` to `storedMarks` (used by the '/' Inline menu items). */
export function enterInlineMark(view: EditorView, kind: InlineFormatKind): void {
  const { state } = view;
  const $from = state.selection.$from;
  if ($from.parent.type.spec.code) return;
  let marks = activeMarksOf(state);
  if (kind === "bold") marks = M.strong.create().addToSet(marks);
  else if (kind === "italic") marks = M.em.create().addToSet(marks);
  else if (kind === "bold-italic") marks = M.em.create().addToSet(M.strong.create().addToSet(marks));
  else if (kind === "strike") marks = M.strike.create().addToSet(marks);
  else if (kind === "code") marks = M.code.create().addToSet(marks);
  view.dispatch(state.tr.setStoredMarks(marks).setMeta(inlineModeKey, EMPTY_INLINE_MODE));
  view.focus();
}

/** Toggles a mark on the current selection (used by FormatBar). */
export function toggleInlineMark(view: EditorView, kind: ToggleableMarkKind): boolean {
  const markType = kind === "bold" ? M.strong : kind === "italic" ? M.em : kind === "strike" ? M.strike : M.code;
  const ran = toggleMark(markType)(view.state, view.dispatch, view);
  view.focus();
  return ran;
}

/** Which formatting marks are currently present in a non-empty text selection (for FormatBar active states). */
export function selectionInlineMarks(state: EditorState): {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
} {
  const { from, to, empty } = state.selection;
  if (empty) {
    const marks = activeMarksOf(state);
    return {
      bold: hasMark(marks, M.strong),
      italic: hasMark(marks, M.em),
      strike: hasMark(marks, M.strike),
      code: hasMark(marks, M.code),
    };
  }
  return {
    bold: state.doc.rangeHasMark(from, to, M.strong),
    italic: state.doc.rangeHasMark(from, to, M.em),
    strike: state.doc.rangeHasMark(from, to, M.strike),
    code: state.doc.rangeHasMark(from, to, M.code),
  };
}

export type CursorBadgeInfo = {
  badges: CursorBadge[];
  tone: CursorTone;
  announce: string;
};

/** Badges to display in CursorIndicator for the current collapsed caret position, or null when plain prose. */
export function cursorBadgesFor(state: EditorState): CursorBadgeInfo | null {
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return null;
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return null;

  const marks = activeMarksOf(state);
  const bold = hasMark(marks, M.strong);
  const italic = hasMark(marks, M.em);
  const strike = hasMark(marks, M.strike);
  const code = hasMark(marks, M.code);

  const headingLevel = $from.parent.type === N.heading ? Number($from.parent.attrs.level) : 0;
  const hasInline = bold || italic || strike || code;
  if (!headingLevel && !hasInline) return null;

  const badges: CursorBadge[] = [];
  const names: string[] = [];

  if (headingLevel >= 1 && headingLevel <= 6) {
    badges.push({
      id: `h${headingLevel}`,
      label: `H${headingLevel}`,
      style: "mono",
      tone: hasInline ? "neutral" : undefined,
    });
    names.push(`Heading ${headingLevel}`);
  }

  if (bold && italic) {
    badges.push({
      id: "bold-italic",
      label: "BI",
      style: "bold-italic",
      tone: headingLevel ? "accent" : undefined,
    });
    names.push("Bold italic");
  } else if (bold) {
    badges.push({
      id: "bold",
      label: "B",
      style: "bold",
      tone: headingLevel ? "accent" : undefined,
    });
    names.push("Bold");
  } else if (italic) {
    badges.push({
      id: "italic",
      label: "I",
      style: "italic",
      tone: headingLevel ? "accent" : undefined,
    });
    names.push("Italic");
  }

  if (strike) {
    badges.push({
      id: "strike",
      label: "S",
      style: "strike",
      tone: headingLevel ? "accent" : undefined,
    });
    names.push("Strikethrough");
  }

  if (code) {
    badges.push({
      id: "code",
      label: "</>",
      style: "mono",
      tone: headingLevel ? "accent" : undefined,
    });
    names.push("Inline code");
  }

  return {
    badges,
    tone: hasInline ? "accent" : "neutral",
    announce: names.join(", "),
  };
}

/** Wraps the current line (after inserting literal '* ') in a '*' bulleted list, matching rules.ts's wrappingInputRule. */
function wrapStarBullet(view: EditorView): boolean {
  const { state } = view;
  const { $from } = state.selection;
  const start = $from.start();
  const end = $from.pos;
  const line = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  if (!/^\s*\*\s$/.test(line)) return false;
  const tr = state.tr.delete(start, end);
  const $start = tr.doc.resolve(start);
  const range = $start.blockRange();
  const wrapping = range && findWrapping(range, N.bullet_list, { bullet: "*", tight: true });
  if (!wrapping) return false;
  tr.wrap(range, wrapping);
  const before = tr.doc.resolve(start - 1).nodeBefore;
  if (before && before.type === N.bullet_list && canJoin(tr.doc, start - 1)) tr.join(start - 1);
  view.dispatch(
    closeHistory(tr)
      .setMeta(inlineModeKey, { ...EMPTY_INLINE_MODE, justMadeStarBullet: true })
      .scrollIntoView(),
  );
  return true;
}

/** Handles inline *, **, ***, '* ' (bullet list or literal '* '), and ~~ triggers. */
export function handleInlineText(view: EditorView, from: number, to: number, text: string): boolean {
  if (!view.editable) return false;
  const { state } = view;
  const $from = state.doc.resolve(from);
  if ($from.parent.type.spec.code) return false;

  const active = activeMarksOf(state);
  if (hasMark(active, M.code)) return false;

  const mode = inlineModeKey.getState(state) ?? EMPTY_INLINE_MODE;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const after = $from.nodeAfter;

  // Space immediately after a single opening '*' with no text typed yet:
  // at line start -> '*' bulleted list (rules.ts:489); mid-line -> literal '* ' (e.g. "2 * 3").
  if (text === " " && from === to && mode.emptyStars === 1) {
    const plain = M.em.removeFromSet(active);
    const tr = state.tr
      .setStoredMarks(plain)
      .insertText("* ", from, to)
      .setMeta(inlineModeKey, EMPTY_INLINE_MODE)
      .scrollIntoView();
    view.dispatch(tr);
    if (mode.starAtLineStart) wrapStarBullet(view);
    return true;
  }

  // Asterisk triggers: * (italic), ** (bold), *** (bold italic)
  if (text === "*") {
    if (endsEscaped(before)) return false;

    const hasEm = hasMark(active, M.em);
    const hasStrong = hasMark(active, M.strong);
    const afterHasEm = !!after && hasMark(after.marks, M.em);
    const afterHasStrong = !!after && hasMark(after.marks, M.strong);

    // Upgrade empty * -> ** (bold) and empty ** -> *** (bold italic)
    if (from === to && mode.emptyStars === 1 && hasEm && !hasStrong) {
      const next = M.strong.create().addToSet(M.em.removeFromSet(active));
      view.dispatch(
        state.tr.setStoredMarks(next).setMeta(inlineModeKey, {
          emptyStars: 2,
          starAtLineStart: false,
          closingStars: 0,
          justMadeStarBullet: false,
        }),
      );
      return true;
    }
    if (from === to && mode.emptyStars === 2 && hasStrong && !hasEm) {
      const next = M.em.create().addToSet(active);
      view.dispatch(
        state.tr.setStoredMarks(next).setMeta(inlineModeKey, {
          emptyStars: 3,
          starAtLineStart: false,
          closingStars: 0,
          justMadeStarBullet: false,
        }),
      );
      return true;
    }

    // Inside the middle of an existing bold/italic span: type '*' literally
    if (from === to && ((hasEm && afterHasEm) || (hasStrong && afterHasStrong))) return false;

    const inEm = from === to && hasEm && !afterHasEm;
    const inStrong = from === to && hasStrong && !afterHasStrong;

    // Closing Italic (*)
    if (inEm && !inStrong) {
      view.dispatch(state.tr.setStoredMarks(M.em.removeFromSet(active)).setMeta(inlineModeKey, EMPTY_INLINE_MODE));
      return true;
    }

    // Closing Bold (**)
    if (inStrong && !inEm) {
      const nodeBefore = $from.nodeBefore;
      if (mode.closingStars === 1 && nodeBefore?.isText && nodeBefore.text?.endsWith("*")) {
        const next = M.strong.removeFromSet(active);
        view.dispatch(
          state.tr
            .delete(from - 1, from)
            .setStoredMarks(next)
            .setMeta(inlineModeKey, EMPTY_INLINE_MODE)
            .scrollIntoView(),
        );
        return true;
      }
      view.dispatch(
        state.tr
          .setStoredMarks(active)
          .insertText("*", from, to)
          .setMeta(inlineModeKey, { emptyStars: 0, starAtLineStart: false, closingStars: 1, justMadeStarBullet: false })
          .scrollIntoView(),
      );
      return true;
    }

    // Closing Bold Italic (***)
    if (inStrong && inEm) {
      const nodeBefore = $from.nodeBefore;
      if (mode.closingStars === 2 && nodeBefore?.isText && nodeBefore.text?.endsWith("**")) {
        const next = M.em.removeFromSet(M.strong.removeFromSet(active));
        view.dispatch(
          state.tr
            .delete(from - 2, from)
            .setStoredMarks(next)
            .setMeta(inlineModeKey, EMPTY_INLINE_MODE)
            .scrollIntoView(),
        );
        return true;
      }
      const nextClosing: 1 | 2 =
        mode.closingStars === 1 && nodeBefore?.isText && nodeBefore.text?.endsWith("*") ? 2 : 1;
      view.dispatch(
        state.tr
          .setStoredMarks(active)
          .insertText("*", from, to)
          .setMeta(inlineModeKey, {
            emptyStars: 0,
            starAtLineStart: false,
            closingStars: nextClosing,
            justMadeStarBullet: false,
          })
          .scrollIntoView(),
      );
      return true;
    }

    // Opening '*' -> enter empty Italic mode (deletes any selected text first)
    const tr = from !== to ? state.tr.delete(from, to) : state.tr;
    const baseMarks = from !== to ? tr.selection.$from.marks() : active;
    const linePrefix = tr.selection.$from.parent.textBetween(0, tr.selection.$from.parentOffset, undefined, "\ufffc");
    const next = M.em.create().addToSet(baseMarks);
    view.dispatch(
      tr
        .setStoredMarks(next)
        .setMeta(inlineModeKey, {
          emptyStars: 1,
          starAtLineStart: /^\s*$/.test(linePrefix),
          closingStars: 0,
          justMadeStarBullet: false,
        })
        .scrollIntoView(),
    );
    return true;
  }

  // Tilde trigger: ~~ (strikethrough)
  if (text === "~") {
    if (from !== to || endsEscaped(before)) return false;

    const hasStrike = hasMark(active, M.strike);
    const afterHasStrike = !!after && hasMark(after.marks, M.strike);
    if (hasStrike && afterHasStrike) return false; // middle of an existing strike span

    const nodeBefore = $from.nodeBefore;
    const prevTilde = nodeBefore?.isText && nodeBefore.text?.endsWith("~") && !endsEscaped(before.slice(0, -1));
    const prevHasStrike = !!nodeBefore && hasMark(nodeBefore.marks, M.strike);

    if (hasStrike && !afterHasStrike) {
      if (prevTilde && prevHasStrike) {
        const next = M.strike.removeFromSet(active);
        view.dispatch(
          state.tr
            .delete(from - 1, from)
            .setStoredMarks(next)
            .setMeta(inlineModeKey, EMPTY_INLINE_MODE)
            .scrollIntoView(),
        );
        return true;
      }
      return false; // insert first closing '~' literally with active marks
    }

    if (!hasStrike && prevTilde && !prevHasStrike) {
      const next = M.strike.create().addToSet(active);
      view.dispatch(
        state.tr
          .delete(from - 1, from)
          .setStoredMarks(next)
          .setMeta(inlineModeKey, EMPTY_INLINE_MODE)
          .scrollIntoView(),
      );
      return true;
    }

    return false;
  }

  return false;
}

/** Exits any active inline formatting mode (bold, italic, strike, code) by clearing its storedMarks. */
export const exitInlineMode: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false;
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return false;
  const active = activeMarksOf(state);
  if (!active.some((m) => INLINE_MARK_TYPES.has(m.type))) return false;
  if (dispatch) {
    const next = active.filter((m) => !INLINE_MARK_TYPES.has(m.type));
    dispatch(state.tr.setStoredMarks(next).setMeta(inlineModeKey, EMPTY_INLINE_MODE));
  }
  return true;
};

/** Backspace right after '* ' made a bulleted list (restores '* '), or while in empty *, **, *** mode. */
const inlineBackspace: Command = (state, dispatch) => {
  const mode = inlineModeKey.getState(state);
  if (!mode) return false;
  if (mode.justMadeStarBullet) return undo(state, dispatch);
  if (mode.emptyStars > 0 && state.selection instanceof TextSelection && state.selection.empty) {
    if (!dispatch) return true;
    const active = activeMarksOf(state);
    if (mode.emptyStars === 3) {
      const next = M.em.removeFromSet(active);
      dispatch(
        state.tr.setStoredMarks(next).setMeta(inlineModeKey, {
          emptyStars: 2,
          starAtLineStart: false,
          closingStars: 0,
          justMadeStarBullet: false,
        }),
      );
      return true;
    }
    if (mode.emptyStars === 2) {
      const next = M.em.create().addToSet(M.strong.removeFromSet(active));
      const { $from } = state.selection;
      const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
      dispatch(
        state.tr.setStoredMarks(next).setMeta(inlineModeKey, {
          emptyStars: 1,
          starAtLineStart: /^\s*$/.test(before),
          closingStars: 0,
          justMadeStarBullet: false,
        }),
      );
      return true;
    }
    const next = M.em.removeFromSet(active);
    dispatch(state.tr.setStoredMarks(next).setMeta(inlineModeKey, EMPTY_INLINE_MODE));
    return true;
  }
  return false;
};

/** Plugin tracking empty-star and closing-star state and handling inline *, **, ***, and ~~ input. */
export const inlineFormatPlugin = new Plugin<InlineModeState>({
  key: inlineModeKey,
  state: {
    init: () => EMPTY_INLINE_MODE,
    apply(tr, value) {
      const meta = tr.getMeta(inlineModeKey) as InlineModeState | undefined;
      if (meta !== undefined) return meta;
      if (tr.docChanged || tr.selectionSet) return EMPTY_INLINE_MODE;
      return value;
    },
  },
  props: {
    handleTextInput: handleInlineText,
  },
});

/** Escape (before blockEscape) and Backspace for inline formatting modes and FormatBar dismissal. */
export const inlineFormatKeys = (dismissFormatBar?: () => boolean) =>
  keymap({
    Escape: (state, dispatch, view) => {
      if (dismissFormatBar?.()) return true;
      return exitInlineMode(state, dispatch, view);
    },
    Backspace: inlineBackspace,
  });

registerBlock(
  {
    id: "bold",
    label: "Bold",
    group: "Inline",
    glyph: "B",
    shortcut: "**",
    keys: "strong",
    insert: (view) => enterInlineMark(view, "bold"),
  },
  {
    id: "italic",
    label: "Italic",
    group: "Inline",
    glyph: "I",
    shortcut: "*",
    keys: "em emphasis",
    insert: (view) => enterInlineMark(view, "italic"),
  },
  {
    id: "bold-italic",
    label: "Bold italic",
    group: "Inline",
    glyph: "BI",
    shortcut: "***",
    keys: "strong em",
    insert: (view) => enterInlineMark(view, "bold-italic"),
  },
  {
    id: "strikethrough",
    label: "Strikethrough",
    group: "Inline",
    glyph: "S",
    shortcut: "~~",
    keys: "strike del",
    insert: (view) => enterInlineMark(view, "strike"),
  },
  {
    id: "inline-code",
    label: "Inline code",
    group: "Inline",
    glyph: "</>",
    shortcut: "`",
    keys: "code mono",
    insert: (view) => enterInlineMark(view, "code"),
  },
);
