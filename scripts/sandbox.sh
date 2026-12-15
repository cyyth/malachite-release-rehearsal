#!/usr/bin/env bash
# usage: scripts/sandbox.sh <dir> <command>... | scripts/sandbox.sh -- <command>... | scripts/sandbox.sh --check : run a command against a private podman and paperboatd under <dir>
# <dir> gets its own podman store, PAPERBOAT_RUNTIME_DIR, PAPERBOAT_HOME, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CONFIG_HOME
# and TMPDIR, a HOME (new hubs' ~/Documents/paperboat, XDG_DOCUMENTS_DIR), and XDG_RUNTIME_DIR is a folder of its own (/run/user/<uid>/pb-sandbox/<id>): nothing touches your own
# containers, images, daemon or Paperboat data. --check (what the podman and paperboatd scripts call first) fails unless all of them are in one.
# -- (what `npm test` and the test scripts use): the sandbox you are in, else this checkout's own in ~/.cache/pbs/<id>.
# macOS (paperboat#418): a sandbox has no podman. podman there is a client of a Linux VM (podman machine), whose store is in the
# VM, never in <dir>, and the sandbox's own XDG_CONFIG_HOME has no connection to a machine. So --check asks podman for
# no store there, and the container tests skip their podman cases ("skipped on macOS"); the rest is isolated as on Linux.
# A podman machine of each sandbox's own is the follow-up.
set -euo pipefail
vars=(PAPERBOAT_RUNTIME_DIR PAPERBOAT_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CONFIG_HOME TMPDIR HOME XDG_DOCUMENTS_DIR)
# your home from the user database: in a sandbox HOME is the sandbox's
me=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6) || true
# macOS has no getent: its directory service (paperboat#417)
[ -n "$me" ] || me=$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory 2>/dev/null | sed -n 's/^NFSHomeDirectory: //p') || true
me=${me:-$HOME}
# your own places, whatever the environment says: a sandbox must be none of them and inside none of them
owned=("$me" "$me/.local" "$me/.config" "$me/Documents" "/run/user/$(id -u)" /tmp /var/tmp /
  "$me/.cache" "$me/.cache/pbs" "${XDG_CACHE_HOME:-$me/.cache}/pbs")  # pbs holds the sandboxes: one is a folder in it
# PAPERBOAT_* it doesn't set itself: only these, programs and inputs a test runs or reads; every other one is dropped
# (a running Launcher's socket, your own data folders) and --check refuses a path in one outside the sandbox
keep=(PAPERBOATD PAPERBOAT_BIN PAPERBOAT_EXAMPLES_DIR PAPERBOAT_E2E_BACKGROUND)  # the last: the e2e behind your windows (macos-test.sh)
kept() { case " ${keep[*]} PAPERBOAT_SANDBOX " in *" $1 "*) return 0 ;; esac; return 1; }

# your desktop: a display, session bus or compositor socket of yours lets a sandboxed app (an e2e's Electron) open
# on your screen or talk to your session. -- drops them, --check refuses them. A display of the sandbox's own is
# an Xvfb started in it (xvfb-run under sandbox.sh: its XAUTHORITY in the sandbox's TMPDIR)
desktop=(WAYLAND_DISPLAY WAYLAND_SOCKET DBUS_SESSION_BUS_ADDRESS SWAYSOCK I3SOCK HYPRLAND_INSTANCE_SIGNATURE NIRI_SOCKET
  GNOME_SETUP_DISPLAY  # GNOME's Xwayland display, :1 beside your DISPLAY
  XDG_SESSION_TYPE ELECTRON_OZONE_PLATFORM_HINT)  # your session's kind: Electron 45 takes "wayland" for a compositor to connect to, and fails
  # in the Xvfb of its own without the WAYLAND_DISPLAY it was dropped with (QA of 0.7.0, P1)
own_display() { [ -n "${DISPLAY:-}" ] && [ -n "${XAUTHORITY:-}" ] && inside "$XAUTHORITY" "$1"; }

