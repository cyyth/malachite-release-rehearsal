// A cell's hash in the page, the same as the server's `cellHash` (server/note.ts). The kit's own SHA-256: a browser has
// `crypto.subtle` on localhost and https only, and a hub shared over plain http (server/share.ts) has cells too.
import { sha256Hex } from "@paperboatlab/ui/pbr";
import { cellHashInput } from "../shared/cells.ts";
import type { Lang } from "../shared/langs.ts";

export const webCellHash = async (lang: Lang, code: string) =>
  (await sha256Hex(new TextEncoder().encode(cellHashInput(lang, code)))).slice(0, 16);
