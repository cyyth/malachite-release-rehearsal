// The `reference` block: a fenced block whose info string is `reference <kind>` (keys, commands, settings or
// messages), with an optional file (`reference messages export/launcher/messages.json`; by default
// `export/<kind>.json` at the hub's root, which for an app's docs hub is its committed docs/export/, written by its
// `npm run docs:export` and kept in step with the code by `--check`). The renderer draws the app's own entries as
// Sphinx's `pb-reference` drew them: a table of keys, commands or settings; for messages, one section per message, its
// title the heading and its help id the heading's id (so help.json and help/<id>.html find it), then what it means and
// what to do. What the kit gives every app (`"from": "kit"`, a setting's `"app": "all"`) is the platform guide's: one
// line links it. Nothing is generated into the note: the block reads the file each time, so the page can't drift.
// Pure, and the same in Node and the page; every text from the file is escaped.
import { guideBase, PLATFORM } from "./guides.ts";

export const REFERENCE_KINDS = ["keys", "commands", "settings", "messages"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** A block's info string as a reference: its kind (as written: the check says when it is no kind) and its file (a hub
 *  path from the hub's root); null when it isn't a reference block. */
export function referenceOf(info: string | undefined): { kind: string; file: string } | null {
  const w = (info ?? "").trim().split(/\s+/);
  if (w[0] !== "reference") return null;
  const kind = w[1] ?? "";
  return { kind, file: (w[2] ?? `export/${kind}.json`).replace(/^\/+/, "") };
}

type Entry = Record<string, unknown>;
export type ReferenceData = { app: string; kind: ReferenceKind; entries: Entry[] };

/** The file's text as the kind's data, or why it can't be: no kind, `unread` (the file isn't there), not JSON,
 *  another schema, no list. */
export function readReference(
  kind: string,
  file: string,
  text: string,
  unread?: string,
): ReferenceData | { why: string } {
  if (!(REFERENCE_KINDS as readonly string[]).includes(kind))
    return { why: `“${kind}” is not a kind of reference (${REFERENCE_KINDS.join(", ")})` };
  if (unread) return { why: unread };
  let j: { schema?: unknown; app?: unknown } & Record<string, unknown>;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { why: `${file} is not JSON: ${(e as Error).message}` };
  }
  if (j?.schema !== `paperboat-${kind}/1`)
    return { why: `${file}: schema ${JSON.stringify(j?.schema ?? null)}, not paperboat-${kind}/1` };
  const entries = j[kind];
  if (!Array.isArray(entries) || entries.some((e) => !e || typeof e !== "object"))
    return { why: `${file} has no list of ${kind}` };
  return { app: typeof j.app === "string" ? j.app : "", kind: kind as ReferenceKind, entries };
}

const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
const str = (v: unknown) => (typeof v === "string" ? v : "");

const WHERE: Record<string, string> = {
  window: "Anywhere in the window",
  editor: "In the editor",
  files: "In Files",
  console: "In the console",
  canvas: "On the canvas",
  debug: "While a debug run waits",
  dialog: "In a dialog",
};
const LEVEL: Record<string, string> = { error: "Error", warning: "Warning", info: "Information", done: "Done" };
/** Each kind's shared entries, in words, the platform guide's reference page they are on, and that page's id in the
 *  guide (its docs/user/: shortcuts, commands, settings and messages-launcher, the page of the kit's messages). */
const SHARED: Record<ReferenceKind, [string, string, string]> = {
  keys: ["The keys every Paperboat app shares, such as {e}, are", "Shortcuts", "user/shortcuts"],
  commands: ["The commands every Paperboat app shares, such as {e}, are", "Commands", "user/commands"],
  settings: ["The settings every Paperboat app shares, such as {e}, are", "Settings", "user/settings"],
  messages: [
    "The messages every Paperboat app shows the same way, such as {e}, are",
    "Messages",
    "user/messages-launcher",
  ],
};

const kbd = (keys: unknown) => (str(keys) ? `<kbd>${esc(keys)}</kbd>` : "");
/** A key as a Mac writes it, when the app says nothing else: Ctrl is ⌘, Alt is Option. */
const macOf = (keys: string) =>
  keys
    .split(" ")
    .map((k) => ({ Ctrl: "⌘", Alt: "Option" })[k] ?? k)
    .join(" ");
/** A command as its menu shows it, **View › Theme › Dark**, or its label alone when no menu has it. */
const menuPath = (menu: unknown, label: unknown) =>
  `<strong>${esc([...(typeof menu === "string" ? [menu] : Array.isArray(menu) ? menu : []), label].join(" › "))}</strong>`;
const value = (v: unknown) =>
  typeof v === "boolean"
    ? `<code>${v}</code>`
    : v === null || v === undefined || v === ""
      ? ""
      : `<code>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</code>`;
const table = (kind: string, head: string[], rows: string[][]) =>
  `<table class="pb-ref pb-ref-${kind}">\n<thead>\n<tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>\n</thead>\n<tbody>\n${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
    .join("\n")}\n</tbody>\n</table>\n`;

