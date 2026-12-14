Hubs
====

A hub is a folder that has ``.malachite/hub.toml``. Everything Paperboat writes for the hub itself is
under ``.malachite/``, hidden from every file tree, so your files stay plain files in any layout you
choose. A cell writes into the hub you opened, beside its note, but never into ``.malachite/``; an
example stays read-only, to cells too (:doc:`cells`, Where a cell's files go).

The hub's settings
------------------

.. help-id:: malachite.dialog.rename-hub

``.malachite/hub.toml`` holds the settings that travel with the hub: ``id`` (how it is found again
after a rename or a move), ``name``, ``schema``, ``author``, ``created``, ``keep`` and ``ignore`` (what
is never versioned, nor shown in the file tree, the index, search or the graph: Git's patterns, such as
``stations/*/build/`` for a build folder). Change them in Settings › Hub or with ``paperboat hub config``; don't edit the
file by hand. A ``hub.toml`` at the hub's root (schema 1) moves into ``.malachite/`` when the hub
opens. Renaming the hub in Settings › Hub (or ``paperboat hub rename``) changes the name every app shows; the
folder keeps its name.

**out/ is not versioned.** A new hub's ``ignore`` is ``.malachite/out/ out/ *.tmp``: an ``out/`` folder
anywhere in the hub (where Articula and Julix export an FMU, a linear model, a gain) holds generated
files, made again from the hub, so its files stay on disk but out of the history and the file tree. To version them, take
``out/`` out of ``ignore`` (Settings › Hub, or ``paperboat hub config <hub> ignore ".malachite/out/
*.tmp"``). To keep one result in the history, put it beside ``out/`` instead of in it. A hub made before
keeps the ``ignore`` it has.

``.malachite/`` holds ``hub.toml``, ``reader.toml``, ``icons.toml`` and ``history/``; the rest of it (``out/``, ``trash/``) can be
deleted while no Malachite has the hub open (``serving.pid`` tells ``hub move`` that one does).

Folder icons
------------

From 0.6.3, ``.malachite/icons.toml`` holds the emoji a folder shows in Files in place of its folder icon, set from
the folder's **Set icon…** (:doc:`notes`). One line a folder: its path from the hub's root, then its emoji::

   # This hub's folder icons: a folder's path from the hub's root, then its emoji. Set from Files › Set icon….
   "Literature" = "📚"
   "projects/heat-exchanger" = "🧪"

It belongs to the hub: it travels with it, syncs and is versioned. Malachite draws the icons (the other apps'
trees don't yet) and rewrites the file when an icon is set, reset, or follows a folder you rename or move; a folder deleted for
good loses its line (one in the trash keeps it, so Undo and Restore bring the icon back). A value that is not an
emoji is passed over. The file goes when the last icon does.

How Malachite reader shows the hub
----------------------------------

From 0.4.0, ``.malachite/reader.toml`` says how Malachite reader shows the hub, as a book: in the reader's window
(Ctrl K › Open in reader), in a site exported from it and in an embed of that site (:doc:`reader`). It belongs to the hub as ``hub.toml`` does: it travels
with the hub, is versioned, is kept when you copy an example, and All files shows it. Every key is
optional, and a hub without the file reads with the defaults:

.. list-table::
   :header-rows: 1

   * - Key
     - Takes
     - Default
   * - ``title``
     - The bar's name, set with the icon in place of Malachite reader's own (the hub's name then
       leaves the bar, as it would only repeat it)
     - "Malachite reader", with the hub's name beside it
   * - ``icon``
     - A square picture in the hub (PNG, JPEG, GIF, WebP or SVG), by its path
     - Malachite's mark
   * - ``start``
     - The note the contents start from: the root of the hub's toctree blocks (and of Files in contents order,
       :doc:`notes`)
     - ``index.md``
   * - ``other_pages``
     - ``"listed"``: the notes in no toctree are listed apart under Other pages; ``"hidden"``: they
       are left out
     - ``"listed"``
   * - ``margin``
     - The note column: ``"zen"`` (a narrow, calm one), ``"normal"`` (today's) or ``"fill"`` (one that
       takes the pane)
     - ``"normal"``

.. code-block:: toml

   # How Malachite reader shows this hub. Set from Settings › Hub › Reader or `paperboat hub config`.
   title = "Simplicial user guide"
   icon = "assets/simplicial.png"

Set them in **Settings › Hub › Reader** (Title, Icon, Start, Other pages, Margin) or with ``paperboat hub
config <hub> reader.title "Simplicial user guide"`` (``reader.icon``, ``reader.start``,
``reader.other_pages``, ``reader.margin`` the same way); don't edit the file by hand. A key set back to its default leaves
the file, and the rest of it stays as written. A value that is wrong reads as its default, and the
Reader pane says why: an icon that is missing, isn't a picture or isn't square shows Malachite's mark;
a ``start`` that is no note in the hub opens on the first note by path; an ``other_pages`` other than
the two lists them; a ``margin`` other than the three reads as Normal. An example shows its rows read-only.

The hubs on this machine
------------------------

``$PAPERBOAT_HOME/hubs.toml`` lists the hubs this machine knows, with where each lives here. Every
app reads it; each app picks its own hub from the workspace well in its bar (after the menus), and
switching in one app leaves the others where they are. The Launcher lists and sets up hubs but never
picks one for an app.

Malachite switches hubs without a restart: opening another one ends the sessions of the one before and
saves its history. Close hub goes back to the Start page.

What every app shares
---------------------

Two files beside ``hubs.toml``, read by every Paperboat app and written whole (to a temporary file,
then renamed):

- ``recent.json``: what was opened, newest first, 40 at most: folders, hubs and files, each with the
  app that opened it. Malachite's Open recent and Start page show the hubs and its own notes; Clear
  recent takes those off and leaves the other apps' entries.
- ``settings.json``: the settings of every app and the Launcher. Settings › General (``theme``,
  ``scale``, ``open``, ``keepMinutes``) and Settings › Editor (``editor.*``: colours, font, keys, preview
  tabs, your own themes) apply to every app that has them; Malachite's own are ``malachite.files`` and
  ``malachite.noteSize``. Changing one in any app, the Launcher or by hand shows at once in every open
  window.

These files are in ``$PAPERBOAT_HOME``: by default ``$XDG_DATA_HOME/paperboat``
(``~/.local/share/paperboat``), ``%LOCALAPPDATA%\paperboat`` on Windows.

Before ``settings.json``, Malachite kept its editor settings and Files' choice in ``malachite.toml``
(``~/.config/paperboat/``; ``%APPDATA%\paperboat`` on Windows). On its first start with
``settings.json``, Malachite moves ``[editor]``, ``[themes.<name>]`` and ``[files] show`` from it into
``settings.json``, only where ``settings.json`` has no value yet, and marks it moved
(``"moved.malachite.toml": true``). It then never reads ``malachite.toml`` again; the file stays where it
is, and you can delete it. A ``malachite.toml`` it can't read is not marked, and Malachite tries again on
the next start.

Cloud hubs
----------

A cloud hub is a folder that another app syncs: Paperboat syncs nothing itself. Malachite names the
provider from the folder's path (Dropbox, OneDrive, Google Drive, iCloud Drive) and shows, for
example, "Dropbox's app syncs it".

When two machines change the same file, the sync app leaves a conflict copy. Malachite recognises
Dropbox's ``(… conflicted copy …)``, Syncthing's ``.sync-conflict-…`` and rclone bisync's
``.conflictN``: it marks them "conflict" in the tree, says so when the hub opens, and counts them in red
in the bar's hub menu and in ``paperboat hub list``.

.. note:: Not written yet: making a cloud hub, resolving a conflict copy.

A hub's packages
----------------

.. help-id:: malachite.panel.hub-needs malachite.dialog.hub-question malachite.dialog.make-package
   malachite.dialog.remove-hub

``.malachite/hub.toml [packages]`` lists the packages a hub relies on:

.. code-block:: toml

   [packages]
   optimization = "^0.2.0"                       # from an index
   mytools = { path = "packages/mytools" }       # one that lives in the hub

When the hub opens, Malachite asks ``paperboat package check <hub>`` what is met. When Paperboat can't read the
list (a version range it doesn't take), a toast says so in its words, *Pump study's packages can't be read ·
qa-humanize: '^1.0' isn't a range Paperboat reads*, and the hub opens without them until the list is fixed
(from 0.6.0, a Paperboat too old to have the ``package`` command is said instead, *work's packages can't be
checked · this Paperboat has no package command*: update Paperboat, the list itself is fine):

- **The hub's own packages** (``packages/<name>/``, synced with the hub) install for you, recorded "from hub
  <name>", and stay when the hub closes. A newer version in the hub (a sync brought it) updates them the next
  time it opens (``paperboat package update <name>``, still recorded from the hub). The toast says how many
  add-ons each has once it is in.

  - **A hub you trust** (one made on this computer, or one you trusted: ``paperboat hub trust``) installs them
    silently, and a toast says what came: *mytools 0.2.0 installed from hub Pump study · 2 add-ons*.
  - **Any other hub** asks once per new version: *Pump study brings 2 packages*. The question names who made the
    hub (its ``author``), lists each package with what it adds and *unverified* (it comes from the hub's folder,
    not an index), leaves a toolkit unticked (native code, built and run on this computer), and offers **Trust this
    hub**. The hub opens either way: **Open without them**, or **Install n and open**.
  - **A clash**, a package of that name you have from elsewhere, changes nothing, and a toast says so: *mytools
    from Pump study isn't installed · you have mytools 0.4.0 from git (github.com/ana/mytools)*.
  - **Only from inside the hub:** a package whose folder leads out of the hub, through ``..`` or a link, isn't
    installed or even read, and a toast says so. What you tick installs only at the version the question showed: a
    newer one the hub got meanwhile asks again.

- **Index packages** are never installed by opening a hub, not even yours: installing from an index stays your
  click, in the notice below.

**The notice.** While any of them isn't met, a line at the top of the hub says so: *Pump study needs 2 packages.
From its settings (hub.toml [packages]). Notes open; a cell that uses one runs once it is installed.* It has a row
per package, the met ones beside the rest:

- *optimization ^0.2 · from paperboat-index · isn't installed: 0.2.0 fits*, with **Install optimization 0.2.0**;
- one you have at an older version than the hub asks: *you have 0.1.0, older: 0.2.0 fits*, with its install;
- *mytools 0.2.0 · from this hub · packages/mytools · installed for you, from this hub*;
- one nothing is offered for says why, as ``paperboat package check`` does: *isn't installed · optimization 0.2.0
  is installed already*.

**Install all** installs every one offered, one at a time. A row's install turns into its work (*installing
optimization 0.2.0: checking it fits…*, then *installed 0.2.0*, or *can't be installed · <why> · nothing was
changed* with **Details**), and the hub is checked again: once every need is met, the notice goes. The **×** hides
it until the hub opens again. A clash, and a package the question is asking about, aren't in it.

In a hub that isn't yours, the notice offers the hub's own packages you opened without, but installing one never
skips the question: its **Install**, and **Install all** for the hub's own, bring the question back (each with what
it adds and *unverified*, a toolkit unticked). **Install all** still installs the index packages straight away.

**Settings › Hub › Packages** lists them all, what the hub wants and what you have: *optimization · ^0.2 ·
paperboat-index · 0.2.0 ✓*, *pumpkit · 0.1.0 · this hub · packages/pumpkit · not installed* with **Install**.
In a hub that isn't yours, its **Install** of the hub's own asks the question first, as the notice's does.
**Trust this hub** is there too, on or off: kept in your settings (``paperboat hub trust``), never in the hub, so a
hub can't trust itself.

**Add to this hub…** lists the packages you have that the hub doesn't ask for yet, with a filter. The one you choose
says what it writes (*0.3.1 installed · would add control = ^0.3.1*), and **Add to this hub** puts that entry in
``hub.toml [packages]``: everyone who opens the hub is offered it. A row's **×** takes its entry off ``hub.toml`` and
nothing else: *Taking one off the hub never uninstalls it: that is the Launcher's Packages page.* Taking off one of the
hub's own leaves its folder in ``packages/``.

Both change ``hub.toml`` as text, so the rest of it stays as written (its settings, comments, other tables). They edit
the plain form only: a ``[packages]`` table of one-line ``name = value`` entries. One written another way (inline, with
dotted keys, a sub-table, a value over several lines) is refused with *hub.toml's [packages] is written in a way
Malachite doesn't change: edit it by hand*, and nothing is written. Changing the hub's own settings (its name, its
author) keeps ``[packages]`` and any other table as they are.

**Make a package…** (in Settings › Hub › Packages, and **Note › Make a package…**, also in :kbd:`Ctrl K`) opens the
Make dialog with the hub's files that something takes, under their folders, to pick. **Make a package from these…**
(a file's or folder's menu in Files, and a tab's menu) opens it with that file, or the folder's files that something
takes, already chosen; **Add files…** lists the rest of the hub's. Which files something takes comes from each app and
runtime (``paperboat addon kinds``): notes become Malachite templates (*New note › From a template*), ``.pss`` files
Simplicial subsystems, ``.jl`` files a Julia package, and so on. A file nothing takes is listed greyed (*nothing takes
.csv*) and can't be ticked. The hub's ``packages/`` and ``.malachite/`` are never listed. The files are copied, never
moved.

The name is a-z, 0-9 and ``-``, up to 64; any other says why, and the version starts at 0.1.0. **It becomes** shows
what the chosen files become (``paperboat package make --dry-run``): where each goes, its name and from which files.
It is asked again a moment after you stop typing the name or change the files, and only the latest answer shows.
When a package of that name is installed already, the dialog warns, and does not refuse: *A package named labnotes is
installed · from paperboat-index · yours would be a second labnotes from another source: pick another name, or Make
it anyway and choose which to keep when it installs*. **Make package** is off until a file is chosen and the name is
one (and, for a folder, the folder is chosen).

**Where** is the hub first: ``packages/<name>`` in it, added to ``hub.toml [packages]`` by ``paperboat package make
--hub``, so it travels with the hub and everyone who opens it is offered it. Otherwise it goes in a folder you pick
(the last one is remembered). **Install it for me now** is on: the package is installed for you right after, from
the hub. The licence starts as CC-BY-4.0 for notes and models, MIT for code, and both for a mix; a user package is
always free; the licence list offers others (Apache-2.0, GPL-3.0-only, CC0-1.0).

What comes back is a toast: *labnotes 0.1.0 made · in Pump study/packages/labnotes · installed for you · 1 add-on* (the version make wrote, and the add-ons the install put in; when it put none in, a warning: *installed, but no add-on went in*),
with **Show in Packages** (the Launcher's Packages page) and **Save as .pbpkg…** (``paperboat package pack``, into a
folder you pick). A refusal is the CLI's own words, and nothing is written. An install refused after the make says
so (*not installed*, and why); the package stays where it was made. A name you have a package of already is warned
of, with where yours came from (*A package named control is installed · from paperboat-index*): pick another, or make
it anyway and choose which to keep when it installs. The dialog and its notes are the same as in every Paperboat app.

**Removing a hub from your list** (Settings › Hub › **Remove from the list**) asks *Remove Pump study from your
hubs?* Its folder stays on disk. What only that hub brought is offered too, ticked: *Also remove mytools 0.3.0 ·
only this hub brought it; nothing else you have needs it*. What stays says why: *optimization stays: you installed
it yourself.*, or another package needs it, or an app brought it. Only packages installed from this hub's folder are
offered: a copy of the hub in another folder has the same id, but what it brought stays. Removing it also takes back
the hub's trust, as ``malachite hub remove`` does.

An example hub opened where it is installs nothing.
