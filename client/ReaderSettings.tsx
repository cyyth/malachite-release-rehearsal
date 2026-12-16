// Settings › Hub › Reader: how Malachite reader shows the hub, `.malachite/reader.toml` (server/readerConf.ts). Five
// rows: Title, Icon (a picture of the hub's), Start (a note), Other pages (Listed or Hidden) and Margin (Zen, Normal or
// Fill, the same presets as Settings › Malachite › Margin); a key that reads as its default says why under its row.
// An example shows them read-only.
import { Icon, Segmented, Select, SettingRow, SettingsSection, type SelectOption } from "@paperboatlab/ui";
import { READER_MARGINS } from "@paperboatlab/ui/reader";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import type { Entry, ReaderConf, ReaderKey } from "../shared/types.ts";

const PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i;

/** The hub's pictures and notes, by path, from its tree (not `.malachite/`). */
export function readerChoices(tree: Entry[]): { pictures: string[]; notes: string[] } {
  const pictures: string[] = [],
    notes: string[] = [];
  const walk = (es: Entry[]) => {
    for (const e of es) {
      if (e.path === ".malachite") continue;
      if (e.kind === "dir") walk(e.children ?? []);
      else if (PICTURE.test(e.path)) pictures.push(e.path);
      else if (e.path.endsWith(".md")) notes.push(e.path);
    }
  };
  walk(tree);
  const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return { pictures: pictures.sort(byPath), notes: notes.sort(byPath) };
}

/** A Select's options: the paths, with `now` among them even when it isn't in the hub (a missing icon shows). */
const options = (paths: string[], now: string, first?: SelectOption<string>): SelectOption<string>[] => [
  ...(first ? [first] : []),
  ...(now && !paths.includes(now) ? [{ value: now, label: now, meta: "not in the hub" }] : []),
  ...paths.map((p) => ({ value: p, label: p })),
];

export function ReaderSettings({ readOnly, onFail }: { readOnly?: boolean; onFail: (e: unknown) => void }) {
  const [conf, setConf] = useState<ReaderConf | null>(null);
  const [choices, setChoices] = useState<{ pictures: string[]; notes: string[] }>({ pictures: [], notes: [] });
  const [title, setTitle] = useState("");
  useEffect(() => {
    api.readerConf().then((c) => {
      setConf(c);
      setTitle(c.written.title);
    }, onFail);
    api.tree().then((t) => setChoices(readerChoices(t)), onFail);
  }, []);
  if (!conf) return null;
  const set = (key: ReaderKey, value: string) =>
    api.readerSet(key, value).then((c) => {
      setConf(c);
      if (key === "title") setTitle(c.written.title); // another row's answer never resets what is typed here
    }, onFail);
  const hint = (text: string, key: ReaderKey): ReactNode => {
    const w = conf.wrong[key];
    return w ? (
      <>
        {text}
        <span className="reader-wrong" role="status">
          <Icon name="warning" size={12} />
          {w.detail ? `${w.title} · ${w.detail}` : w.title}
        </span>
      </>
    ) : (
      text
    );
  };
  const w = conf.written;
  return (
    <SettingsSection title="Reader">
      <SettingRow label="Title" hint={hint("The reader's bar names the hub this way, with its icon", "title")}>
        {readOnly ? (
          <span className="set-fact">{conf.title}</span>
        ) : (
          <label className="well">
            <input
              aria-label="Title"
              value={title}
              placeholder="Malachite reader"
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => title !== w.title && set("title", title)}
              onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
            />
          </label>
        )}
      </SettingRow>
      <SettingRow label="Icon" hint={hint("A square picture in the hub, beside the title", "icon")}>
        <Select
          label="Icon"
          size="sm"
          readOnly={readOnly}
          value={w.icon}
          options={options(choices.pictures, w.icon, { value: "", label: "Malachite's mark" })}
          onChange={(v) => set("icon", v)}
        />
      </SettingRow>
      <SettingRow label="Start" hint={hint("The note the contents start from: its toctree is the root", "start")}>
        <Select
          label="Start"
          size="sm"
          readOnly={readOnly}
          value={w.start || "index.md"}
          options={options(choices.notes, w.start || "index.md")}
          onChange={(v) => set("start", v)}
        />
      </SettingRow>
      <SettingRow label="Other pages" hint={hint("The notes in no toctree: listed apart, or left out", "other_pages")}>
        <Segmented
          label="Other pages"
          readOnly={readOnly}
          value={conf.other_pages}
          onChange={(v) => set("other_pages", v)}
          options={[
            { value: "listed", label: "Listed" },
            { value: "hidden", label: "Hidden" },
          ]}
        />
      </SettingRow>
      <SettingRow
        label="On this page"
        hint={hint(
          "The page's headings at the right: open with them shown or hidden; a reader's own choice wins",
          "on_this_page",
        )}
      >
        <Segmented
          label="On this page"
          readOnly={readOnly}
          value={conf.on_this_page}
          onChange={(v) => set("on_this_page", v)}
          options={[
            { value: "shown", label: "Shown" },
            { value: "hidden", label: "Hidden" },
          ]}
        />
      </SettingRow>
      <SettingRow
        label="Margin"
        hint={hint("The note column: a narrow, calm one, today's, or one that takes the pane", "margin")}
      >
        <Segmented
          label="Margin"
          readOnly={readOnly}
          value={conf.margin}
          onChange={(v) => set("margin", v)}
          options={READER_MARGINS.map((m) => ({ value: m.value, label: m.label }))}
        />
      </SettingRow>
    </SettingsSection>
  );
}
