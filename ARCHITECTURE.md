# Architecture

A map of the code for a new contributor. What Malachite does for its users is in the
[user docs](https://paperboatlab.org/apps/malachite/) (sources in [`docs/`](docs/)); this page says where that
lives in the code.

## The shape of it

Malachite is two programs in one repository:

- **The server** (`server/`), Node 22 and TypeScript with no runtime dependencies. It works in one hub at a time (a
  folder with `.paperboat/hub.toml`), or in none, which is the Start page. It reads and writes the hub's files, keeps
  an index, a log and a version history of them, and runs cells by leasing runtimes from `paperboatd`.
- **The page** (`client/`), React built into `dist/` by esbuild. It talks only to its own server, over HTTP JSON and
  Server-Sent Events on 127.0.0.1. Most of its parts (menus, file tree, code editor, dialogs, settings, plot, graph
  layout) come from the Paperboat UI kit, [`@paperboatlab/ui`](https://github.com/paperboatlab/paperboat-ui);
  Malachite brings the hub, the note editor and the cells.

`paperboatd` is the Paperboat runtime daemon. Malachite speaks two of its protocols: `paperboat-control/0` to ask for
leases, and `paperboat-runtime/0` to the Julia or Python session a lease starts.

```mermaid
flowchart LR
  P["page (client/)"] -- "HTTP JSON + SSE, 127.0.0.1" --> M
  subgraph S["server (server/)"]
    M["main.ts: routes"] --> H["Hub: files, log, trash, seal"]
    M --> I["Index: titles, links, tags"]
    M --> V["History: versions (Git, outside the hub)"]
    M --> X["Sessions: one lease per language"]
    X --> C["Control client"]
    X --> R["Runtime client"]
  end
  H --- F[("the hub folder")]
  C -- "paperboat-control/0" --> D["paperboatd"]
  R -- "paperboat-runtime/0" --> K[("Julia / Python session")]
  D --> K
```

A typical round trip: the user types in a note; the page saves its text (`PUT /api/note`, through `client/api.ts`);
its route (`server/routes/fileRoutes.ts`) hands it to `Hub.write`, which writes the file and appends an event to the
log, and `Index.update` refreshes that note's entry. Changes made outside Malachite (another app, a sync client)
reach the server through its file watcher: `Index.apply` updates only the paths that changed, and a `files` event
tells the page what to patch. A cell's Run goes from the page to `Sessions`, which queues it on its language's
session and streams the output back as events.

## Folders

| Path | What it holds |
| --- | --- |
| `server/` | The app server, and the `malachite hub …` and `malachite template …` commands |
| `client/` | The page: the shell (`App.tsx`), its panels and cards, and helpers |
| `client/editor/` | The note editor (ProseMirror) |
| `client/reader/` | Malachite reader's page (Read mode), a second build entry served at `/reader/` |
| `client/state/` | The page's shared state: one reducer over its parts, each a pure module with its own test |
| `shared/` | Code the page and the server both run as is: the message catalogue, front matter, cell languages, quick diagrams and starters; `shared/reader/`, the one renderer of a note |
| `bin/malachite` | The command: starts the server, or runs `server/cli.ts` for `hub` and `template` |
| `scripts/` | Build, packaging, the docs export and the test sandbox ([scripts/README.md](scripts/README.md)) |
| `test/` | `node --test` tests, one file per area; `test/roundtrip/` holds Markdown that must save byte for byte, `test/hubs/` the fixture docs hubs CI exports with the docs action |
| `docs/` | The user docs: a Malachite hub (Markdown notes, `toctree` blocks for the contents, help ids in their front matter), exported by `malachite hub site` for the [site](https://github.com/paperboatlab/paperboatlab.github.io) and read in Malachite reader; `docs/export/` is generated from the code |
| `commands.toml`, `addons.toml` | `cli` entry (`bin/malachite`): the three hub commands Malachite registers, `hub site`, `hub trust` and `hub untrust` (the other `paperboat hub …` commands ship with `paperboat`), and the add-on kind `template` |

## Server modules

| Module | Owns |
| --- | --- |
| `main.ts` | `serve`: the HTTP server, the Host and Origin check, `/events` (SSE), uploads, the page's files, the last site export read-only at `/site/`, opening and switching the hub, and finding a request's route |
| `routes/` | The `/api/…` routes, a table of `"METHOD /path"` to a handler per area: `workspaceRoutes.ts` (what is open, the hubs, recent files, settings, About), `exampleRoutes.ts` (list, open, the package one needs, copy one out), `hubRoutes.ts` (the hub's settings and packages, trust, the reader's settings), `readerRoutes.ts` (Malachite reader's, GET only: its settings, the hub's contents, a page, search), `siteRoutes.ts` (the site export: where the hub was last exported on this machine, the export, Show folder; Export note as HTML), `makeRoutes.ts` (make a package from hub files, install it, pack it), `fileRoutes.ts` (notes, files, trash, versions, links, a file's bytes), `cellRoutes.ts` (run, clear, interrupt, restart, ask); `context.ts` is what a handler is given and returns |
| `paperboatCli.ts` | The `paperboat` CLI as the server runs it (`--json`), and the checks that keep what the page sends from reaching it as an option |
| `responses.ts` | Writing a response: JSON, a refusal, a file's bytes with ranges |
| `hub.ts` | `Hub`: one hub's settings (`.paperboat/hub.toml`), `resolve` (every path from the page), read and write, create, rename and move, trash, seal, the activity log (`.paperboat/log/<machine>/YYYY-MM.jsonl`), important files (`NOT_IMPORTANT`), and examples opened read-only (`exampleAt`, `detach`) |
| `knownHubs.ts` | The hubs this machine knows (`$PAPERBOAT_HOME/hubs.toml`), `recent.json` and `settings.json` shared with the other apps, `malachite.toml` (editor settings), synced-folder detection (`placeOf`, `conflictsIn`) |
| `noteIndex.ts` | `Index`: titles, tags, links and backlinks (`[[ ]]` links by name or path, Markdown paths only by their path from the note's folder), built at start and then patched per changed path (`apply`), and only with what the tree lists (no dot folder's file, no link, no `deps/`; the overview counts what it holds); `rewriteLinks`, what a move writes |
| `folderIcons.ts` | A hub's folder icons (`.paperboat/icons.toml`, an emoji per folder path; paperboat-ui#358): read into `GET /api/tree`, set by `POST /api/icon`, following a move, gone with a folder deleted for good; versioned with the hub |
| `history.ts` | `History`: versions with Git, its folder outside the hub (`$PAPERBOAT_HOME/hubs/<id>/git`); per-machine bundles in `.paperboat/history/` |
| `kept.ts` | Whether a file as it is on disk is in a version, asked before it is written over, and why it can't be |
| `sessions.ts` | `Sessions`: one session lease per language, the cell queue, Run all, interrupt and restart, outputs in `.paperboat/out/`, and what a cell may write (`sessionAccess`) |
| `control.ts`, `runtime.ts` | `Control`: the connection to `paperboatd`, which owns the leases. `Runtime`: the framed client of one session's socket |
| `juliaPackages.ts` | Installs the Julia packages a hub's `Manifest.toml` records before its first Julia session |
| `changes.ts` | Turns `paperboatd`'s package changes into the page's toast |
| `note.ts` | A note's parts: title, tags, links (a `toctree` block's lines and a `reference` block's file among them), Markdown link and image paths (`mdDests`, and `destText` to write one back in its form), cells and run cards, and its front matter (`shared/frontmatter.ts`) |
| `station.ts` | Reads a Simplicial station package (`.pst`, a zip) for its embed |
| `trust.ts`, `hubPackages.ts`, `hubToml.ts` | Trusted hubs; a hub's packages as it opens; `hub.toml [packages]` edited as text |
| `readerConf.ts` | How Malachite reader shows the hub, `.paperboat/reader.toml`: its four keys read with their defaults and why one is wrong (a picture's size for the icon), a key changed in its place |
| `make.ts`, `templates.ts` | Make a package from hub files; note templates (the `template` add-on kind) |
| `cli.ts` | `malachite hub …` (`site`, `trust` and `untrust` are what `paperboat hub …` runs for those three words; the other verbs are the ones it ships natively) and `malachite template …` (`addons.toml`) |
| `site.ts` | The site export (`paperboat hub site`, Ctrl K › Export hub as a site…): one page per note the reader shows, whole HTML that reads without script, the files they show, `reader/contents.json` (with a docs build's version, unreleased, and the site's versions and search: `--version`, `--unreleased`, `--site`, `--search`; a next build's pages show the Unreleased banner without script), `search.json` (each page's `url`) and `help.json`, `help/<id>.html` for each help id (the address released apps open for F1, going on to its page and heading; a `kit.msg.*` id no page documents to the platform's guide), the build's `dist/site/` (the reader's script) copied in, and `.malachite-site`, which lets the next export replace it; the folder last exported to, kept in `$PAPERBOAT_HOME/hubs/<id>/site.json`; `/site/`; `paperboat hub site` opens the hub read-only (`Hub`'s `readOnly`: nothing written in it or in `$PAPERBOAT_HOME`), so a checkout this machine doesn't know exports as it is |
| `guides.ts` | The export's `--guides <file>` (each guide's base URL for this build, which the website writes, and its exported folder for `--check`) read for `pb:` links, with `--unreleased`; a guide's export read for its pages and headings |
| `siteCheck.ts` | The export's `--check`: a link or an embed to no file (the renderer's `miss`), the contents' problems, the help ids against the hub's `export/help-ids.json` and their shape, a `reference` block it can't draw, a root `help` or `reader`, a `pb:` link to an unknown guide or to a page or heading its given export hasn't, a picture without its light or dark twin, a screenshot in `shots/` no page shows; each an error or a warning |
| `noteHtml.ts` | Export note as HTML: one note as one self-contained page (its files as `data:` URLs, the build's `dist/note.css` with its fonts inside, no script) |
| `bytes.ts` | Byte sizes worded as the kit words them (the server can't load the kit) |
| `overview.ts` | Read-only hub overview in one pass (`classifyHubFile`, `summarize`, `overviewOf`, `summaryOf`): a person's own files only (not what the hub marks minor, nor `deps/` and `node_modules/`). The server answers from the note index (`GET /api/hub/overview`); `hub show` has none and walks `Hub.files()` once, leaving out a folder it can't read |
| `reader.ts` | A note as Malachite reader's page: what the renderer needs from the hub (files, station packages, cells and their saved outputs, links), and the renderer itself from the build's bundle, `dist/render.js`; the hub's contents (`readerContents`) |


## Shared modules

Pure modules in `shared/`: the server imports them, and esbuild bundles them into the page. They import nothing from
`server/` or `client/`, and the page imports nothing from `server/` (`test/layers.test.ts`).

| Module | Owns |
| --- | --- |
| `messages.ts` | The message catalogue: every toast and refusal, with its id, meaning and fix |
| `frontmatter.ts` | A note's front matter, a YAML subset: `split`, `join`, `patch` |
| `langs.ts` | The cell languages (`Lang`) and the fence names that mean each one (`LANGS`) |
| `cells.ts` | A note's cells as both sides find them: the fence scanner, the cell at a place in the text, the hash's input and the page's hash |
| `types.ts` | What the server sends the page: `Entry`, `Item`, `Cell`, `Run`, `Output`, `Trashed`, `StationInfo`, `Made` |
| `diagram.ts` | A quick diagram's `.diagram.svg` file: read, write, routing, Mermaid conversion |
| `starters.ts` | What a new file made from a link starts with |

`shared/reader/` is the one renderer of a note, for the page's embedded notes and inline text and for Malachite
reader's pages. It imports the kit (KaTeX, icons, FlowPreview's drawing), which the server can't load as source, so
`scripts/build.ts` bundles it for Node into `dist/render.js` (the server's `reader.ts` imports that); it is the same
in Node and in the page (`test/reader.test.ts`).

| Module | Owns |
| --- | --- |
| `render.ts` | Markdown to HTML with `marked`: wikilinks, embeds, math (the kit's KaTeX), callouts, cells, `reference` blocks; raw HTML as text, links only to http(s), mailto, the hub or another guide (`pb:`) |
| `guides.ts` | Links between guides: `pb:<guide>/<page>#<heading>` read, and made the https address of that page for this build (the export's `--guides`, else the guide's newest release on paperboatlab.org, or its `next/` with `--unreleased`) |
| `embeds.ts` | Every embed's static form, from what the hub gives (`ReaderHub`): a cell's code and saved output (no Run), a run card fresh, stale or never run, pictures, video and sound, a flow as the kit's `flowPreviewSvg`, a CSV's plot, a Modelica card, a note or its section, a quick diagram; a `.pbr` gets its form here later |
| `plotSvg.ts` | A CSV's numeric columns as one SVG plot |
| `pairs.ts` | Light and dark pictures: a `-light` picture's `-dark` twin and back, by name; the pair is drawn as two pictures that `app.css` shows one of by the theme (`.pair-light`, `.pair-dark`), in the renderer and Blocks' `Media.tsx` |
| `contents.ts` | The hub's contents from its `toctree` blocks: the lines, the walk from `start` (chapters, sections, numbers), previous and next, Other pages, and the checks the editor, the reader and the export show |
| `reference.ts` | The `reference` block: its info string (a kind, a file from the hub's root), the app's `docs/export/` file read as its kind, and drawn as Sphinx's `pb-reference` drew it (tables; a section per message, its help id the heading's id; the shared entries one line to the platform's guide) |
| `book.ts` | The hub as the reader reads it, kit-free so the server imports it as source: a page's id (its path without `.md`), the contents in the kit's shape (`contents.json`), headings' ids for On this page, a page's words for search (`search.json`, which a site merges across guides), the site's list of guides and versions (`SiteVersions`) |
| `content.ts`, `flow.ts`, `callouts.ts`, `paths.ts` | A note's section and headings, a CSV's rows, a Modelica file's classes; a flow's parts; the callout kinds; a link's path |
## Page modules

| Module | Owns |
| --- | --- |
| `main.tsx` | Loads the styles and the settings, then mounts `App` |
| `App.tsx` | The shell: `App` puts the page's state (`state/`) around `Window`, which holds the hub, the note and its files, calls the hooks below in order and lays out their components: the top bar, the rail, the Start page, the banners, the notes page (Files, the note in one of two modes, Blocks (`editor/BlockEditor.tsx`) or Source (the kit's CodeMirror editor, from Ctrl K › Edit source), Links), the other pages and the dialogs |
| `state/` | The page's shared state: one reducer (`page.ts`) over its parts, given by one context (`context.tsx`: `PageProvider` around the window, `usePage()` inside). Each part is a pure module with its own test: `dialogs.ts` (each dialog and what it holds; `useDialogs()` gives them with their setters), `layout.ts` (the page the rail shows, the rail's width and Files and Links hidden, read from what the window kept as it opens; `useLayout()`), `tabs.ts` (the open tabs, the shown one, the preview and the pinned; `useTabs()`) |
| `blockLinks.ts` | What Blocks asks about links and embeds: the embed pickers' offers, files dropped or pasted in, Create for an embed not written yet, where a link goes, Convert to a drawing |
| `embedViews.tsx` | How an embed in a note is drawn: media, a flow, a note's section, a CSV or Modelica card, a run card, a diagram or a new one's surface, a card that creates a missing file |
| `hubEvents.ts` | What the server's events mean, pure: when a change on disk shows the open file again, what a package change offers, a session's start toast |
| `windowCommands.tsx` | `useWindowCommands`: the commands' actions on the hub and the note (`commands.ts` registers them), Ctrl K's items and its footer for an example, Screenshot and annotate |
| `fileActions.ts` | `useFileActions`: the file tree's actions (`fileMenu.ts` lists them): undo in Files (a move, the trash and a new file as the window's steps), New note and From template, rename, move, trash, Open in, and a tab's menu |
| `noteEditing.tsx` | `useNoteEditing`: the open note's editing: its keys (Ctrl S, Ctrl Enter, Ctrl Shift Enter), Edit source's tables and drops, Blocks' pickers, links and embeds, its properties, and the note's menu |
| `FilesPanel.tsx`, `NoteBay.tsx`, `LinksPanel.tsx` | The notes page, left to right: the hub's files or the trash; the tabs, the note in Blocks or its source (or another kind of file) and its foot; the note's links, versions and place in the graph |
| `widths.ts` | The note's minimum width and the side panels', for the kit's usePanelFit |
| `TopBar.tsx`, `StartPage.tsx`, `OtherPages.tsx` | The window's top bar (the menus, the hub's well, Split, the runtimes, Panels); the Start page while no hub is open; the graph, log and views pages |
| `hubLoad.ts` | `useHubLoad`: a hub as it opens (its tabs, files and settings; a file waiting to open), and the shown file's note or text read from the server |
| `serverEvents.ts` | `useServerEvents`: the server's events, live: the hub switched, files changed by anyone, cells, sessions and the log |
| `fileTree.tsx` | `useFileTree`: the Files panel's tree (the kit's FileTree), with the file menu, drag and drop and undo |
| `treeOrder.ts`, `tocLook.ts` | Files in contents order: the tree's rows as the hub's contents walk them (`shared/reader/contents.ts`), a ghost row for each toctree line to no note; the hub's contents fetched for Files and the Contents card (`useHubContents`) |
| `tocFixes.ts`, `tocEdits.ts` | The contents' fixes: a ghost row's menu (Create here, Pick the note, Change or Remove the line), a drop between rows moving a toctree line, a moved note's line following it, the rename prompts both ways; each an edit of the index note's text (`tocEdits.ts`, pure) with Undo |
| `hubNeeds.ts` | `useHubNeeds`: the open hub's needs (its NeedsNotice): the packages it asks for, each with its install, and the answer to a hub's question about them |
| `tabActions.ts` | `useTabActions`: opening a file in a tab or the preview tab (at most 12 kept), Keep open, closing tabs with their neighbour shown |
| `windowActions.ts` | `useWindowActions`: running a cell or all of them, opening a file in its app, Switch app, a run card's links, creating linked files, following a link |
| `WindowRail.tsx`, `HubBanners.tsx`, `AboutDialog.tsx` | The rail (the pages, Search, Settings, Help); the banners above the pages (an example's, the open hub's needs); About |
| `hubPageActs.ts` | `useHubPageActs`: what each key of Settings › Hub does (copy, connect, make a package, rename, move, remove, install a need) |
| `hubFlow.ts` | `useHubFlow`: the one file workflow: entering a hub or none, opening a path, the unsaved note settled first, Switch, Close, New hub, an example's copy and its offer, the recent list, Open, Save as |
| `useDraft.ts` | Autosave: what is typed and not yet saved, saved 700 ms after the last key, on Ctrl S and before what needs the file as typed |
| `WindowDialogs.tsx`, `OpenDialogs.tsx`, `HubDialogs.tsx` | The window's dialogs (Switch app, Ctrl K, an example's offer, Settings), the workflow's (Connect, Open and Save as over a hub, a typed path, Copy to, not a hub, Unsaved, a question, New note from a template) and a hub's (Make a package, Remove a hub, its packages' question); each reads its state from `useDialogs()` |
| `SettingsDialog.tsx` | The Settings dialog's pages (General, Malachite, Editor, Hub, Shortcuts); what they change stays with `App` |
| `api.ts` | The server's API, typed |
| `connection.ts`, `Disconnected.tsx` | The page and its server across a loss: who answers, the event stream, going on by itself once the page's own hub answers; the dialog meanwhile, with what isn't saved |
| `focusBack.ts` | The focus back in the note once the dialogs that came by themselves are gone |
| `sharedStates.ts` | On a shared hub, a file changed while another one showed comes back with that change left out of its undo |
| `commands.ts` | The command registry (`malachiteCommands`): menu bar, Ctrl K and keyboard shortcuts all read it; the rail's `Page` and the note's `Mode` |
| `help.ts` | Help ids for every panel and dialog (`INTERFACE`), F1, and toasts from the message catalogue |
| `Note.tsx` | The properties table, a cell (`CellView`, and `NoteCell` for one in the note), a run card |
| `FileView.tsx` | A file that isn't a note, in its tab: another app's file (open it there or copy it out), media, a CSV's plot, its text in the kit's editor |
| `Side.tsx` | The Links card and the runtimes key |
| `Graph.tsx`, `ViewsPage.tsx` + `viewFiles.ts`, `Trash.tsx` | The hub graph; board, list and timeline views over `views/*.toml`; the trash |
| `files.tsx`, `fileMenu.ts`, `filesShown.ts`, `create.ts` | File types, icons and owning apps; the Files menu; Important or All files; where a link's new file goes |
| `EmbedCards.tsx` | Embeds of a note's section (drawn by `shared/reader/render.ts`), a CSV and a Modelica file |
| `FlowCard.tsx` | Embeds of Simplicial flows, stations and subsystems, read-only |
| `Diagram.tsx` | The quick-diagram drawing surface (React Flow), embedded or opened on its own |
| `Media.tsx` | Pictures, video and sound, with the kit's player and image editor |
| `pipeTable.ts`, `SourceTableBar.tsx`, `sourceTable.tsx` | GFM tables: parse and write aligned; the grid and its toolbar; table editing in Source |
| `noteSize.ts` | The note's text size |
| `ReaderSettings.tsx` | Settings › Hub › Reader: the four rows of `reader.toml` |
| `HubQuestion.tsx`, `HubPackagesSettings.tsx`, `AddToHub.tsx`, `RemoveHub.tsx` + `hubAsk.ts`, `hubNotice.ts` | A hub's packages: the question on open, the settings pane, removing a hub; their wording |
| `MakePackage.tsx` + `makeWords.ts`, `TemplatePicker.tsx` + `templateWords.ts` | Make a package; new note from a template |
| `credits.ts` | About › Built on |

### Malachite reader (`client/reader/`)

The hub read as a book, on the kit's reader frame (`@paperboatlab/ui/reader`), built to `dist/reader/` and served at
`/reader/?page=<id>` (Ctrl K › Open in reader). Read-only by construction: it asks only GET routes (the reader's,
`/api/hub`, `/api/settings`, `/api/raw`) and follows the hub through `/events`.

| Module | Owns |
| --- | --- |
| `main.tsx` | The kit's styles and `app.css` (a note reads as in the app), then `ReaderApp` |
| `ReaderApp.tsx` | The contents (stage 8's, in the kit's shape by `shared/reader/book.ts`), the page shown and its address, links in it, search (Ctrl K) over titles, headings and words, the theme from the settings |
| `search.ts` | Search's items, for Read mode and a site export alike: titles and headings, then the pages' words |
| `site.tsx` | `reader.js`, a site export's script (its own build entry, `dist/site/`: `reader.js`, `reader.css`, and `reader/` with the fonts and Malachite's mark): defines `<malachite-reader>`, and on an exported page draws the reader over it (`?embed` in a frame, `?embed&bare` the page alone) |
| `SiteReader.tsx` | The reader over an export's files (`reader/contents.json`, `reader/search.json`, each page's `<article class="doc reader-doc">`): the page shown, links within it and out of it, search, the address (an exported page's), the message to the window around a frame (`malachite-reader:page`); a docs build's guides and versions (the site's list) in the kit's bar, the Unreleased banner, and search across guides (the site's merged search), whose results link out |
| `element.ts` | `<malachite-reader>`: its attributes (`src`, `page`, `title`, `icon`, `chapter`, and a docs build's `version`, `unreleased`, `site`, `search`), a shadow root with reader.css made a shadow root's and its fonts on the host page, the theme from the system |
| `siteModel.ts` | The pure half: `?embed`'s keys, a page's file and the page a URL is, the contents cut to a chapter, `shadowCss`; a docs build's (`buildOf`), the site's guides and versions as the kit's `docs` takes them (`siteDocs`), other guides' results in the site's merged search (`otherHits`) |

### The note editor (`client/editor/`)

A note is edited in place, drawn as it reads. The rule it keeps: a note opened and saved unchanged is byte for byte
the same file (`test/roundtrip.test.ts`).

| Module | Owns |
| --- | --- |
| `noteDocument.ts` | The note's Markdown as a ProseMirror document and back. Each top-level block keeps the text it was read from, and an untouched block is written as it was; what the schema can't hold is a `raw` block, kept as written |
| `BlockEditor.tsx` | The editor component: the ProseMirror view, its plugins, paste and drop, and the API `App` uses |
| `blocks.ts` | The `/` menu's block kinds; each part registers its own |
| `rules.ts` | Line shortcuts (`# `, `- `, `1. `, `[] `, `> `) and their Backspace |
| `ownUndo.ts` | Undo and redo that take back only what was done in this window, around what came in since |
| `handles.tsx` | Block handles in the margin: drag, the block menu, selecting and moving blocks |
| `gap.ts` | The gap cursor between blocks that have no line to click |
| `snippet.ts`, `highlight.ts` | A code block edited in place, with its cell (Run, output) for a language the hub runs; its colouring |
| `equation.ts` | The `$$` equation block (KaTeX) |
| `toctreeBlock.ts` | A `toctree` block as the Contents card: its lines by title, the checks, the lines as text with the caret in it (Alt ↑ ↓ moves one), Add here; what it asks the page is `client/tocLook.ts` |
| `tableBlock.tsx` | A table in place (the grid from `SourceTableBar.tsx`) |
| `embedBlock.ts` | A line that is only an embed (`![[file]]`, `![alt](path)`), drawn by the app's embeds |
| `calloutBlock.ts` | Callouts (`> [!tip]`) |
| `find.tsx` | Find and replace (Ctrl F) |

## Rules the code keeps

1. **The files are the record.** The index and `.paperboat/` can be deleted, except `hub.toml` (the hub's id and
   settings), `reader.toml` (how Malachite reader shows it) and `history/` (the versions); everything else comes back from the files. Nothing lives only in the
   server's memory.
2. **No Git inside a hub.** No `.git` in the folder and no Git word on the page: versions and Restore.
3. **The log is append-only.** Every change through the API appends one event; the log is never rewritten. A damaged
   line is shown, not repaired.
4. **Sealed is final.** A sealed note refuses writes (409); its body hash is in its front matter, and the page says
   when the body no longer matches.
5. **Paths stay in the hub.** Every path from the page goes through `Hub.resolve`. Dot folders never show in the tree.
6. **Malachite runs no code itself.** Cells run in runtimes leased from `paperboatd`; the server only speaks the
   protocols.
7. **Other apps' files are shown, not changed.** An embed of a flow, a station or a Modelica file reads it to draw
   it; Malachite writes such a file only as a new file's starter (`shared/starters.ts`). Opening one goes to its app.
8. **Local only.** The server listens on 127.0.0.1 and answers only its own Host and Origin. `--share`, a developer
   option, is the one exception: who is let in is in `server/share.ts` (how many connections a
   computer may have in `server/shareDoors.ts`), and what they may do in `server/shareRoutes.ts`.
9. **One hub at a time, only hubs.** Switching closes the old hub's sessions and saves its history. A plain folder
   becomes a hub before Malachite works in it.
10. **A note's text is not trusted as HTML.** Raw HTML shows as text, links go only to http(s), mailto, the hub or
    another guide (`pb:<guide>/<page>#<heading>`, which always becomes an https link: `shared/reader/guides.ts`), and
    a runtime's HTML output shows as its text.

## Where to change things

| To change… | Look in |
| --- | --- |
| An API route | its area's table in `server/routes/`, its type in `shared/types.ts` or `client/api.ts`, its call in the hook or component that uses it |
| A menu item, a Ctrl K command or a shortcut | `client/commands.ts`, then `npm run docs:export` |
| A toast or a server refusal's words | `shared/messages.ts`, then `npm run docs:export` |
| A new panel or dialog | Give it a help id in `client/help.ts` (`INTERFACE`), then `npm run docs:export`, and put the id in the `help:` front matter of the docs page about it (`id#heading` for a section); the docs check fails without it |
| How a note's Markdown is read or written | `shared/noteDocument.ts`; add a case to `test/roundtrip/` |
| A block kind in the editor | Its own module in `client/editor/`, registered in `blocks.ts` |
| What an embed draws | `client/editor/embedBlock.ts` (where it sits), then `EmbedCards.tsx`, `FlowCard.tsx`, `Diagram.tsx` or `Media.tsx` (the page), and its static form in `shared/reader/embeds.ts` (the reader) |
| Front matter, links, tags, cells of a note | `server/note.ts`, `shared/frontmatter.ts`; the index in `server/noteIndex.ts` |
| Hub settings (`hub.toml`) | `server/hub.ts`, and Settings › Hub in `SettingsDialog.tsx` and `hubPageActs.ts` |
| The reader's settings (`reader.toml`) | `server/readerConf.ts`, Settings › Hub › Reader in `ReaderSettings.tsx` |
| How cells run | `server/sessions.ts`; the daemon side in `control.ts` and `runtime.ts` |
| Versions and Restore | `server/history.ts` |
| A `paperboat` add-on command | `server/cli.ts`, and `addons.toml`; a hub command Malachite keeps (`hub site`, `hub trust`, `hub untrust`): `commands.toml` |
| The user docs | `docs/*.md`, a Malachite hub (how one is checked and exported: `docs/malachite-reader.md`); `docs/export/` is generated, never edited by hand |

## Making a change

Build, run and test commands are in the [README](README.md). A few more things to know:

- One test file: `scripts/sandbox.sh -- node --test test/<name>.test.ts`. Tests run in a sandbox with their own
  `paperboatd` and Paperboat home ([scripts/README.md](scripts/README.md)); `test/e2e.test.ts` runs a real cell
  when `paperboatd` is on `PATH` or `$PAPERBOATD` is set, and a few tests need a
  [paperboat-examples](https://github.com/paperboatlab/paperboat-examples) checkout in `$PAPERBOAT_EXAMPLES_DIR`.
- A browser test takes its setup from `test/browser.ts`: `skip` without a Chrome or a build, `tempDir` and
  `makeHub` for its files, `startApp` for the server and the browser, which `close()` undoes, and `waitForFile`
  for what the page saves. The fake `paperboatd` and session runtime are in `test/fakes.ts`, a stand-in `paperboat`
  CLI in `test/standIn.ts`. `startApp` runs that stand-in unless a test gives its own `bin`, so no test runs the
  `paperboat` on the machine's `PATH` (it writes its cache into the test's home after the test has gone, and asks
  the network), and its `close()` waits for the CLI calls still running (`cliIdle` in `paperboatCli.ts`) before it
  deletes the folder.
- CI (`.github/workflows/ci.yml`) runs the typecheck, `npm run docs:export -- --check`, the build, the tests, and
  packs and starts the release tarball; its `docs` job exports `docs/` with the pinned Malachite release, as every
  app's does, `--check` on, and checks the export reads offline (`scripts/docs-offline.ts`); its `hub-site` job runs
  the docs action the apps use (`.github/actions/hub-site`, `docs/malachite-reader.md`) at the pull request's build on the fixture hubs `test/hubs/docs`
  (clean, its `pb:` link checked against `test/hubs/paperboat`'s export) and `test/hubs/docs-broken` (must fail). A change to commands, messages or help ids fails CI until
  `npm run docs:export` is run and its output committed.
- The page opens a file from a link: `/?open=<path in the hub>`, with `&mode=source` for its Markdown.
- Docs fixes for a released version go on the `release` branch, which the site publishes; docs for what is only on
  `main` stay on `main`. The routine:
  [Release branches](https://github.com/paperboatlab/paperboatlab.github.io#release-branches-docs-fixes-after-a-release).
