// A `[[wikilink]]` as the note's text writes it: `[[target]]`, `[[target#part]]`, `[[target|label]]`, `![[embed]]`.
// In a table cell the bar of the label is escaped as the table needs, `[[target\|label]]`: the backslash belongs to the
// bar, not to the target. Every place that reads links from a note's text builds its pattern here.

/** A target: no `]`, `|` or `#`, and no backslash that escapes the bar after it. */
const TARGET = String.raw`(?:[^\]|#\\]|\\(?!\|))`;
/** What follows the target and the bar: the `#part`. */
const PART = String.raw`#(?:[^\]|\\]|\\(?!\|))*`;
/** The bar before the label, escaped or not. */
const BAR = String.raw`\\?\|`;

/** The pattern of one link, its groups: 1 the `!` of an embed (or none), 2 the target, 3 the `#part` (with its `#`), 4
 *  the label. `bang`: the first group's pattern (`!?`, or `!` for an embed only); `empty`: a target may be empty;
 *  `start`, `end`: the link is all the text there is, or its start. */
export function wikiLink(
  flags = "",
  o: { bang?: string; empty?: boolean; start?: boolean; end?: boolean } = {},
): RegExp {
  return new RegExp(
    `${o.start ? "^" : ""}(${o.bang ?? "!?"})\\[\\[(${TARGET}${o.empty ? "*" : "+"})(${PART})?(?:${BAR}([^\\]]*))?\\]\\]${o.end ? "$" : ""}`,
    flags,
  );
}

/** A link's words where a note's text is read as words (a heading, the search, a group's caption), for `replace` with
 *  `wikiLink(…, { empty: true })`: its label, else its target, else (`[[#Ports]]`) the heading it names. */
export const wikiWords = (_m: string, _bang: string, target: string, part?: string, label?: string) =>
  label ?? (target || (part ?? "").slice(1));
