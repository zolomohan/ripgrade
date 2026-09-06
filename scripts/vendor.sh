#!/usr/bin/env bash
#
# Fetches the six external tools the macOS app bundle carries, at pinned
# versions, into `vendor/`.
#
# This is the Dockerfile's runtime layer, written for a Mac. The container gets
# mediainfo, ffmpeg and mkvtoolnix from apt and curls the other two; nothing on
# a user's Mac will have installed any of them, so the app ships its own.
#
# The pins here and the pins in the Dockerfile must move together. They decide
# what a converted file *is*: a build that quietly picked up a new dovi_tool
# would change the output of a job somebody had already run once and compared,
# and two deployments disagreeing about the version is the same failure with a
# harder-to-see cause.
#
# Not Homebrew's copies, in every case but none. Homebrew builds for Homebrew's
# prefix: its mkvmerge links eleven dylibs including a full Qt, its ffmpeg is a
# shim over twenty-one more in the Cellar. Upstream's own macOS releases are
# built to be moved, which is the whole difference.
#
# Run from the repo root:  ./scripts/vendor.sh
#
set -euo pipefail

# --- pins -------------------------------------------------------------------
# Match Dockerfile's DOVI_TOOL_VERSION and DOVI_CONVERT_VERSION exactly.
DOVI_TOOL_VERSION=2.3.3
DOVI_CONVERT_VERSION=8.2.0
MKVTOOLNIX_VERSION=99.0
MEDIAINFO_VERSION=26.05
FFMPEG_TAG=b6.1.1
PYTHON_RELEASE=20260901
PYTHON_VERSION=3.13.15
# The Node the app runs on. Must match the Node that built node_modules: sharp
# and better-sqlite3 load compiled `.node` files, and those are tied to a
# NODE_MODULE_VERSION rather than to a semver range. A mismatch is not a warning
# at build time, it is a throw on the first query.
NODE_VERSION=24.11.1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor"
CACHE="$VENDOR/.cache"
BIN="$VENDOR/bin"

mkdir -p "$CACHE" "$BIN/libs" "$VENDOR/node" "$VENDOR/python" "$VENDOR/dovi_convert" "$VENDOR/licenses"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

fetch() { # fetch <url> <cached-name>
  if [ -f "$CACHE/$2" ]; then echo "  cached: $2"; return; fi
  echo "  fetching: $2"
  curl -fsSL -o "$CACHE/$2.part" "$1"
  mv "$CACHE/$2.part" "$CACHE/$2"
}


# --- node ---------------------------------------------------------------------
# The runtime, because a Mac does not come with one and installing it is the
# step this whole exercise exists to remove. Only `bin/node` and the ICU data
# beside it are taken — npm, npx and the headers are a development install and
# the bundle is not one.
say "Node $NODE_VERSION"
fetch "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-arm64.tar.gz" \
      "node-v${NODE_VERSION}-darwin-arm64.tar.gz"
rm -rf "$VENDOR/node" && mkdir -p "$VENDOR/node"
tar -xzf "$CACHE/node-v${NODE_VERSION}-darwin-arm64.tar.gz" -C "$VENDOR/node" \
    --strip-components=1 "node-v${NODE_VERSION}-darwin-arm64/bin/node"
cp "$VENDOR/node/bin/node" "$BIN/node"
rm -rf "$VENDOR/node"
tar -xzOf "$CACHE/node-v${NODE_VERSION}-darwin-arm64.tar.gz" \
    "node-v${NODE_VERSION}-darwin-arm64/LICENSE" > "$VENDOR/licenses/node.LICENSE"

# --- dovi_tool --------------------------------------------------------------
# A static Rust binary linking nothing outside /usr/lib, and the only one of the
# six that upstream publishes as a universal build — so one file covers both
# architectures. It is also the only one that arrives unsigned; see below.
say "dovi_tool $DOVI_TOOL_VERSION"
fetch "https://github.com/quietvoid/dovi_tool/releases/download/${DOVI_TOOL_VERSION}/dovi_tool-${DOVI_TOOL_VERSION}-universal-macOS.zip" \
      "dovi_tool-${DOVI_TOOL_VERSION}.zip"
