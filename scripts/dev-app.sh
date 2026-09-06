#!/usr/bin/env bash
#
# The development loop for the macOS app: a real window, the real title bar, and
# a page that hot-reloads.
#
# `npm run dev` gets you the app in a browser tab, which is right for most work
# and wrong for any of it that is about being an app — the overlaid title bar,
# the drag strip, the rail's clearance under the traffic lights, the Licences
# tab, the service worker that must not register. None of those exist in a tab,
# because `IS_DESKTOP` is what gates them and only the host sets it.
#
# And `npm run app` builds the whole bundle, which is minutes and 400MB for a
# change of one number in a stylesheet.
#
# So this runs `next dev` with exactly the environment the sidecar would have
# had, and starts the Tauri host pointed at it instead of spawning a server of
# its own. Edit a component, see it in the window.
#
#   ./scripts/dev-app.sh
#
# Do not run this while Ripgrade.app is open. They share one database and both
# start a library scan as they come up, and two scans writing to the same rows
# is not a thing SQLite's locking makes safe to watch.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# 3939, because 3000 belongs to `next dev` — docker-compose.yml says so in as
# many words, and gives the container 6969 for the same reason. This is the
# third thing that wants a port and the third to be given one of its own, so
# that the tab you are editing in, the container holding your library, and the
# window you are testing the app in can all be open at once.
PORT="${PORT:-3939}"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

[ -x "$ROOT/vendor/bin/mkvmerge" ] || {
  echo "vendor/ is not populated — run ./scripts/vendor.sh first" >&2
  exit 1
}

# 127.0.0.1 rather than localhost, and it is not a preference. The drag strip
# reaches the window over IPC, and src-tauri/capabilities/drag.json grants that
# to `http://127.0.0.1:*` — `localhost` is a different origin to a URL pattern
# and would be refused, so dragging would silently stop working in dev and
# nowhere else.
DEV_URL="http://127.0.0.1:$PORT"

if lsof -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $PORT is already in use. Set PORT to something else, or stop what is on it." >&2
  exit 1
fi

say "next dev, with the app's environment"

# The same four the Tauri host sets, for the same reasons — see the comments on
# `spawn_server` in src-tauri/src/main.rs. The data directory is the app's own,
# so what is on screen is the real library rather than an empty one.
export PATH="$ROOT/vendor/bin:$PATH"
export RIPGRADE_DESKTOP=1
export RIPGRADE_LICENSES_DIR="$ROOT/vendor/licenses"
export RIPGRADE_DATA_DIR="${RIPGRADE_DATA_DIR:-$HOME/Library/Application Support/co.drivea.ripgrade}"
mkdir -p "$RIPGRADE_DATA_DIR"

echo "  data:  $RIPGRADE_DATA_DIR"
echo "  tools: $(command -v mkvmerge)"
echo "  url:   $DEV_URL"

# `--hostname 127.0.0.1`, and it is the whole reason the window works.
#
# Next's dev server refuses HMR WebSocket upgrades whose Origin is not the
# hostname it was started on, and it starts on `localhost`. Serving the page at
# 127.0.0.1 — which the drag capability requires — therefore gave every page
# load an Origin the server dropped. That would be a missing hot reload and
# nothing else, except that `createWebSocket` is called from inside `hydrate()`:
# it throws, hydration never completes, and the app sits behind its own splash
# overlay forever, because `SplashDone` is the client component that lifts it.
#
# One flag. It cost most of an evening to find, so it is written down here.
(cd "$ROOT" && npm run dev -- --hostname 127.0.0.1 --port "$PORT") &
DEV_PID=$!

# Both halves go together. Killing the shell that started them should not leave
# a dev server holding a port and a database lock, which is the same failure the
# host's own signal handlers exist to prevent.
cleanup() {
  trap - EXIT INT TERM
  kill "$DEV_PID" 2>/dev/null || true
  wait "$DEV_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

printf '  waiting for the dev server'
for _ in $(seq 1 120); do
  if curl -fsS -o /dev/null "$DEV_URL" 2>/dev/null; then break; fi
  kill -0 "$DEV_PID" 2>/dev/null || { echo; echo "next dev exited before it listened." >&2; exit 1; }
  printf '.'
  sleep 1
done
echo

say "tauri dev, pointed at it"
# `tauri dev` with no beforeDevCommand of its own: the server is already up, and
# the host reads this variable instead of starting one. Rust changes rebuild and
# relaunch the window; page changes just reload it.
RIPGRADE_DEV_URL="$DEV_URL" npx tauri dev --no-watch
