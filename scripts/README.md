# scripts

| script | what | when |
| --- | --- | --- |
| `lint-workflows.sh [<workflow or action.yml>...]` | lint `.github/workflows/*.yml` (actionlint when installed, else a YAML parse) and `.github/actions/*/action.yml` (a YAML parse: its `runs`, each composite `run` with a `shell`, each input described) | CI, on every pull request; before you push a workflow or action change |
| `build.ts` | the page into `dist/`, Malachite reader's into `dist/reader/`, the renderer for Node into `dist/render.js` (`--watch` rebuilds on change) | `npm run build`, `npm run dev` |
| `docs-export.ts [--check]` | `docs/export/` from the code (paperboat-ui `docs/export.md`): the help ids, keys, Ctrl K commands, settings and messages the docs' `reference` blocks and help check read; `--check` fails when a file is stale | `npm run docs:export` after changing a command, a key, a panel or a message; CI on every pull request |
| `docs-offline.ts <export>` | the docs hub's export (`malachite hub site docs <export> --check`, as a release ships it for F1) reads with no connection: no page, stylesheet or script loads from another host and every help page goes on inside the export; then, in Chrome (set `CHROME`) with every other host refused, the reader draws, moves between pages, searches, shows each theme's picture (when a page has a pair) and lands a help id on its page and heading. Prints the export's size | CI's `docs` job on every pull request |
| `pack.sh <out dir>` | the built app (`npm run build` first) as `<out dir>/malachite-<version>.tar.gz`, the release asset: `bin/`, `server/`, `dist/` and the one kit module the server imports (`@paperboatlab/ui/trash-server`); fails if the server imports a package the tarball lacks | CI's `tarball` job on every pull request; the release (`release.yml`) |
| `pack-check.sh <tarball>` | under `sandbox.sh --`: unpacks the tarball alone in a fresh folder, makes a hub with its CLI, starts its server there and checks the page, the workspace and the trash answer | after `pack.sh`, in CI and in the release before journeys |
| `sandbox.sh -- <command>...` | a command against a private podman store, paperboatd (`PAPERBOAT_RUNTIME_DIR`), `PAPERBOAT_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CONFIG_HOME`, `TMPDIR` and `HOME` (new hubs' `~/Documents/paperboat`, `XDG_DOCUMENTS_DIR`): the sandbox you are in, else this checkout's own in `~/.cache/pbs/<id>`, with its `XDG_RUNTIME_DIR` in `/run/user/<uid>/pb-sandbox`, or in the sandbox where there is none (macOS) (paperboat's `scripts/sandbox.sh`, kept the same). On macOS podman is a VM's and can't be used in a sandbox yet (paperboatlab/paperboat#418): with podman installed, `--check` refuses | `npm test` runs in it; a test that starts paperboatd refuses to run outside one (`sandbox.sh --check`) |
| `sandbox-test.sh` | the guard's own test: with nothing set, `--check` refuses and `--` makes a sandbox where nothing is yours | `npm test` (`test/sandbox.test.ts`) |

## Checks

Run `npm run check` before every commit: Biome's format check and lint (errors only) and `tsc --noEmit`, in a few
seconds, offline once `npm ci` has run. CI runs the same command, so it says what CI will say.

| command | what |
| --- | --- |
| `npm run check` | format check, lint (errors only), typecheck |
| `npm run format` | rewrite files in the project's format (`format:check` only reports) |
| `npm run lint` | lint, warnings included (`lint:fix` applies the safe fixes) |

The rules are in `biome.jsonc`; the rules at warning are the baseline the code had when the linter came in.
