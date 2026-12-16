// Malachite reader in Read mode (/reader/?page=<id>, Ctrl K › Open in reader): the hub read as a book, on the kit's
// reader frame (@paperboatlab/ui/reader). Read-only by construction: it asks only the reader's GET routes (and
// /api/settings and /api/raw, also GETs), and follows the hub live through the server's events. Search (Ctrl K) goes
// over the pages' titles, headings and words; a link to a page moves within the reader, one to another file opens it.
import { commandKey, HelpScope, Search, useScale, useTheme, type Scale, type Theme } from "@paperboatlab/ui";
import {
  normalizeReaderMargin,
  Reader,
  useLightbox,
  type ReaderHeading,
  type ReaderMargin,
} from "@paperboatlab/ui/reader";
import { guest, guestSettings } from "../guest.ts";
import { eventStream, ServerGone } from "@paperboatlab/ui/workspace";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { bookContents, type BookContents, type SearchPage } from "../../shared/reader/book.ts";
import type { Contents } from "../../shared/reader/contents.ts";
import type { ReaderConf } from "../../shared/types.ts";
import { HELP } from "../help.ts";
import { useLocalTimes } from "./localTime.ts";
import { OUTLINE_STORE } from "./outline.ts";
import { inTextItems, searchItems } from "./search.ts";

type Book = BookContents & { hub: string; margin: ReaderMargin; outline: "shown" | "hidden" };
type Page = { id: string; path: string; title: string; html: string; headings: ReaderHeading[] };

const get = async <T,>(url: string): Promise<T> => {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({ error: r.statusText }));
  if (!r.ok) throw new Error(j.title ?? j.error ?? r.statusText);
  return j as T;
};
/** The server's events by the kit's stream (the same as the app's), which knows which server it is: the window says so
 *  when that server stops or another takes its port (malachite#374), instead of a bare "Failed to fetch". */
const listen = eventStream("/events");
const pageOfUrl = () => new URLSearchParams(location.search).get("page");

type Look = { theme: Theme; scale: Scale };

/** The page, once the hub's theme and scale are known: applied at the first paint, never as a change from the system's
 *  (the kit cross-fades a change, and a page that opens as light and then goes dark could stay light, malachite#385). */
export function ReaderApp() {
  const [look, setLook] = useState<Look | null>(null);
  useEffect(() => {
    (guest ? guestSettings.get() : get("/api/settings"))
      .then((s) => s as { theme?: Theme; scale?: Scale })
      .then(
        (s) => setLook({ theme: s.theme ?? "system", scale: s.scale ?? (1 as Scale) }),
        () => setLook({ theme: "system", scale: 1 as Scale }),
      );
  }, []);
  return look && <ReaderPage first={look} />;
}

