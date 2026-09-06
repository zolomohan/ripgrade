#!/usr/bin/env bash
#
# Builds the headless app tree: a server that runs on a Mac with nothing
# installed on it.
#
# Phase 1 of docs/TauriPort.md. What comes out of this is not yet a .app — it
# is the thing a .app will contain, and it is worth having on its own because
# everything hard about the port is in here rather than in the window. If this
# runs from a directory that is not the project, on a PATH with no Homebrew and
# no nvm, then the rest is packaging.
#
# Run from the repo root:  ./scripts/build-app.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST="$ROOT/dist/RipGrade"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

[ -x "$ROOT/vendor/bin/node" ] || { echo "vendor/ is not populated — run ./scripts/vendor.sh first" >&2; exit 1; }

say "next build"
(cd "$ROOT" && npm run build)

say "assembling $DIST"
rm -rf "$DIST"
mkdir -p "$DIST"

# `output: "standalone"` emits server.js and the node_modules it traced, and
# deliberately leaves out public/ and .next/static — Next assumes a CDN is
# serving those. There is no CDN in an app on a laptop, so they are copied in
# where server.js expects to find them.
cp -R "$ROOT/.next/standalone" "$DIST/server"
cp -R "$ROOT/public"           "$DIST/server/public"
mkdir -p "$DIST/server/.next"
cp -R "$ROOT/.next/static"     "$DIST/server/.next/static"

# The runtime and the six tools, exactly as scripts/vendor.sh assembled them.
cp -R "$ROOT/vendor/bin"          "$DIST/bin"
cp -R "$ROOT/vendor/python"       "$DIST/python"
cp -R "$ROOT/vendor/dovi_convert" "$DIST/dovi_convert"
cp -R "$ROOT/vendor/licenses"     "$DIST/licenses"

cat > "$DIST/run.sh" <<'LAUNCHER'
#!/bin/sh
#
# What the Tauri host will do in Rust, written in shell so it can be proved
# first. Three environment variables and a wait, and none of them are optional.
#
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)

# 1. PATH. Every subprocess in lib/ is spawned by bare name — mkvmerge,
#    ffmpeg, dovi_tool, dovi_convert, mediainfo — so prepending this directory
#    is what points all five at the bundled copies without a line of
#    application code changing. The system directories stay behind it because
#    dovi_convert shells out to `uname` and friends; Homebrew is not added
#    back, and that is the point.
PATH="$HERE/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH

# 2. RIPGRADE_DATA_DIR. lib/data-dir.ts derives its fallbacks from
#    process.cwd(), which inside an app bundle is not the project and may be
#    `/`. Worse, if it were the bundle, the bundle is read-only and signed.
#    The environment already outranks every other source in that file, for the
#    reason the Dockerfile gives about images; a bundle is the same argument.
RIPGRADE_DATA_DIR="${RIPGRADE_DATA_DIR:-$HOME/Library/Application Support/RipGrade}"
export RIPGRADE_DATA_DIR
mkdir -p "$RIPGRADE_DATA_DIR"

# 3. The port, asked for rather than assumed. Docker fixes 3000 inside and maps
#    6969 outside; an app can assume neither is free. Bound to 127.0.0.1, not
#    0.0.0.0 — the container binds wide on purpose so a NAS install is reachable
#    from another machine, and a desktop app has no such reason to put the
#    library on the local network.
PORT="${PORT:-$("$HERE/bin/node" -e '
const net = require("net");
const s = net.createServer();
s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => console.log(p)); });
')}"
HOSTNAME=127.0.0.1
NODE_ENV=production
export PORT HOSTNAME NODE_ENV

echo "RipGrade  data: $RIPGRADE_DATA_DIR"
echo "          url:  http://127.0.0.1:$PORT"
echo

# stdin closed rather than inherited. ffmpeg reads it for keyboard control
# unless told otherwise and lib/convert.ts spawns with stdio ignore for the
# same reason; a server handed a terminal it never reads is a process that can
# block on one.
exec "$HERE/bin/node" "$HERE/server/server.js" < /dev/null
LAUNCHER
chmod +x "$DIST/run.sh"

say "done — $(du -sh "$DIST" | cut -f1)"
echo "  $DIST/run.sh"
