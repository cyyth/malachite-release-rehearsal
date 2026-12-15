// Files › Important or All is the setting `malachite.files` in settings.json (the kit's schema); before
// it, `[files] show` in malachite.toml, read here once to move it.
import { parseToml, type TomlTable } from "@paperboatlab/ui";

/** What `[files] show` said: "all", else Important files (no file, no key, an unreadable file). */
export function shownIn(text: string | null): "important" | "all" {
  try {
    return (parseToml(text ?? "").files as TomlTable | undefined)?.show === "all" ? "all" : "important";
  } catch {
    return "important";
  }
}