function ReaderPage({ first }: { first: Look }) {
  const [look, setLook] = useState<Look>(first);
  useTheme(look.theme);
  useScale(look.scale);
  const [book, setBook] = useState<Book | null>(null);
  const [current, setCurrent] = useState<string | null>(pageOfUrl());
  const [page, setPage] = useState<Page | null>(null);
  const docBox = useRef<HTMLDivElement>(null);
  useLocalTimes(docBox, page?.html ?? ""); // a cell's ran time in the reader's zone
  // a picture, or a video's expand key, fills the window (malachite#442); the doc comes after the first render, and the
  // kit's hook follows it
  const lightbox = useLightbox(docBox);
  const [failed, setFailed] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [words, setWords] = useState<SearchPage[] | null>(null);
  const [fresh, setFresh] = useState(0); // the hub changed: the contents and the page again

  useEffect(() => {
    const stop = listen((e) => {
      if (e.type === "settings") setLook({ theme: e.settings.theme ?? "system", scale: e.settings.scale ?? 1 });
      else if (e.type === "files" || e.type === "workspace") {
        setFresh((n) => n + 1);
        setWords(null);
      }
    });
    const back = () => setCurrent(pageOfUrl());
    addEventListener("popstate", back);
    return () => {
      stop();
      removeEventListener("popstate", back);
    };
  }, []);

  useEffect(() => {
    // the contents (stage 8's, as the editor's Contents card reads them), how the hub names itself, and its name
    Promise.all([
      get<Contents>("/api/reader/contents?reader=1"),
      get<ReaderConf>("/api/reader/conf"),
      get<{ name: string }>("/api/hub"),
    ]).then(
      ([c, conf, hub]) =>
        setBook({
          ...bookContents(c, {
            hub: hub.name,
            title: conf.own ? conf.title : undefined,
            icon: conf.icon ? `/api/raw?path=${encodeURIComponent(conf.icon)}` : undefined,
            other: conf.other_pages,
          }),
          hub: hub.name,
          // the hub's reader.toml says the column's margin (malachite#397); "normal" when it names none
          margin: normalizeReaderMargin(conf.margin),
          // and whether On this page opens shown or hidden (malachite#440)
          outline: conf.on_this_page === "hidden" ? "hidden" : "shown",
        }),
      (e) => setFailed(String(e.message)),
    );
  }, [fresh]);

  // the page shown: the one asked for, else the start note
  const shown = current ?? book?.contents.root.id ?? null;
  useEffect(() => {
    if (shown === null || shown === "") return;
    get<Page>(`/api/reader/page?page=${encodeURIComponent(shown)}`).then(
      (p) => {
        setPage(p);
        setFailed(null);
      },
      (e) => setFailed(String(e.message)),
    );
  }, [shown, fresh]);

  const name = book ? (book.title ?? "Malachite reader") : "Malachite reader";
  useEffect(() => {
    document.title = page ? `${page.title} · ${name}` : name;
  }, [page, name]);

  const [jump, setJump] = useState(0); // a move to a heading of the page already shown scrolls again
  const go = useCallback((id: string, hash = "") => {
    history.pushState(null, "", `?page=${encodeURIComponent(id)}${hash}`);
    setCurrent(id);
    setJump((n) => n + 1);
  }, []);

  // Ctrl K: search
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (commandKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearching((s) => !s);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (searching && !words)
      get<{ pages: SearchPage[] }>("/api/reader/search").then(
        (s) => setWords(s.pages),
        () => {},
      );
  }, [searching, words]);

  // a link in the page: to a page, within the reader; to another of the hub's files or out of it, a new tab
  const click = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const href = a.getAttribute("href") ?? "";
    const to = /^\?page=([^#]*)(#.*)?$/.exec(href);
    if (to) {
      e.preventDefault();
      go(decodeURIComponent(to[1]), to[2] ?? "");
    } else if (a.hasAttribute("data-wl")) {
      e.preventDefault();
      if (href) window.open(href, "_blank", "noreferrer");
    }
  };

  const items = useMemo(() => searchItems(words, go), [words, go]);
  // the pages whose words hold what is typed, after the titles and headings that match it
  const inText = useCallback((q: string) => inTextItems(words, q, go), [words, go]);

  // a page's #heading (a link to it, or the address) scrolled to once the page is drawn
  useEffect(() => {
    if (!page || !location.hash) return;
    const id = decodeURIComponent(location.hash.slice(1));
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
  }, [page, jump]);

  const gone = (
    <HelpScope id={HELP["server-gone"]}>
      <ServerGone app="Malachite" />
    </HelpScope>
  );
  if (!book)
    return (
      <>
        <div className="reader-failed">{failed ? `Malachite reader couldn't open the hub: ${failed}` : null}</div>
        {gone}
      </>
    );
  return (
    <>
      <Reader
        contents={book.contents}
        current={shown ?? ""}
        onGo={(id) => go(id)}
        hub={book.hub}
        title={book.title}
        intro={book.contents.root.title}
        icon={book.icon}
        headings={page?.id === shown ? page.headings : []}
        onSearch={() => setSearching(true)}
        help={HELP.reader}
        margin={book.margin}
        outline={book.outline}
        outlineStore={OUTLINE_STORE}
      >
        {failed ? (
          <p className="reader-failed" role="alert">
            {failed}
          </p>
        ) : page ? (
          // the server's HTML (shared/reader/render.ts): raw HTML of the note's shown as text, links checked
          <div
            className="doc reader-doc"
            ref={docBox}
            onClick={click}
            dangerouslySetInnerHTML={{ __html: page.html }}
          />
        ) : null}
        {lightbox}
      </Reader>
      {searching && (
        <Search
          items={items}
          extra={inText}
          placeholder={`Search ${name}`}
          empty={words ? "No page matches" : "Reading the pages…"}
          onClose={() => setSearching(false)}
        />
      )}
      {gone}
    </>
  );
}
