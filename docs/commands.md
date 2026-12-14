# Commands

With Malachite installed, the Paperboat CLI has a `hub` group (`hubs` is `hub list`). The Launcher's Hubs page does the same, one to one. Picking the hub to work in is the app's, so there is no `hub open`.

| `paperboat …` | Does |
| --- | --- |
| `hub list [--json]` | The hubs: where each lives, its state |
| `hub show <hub> [--json]` | Where a hub lives, what it holds, its history |
| `hub new <name> [--in <folder>]` | Make a hub |
| `hub add <folder>` | Add a hub folder that is already there |
| `hub rename <hub> <name>` | Rename a hub; the folder keeps its name |
| `hub config <hub> [author\|keep\|ignore\|reader.title\|reader.icon\|reader.start\|reader.other_pages\|reader.margin [<value>]]` | Show or change a hub's settings, and how Malachite reader shows it |
| `hub move <hub> <folder>` | Move a hub to another folder, or point it to where it is now |
| `hub history <hub> [<path>] [--json]` | A hub's versions, newest first: the whole hub, or one file or folder |
| `hub restore <hub> <version> [<path>]` | Bring back a version; the current one is kept too |
| `hub site <hub> <folder> [--check] [--json] [--guides <file>] [--unreleased] [--version <v>] [--site <url>] [--search <url>]` | Export a hub as a site: a folder of pages any static server shows ([Malachite reader](malachite-reader.md)). From 0.5.0: a hub that is any folder, and `--check` fails on broken links and contents; `--guides` and `--unreleased` say where `pb:` links to other guides go; `--version`, `--unreleased`, `--site` and `--search` say what a docs build is |
| `hub trust <hub>` | Trust a hub: its own packages install when it opens, without asking |
| `hub untrust <hub>` | Trust a hub no more: its own packages ask before they install |
| `hub remove <hub>` | Take a hub off the list; its files stay |

`hub move` refuses while a Malachite has that hub open.

A hub you trust is yours: one made on this computer (`hub new` trusts it), or one you trusted. Its own packages (`.malachite/hub.toml [packages]`, kept in `packages/<name>/`) install for you when it opens, without asking; any other hub asks first. Trust is kept in your settings, `$PAPERBOAT_HOME/trusted-hubs.json`, never in the hub, so a hub can't trust itself. It is the hub's folder (as it really is, links resolved) and its id together: a `hub.toml` can claim any id, and a copy of a trusted hub in another folder isn't trusted. `hub move` takes the trust with the hub, `hub remove` forgets it, and `hub list --json` and `hub show` say it.

## Keys and commands in the window

Malachite's own keys and the commands of its menus and of {kbd}`Ctrl K`, as this version has them. From 0.4.0, {kbd}`Ctrl K` also has **Open in reader**, **Export hub as a site…** and **Export note as HTML…** ([Malachite reader](malachite-reader.md)).

```reference keys
```

```reference commands
```

## Templates

A package's notes can be templates: the add-on kind `template`, which Malachite declares in its `addons.toml` (`make = [".md"]`, so `paperboat package make` puts a package's `.md` files in one). Paperboat runs these commands for it; they are Malachite's own, not a `paperboat` group:

| Command | What it does |
| --- | --- |
| `malachite template install <name> --path <folder>` | Keep the folder's notes (its `.md` files, never a link) as the templates `<name>`, for every hub |
| `malachite template uninstall <name>` | Take them back |
| `malachite template list [--json]` | The templates installed, each note with its first heading |

They are kept in `$PAPERBOAT_HOME/templates/<name>/`, copied whole each install, so an update leaves nothing from before. A note made from one keeps its properties and body, with its own id, time and author. Its title and a seal are never the template's: its first heading (outside code) becomes the new note's title, and the note starts unsealed.
