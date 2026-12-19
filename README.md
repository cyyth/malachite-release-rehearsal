> [!NOTE]
> Versions before 1.0.0 are pre-release software and may change.

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/banner-dark.webp">
    <img src=".github/readme/banner-light.webp" width="413" alt="Paperboat Malachite">
  </picture>
</h1>

Malachite is the hub of your work: notes, models, flows, scripts and results in one folder that every Paperboat app
opens, with Julia and Python cells run by Paperboat's runtimes. Part of
[Paperboat](https://github.com/paperboatlab/paperboat).

- **User docs:** <https://paperboatlab.org/apps/malachite/> (sources in [`docs/`](docs/), a Malachite hub read in Malachite reader)
- **The code:** [ARCHITECTURE.md](ARCHITECTURE.md): folders, modules, data flow, where to change what, and how to
  make a change
- **Scripts and CI:** [scripts/README.md](scripts/README.md)

## Build and test

Needs Node 22.18 or later.

```sh
npm ci
npm run build        # the page into dist/
npm run typecheck
npm test
```

## Run

```sh
bin/malachite [<folder>] [--port N]   # http://127.0.0.1:30474/ by default
```

Cells need the Paperboat runtime daemon: `paperboatd` on `PATH` (from the Paperboat CLI) or `PAPERBOATD=/path/to/paperboatd`.

## Licence

GNU General Public License version 3 (see [LICENSE](LICENSE)).
