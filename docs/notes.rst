Notes
=====

.. help-id:: malachite.page.notes malachite.panel.note

A note is a Markdown file. Notes link with ``[[name]]`` and carry their properties in a front matter. The Notes page
(:kbd:`Alt 1`) has the Files panel at the left (:doc:`getting_started`, The Files panel), the open notes' tabs and the
note in the middle, and the Links panel at the right (Links, backlinks and versions, below).

.. note:: Not written yet: tags, the canvas.

Blocks and Edit source
----------------------

A note opens in Blocks: drawn as it reads and edited in place, with no Markdown syntax showing. **View › Edit
source** (also in :kbd:`Ctrl K`) shows its Markdown as text, and **Back to the note** returns to Blocks. Settings ›
Malachite › Notes says so.

**Inline code.** Type a backtick (\`) and the text after it is code, as the file writes it; the backticks
themselves never show. A second backtick ends the span and the text after that is plain again.

.. code-block:: markdown

   The level is `code` here.

Three backticks (\`\`\`) at the start of an empty line make a code block, a snippet with its language in the
field above it.

**To-dos.** From 0.5.1, typing ``- [ ]``, ``- [x]`` or ``- [X]`` at the start of a line, and a space after it,
makes a to-do; so do ``[ ]``, ``[x]`` and ``[X]`` (in a list, the box opens in that item). The box is drawn as a
check box, and a click on it ticks it or unticks it. The file stays plain Markdown: the to-do reads
``- [ ] milk`` anywhere Markdown is read. The ``/`` menu, typed at a line's start, finds the to-do by
``checkbox`` or ``task``.

**Enter in a to-do.** From 0.6.2, :kbd:`Enter` in a to-do makes another to-do, unticked, with the words after the
caret moved into it (with the caret before the box, a new empty to-do goes above the line). :kbd:`Enter` on a to-do
that is only its box ends the list, as it does on an empty bullet, and the box goes: the line is plain text. A to-do
nested in another stays nested; on an empty nested one, :kbd:`Enter` lifts it into the list around it, still a to-do,
as :kbd:`Shift-Tab` does: the to-dos that came after it are now under it. One :kbd:`Ctrl Z` takes the :kbd:`Enter` back.

**A to-do that leaves its list is plain text.** From 0.6.2, taking a to-do out of its list (:kbd:`Backspace` with the
caret before its box, :kbd:`Shift-Tab` on a top-level to-do, or a kind from the ``/`` menu) takes its box with it: the
line is plain text, not a check box of its own to the left of the caret. So does :kbd:`Delete` at the end of the line
above a to-do list. :kbd:`Delete` at the end of a to-do whose next line is a to-do brings that line's words up to the
caret and its box goes; the to-dos under it stay, under this one (from 0.6.2). :kbd:`Delete` with the caret before a box
takes the box away, and the line is a plain item. :kbd:`Backspace` at the start of the line after a to-do list joins its
words to the last to-do. A nested to-do lifted into the list around it is still an item, so it keeps its box, and the caret
goes after the box: what you type next goes before its words, as ``- [ ] Xnested``. What you type with the caret before
a box goes after it too, and the box is always written with a space after it: the file never says ``- [ ]x``, which
other Markdown readers do not take for a to-do.

**Tab stays in the note.** From 0.5.1, :kbd:`Tab` and :kbd:`Shift-Tab` no longer take the focus out of the note:
in a paragraph, or in the first item of a list, they do nothing else, and the caret stays where it is. A list's
item still nests with :kbd:`Tab` and lifts with :kbd:`Shift-Tab`, and in a table :kbd:`Tab` goes to the next cell
(:kbd:`Shift-Tab` to the one before).

**Backspace in an empty item.** From 0.5.1, :kbd:`Backspace` in an empty list item takes the item away and puts
the caret at the end of the line before it, so the next :kbd:`Backspace` edits that line instead of bringing the
empty item back. A list that would leave the note with nothing is lifted to a plain line instead. This holds for an
empty to-do too: one :kbd:`Backspace` after its box takes it away (from 0.6.2, as for the empty to-do :kbd:`Enter`
makes, also on a to-do with to-dos under it: they go back under the line above, with the caret at its end).

**Pasting Markdown.** Pasted Markdown becomes blocks: ``## Plan`` a heading, ``- [ ] milk`` a to-do, ``**bold**`` bold.
From 0.6.2 this holds when the text comes from a code editor such as VS Code, a text page or a chat, which put it on the
clipboard as coloured HTML as well: the text is what was copied, so it is read as Markdown. A copy of a rendered page (its
headings, lists, links and code) is still read as the page it is, and code that VS Code says is in another language is
not read as Markdown. :kbd:`Ctrl Shift V` pastes the text as it is.

Undo and redo
-------------

Every note and file keeps its own undo while you look at others: go to another tab and come back, and :kbd:`Ctrl Z`
and :kbd:`Ctrl Shift Z` still work, with the caret where it was. This holds in the note, in **Edit source** (each
keeps its own steps) and for any other file, a diagram included. The 20 files used last keep theirs, open or closed,
in memory only: a reload, or another hub in the window, starts afresh. A renamed file keeps its steps; one moved to
the trash and restored starts afresh.

A file changed on disk by something else (git, another editor, another app) is drawn again at once if it is the one
you are looking at, or when you come back to it. That change is one more step: :kbd:`Ctrl Z` goes back to what you
had, and saves it like any edit.

**The file tree.** From 0.6.3, a hub opens with its top level and the folders of the open note; the folders you
open are kept for that hub on this machine (a renamed folder stays open), and **Collapse all** in the head of Files
closes them. A note you open any other way (a link, search, the graph, back and forward, a new note) is shown in
the tree too: its folders open and its row comes into view. A folder holding only one folder is one row
(``notes/2026``). Deep in a hub, a band over the tree names the folders above the rows in view; a name in it goes up
to that folder, the hub's name to the top. Names that don't fit are cut in the middle, keeping the extension, and a
row's tooltip has the whole path. :kbd:`Left` and :kbd:`Backspace` go up to the folder above; only :kbd:`Del`
moves to the trash (:kbd:`Backspace` no longer does).

**Folder icons.** From 0.6.3, a folder's menu in Files has **Set icon…**: an emoji picker opens under the row;
type to search the emoji by name (``book``, ``lab``), or pick a recent one, and the emoji is drawn in place of the
folder's icon. **Reset icon** (in the menu once a folder has one, and at the foot of the picker) takes it away.
Each is one step of undo in Files. Only emoji: no pictures to go missing, nothing to recolour in the dark theme.
The icons belong to the hub, in ``.malachite/icons.toml`` (:doc:`hubs`): they sync and are versioned with it, and
a folder's icon follows it when you rename or move it.

Files has its own undo. A rename, a move (a drag in the tree included), **Move to trash**, and a new note, file or
folder are each a step, and its toast has an **Undo** key ("Moved fit.jl to models/ · Undo"). With the file tree in
focus, :kbd:`Ctrl Z` and :kbd:`Ctrl Shift Z` take back and do again the last 50 steps, and **Edit › Undo** names the
step ("Undo move of fit.jl"); in a note they are the note's. **Move to trash** no longer asks first: what goes there
comes back with Undo, or from the trash. A drag of a folder that holds over 100 files still asks. What you typed in
a file is saved before it moves or goes to the trash, so it goes with it. Undo checks the disk first, and when
something there is in the way, say a new file with the old name, it says so and changes nothing; the step stays, to
try again. A step whose file is gone is dropped. A file brought back from the trash by Undo opens again in its tabs.
A new file undone goes to the trash, never away for good, with a warning when it had changed since. A note's
diagrams that moved with it go back with it, and so do the links a rename or move rewrote (below).

The trash
~~~~~~~~~

.. help-id:: malachite.panel.trash malachite.dialog.empty-trash

The trash (the trash key at the head of Files, or **Note › Show the trash**) is the same list in every Paperboat
app, and a hub's trash is shared by all of them: what went there, newest first, where it was, when and who.
**Restore** puts it back (beside a newcomer that took its name, and says so); **Delete forever** and **Empty trash**
(also **Note › Empty the trash…**) ask first, since what leaves the trash can't be restored. The hub's ``keep``
setting is how long it stays: when the hub opens, what went to the trash longer ago leaves for good (``always``:
until you empty it).

Links to files not written yet
------------------------------

While drafting, a note can link to what it will need before it exists: ``[[pump check]]``,
``![[models/plant.jl]]``, ``[the data](data/run.csv)``, ``![loop](diagrams/loop.diagram.svg)``. Such a link
shows as *not written yet*, and one click creates the file where the link says, folders and all, from a
starter: a note with its title, an empty diagram, a ``.jl`` or ``.py`` module stub, an empty Simplicial flow
(``.psf``), an empty Modelica model (``.mo``), or a ``.csv`` with a header row. A link opens its new file; an embed
shows it in place (a ``.jl`` as a run card). ``[[name]]`` makes a note beside this one; a path in ``[[…]]`` is
from the hub's root; a Markdown link's path is from the note's folder. **Note › Create all missing** creates
every one at once. The toast's **Undo** (or :kbd:`Ctrl Z` in Files) moves what was created to the trash, and removes
the folders made for it while they are empty. Other kinds of files are
not offered, and an example offers none of this.

New note from a template
------------------------

.. help-id:: malachite.dialog.template-picker malachite.dialog.template-name

**New note**, the key in the bar, makes a blank note (as :kbd:`Ctrl N` does), and the caret waits at the end of its
title, so you can type straight away: what you type right after the name's :kbd:`Enter`, before the note shows, is
kept and goes into its title, never into the note you were in. A note made from a template takes it the
same way; a new file of another kind takes no caret, and what is typed meanwhile is dropped. Its caret (▾) has **Blank note** and
**From a template…**, with how many templates you have (*5 templates*). **From a template…**, like **Note › New note
from a template…** and :kbd:`Ctrl K`, lists the templates installed, by the package that brought them (*labnotes
0.2.0*, *mytools 0.3.0 · from hub Pump study*): each its first heading and file, with a look at how the chosen one
starts, its properties and its first lines. Its foot counts them: *5 templates from 3 packages · in every hub*.
**Find a template** narrows the list by a title, a file or a package. **Next…** (or :kbd:`Enter`, in the find box or on a template) asks the name, as
New note does, saying the file it becomes as you type (*In runs/ as pump-3-at-40.md*), and **Make the note** puts it
where New note puts it: the folder of the note that is open. It gets its own id, time and author, and never the
template's title or seal; the template's other properties and its body come with it, and its first heading becomes
the note's name. The note opens, and :kbd:`Ctrl Z` in Files takes it back, as for any new note.

Templates come from packages (the add-on kind ``template``, see :doc:`commands`), installed for you rather than for a
hub, so the same ones are in every hub. The list is read again when you come back to the window, so a package
installed meanwhile shows, and its notification says so (*runbook 0.1.0 is ready · from mytools 0.1.0 · New note ›
From a template lists it now*). With none installed the item stays, on the caret and in the Note menu, greyed, and says so
(*no templates: Make a package from these… makes some*): **Make a package from these…** on notes in Files makes some
(:doc:`hubs`, A hub's packages), and a package from an index or a hub can bring them too.

Links and embeds
----------------

``[[file]]`` is a **link**: a word in the sentence; a click opens the file in its app (Simplicial, Julix,
Articula), or in Malachite when that app isn't installed. ``![[file]]`` is an **embed**: the file drawn in the note,
on a line of its own, read-only, with its app's **Open in** (in an example, which the app opens as the example, also
**Copy to**):

- a note: its text, or with ``#`` and a heading, ``![[e1#Result]]``, only that section (to the next heading as
  high). Its own embeds show as links there; a heading it hasn't lists the ones it has.
- a ``.csv``: its numeric columns plotted against the first, else its first rows.
- a Modelica file (``.mo``): the class it declares, in its package, its description and the classes inside.
  Articula draws its diagram.
- a ``.jl`` or ``.py``: a run card (see Cells); a Simplicial flow: below; a picture, a video or a sound: itself.

A file over 1 MB is named, not read into the note.

**Light and dark pictures** (from 0.5.0). A picture named ``…-light`` with a ``…-dark`` twin beside it (``shots/run-light.webp``
and ``shots/run-dark.webp``, as Shots names screenshots) is one picture in two themes: embedding either name draws
the pair, and only the one in the theme you read in shows, in Blocks, in Malachite reader (your theme) and on an
exported site (the system's, or the site's). GitHub, or any Markdown viewer, shows the one named. Edit edits the one
shown; the file view shows each file as it is.

In Blocks, a click on an embed (not on a key or a link in it) opens the picker under it to embed something else. What
it embeds now comes first, under *Embedded now*, so :kbd:`Enter` keeps it; another pick is one step, which
:kbd:`Ctrl Z` takes back.

Actions on a link
~~~~~~~~~~~~~~~~~

In Blocks, hovering a ``[[link]]`` or an ``![[embed]]`` shows a ⋯ beside it; a right-click opens the same menu at
the pointer.

- A link to a note or a file: **Open note** (or **Open file**), **Rename…**, **Copy link** ``[[name]]``, **Edit
  link** (the ``[[`` picker) and **Move to trash**.
- A link to what isn't written yet: **Create & open**, **Edit link** and **Copy link**.
- An embed: **Open**, **Rename…**, **Copy link** ``![[name]]``, **Edit embed** (the picker under it) and **Move to
  trash**.

A note that can't change (sealed, or in an example) shows neither the ⋯ nor the menu, and neither does Malachite
reader or an exported site.

**A rename or a move rewrites the links that named the file** (from 0.5.1), wherever it was started from: Files, a
drag in the tree or a link's menu. Every ``[[link]]``, ``![[embed]]`` and ``toctree`` line in the hub that found the
file is written to name it where it is now; the words after ``|`` and the ``#part`` stay, a plain name stays a plain
name where it still finds the file (otherwise the link takes its path), and code is left alone (from 0.6.2: the comment and indented-code rule): a link in a code
fence, in inline code, in an indented code block (four spaces, in a quote too) or in an HTML comment (``<!-- … -->``) is
not a link, and the index does not count it. A comment is read as Markdown reads it: ``<!--`` at the start of a line
hides every line to the one with ``-->``; in running text it hides only up to a ``-->`` in the same paragraph, and with
none it is plain text, so the links after it are links. The **Rename** dialog says what it would do before you do it (*Rewrites 7
links across 4 notes*), and the toast after it counts what it did. It is the same step as the rename: **Undo** (or
:kbd:`Ctrl Z` in Files) moves the file back and puts back every note the rename wrote, as it was, byte for byte (from
0.6.2; a note you changed since has its links rewritten back instead). The undo lasts until the page is reloaded: after
a reload, :kbd:`Ctrl Z` in Files no longer knows the rename. A sealed note can't be written, so its links keep the old
name and show as *not written yet*; the toast says how many links in how many sealed notes (*1 link left in 1 sealed
note*). An undo that puts the file back takes that warning away (from 0.6.2), since the sealed links find it again.

**Markdown links and pictures follow too** (from 0.6.2). A ``[text](path)``, an ``![](path)`` and a reference line
``[label]: path`` name a file by its path from the note's folder, so they are in the index as well: they show in
Backlinks, in the note's Links and in the graph, and a rename or a move rewrites them with the ``[[ ]]`` links, in the
same step and in the **Rename** dialog's count. A path is written back the way it was written: ``<my pic.png>`` stays
in angle brackets, ``my%20pic.png`` stays encoded, an escaped ``\(`` stays escaped, and the title (``"The sea"``) and a
``#heading`` or ``?query`` after the path stay. A new name that needs angle brackets (a space) takes them around the
``#heading`` too: ``[see](notes/other.md#Section)`` renamed to ``Other notes.md`` is ``[see](<notes/Other
notes.md#Section>)``. A link an earlier 0.6.2 build wrote as ``<…>#Section`` (which is no link) is mended the next time
its file moves. A moved note's own paths to files that stayed are rewritten from its new folder; a
folder moved with its notes and pictures changes nothing inside it. A web address (``https://…``), an absolute path
(``/pic.png``) and code are left alone, and a sealed note is never written (the toast says so). Moved outside
Malachite, a picture gets the same **Rewrite links** offer as a note.

**Move to trash** leaves the links as they are: they name nothing until the file comes back (Undo, or the trash),
and then they find it again.

**Renamed outside Malachite** (in a file manager, a terminal or another app): the links that still name the file by
its old name are left as they are, and show as *not written yet*. Once the hub's history knows the rename, the
file's menu in Files and the ⋯ of a link to it offer **Rewrite links to this note** (**to this file** for a picture
or any other file), with how many links in how many notes it would rewrite; it rewrites them to name the file where
it is, as one step that Undo takes back, byte for byte. Malachite learns of such a rename only from the hub's history,
once a version records it (after a short idle time), and only when git pairs the two files: a small note that was also
edited before it was moved may never be offered.

Simplicial flows in a note
--------------------------

``![[flows/mix.psf]]`` draws a Simplicial flow in the note, read-only: its blocks where the flow places them
(each block's type and name), the wires between them (step wires thicker, with arrows), frames, and each
subsystem or story as one block. It opens fitted to the note; zoom with its keys and drag to look around.
The foot says which station it was made on and the station values it changes. **Open in Simplicial** opens it
there to run or edit it (in an example, Simplicial opens the example read-only; **Copy to Simplicial** gives you a
copy to change).

``![[stations/bar.pst]]``, a station package, shows the station's name, version, objects and toolkits, and
its starter flow; without one, the hub's flows made on that station.

Add ``#`` and a name to show one part: ``![[flows/mix.psf#Shake & Chill]]`` draws only that group, subsystem or
story, with the wires to the rest of the flow as dashed stubs. The name is the part's label (any case); when two
parts share a label, use the part's id. A name the file doesn't have lists the ones it has. A plain link,
``[[flows/mix.psf#Shake & Chill]]``, stays a link: it reads *flows/mix.psf › Shake & Chill* and opens the file.

A file Malachite can't read says why, in the words Simplicial uses when it opens it.

Diagrams
--------

A diagram is a picture file, ``.diagram.svg``, that Malachite draws on: boxes, decisions, labels and the arrows
between them. Embedded in a note (``![loop](diagrams/loop.diagram.svg)``) it is a figure; **Edit**, or a double
click, opens the canvas in place, and the file opened on its own is the canvas too. The tools: **Select**
(:kbd:`V`), **Box** (:kbd:`R`), **Decision** (:kbd:`D`), **Arrow** (:kbd:`A`) and **Label** (:kbd:`T`). An arrow
starts at a shape's port dot and snaps to the nearest shape; a double click types in a shape; a shape moves on an
8 px grid and snaps to the other shapes' edges and centres. Drag over the empty canvas, or Shift click, to select
several, then align or spread them; :kbd:`Del` removes, :kbd:`Ctrl Z` and :kbd:`Ctrl Shift Z` undo and redo.

A shape's text may be several lines: :kbd:`Enter` is a new line, and :kbd:`Ctrl Enter` (:kbd:`Cmd Enter` on a Mac),
:kbd:`Esc` or the click away ends the writing. The shape grows with its lines and is its own height again when
they are gone, in the canvas and in the file.

From 0.5.0 the selection looks as on every Paperboat app's canvas: a selected shape or arrow has a thin accent
outline, the frame you drag shows only while you drag, and no box is drawn round a selection once the drag ends.

A hub's contents: the toctree block
-----------------------------------

A fenced block whose info string is ``toctree`` lists notes in reading order, one link a line. By convention it ends
each folder's ``index.md``:

.. code-block:: markdown

   # Stations
   A station is one rig: the blocks of a model, wired, ready to run.

   ```toctree
   [[what-a-station-is]]
   [[placing-blocks]]
   [[wiring]]
   ```

Malachite reader builds the hub's contents from these blocks (:doc:`reader`, from 0.4.0). It starts at the
hub's ``index.md``. A line that names a folder's ``index.md`` (``[[stations/index]]``) makes that folder a chapter,
or a section when it is deeper, ordered by its own toctree. Previous and next follow the same order. Each row shows
the note's title: its ``title`` property, else its first heading, never its file name.

- **Lines.** Each line is one ordinary link, found by its path or file name as every link is. Blank lines are
  skipped. A line with anything else on it is flagged and left out.
- **The checks.** A line that names no note says *no such note*. A note can be listed in only one place: the first
  counts and a second listing is flagged. An index that lists a note it sits under is flagged and cut, so the
  contents never loop. A note of the folder that is in no toctree is flagged in that folder's index note.
- **Other pages.** Notes that are in no toctree are listed apart, after the contents, under *Other pages*.
- **Links.** A toctree's lines are links like any other: the note shows in their backlinks and in the graph, and
  Note › Create all missing offers the notes they name that aren't written yet.

GitHub and any other Markdown viewer show the block as code, a list of links in order.

In the editor the block is drawn as a **Contents** card (from 0.4.0): its lines numbered, each a link showing the note's title,
which a click follows. A line that names no note is dashed, with *no such note*; one the contents flag says why
(listed already, or a note this one sits under). Click the card anywhere but on a link, or move the caret into it,
and the fence and the lines show as text, edited as text; :kbd:`Alt Up` and :kbd:`Alt Down` move the caret's line.
Under the note's last toctree, each note of the folder that is in no toctree gets a line saying so, with **Add here**,
which adds its link at the end of the block. The checks are the hub's contents as last saved, the same the reader
shows. A row that names no note, or a note listed above, has its fixes at its right, as Files' dashed
rows do: **Change the line** (to a renamed note, or **Make it [[reference/index]]** for a folder), **Create**,
**Pick…** (a list of the notes in no toctree) and **Remove**. Each but Create is an edit of the block, one
:kbd:`Ctrl Z`; Create makes the note.

Files in contents order
~~~~~~~~~~~~~~~~~~~~~~~

.. help-id:: malachite.dialog.toc-line malachite.dialog.rename-from-toc

The Files tree follows the hub's contents, the same walk the reader makes: the start note first
(``index.md``, or the reader's ``start``, :doc:`hubs`), then each note where its toctree line stands, a chapter's
notes in its own toctree's order. The tree still shows file names, and a file stays in its folder: a folder sits
where its first listed note sits, its ``index.md`` first inside it. Inside each folder, what the contents don't list
comes after, folders then files, by name; a note among them is tagged *other page* (what the reader calls it).
Important files and All files both keep the order.

- **A line to no note** is a dashed row where the line stands, saying *no such note*. A line naming a note the hub's
  history renamed says *renamed*, and the note itself waits after, an other page, until the line is changed. A line
  naming a folder (``[[reference]]`` where ``reference/`` is a folder) says *a folder*: a link always names a note,
  so ``[[reference/index]]`` is the line for its index note.
- **A note listed twice** shows once, at its first place, and the index note that lists it again says *listed
  twice* on its row; so does one that lists a note it sits under (*lists its parent*) or has a line that is not a
  link (*not a link*). Several of these say how many lines to check.

**The fixes.** Press a dashed row (or Enter on it) for its menu, which says what is wrong and offers what fits:
**Create calibration.md here** (the note the line names, beside the index note, opened), **Pick the note it meant…**
(the notes in no toctree, this folder's first: the line then names it), **Change the line to [[wiring-a-station]]**
(a renamed note) or **Change the line to [[reference/index]]** (a folder's index note), **Remove the line**, and
**Show the line** (opens the index note). Each fix edits the index note's toctree and is one step: its toast has
**Undo**, which puts the text back unless the note changed since.

**Renames, both ways.** Renaming a note a toctree lists (**Rename…** in Files) asks to change its line too, so the
contents keep it. Editing a toctree line in its Contents card from a note's name to a name no note has asks, as the
caret leaves the block, to rename that note to the new name.

**Dragging in contents order.** A drop between two rows (a line shows where) moves the note's toctree line there:
the contents read in the new order, and the toast's **Undo** puts it back. A note in no toctree dropped between rows
gets a line there, as Add here does; one from another folder moves into that folder first. Dropped **onto** a folder
(the middle of its row), the file moves as before and its line follows: to the end of that folder's index note's
toctree, or, when the folder has none in the contents, the line names the note where it is now. By name, a drag only
moves files.

The sort key at the head of Files, beside the filter key, switches the order: **Contents order** or **By name**
(folders, then files). It is pressed while the tree follows the contents. A hub whose start note has no toctree is
drawn by name, and Contents order is greyed there, with why. By name has no dashed rows. The choice is kept in
``settings.json`` (``"malachite.files.order": "contents"`` or ``"name"``), also in Settings › Malachite › Files.

An app's reference: the reference block
---------------------------------------

From 0.5.0, an app's docs hub is its repository's ``docs/``, and ``docs/export/`` holds what the app's code exports for its docs:
``keys.json``, ``commands.json``, ``settings.json`` and ``messages.json``, written by its ``npm run docs:export`` and
kept in step with the code by ``npm run docs:export -- --check``. A fenced block whose info string is ``reference``
and a kind draws one of them, so the pages never drift from the code:

.. code-block:: markdown

   # Messages

   ```reference messages
   ```

The kind is ``keys``, ``commands``, ``settings`` or ``messages``; the file is ``export/<kind>.json`` at the hub's root
unless the info string names another, from the hub's root (``reference messages export/launcher/messages.json``). The
block's body is left empty: nothing is written into the note.

- **Keys, commands and settings** are a table of the app's own: each key with its command's menu path and where it
  works; each command with its keys and when it runs; each setting with its place in Settings, its default, what it
  takes and when it applies.
- **Messages** are one section each: the message's title as the heading, its level and the line under its title, what
  each ``{name}`` in it stands for, then what it means and what to do. The heading's id is the message's help id, so
  F1 and Learn more find it: the export lists it in ``reader/help.json`` and writes its ``help/<id>.html``
  (:doc:`reader`, Help ids).
- **What every app shares** (a key, a command or a message the kit gives every app, a setting of every app) is the
  platform's guide's to document: one line names two of them and links it, at the guide's address for the build
  as a ``pb:`` link has it (:doc:`reader`, Links between guides).

The block's file is a link of the note: the note shows in its backlinks and in the graph. Malachite reader and the
site export draw the block; a file that isn't there, a kind that isn't one, or a file of another schema shows a
warning in its place, and the export's ``--check`` fails on it. GitHub, and Malachite's editor, show the block as
code.

Properties and sealing
----------------------

.. help-id:: malachite.dialog.property-value malachite.dialog.seal

A note's properties (its front matter) show above its text in Blocks, one row each, and change there: a value in its
field, a ``kind`` or ``status`` from the values the hub's notes use (or **Other…**), a tag or a list item with **+**,
and the **×** on a row takes it off. Adding one offers ``kind``, ``status``, ``project``, ``tags``, ``due`` (today)
and ``assignee``, or another by its name; a value that isn't picked is asked in a small dialog. ``created``,
``author`` and ``sealed`` are Malachite's own: they show and don't change. Every change rewrites the front matter.

**Seal…** (the key at the right of the path over the note, the file's menu in Files, or **Note › Seal…**) asks
first, then freezes the note's body and records its hash: a sealed note only takes annotations, its properties don't
change, and a correction goes in a new note. The path's line then says *sealed*, and the hub's log records it.

Links, backlinks and versions
-----------------------------

.. help-id:: malachite.panel.links

The Links panel (:kbd:`Ctrl Alt B`) is about the open note: its **Local graph** (the notes one link away, either
way), its **Backlinks** (each note that links here, with the line it does it in), its **Links** (a link to a file not
written yet says *not yet*, and a click creates it), its **History** (what the hub's log records for it) and its
**Versions** (:doc:`history`), each but the newest with **Restore**.

Callouts
--------

A quote that starts with ``[!kind]`` is a callout: a box with the kind's icon and a title.

.. code-block:: markdown

   > [!tip] Zero the sensor first
   > Before every run.

   > [!question]- Why does it drift?
   > Temperature, probably.

The kinds, with the other names each one answers to: ``note``, ``abstract`` (``summary``, ``tldr``),
``info``, ``todo``, ``tip`` (``hint``, ``important``), ``success`` (``check``, ``done``), ``question``
(``help``, ``faq``), ``warning`` (``caution``, ``attention``), ``failure`` (``fail``, ``missing``),
``danger`` (``error``), ``bug``, ``example`` and ``quote`` (``cite``). A kind Malachite doesn't know is
shown as a note. Tips and successes are tinted in Malachite's colour, dangers, failures and bugs in red,
the rest in grey.

The title is optional: without one, the kind's name is the title. A ``+`` or ``-`` after the brackets
makes the callout fold: ``+`` starts open, ``-`` starts closed, and a click on its title opens or closes it.

Tabs and previews
-----------------

A note or file you only look at opens in a *preview* tab, its name in italic: a click or :kbd:`Enter` on it in
Files, a note, file or diagram picked in search (:kbd:`Ctrl K`), a followed link, a backlink in the Links card, a
node of the graph (the note's or the hub's), a row in Views. The next one opened that way takes its place, so
following links leaves one tab, not one per note; with no preview, it opens right of the shown tab. A file
already open just shows. The preview becomes a normal tab, where it is, when you type in it (or press in a
diagram), run its cells, double-click its tab or the file in Files, pin it, or choose **Keep open** (the tab's
menu, :kbd:`Ctrl K`, or :kbd:`Enter` on the shown preview tab). New note, Open…, a file from Switch app… and
a file opened from outside Malachite open kept. A renamed preview stays open as a kept tab. Each hub
remembers its preview, so a reload keeps it. Up to twelve kept tabs stay open (the preview doesn't count);
past that the leftmost one that is neither pinned nor shown closes. Previews are on by default:
**Settings › Editor › Preview tabs** turns them off, and then every file opens in a kept tab.

A right click on a tab has the tab's own items (Keep open on the preview; Close, Close others, Close to the right,
Close saved, Close all; Pin; **Reveal in Files**), then the file's menu as Files shows it. From 0.4.0, **Reveal in Files** opens the Files panel (in a narrow window too, where it
is folded), unfolds the folders down to the file, and selects and scrolls to it.

Text size
---------

The − and + at the foot of a note make its text smaller or bigger, from 80 % to 160 %, in the note and in
Edit source alike; a click on the size puts it back to 100 %. The keys are :kbd:`Ctrl =` (or Ctrl with the plus key),
:kbd:`Ctrl -` and :kbd:`Ctrl 0`. Only the note's text changes: the rest of the window keeps its size.
The size is kept in ``settings.json`` (``malachite.noteSize``), so every window has it.

Margin
------

From 0.5.1, **Settings › Malachite › Margin** sets the width of the note's column: **Zen** (a narrow, calm column),
**Normal** (today's column) or **Fill** (the column takes the pane). It changes the column only: the text's size is
the one Text size, above, gives. The choice is kept in ``settings.json`` (``malachite.margin``), so every window has
it, and Malachite reader has the same three presets for each hub (Settings › Hub › Reader › Margin, :doc:`reader`).

Views
-----

.. help-id:: malachite.page.views malachite.dialog.view-name

The Views page (:kbd:`Alt 2`) shows the hub's notes by their properties: as a **Board** (a column per value, by
``status`` unless the view groups by another), a **List** or a **Timeline**. **Group by** and **Add a filter** set
what it shows; moving a card to another column sets that property on the note (a sealed note stays where it is). With
no view saved, it shows *All notes*. **Save view** asks a name and writes the view as a file, ``views/<name>.toml``,
in the hub; a saved view changed on the page is written again, and anyone's edit to the file shows. In an example a
view changes on the page only, and no card moves.

The graph
---------

.. help-id:: malachite.page.graph

The Graph page (:kbd:`Alt 3`) draws the whole hub: every note, and every file a note links to, each with its file
type's icon and colour as in Files, and the links between them; the open note has the ring. Its head counts the notes
and the links. A click on a node opens it on the Notes page; a node can be dragged. From 0.4.0 (the kit at 5507002) the
graph settles once it is laid out, and a dragged node moves without jitter. The Links panel's local graph is the same,
for the open note's neighbours.

The activity log
----------------

.. help-id:: malachite.page.log

The Log page (:kbd:`Alt 4`) is the hub's activity log, newest first: when, what was done (a note sealed, a file
moved) and on which file, and by whom. It is append-only and travels with the hub, a file per machine and month in
``.malachite/log/<machine>/``, so two machines never write the same file; a damaged line shows as it is, and is not
repaired.
