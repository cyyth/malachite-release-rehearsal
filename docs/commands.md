# Commands

The `paperboat hub …` commands that list, make and change hubs (`list`, `show`, `new`, `add`, `rename`, `config`, `move`, `history`, `restore` and `remove`) ship natively with Paperboat. Malachite's `commands.toml` registers the other three, `hub site`, `hub trust` and `hub untrust`. Picking the hub to work in is the app's, so there is no `hub open`.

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