/** Whether an entry is what the kit gives every app: the platform guide's to document. */
const sharedEntry = (e: Entry, kind: ReferenceKind) => e.from === "kit" || (kind === "settings" && e.app === "all");

/** The app's name as its pages say it: julix is Julix. */
const appName = (app: string) => (app ? app[0].toUpperCase() + app.slice(1) : "This app");

/** A reference block's HTML: the app's own entries, then (before the messages, after a table) the line on the shared
 *  ones, linking the platform guide. `help` hears each message section's id. */
export function referenceHtml(
  d: ReferenceData,
  o: {
    /** The platform guide's page `id` as an address, null for none (the line then names the page without a link). */
    platformAt?: (id: string) => string | null;
    help?: (id: string) => void;
    /** The platform guide's own block: the kit's messages are its own, each a section. */
    kit?: boolean;
  } = {},
): string {
  const { kind, entries } = d;
  const mine = (e: Entry) => !sharedEntry(e, kind) || (!!o.kit && kind === "messages");
  const own = entries.filter(mine),
    common = entries.filter((e) => !mine(e));
  let out = "";
  if (kind === "keys" && own.length) {
    const macs = own.some((e) => str(e.mac) && e.mac !== macOf(str(e.keys)));
    if (!macs) out += "<p>On a Mac, Ctrl is Cmd and Alt is Option.</p>\n";
    out += table(
      kind,
      ["Keys", ...(macs ? ["Mac"] : []), "Command", "Where"],
      own.map((e) => [
        kbd(e.keys),
        ...(macs ? [kbd(e.mac)] : []),
        menuPath(e.menu, e.label),
        esc(WHERE[str(e.where)] ?? e.where),
      ]),
    );
  } else if (kind === "commands" && own.length)
    out += table(
      kind,
      ["Command", "Keys", "Runs when"],
      own.map((e) => [
        menuPath(e.menu, e.label),
        (Array.isArray(e.keys) ? e.keys : []).map(kbd).join("<br>"),
        esc(e.when),
      ]),
    );
  else if (kind === "settings") {
    const takes = (e: Entry) => {
      if (Array.isArray(e.values) && e.values.length) {
        const labels = Array.isArray(e.labels) ? e.labels : [];
        return e.values.map((v, i) => (i < labels.length ? `${esc(labels[i])} (${value(v)})` : value(v))).join(", ");
      }
      if (Array.isArray(e.range)) return `${value(e.range[0])} to ${value(e.range[1])}`;
      return `any ${esc(e.type ?? "value")}`;
    };
    out += own.length
      ? table(
          kind,
          ["Setting", "In Settings", "Default", "Takes", "Applies"],
          own.map((e) => [
            `<strong>${esc(e.label || e.key)}</strong><br><code>${esc(e.key)}</code>${e.hint ? `<br>${esc(e.hint)}` : ""}`,
            esc([e.page, e.section].filter((x) => x).join(" › ")),
            value(e.default),
            takes(e),
            esc(e.applies),
          ]),
        )
      : `<p>${esc(appName(d.app))} has no settings of its own.</p>\n`;
  } else if (kind === "messages")
    for (const e of own) {
      const id = str(e.id);
      if (id) o.help?.(id);
      const level = esc(LEVEL[str(e.level)] ?? e.level) + (e.detail ? ` · <em>${esc(e.detail)}</em>` : "");
      const params =
        e.params && typeof e.params === "object"
          ? Object.entries(e.params)
              .map(([k, v]) => `<dt><code>{${esc(k)}}</code></dt><dd>${esc(v)}</dd>`)
              .join("")
          : "";
      out +=
        // a title on two lines in the app is one heading
        `<h2${id ? ` id="${esc(id)}"` : ""}>${esc(str(e.title).split(/\s+/).join(" "))}</h2>\n` +
        `<p class="pb-msg-line">${level}</p>\n` +
        (params ? `<dl class="pb-msg-params">${params}</dl>\n` : "") +
        `<p>${esc(e.meaning)}</p>\n<p><strong>What to do:</strong> ${esc(e.fix)}</p>\n`;
    }
  if (common.length) {
    const [sentence, page, at] = SHARED[kind];
    const sample = common
      .slice(0, 2)
      .map((e) =>
        kind === "keys"
          ? kbd(e.keys)
          : kind === "messages"
            ? `<em>${esc(e.title)}</em>`
            : `<strong>${esc(e.label || e.key)}</strong>`,
      )
      .join(" and ");
    const to = o.platformAt
      ? o.platformAt(at)
      : ((b) => (b === null ? null : b + (at ? `${at}.html` : "")))(guideBase(PLATFORM));
    const words = `the Paperboat ${page} reference`;
    const where = to ? `<a href="${esc(to)}" target="_blank" rel="noreferrer">${words}</a>` : words;
    const line = `<p class="pb-shared">${sentence.replace("{e}", sample)} in ${where}.</p>\n`;
    // before the messages, as after a message's section it would read as part of it; after a table
    out = kind === "messages" ? line + out : out + line;
  }
  return `<div class="pb-reference pb-reference-${kind}">\n${out}</div>\n`;
}
