// The hub's trash (in the Files panel, behind its Trash key): the kit's list, the same in every
// app, read from this server. Restore puts it back (beside a newcomer that took its name); Delete forever and Empty
// trash ask first. Every action is a line in the activity log.
import { keptWords, Trash } from "@paperboatlab/ui/files";
import { useEffect, useState } from "react";
import { api, type HubConf, type Trashed } from "./api.ts";

const DAY = 86400_000;
/** The hub's `keep`, as the Files panel's head says it beside "Trash" (it is the list's title here, so the kit's own
 *  head isn't shown): the kit's words, the same in every app. */
export const kept = (keep: HubConf["keep"]) => keptWords(keep === "90d" ? 90 * DAY : keep === "1y" ? 365 * DAY : null);

export function HubTrash({
  version,
  onBack,
  onRestored,
  fail,
}: {
  version: number;
  /** The way back to the files (the kit's Files key, Esc). */
  onBack: () => void;
  onRestored: (path: string, was: string) => void;
  fail: (e: unknown) => void;
}) {
  const [list, setList] = useState<Trashed[] | null>(null);
  const load = () => {
    api.trashed().then(setList, fail);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [version]);
  return (
    <Trash
      list={list}
      onBack={onBack}
      onRestore={(t) =>
        api.restore(t.id).then((r) => {
          load();
          onRestored(r.path, t.path);
        }, fail)
      }
      onDelete={(t) => api.purge(t.id).then(load, fail)}
      onEmpty={() => api.emptyTrash().then(load, fail)}
    />
  );
}