rm -rf "$CACHE/dovi_tool-x" && unzip -oq "$CACHE/dovi_tool-${DOVI_TOOL_VERSION}.zip" -d "$CACHE/dovi_tool-x"
find "$CACHE/dovi_tool-x" -type f -name dovi_tool -exec cp {} "$BIN/dovi_tool" \;
chmod +x "$BIN/dovi_tool"
# The release zip is the binary and nothing else, so the licence comes from the
# repository. MIT, and short.
fetch "https://raw.githubusercontent.com/quietvoid/dovi_tool/main/LICENSE" "dovi_tool.LICENSE"
cp "$CACHE/dovi_tool.LICENSE" "$VENDOR/licenses/dovi_tool.LICENSE"

# --- ffmpeg -----------------------------------------------------------------
# Used only to demux: `-c copy -f hevc` in lib/dovi.ts, and the same plus
# `-bsf:v hevc_mp4toannexb` inside dovi_convert. No encoding anywhere, so the
# encoders in this build are payload.
#
# That matters for the licence. This build includes libx265, which makes it
# GPL rather than LGPL, and the bundle therefore has to carry the source offer.
# An LGPL demux-only build would narrow both the obligation and the 43MB; it is
# the obvious later improvement and is deliberately not today's problem.
say "ffmpeg $FFMPEG_TAG"
fetch "https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_TAG}/ffmpeg-darwin-arm64" "ffmpeg-darwin-arm64"
fetch "https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_TAG}/darwin-arm64.LICENSE" "ffmpeg.LICENSE"
cp "$CACHE/ffmpeg-darwin-arm64" "$BIN/ffmpeg" && chmod +x "$BIN/ffmpeg"
cp "$CACHE/ffmpeg.LICENSE" "$VENDOR/licenses/ffmpeg.LICENSE"

# --- mkvmerge and mkvextract ------------------------------------------------
# Both, not just mkvmerge. The app itself only ever calls mkvmerge, so the
# second one looks unnecessary until dovi_convert refuses to start: its
# dependency check wants mkvmerge, mkvextract, dovi_tool, mediainfo and ffmpeg
# on PATH, and stops before doing any work if one is missing. The container
# never noticed because `apt install mkvtoolnix` brings the whole suite.
#
# Upstream's build links Qt through @executable_path/libs, so the one dylib
# travels beside the binaries and nothing needs install_name_tool.
say "MKVToolNix $MKVTOOLNIX_VERSION"
fetch "https://mkvtoolnix.download/macos/releases/${MKVTOOLNIX_VERSION}/MKVToolNix-${MKVTOOLNIX_VERSION}-1-arm64.dmg" \
      "MKVToolNix-${MKVTOOLNIX_VERSION}.dmg"
MNT="$(mktemp -d)"
hdiutil attach -nobrowse -quiet "$CACHE/MKVToolNix-${MKVTOOLNIX_VERSION}.dmg" -mountpoint "$MNT"
cp "$MNT/MKVToolNix.app/Contents/MacOS/mkvmerge"   "$BIN/"
cp "$MNT/MKVToolNix.app/Contents/MacOS/mkvextract" "$BIN/"
cp -L "$MNT/MKVToolNix.app/Contents/MacOS/libs/libQt6Core.6.dylib" "$BIN/libs/"
cp "$MNT/COPYING.txt" "$VENDOR/licenses/mkvtoolnix-COPYING.txt"
hdiutil detach -quiet "$MNT" && rmdir "$MNT" 2>/dev/null || true

# --- mediainfo --------------------------------------------------------------
# The .pkg is expanded rather than installed — nothing here may touch the
# machine outside this directory. The binary inside is statically linked
# against libmediainfo and libzen, unlike Homebrew's, which carries both as
# separate dylibs.
say "MediaInfo $MEDIAINFO_VERSION"
fetch "https://mediaarea.net/download/binary/mediainfo/${MEDIAINFO_VERSION}/MediaInfo_CLI_${MEDIAINFO_VERSION}_Mac.dmg" \
      "MediaInfo_CLI_${MEDIAINFO_VERSION}.dmg"
