Malachite reader
================

.. help-id:: malachite.page.reader

From 0.4.0, Malachite reader shows a hub as a book: its notes in the order its contents give, with a sidebar of
contents, previous and next, and search. Nothing in it edits, and no cell runs: a cell shows its code
and its saved output. It is installed with Malachite and has no shortcut or icon of its own.

Opening it
----------

In a hub, **Ctrl K › Open in reader** opens the reader in a window of its own, at the note shown (or
at the start of the contents when the note shown isn't one). It reads the hub live: a note changed in
Malachite, or by anyone, shows in the reader as soon as it is saved, and the reader takes your theme
from Settings › General.

The contents
------------

The contents come from the hub's ``toctree`` blocks (:doc:`notes`, A hub's contents: the toctree block): the start
note (``index.md`` unless Settings › Hub › Reader says another) is the root, each line of its
``toctree`` is a chapter, and a chapter that is a folder's ``index.md`` has the pages of its own
``toctree`` as sections, numbered as they are read (2, 2.1, 2.2). Each row is the note's title, never
its file name. Previous and next, at the foot of each page, follow that order; the foot says where the
page is ("page 9 of 17").

The notes in no ``toctree`` are the **Other pages**: listed apart at the end of the contents, in muted
ink, and found by search, but never in previous and next ("not in the contents" at their foot).
Settings › Hub › Reader › Other pages set to Hidden leaves them out of the reader altogether
(:doc:`hubs`, How Malachite reader shows the hub).

The window
----------

- **The bar**: "Malachite reader" with Malachite's mark and the hub's name, or the hub's own title and
  icon when Settings › Hub › Reader sets them; then Search and the Contents key.
- **Contents**, at the left: the chapters fold and unfold; the page being read is marked. Ctrl B
  shows and hides them.
- **The page**, in the middle: its place in the contents above it (the chapters as links) and
  "read only"; a link to another page moves the reader there, Back goes back, and a link to a file
  that isn't a note opens it in a new tab.
- **On this page**, at the right: the page's headings, the one being read in ink; a click scrolls to
  it.
- **The margin**: from 0.5.1, the width of the page's column: **Zen** (a narrow, calm column), **Normal** (today's)
  or **Fill** (the column takes the pane). Settings › Hub › Reader › Margin sets it, and the hub keeps it in
  ``.malachite/reader.toml`` (``margin = "zen"``, ``"normal"`` or ``"fill"``); a hub that names none, or anything
  else, reads as Normal. The text keeps 24 px beside it, and 8 px on a narrow page.

**Search** (Ctrl K, or the Search key) finds pages by their titles and headings, then by the words in
them.

**A narrow window**: On this page goes first; then the contents fold to a slim bar at the left, and a
click on it, the Contents key or Ctrl B lays them over the page until you pick a page (or press Esc).

Exporting the hub as a site
---------------------------

In a hub, **Ctrl K › Export hub as a site…** writes the hub as a folder of pages that any static server
shows, from any path. The first time, it asks for the folder (outside the hub); the next export of this
hub on this computer goes to the same folder, replacing the last one. Its toast says how many pages it
wrote and where, with **Open in browser** (Malachite shows the last export at ``/site/``, read-only, as a
static server would) and **Show folder**. In 0.5.0, Open in browser shows the pages as they read without script, with
no reader drawn over them (`paperboat-ui#347 <https://github.com/paperboatlab/paperboat-ui/issues/347>`_). ``paperboat hub site <hub> <folder>`` does the same without a
window, for a release build or a docs site. The folder holds:

.. code-block:: text

   <folder>/
     index.html                  the start note
     getting-started.html        one page per note, at its hub path, .md made .html
     stations/wiring.html
     glossary.html               an Other page (left out when Other pages are Hidden)
     stations/images/rig.png     each file a page shows (pictures, video, sound, diagrams), at its hub path
     reader.js, reader.css       the reader: search, folding, the narrow fit, moving between pages
     reader/contents.json        the contents, the title and the icon
     reader/search.json          each page's title, headings and words, for search
     reader/help.json            help ids to a page and a heading, from the notes' front matter
     help/<id>.html              one per help id: goes on to its page and heading
     reader/fonts/, reader/icon.png
     README.txt                  how to serve it
     .malachite-site             says the folder is an export, so the next one may replace it