# a path resolved, whether or not it exists: macOS's realpath has no -m (paperboat#416)
if realpath -m / >/dev/null 2>&1; then rpath() { realpath -m "$1"; }
else rpath() { python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"; }; fi
inside() { case $(rpath "$1")/ in "$(rpath "$2")"/*) return 0 ;; esac; return 1; }
private() {  # a sandbox dir: not one of yours, nor in ~/.local, ~/.config, ~/Documents or your runtime dir, nor above your home
  local d; d=$(rpath "$1")
  for o in "${owned[@]}"; do [ "$d" != "$(rpath "$o")" ] || return 1; done
  for o in "$me/.local" "$me/.config" "$me/Documents" "/run/user/$(id -u)"; do ! inside "$d" "$o" || return 1; done
  for o in "$me" "/run/user/$(id -u)"; do ! inside "$o" "$d" || return 1; done  # /home would hold all of yours
}

if [ "${1:-}" = --check ]; then
  fail() { echo "sandbox.sh: $1: run it under scripts/sandbox.sh <dir> ..." >&2; exit 1; }
  sb=${PAPERBOAT_SANDBOX:-}
  [ -n "$sb" ] && private "$sb" || fail "not in a sandbox (PAPERBOAT_SANDBOX)"
  for v in "${vars[@]}"; do
    case ${!v:-} in /*) inside "${!v}" "$sb" ;; *) false ;; esac || fail "$v (${!v:-unset}) is not a path in the sandbox $sb"
  done
  # where Malachite and Articula put new hubs and copies unless told: never your own Documents
  hubs=$HOME/Documents/paperboat
  inside "$hubs" "$sb" && ! inside "$hubs" "$me/Documents" || fail "the hub place ($hubs) is not in the sandbox"
  rt=${XDG_RUNTIME_DIR:-unset}
  inside "$rt" "$sb" || inside "$rt" "/run/user/$(id -u)/pb-sandbox" ||
    fail "XDG_RUNTIME_DIR ($rt) is neither in the sandbox nor in /run/user/$(id -u)/pb-sandbox"
  [ -n "${CONTAINERS_STORAGE_CONF:-}" ] && inside "$CONTAINERS_STORAGE_CONF" "$sb" || fail "CONTAINERS_STORAGE_CONF is not the sandbox's"
  for v in "${desktop[@]}"; do [ -z "${!v:-}" ] || fail "$v is set: an app would reach your desktop"; done
  [ -z "${DISPLAY:-}" ] || own_display "$sb" ||
    fail "DISPLAY ($DISPLAY) is not an Xvfb started in the sandbox (xvfb-run under scripts/sandbox.sh)"
  [ -n "${DISPLAY:-}" ] || [ -z "${XAUTHORITY:-}" ] || fail "XAUTHORITY is set: an app would reach your desktop"
  for v in CONTAINER_HOST CONTAINER_CONNECTION DOCKER_HOST; do
    [ -z "${!v:-}" ] || fail "$v is set: podman (or docker) would use that service's store"
  done
  for v in $(compgen -e | grep '^PAPERBOAT_'); do
    kept "$v" && continue
    case ${!v} in /*) inside "${!v}" "$sb" || fail "$v (${!v}) is not in the sandbox" ;; */* | . | ..) fail "$v (${!v}) is a relative path" ;; esac
  done
  if [ "$(uname)" != Darwin ] && command -v podman >/dev/null; then  # macOS: no podman in a sandbox (paperboat#418)
    graph=$(podman info --format '{{.Store.GraphRoot}}')
    inside "$graph" "$sb" || fail "podman's store ($graph) is not in the sandbox"
  fi
  exit 0
fi

if [ "${1:-}" = -- ]; then
  # kept between runs (its images) and off /tmp (they don't fit); one per checkout, so two never share a paperboatd;
  # a short path: a lease's socket in TMPDIR must fit in 108 bytes
  shift
  checkout=$(cd "$(dirname "$0")/.." && pwd -P)
  set -- "${PAPERBOAT_SANDBOX:-${XDG_CACHE_HOME:-$HOME/.cache}/pbs/$(printf %s "$checkout" | sha256sum | cut -c1-8)}" "$@"
fi
[ $# -ge 2 ] || { sed -n 2p "$0" >&2; exit 2; }
dir=$(rpath "$1"); shift
private "$dir" || { echo "sandbox.sh: $dir can't be a sandbox (one of your own places)" >&2; exit 2; }
mkdir -p "$dir"/{storage,tmp,paperboat,home,data,state,config,user/Documents}
chmod 700 "$dir/paperboat"
# podman's runtime files: a folder of the sandbox's own in /run/user/<uid>, the one place SELinux and AppArmor let
# pasta open a network namespace; in <dir> where there is none
run=$dir/run
if [ -d "/run/user/$(id -u)" ]; then run=/run/user/$(id -u)/pb-sandbox/$(printf %s "$dir" | sha256sum | cut -c1-12); fi
mkdir -p "$run" && chmod 700 "$run"
cat > "$dir/storage.conf" <<CONF
[storage]
driver = "overlay"
rootless_storage_path = "$dir/storage"  # shortcut: rootless only (podman 4 ignores graphroot then); graphroot for root
runroot = "$run/containers"
CONF
# cgroupfs and a file for events: the private XDG_RUNTIME_DIR has no session bus for systemd's
# locks in tmp_dir, not /dev/shm/libpod_rootless_lock_<uid>: shared with your podman and every other sandbox's, two
# starting at once fail ("failed to create 2048 locks: file exists")
cat > "$dir/containers.conf" <<CONF
[engine]
tmp_dir = "$run/libpod"
cgroup_manager = "cgroupfs"
events_logger = "file"
lock_type = "file"
CONF
own_display "$dir" || unset DISPLAY XAUTHORITY  # an e2e's Electron gets an Xvfb: xvfb-run under sandbox.sh
unset "${desktop[@]}"
for v in $(compgen -e | grep '^PAPERBOAT_'); do kept "$v" || unset "$v"; done
export PAPERBOAT_SANDBOX=$dir CONTAINERS_STORAGE_CONF=$dir/storage.conf CONTAINERS_CONF_OVERRIDE=$dir/containers.conf
export PAPERBOAT_RUNTIME_DIR=$dir/paperboat PAPERBOAT_HOME=$dir/home TMPDIR=$dir/tmp XDG_RUNTIME_DIR=$run
export XDG_DATA_HOME=$dir/data XDG_STATE_HOME=$dir/state XDG_CONFIG_HOME=$dir/config
export HOME=$dir/user XDG_DOCUMENTS_DIR=$dir/user/Documents  # a test's new hub lands in ~/Documents/paperboat
unset CONTAINER_HOST CONTAINER_CONNECTION DOCKER_HOST
exec "$@"
