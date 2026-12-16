// Malachite reader's routes: only GETs, so the reader page (client/reader/) can't change the hub. The reader's settings
// (`.malachite/reader.toml`, readerConf.ts); the hub's contents from its toctree blocks (reader.ts), as the reader
// builds them and the editor's Contents card and Files check them, from the settings' `start`, with the history's
// renames as hints; a page, rendered, its headings
// given ids; and every page's words for search (search.json's).
import { HubError } from "../hub.ts";
import { readerContents, readerPage, readerSearch, withRenames } from "../reader.ts";
import { readerConf } from "../readerConf.ts";
import { say } from "../../shared/messages.ts";
import { pageId, pagePath, shownPages, withHeadingIds } from "../../shared/reader/book.ts";
import { hiddenBy } from "../../shared/reader/hidden.ts";
import type { HubCtx, Routes } from "./context.ts";

const notes = (index: HubCtx["index"]) => index.list().map((i) => i.path);
const raw = (p: string) => `/api/raw?path=${encodeURIComponent(p)}`;

/** The pages the reader shows: those in the contents, and the Other pages unless the hub hides them; never a path
 *  reader.toml's `hidden` names. */
function shown({ hub, index }: Pick<HubCtx, "hub" | "index">): string[] {
  const conf = readerConf(hub, notes(index));
  return shownPages(readerContents({ hub, index }, conf.start || undefined, hiddenBy(conf.hidden)), conf.other_pages);
}

export const readerRoutes: Routes<HubCtx> = {
  "GET /api/reader/conf": async ({ hub, index }) => readerConf(hub, notes(index)),
  // with the hub's renames as hints on the lines that name no note (the Contents card and Files offer Change the line);
  // `?reader=1` is the reader's: without the notes reader.toml's `hidden` leaves out (the editor reads them all)
  "GET /api/reader/contents": async ({ hub, index, history, url }) => {
    const conf = readerConf(hub, notes(index));
    const c = withRenames(
      readerContents(
        { hub, index },
        conf.start || undefined,
        url.searchParams.has("reader") ? hiddenBy(conf.hidden) : undefined,
      ),
      history.renames(),
      (p) => index.items.has(p),
    );
    // the reader's answer names no hidden note: what a toctree line hides is the check's to say
    return url.searchParams.has("reader") ? { ...c, problems: c.problems.filter((p) => p.kind !== "lists-hidden") } : c;
  },
  // a page by its id (`stations/wiring`): only one the reader shows (an Other page hidden by the hub is not)
  "GET /api/reader/page": async (ctx) => {
    const id = ctx.q("page"),
      pages = shown(ctx),
      rel = pagePath(id);
    if (!pages.includes(rel)) throw new HubError(say("malachite.msg.reader-no-page", { page: id }), 404);
    const conf = readerConf(ctx.hub, notes(ctx.index)),
      hides = hiddenBy(conf.hidden);
    const page = await readerPage(ctx, rel, {
      hidden: (p) => p !== conf.start && hides(p),
      // a page, or a page's heading (`page.md#heading`)
      href: (p) => {
        const at = p.indexOf("#"),
          file = at < 0 ? p : p.slice(0, at);
        return pages.includes(file) ? `?page=${encodeURIComponent(pageId(file))}${at < 0 ? "" : p.slice(at)}` : raw(p);
      },
    });
    const { html, headings } = withHeadingIds(page.html);
    return { id, path: rel, title: page.title, html, headings };
  },
  "GET /api/reader/search": async (ctx) => readerSearch(ctx, shown(ctx)),
};