Each page is whole HTML that reads without script: the contents as a list of links, previous and next
as links, a cell as its code and its saved output. Links are relative. Nothing else of the hub goes
out: no ``.malachite/``, no note the reader doesn't show, no file no page shows (a link to such a file
is its text only). From 0.5.0, a picture of a light and dark pair (:doc:`notes`, Light and dark pictures) takes its twin with
it, and each page shows the one in the system's theme, or the site's (``data-theme="dark"`` on its ``<html>``).

The folder must be outside the hub, and empty or an earlier export: an export replaces what the last
one wrote there and keeps any file you added beside it (a ``CNAME``, say), and it refuses a folder with
files no export made.

**Help ids.** A note says which of the app's help ids it documents in its front matter, and the export
gathers them into ``reader/help.json`` for F1:

.. code-block:: yaml

   ---
   help: [simplicial.panel.flow, "simplicial.dialog.run#Running a flow"]
   ---

An id alone points at the page; ``id#heading`` at one of its sections.
A ``reference messages`` block documents its messages without front matter: each message's section has its help id
as its heading's id, and the export lists it too.

From 0.5.0, for each id the export also writes ``help/<id>.html``, a page that goes straight on to the page and heading
(``help/simplicial.dialog.run.html`` to ``getting-started.html#running-a-flow``), with a link for a browser that
doesn't follow it. That is the address an app opens for F1 and a message's **Learn more**
(``https://paperboatlab.org/docs/<app>/<version>/help/<id>.html``), so released apps keep finding their docs when the
docs move from Sphinx to a hub; and since a page keeps its hub path (``guides/run-code.md`` is
``guides/run-code.html``), a note that replaces ``guides/run-code.rst`` keeps that page's address too. A message every
app shares (``kit.msg.*``, listed in the hub's ``export/help-ids.json``) that no page of the hub documents goes on to
the platform's guide, which documents the kit's messages, at its address for this build as a ``pb:`` link has it
(Links between guides): ``https://paperboatlab.org/docs/paperboat/help/<id>.html`` by default.

Exporting docs from a checkout
------------------------------

From 0.5.0, an app's docs are a hub: its repository's ``docs/``. ``paperboat hub site`` (or ``malachite hub site``,
without the Paperboat CLI) exports it straight from a checkout, for a CI job or a release build:

.. code-block:: console

   $ malachite hub site docs/ _site/ --check
   error: stations/index.md:12: [[placing]]: no such note
   warning: export/help-ids.json: help kit.msg.saved: no page documents it (the platform's guide documents the kit's messages)
   exported Rig guide: 17 pages to _site/
   the check: 1 error, 1 warning

The hub is a folder, or the name or id of a hub this computer knows (a folder is taken first). The export
only reads it: nothing is written in the hub (no ``.malachite/`` made, no log, no outputs) or in
``$PAPERBOAT_HOME`` (no list of hubs, no history, no remembered folder), so it works on a read-only
checkout, on a computer with no Paperboat home and no daemon.

``--check`` is the docs' warnings-as-errors. It lists every problem, then exits with 1 when one of them is
an error (the export is written all the same). ``--json`` gives them as ``problems``, each with its
``level``, ``kind``, ``note``, ``line`` when known, and ``message``. It fails on:

- a link or an embed that names no file of the hub (``[[placing]]``, ``![[rig.png]]``, ``[text](ports.md)``,
  ``![](images/rig.png)``), and a link to a heading the page hasn't (``[plot](guides/plot.md#plotting)``). A heading's
  id is its words in lower case, each run of other characters one ``-``: "Read-only projects: examples (pb#85)" is
  ``#read-only-projects-examples-pb-85``, where GitHub writes ``…-pb85``; a second heading of the same words is
  ``-2``; only ``##`` and ``###`` headings have one. A wikilink's heading (``[[guides/plot#Plotting]]``) is not
  checked, and the export links the page without it
  (`malachite#385 <https://github.com/paperboatlab/malachite/issues/385>`_);
- the contents: a toctree line naming no note, a note in two toctrees, an index listing one of its own
  parents, no start note;
- a help id of the hub's ``export/help-ids.json`` (the app's committed ``docs/export/``) that no page
  documents, a page naming an id the file lacks, and an ``id#heading`` whose page has no such heading. A
  ``kit.msg.*`` id no page documents is a warning: the platform's guide documents the kit's messages. A
  hub with no ``export/help-ids.json`` skips these;
- a ``reference`` block (:doc:`notes`, An app's reference) of no kind, naming a file the hub hasn't, or a file of
  another schema;
- a help id that isn't one (``<app>.<kind>.<name>``: letters, digits and ``-`` between the dots), as it names a file,
  ``help/<id>.html``;
- a note or a folder at the hub's root named ``help`` or ``reader``: those are the export's own;
- a link into another guide (``pb:``) to a guide the site hasn't, and, with that guide's export given, to a
  page or a heading it hasn't (Links between guides, below);
- a picture named ``…-light`` without its ``…-dark`` twin beside it, or the reverse (``shots/run-light.webp``,
  ``shots/run-dark.webp``), and a picture in the hub's ``shots/`` folder that no page shows.

It warns of a note in no toctree (an Other page, allowed, listed apart or hidden as the hub says), of a
link into another guide whose export isn't given (``[text](pb:simplicial/blocks)``: see Links between guides),
and of a ``kit.msg.*`` id no page documents.

In CI and releases
~~~~~~~~~~~~~~~~~~

An app's CI checks its docs, and its release exports them, with Malachite's docs action,
``paperboatlab/malachite/.github/actions/hub-site``. It needs no Paperboat, no daemon and no window: it
fetches the Malachite release you pin, runs ``malachite hub site <hub> <out> --check`` on your checkout, fails
the step on an error the check finds (each problem also an annotation on its note), and uploads the export as an
artifact:

.. code-block:: yaml

   docs:
     runs-on: ubuntu-24.04
     steps:
       - uses: actions/checkout@v4
       - uses: paperboatlab/malachite/.github/actions/hub-site@v0.6.1
         with:
           malachite: v0.6.1       # the Malachite release that exports
           hub: docs               # the default
           version: next           # this build's version
           unreleased: true        # main's build
           artifact: docs          # the default is hub-site; empty uploads nothing

Its inputs:

- ``malachite`` (needed): a release tag, whose ``malachite-<version>.tar.gz`` it downloads, or the folder of a built
  checkout (``npm ci && npm run build``), as Malachite's own CI runs it.
- ``hub``: the docs hub, a folder of your checkout (``docs`` by default). ``out``: where the export goes
  (``$RUNNER_TEMP/hub-site`` by default); the step's output ``folder`` names it.
- ``check``: ``true`` by default; ``false`` exports without the check.
- ``version``, ``unreleased``, ``guides``, ``site`` and ``search``: passed on as ``--version``, ``--unreleased``,
  ``--guides``, ``--site`` and ``--search`` when set (Links between guides; Versions and search across guides).
- ``artifact``: the uploaded artifact's name, ``hub-site`` by default; empty uploads nothing. The step's output
  ``artifact-id`` is the uploaded artifact's id (empty when nothing is uploaded).

Pin the action and the release together, the action at the release's tag, and set only the inputs that release
takes. Malachite's CI runs the action at each pull request's own build on a fixture hub, ``test/hubs/docs``, its
``pb:`` link checked against the export of a fixture platform guide (``test/hubs/paperboat``) through ``guides``, with
a ``version``, ``unreleased``, ``site`` and ``search`` that the export must carry, and on
``test/hubs/docs-broken``, whose broken link must fail it.

The toolkits' docs
~~~~~~~~~~~~~~~~~~

Simplicial's toolkits are documented by a hub made from their catalogs (its ``npm run docs:toolkits``,
`malachite#358 <https://github.com/paperboatlab/malachite/issues/358>`_): a note per block at
``<toolkit>/blocks/<type>.md``, with its ports and params, and the block drawn by the kit's ``flowPreviewSvg`` as a
``<type>-light.svg`` and ``<type>-dark.svg`` pair (Light and dark pictures), so the drawing is always the block as
its descriptor says. It exports and checks like any docs hub. ``test/hubs/toolkit`` is a fixture toolkit's hub as
Simplicial makes it, and its exported pages are kept in ``test/reader/toolkit``.

Links between guides
--------------------

The docs site has a guide per app (``paperboat``, ``malachite``, ``julix``, ``articula``, ``simplicial``,
``develop``). From 0.5.0, a note links a page of another guide with ``pb:`` in an ordinary Markdown link, as Sphinx's
``:pb:`` did:

.. code-block:: markdown

   See [the bar](pb:paperboat/reference/interface#the-bar) in the platform's guide.

``pb:<guide>/<page>#<heading>`` names the guide, the page (its note's path in that guide's hub, without
``.md``) and, if you like, a heading's id on it (``#the-bar`` for "The bar"); ``pb:<guide>`` alone is the
guide's start page. GitHub shows the link's text. The reader, the export and Malachite (Blocks, Read mode)
draw it as a web link to that page, and a click opens it in the browser:

- by default, to the guide's newest release: ``https://paperboatlab.org/docs/<guide>/<page>.html``;
- with ``--unreleased`` (an export of ``main``), to the guide's ``next/``:
  ``https://paperboatlab.org/docs/<guide>/next/<page>.html``;
- with ``--guides <file>``, to the base URL the file gives that guide for this build. The website writes
  the file, a JSON object of each guide to its https address; a guide it doesn't name goes as above:

  .. code-block:: json

     { "paperboat": "https://paperboatlab.org/docs/paperboat/0.4/",
       "simplicial": "https://paperboatlab.org/docs/simplicial/0.9/" }

.. code-block:: console

   $ malachite hub site docs/ _site/ --unreleased --guides guides.json --check

**Checking them.** ``--check`` fails on a link to a guide the site hasn't (nor the guides file). A guide's
value in the guides file may also give its exported folder (relative to the file), ``{ "url": …, "export":
"out/simplicial" }``: the check then reads that export's ``reader/contents.json``, ``reader/search.json`` and
``reader/help.json`` (a message section's heading) and fails on a link to a page it hasn't, or to a heading
that page hasn't. A link into a guide whose export
isn't given is a warning: it isn't checked.

.. code-block:: json

   { "paperboat": { "url": "https://paperboatlab.org/docs/paperboat/0.4/", "export": "out/paperboat" },
     "simplicial": { "export": "out/simplicial" } }

Versions and search across guides
---------------------------------

From 0.5.0, on the docs site every guide is exported once per version, and each export says what it is:

.. code-block:: console

   $ malachite hub site docs/ _site/next/ --unreleased --site /docs/versions.json --search /docs/_hub/search.json

``--version <v>``
   The version this build is (``0.4.0``). ``reader/contents.json`` says it (``version``), each page's foot names it
   ("0.4.0 · page 9 of 17"), and ``reader/search.json`` gives it on every page.
``--unreleased``
   A next build, ahead of the release (``unreleased`` in ``contents.json``; its version is ``next`` unless
   ``--version`` says another; its ``pb:`` links go to the other guides' ``next/``, Links between guides). Every page shows the Unreleased banner under the bar, on the same line an opened
   example shows when it offers Copy to workspace, with a key to the released docs; a page read without script shows
   it too, its key going to the guide's own address, the folder above the export's (a next build is its guide's
   ``next/``).
``--site <url>``
   The site's list of guides and versions, which the site writes (below). The export keeps only its address, in
   ``contents.json``, so an older version's pages list the versions released after it.
``--search <url>``
   The site's merged search: every guide's ``search.json`` in one file. Its address goes in ``contents.json`` too.

An address is relative to the export's folder, or whole. Each page of ``reader/search.json`` (schema
``malachite-reader-search/1``) has its ``page``, ``title``, ``headings`` and ``text``, its ``url`` (its file, relative
to the export's folder) and, in a docs build, its ``version``. A merged file has the same schema: the site merges the
guides' files, adding each page's ``guide`` and making its ``url`` the page's on the site (relative to the merged
file, or whole).

On each page, ``reader.js`` reads the site's list and draws the guides and the version in the reader's own bar: the
guide's mark and name open the guides, each with the version it links to (its newest release; from a next build its
next, when it has one), and the version key after them opens this guide's versions, the one shown checked. Picking a
version goes to the same page in it (its start page when it has no such page); picking a guide goes to its start
page. The reader finds its own guide and version in the list by its folder's address; an export the list doesn't name
shows its own version alone, and a next build's key to the released docs goes to the guide's own address, as without
script. **Search** (Ctrl K) is one list: this guide's results first, then each other guide's from the site's merged
search, under the guide's mark and version, in the list's order; the scopes All guides and This guide (Tab) choose. A
result in another guide goes to its page (at the heading found), in the same window, or in a new tab from an element
or a frame.

The site's list of versions (``malachite-reader-versions/1``) names each guide and its versions, each at its address
(relative to the file, or whole), next first, then the releases newest first, then older sites (a Sphinx build still
listed):

.. code-block:: json

   {
     "schema": "malachite-reader-versions/1",
     "guides": [
       { "id": "simplicial", "name": "Simplicial", "versions": [
         { "id": "next", "unreleased": true, "url": "simplicial/next/" },
         { "id": "0.4.0", "note": "newest", "url": "simplicial/0.4.0/" },
         { "id": "0.3.1", "note": "older site", "url": "simplicial/0.3.1/" } ] },
       { "id": "julix", "name": "Julix", "versions": [ { "id": "0.3.0", "url": "julix/0.3.0/" } ] }
     ]
   }

Exporting a note as HTML
------------------------

**Ctrl K › Export note as HTML…** saves the note shown as one HTML file with everything inside it: a
report is a note exported this way. Its pictures, video, sound and quick diagrams are in the file, its
plots and flows are drawn as pictures, a cell shows its code and its saved output, and the note reads in
Malachite's type, its fonts in the file too. It has no script, and nothing it needs is beside it: it
opens in any browser, offline, and a mail or a chat takes it as it is. A link to another note of the hub
is its text only (the other note doesn't go with it); a link to the web stays a link. A file over 25 MB
(a long video) is left out of the page.

In a Paperboat window it asks where to save the page; in a browser it downloads it.

On a website
------------

A hub exported as a site (Ctrl K › Export hub as a site) is a folder of pages that read without script, and its
``reader.js`` draws the reader over them: the contents, search, the narrow fit, and moving between pages without a
reload. The hub's Margin (The window, above) is written into each page, so the exported pages have the same column
without script as with it. To show the reader inside a page of your own website, load ``reader.js`` from the export's
folder and put a ``<malachite-reader>`` element where it goes:

.. code-block:: html

   <script type="module" src="/simplicial/guide/reader.js"></script>
   <malachite-reader src="/simplicial/guide/" page="stations/wiring" style="height:100vh"></malachite-reader>

The element draws the whole reader, with the hub's bar, filling its box edge to edge; your page sets its size (640 px
tall unless it says). It draws in a shadow root, so your page's styles don't reach into it and its styles don't leak
out; only its fonts are declared on your page, as a shadow root can't declare them. Light or dark follows the system.
A link to one of the hub's pages moves within the element; any other link opens in a new tab. Ctrl K (search) and
Ctrl B (the contents) work while the focus is inside it, so two readers can sit on one page.

``src``
   The export's folder.
``page``
   The page shown first: a note's path in the hub without ``.md`` (``stations/wiring``); the start note when absent.
``title``, ``icon``
   The bar's title and icon for this site, in place of the hub's (Settings › Hub › Reader). ``icon`` is a square
   picture's address, relative to your page.
``chapter``
   Limits the contents to one chapter's folder (``chapter="stations"``): that folder's index note and its pages.
``version``, ``unreleased``, ``site``, ``search``
   From 0.5.0. The export's own, for this site (Versions and search across guides, above): the version shown, ``unreleased`` (no
   value) for the Unreleased banner, and the addresses of the site's list of versions and merged search, relative to
   your page.

Where your page can't run a script, an ``iframe`` of an exported page with ``?embed`` draws the same reader filling
the frame:

.. code-block:: html

   <iframe src="/simplicial/guide/stations/wiring.html?embed&chapter=stations" style="width:100%;height:100vh;border:0"></iframe>

``title``, ``icon``, ``chapter`` and, from 0.5.0, ``version``, ``unreleased``, ``site`` and ``search`` are
query keys there (the addresses relative to the export's folder). ``?embed&bare`` shows the
page alone, without the bar, the contents, On this page or the foot (an app's F1 docs panel shows the docs this way).
On every page it shows, an embedded page tells the window around it: it posts
``{ type: "malachite-reader:page", page: "stations/wiring" }``.

When the export is served from another origin than your page, its server must allow your page to read it (CORS:
``Access-Control-Allow-Origin``) for the element; the iframe needs nothing.