MNT="$(mktemp -d)"
hdiutil attach -nobrowse -quiet "$CACHE/MediaInfo_CLI_${MEDIAINFO_VERSION}.dmg" -mountpoint "$MNT"
rm -rf "$CACHE/mediainfo-pkg"
pkgutil --expand-full "$MNT/mediainfo.pkg" "$CACHE/mediainfo-pkg"
cp "$CACHE/mediainfo-pkg/Payload/usr/local/bin/mediainfo" "$BIN/"
cp "$MNT/License.html" "$VENDOR/licenses/mediainfo-License.html"
hdiutil detach -quiet "$MNT" && rmdir "$MNT" 2>/dev/null || true

# --- python, and dovi_convert on top of it ----------------------------------
# dovi_convert is one Python file with nothing outside the standard library
# behind it, so the release asset is the program — but macOS ships no python3
# a bundle may rely on, so the interpreter comes too.
say "Python $PYTHON_VERSION + dovi_convert $DOVI_CONVERT_VERSION"
fetch "https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_RELEASE}/cpython-${PYTHON_VERSION}%2B${PYTHON_RELEASE}-aarch64-apple-darwin-install_only_stripped.tar.gz" \
      "cpython-${PYTHON_VERSION}.tar.gz"
rm -rf "$VENDOR/python" && mkdir -p "$VENDOR/python"
tar -xzf "$CACHE/cpython-${PYTHON_VERSION}.tar.gz" -C "$VENDOR/python" --strip-components=1

fetch "https://github.com/cryptochrome/dovi_convert/releases/download/v${DOVI_CONVERT_VERSION}/dovi_convert.py" \
      "dovi_convert-${DOVI_CONVERT_VERSION}.py"
cp "$CACHE/dovi_convert-${DOVI_CONVERT_VERSION}.py" "$VENDOR/dovi_convert/dovi_convert.py"

# dovi_convert is GPLv3 — its own header says so — and the release asset is the
# single .py, so this comes from the repository as well.
fetch "https://raw.githubusercontent.com/cryptochrome/dovi_convert/main/LICENSE" "dovi_convert.LICENSE"
cp "$CACHE/dovi_convert.LICENSE" "$VENDOR/licenses/dovi_convert.LICENSE"
cp "$VENDOR/python/lib/python3.13/LICENSE.txt" "$VENDOR/licenses/python.LICENSE"

# The shebang upstream ships names an interpreter that will not exist on the
# target machine, and lib/convert.ts spawns this by bare name. Same wrapper the
# Dockerfile writes, for the same reason.
cat > "$BIN/dovi_convert" <<'WRAP'
#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
exec "$here/../python/bin/python3" "$here/../dovi_convert/dovi_convert.py" "$@"
WRAP
chmod +x "$BIN/dovi_convert"
ln -sf ../python/bin/python3 "$BIN/python3"

# --- signing ----------------------------------------------------------------
# On Apple Silicon the kernel will not execute an unsigned binary at all, which
# is a separate thing from Gatekeeper and applies on this machine as much as on
# anyone else's. Five of the six arrive signed by their publishers; dovi_tool
# does not, so it gets an ad-hoc signature. Re-signing the others would only
# throw away a real signature and replace it with a weaker one.
#
# The quarantine flag goes because these were downloaded. In the shipped bundle
# they are covered by the app's own signature instead.
say "signing"
for b in "$BIN/node" "$BIN/ffmpeg" "$BIN/dovi_tool" "$BIN/mkvmerge" "$BIN/mkvextract" \
         "$BIN/mediainfo" "$BIN/libs/libQt6Core.6.dylib" "$VENDOR/python/bin/python3.13"; do
  if codesign -v "$b" >/dev/null 2>&1; then
    echo "  already signed: $(basename "$b")"
  else
    echo "  ad-hoc signing: $(basename "$b")"
    codesign -s - --force "$b"
  fi
done
xattr -dr com.apple.quarantine "$BIN" "$VENDOR/python" "$VENDOR/dovi_convert" 2>/dev/null || true

say "done — $(du -sh "$BIN" | cut -f1) in bin, $(du -sh "$VENDOR/python" | cut -f1) in python"
echo "Verify with: ./scripts/vendor-check.sh"
