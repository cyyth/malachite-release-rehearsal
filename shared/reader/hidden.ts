// What the reader leaves out (`hidden` in `.paperboat/reader.toml`, malachite#519): a list of hub paths, each a folder
// (everything in it), a file, or a glob (`*` within a name, `**` across folders, `?` one letter). Read the same way by
// the reader's routes, the site export and its check.

/** An entry as it is matched: written from the hub's root, `./` and a closing `/` left off; null for one that names
 *  nothing in the hub (empty, absolute, or climbing out with `..`). */
export function hiddenEntry(raw: string): string | null {
  const t = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");
  if (!t || t.startsWith("/") || /^[a-z]:/i.test(t) || t.split("/").some((s) => s === ".." || s === ".")) return null;
  return t;
}

/** A glob as a pattern over whole paths: `**` crosses folders, `*` and `?` stay in a name. */
function globOf(entry: string): RegExp {
  let re = "";
  for (let i = 0; i < entry.length; i++) {
    const c = entry[i];
    if (c === "*") {
      if (entry[i + 1] === "*") {
        i++;
        if (entry[i + 1] === "/") {
          i++;
          re += "(?:.*/)?"; // `**/` is any folders, or none
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Whether a hub path is hidden by `entries`: it is one, it lies in one that is a folder, or it (or a folder it lies
 *  in) matches one that is a glob. Case matters, as a path does. */
export function hiddenBy(entries: readonly string[]): (path: string) => boolean {
  const tests = entries.flatMap((e) => {
    const t = hiddenEntry(e);
    if (t === null) return [];
    const glob = /[*?]/.test(t) ? globOf(t) : null;
    return [
      (p: string) => {
        if (!glob) return p === t || p.startsWith(`${t}/`);
        // the path itself, or a folder above it, matches
        const parts = p.split("/");
        for (let n = 1; n <= parts.length; n++) if (glob.test(parts.slice(0, n).join("/"))) return true;
        return false;
      },
    ];
  });
  return (p) => tests.some((t) => t(p));
}

/** The entries of `entries` that match no path of `paths` (every file of the hub): a name that is wrong, or a folder
 *  that is gone. An entry that can't name anything in the hub is among them. */
export function hiddenUnused(entries: readonly string[], paths: readonly string[]): string[] {
  return entries.filter((e) => {
    const t = hiddenEntry(e);
    return t === null || !paths.some(hiddenBy([t]));
  });
}
