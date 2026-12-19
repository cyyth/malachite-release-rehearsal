#!/usr/bin/env bash
# usage: scripts/pack.sh <out dir> : packs the built app (npm run build first) as <out dir>/malachite-<version>.tar.gz,
# the asset `paperboat app install malachite` unpacks (one top folder: bin/, server/, dist/, ...), and prints its path.
# The server imports node: builtins and the kit's node-only trash-server (FolderTrash), app-server (serverHello, reveal) and write-server: the tarball
# ships those kit modules, and a server import of a package it lacks fails here (0.2.0's server didn't start).
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mkdir -p "$1" && cd "$1" && pwd -P)  # macOS's realpath has no -m
v=$(node -p 'require("./package.json").version')
top=$out/malachite-$v
rm -rf "$top" "$top.tar.gz"
mkdir -p "$top"
cp -r bin server shared dist package.json LICENSE README.md commands.toml addons.toml "$top/"  # shared/: what the server and the page both run, the message catalogue among it
cp node_modules/@paperboatlab/ui/src/marks/malachite/icon.png "$top/icon.png"  # the desktop entry's icon (paperboat app install)
kit=$top/node_modules/@paperboatlab/ui
mkdir -p "$kit/src"
cp node_modules/@paperboatlab/ui/{package.json,LICENSE} "$kit/"
cp node_modules/@paperboatlab/ui/src/{trash-server,app-server,messages-server,sign-in-server,write-server}.{js,d.ts} "$kit/src/"
mkdir -p "$kit/src/marks/paperboat" "$kit/src/fonts"
cp node_modules/@paperboatlab/ui/src/marks/paperboat/horizontal.svg "$kit/src/marks/paperboat/"
cp node_modules/@paperboatlab/ui/src/fonts/{schibsted-grotesk,ibm-plex-mono-500}*.woff2 "$kit/src/fonts/"
mkdir -p "$kit/src/annotate"
cp node_modules/@paperboatlab/ui/src/annotate/shotRule.{js,d.ts} "$kit/src/annotate/"  # app-server's screenshot rule (writeShots)
node scripts/pack-deps.ts "$top/node_modules"
for m in $(grep -hE '^(import|export|\}).* from "[^"]+";?$|import\("[^"]+"\)' server/*.ts | grep -oE '"[^"]+"' | tr -d '"' | grep -v -e '^node:' -e '^\.' | sort -u); do
  (cd "$top/server" && node --input-type=module -e "await import('$m')") >&2 || { echo "pack.sh: the server imports $m, which the tarball lacks" >&2; exit 1; }
done
# Imports through shared/ must resolve in the unpacked app as well.
(cd "$top" && node --input-type=module -e "await import('./server/main.ts')") >&2
tar -czf "$top.tar.gz" -C "$out" "malachite-$v"
rm -rf "$top"
echo "$top.tar.gz"
