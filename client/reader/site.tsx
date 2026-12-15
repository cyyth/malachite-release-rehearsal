// reader.js, the script of a site export (stage 6 copies dist/site/ into it as reader.js, reader.css and reader/): it
// defines <malachite-reader> (element.ts) for a website's page, and on an exported page of its own (one with
// `<meta name="malachite-reader" content="<the way up to the export's folder>">`) it draws the reader over the page:
// search, folding, the narrow fit and moving between pages without a reload; with `?embed` filling an iframe, with
// `?embed&bare` the page alone (F1's docs panel). Where the export's files can't be read (a page opened from file://),
// the page stays as written: it reads without script.
import "@paperboatlab/ui/tokens.css";
import "@paperboatlab/ui/ui.css";
import "../app.css";
import "./site.css";
import { setMarkBase, useTheme } from "@paperboatlab/ui";
import { StrictMode, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { defineReaderElement } from "./element.ts";
import { loadContents, readPage, SiteReader } from "./SiteReader.tsx";
import { embedOptions, pageOfUrl, rootOf } from "./siteModel.ts";

// Malachite's mark, beside this script (reader/marks/malachite/), wherever the page that draws it is
setMarkBase(new URL("reader/", import.meta.url).href);
defineReaderElement();

function PageReader(props: ComponentProps<typeof SiteReader>) {
  useTheme("system");
  return <SiteReader {...props} />;
}

async function drawPage(up: string) {
  const root = rootOf(location.href, up);
  const opts = embedOptions(location.search);
  // the addresses among ?embed's keys are relative to the export's folder
  for (const k of ["icon", "site", "search"] as const) if (opts[k]) opts[k] = new URL(opts[k], root).href;
  let file: Awaited<ReturnType<typeof loadContents>>;
  try {
    file = await loadContents(root);
  } catch {
    return; // the page as written
  }
  const here = pageOfUrl(location.href, root) ?? { page: null, hash: "" };
  const initial = here.page ? readPage(document, location.href, root, here.page) : null;
  document.documentElement.dataset.app = "malachite";
  // the head's icon link is written relative to this page. Moving between pages changes the address, and the browser
  // reads the icon again after a move: from a page in a folder it would ask that folder, which has no such file
  // (julix#286). It is held at the address it has here. Only the icon: setting a stylesheet's href loads it again.
  for (const l of document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"][href]'))
    l.setAttribute("href", l.href);
  const mount = document.createElement("div");
  mount.className = "mr-root mr-page";
  document.body.replaceChildren(mount);
  createRoot(mount).render(
    <StrictMode>
      <PageReader root={root} file={file} start={here} opts={opts} mode="page" initial={initial} />
    </StrictMode>,
  );
}

const meta = document.querySelector<HTMLMetaElement>('meta[name="malachite-reader"]');
if (meta) void drawPage(meta.content);
