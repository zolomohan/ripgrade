#!/usr/bin/env bash
#
# Proves the vendored tools work with nothing else on PATH.
#
# `env -i` and a PATH of vendor/bin plus the four system directories is what a
# Finder-launched app actually gets — no Homebrew, no nvm, no login shell that
# quietly repaired the environment. Running this after ./scripts/vendor.sh is
# the difference between "the files are there" and "the app will work on a Mac
# that has never had a developer tool installed on it".
#
# It also exercises the three call sites for real, rather than checking for the
# files: mediainfo as lib/media.ts calls it, mkvmerge as lib/audio-strip.ts
# does, and the ffmpeg-into-dovi_tool pipe from lib/dovi.ts. The test file is
# generated here, so this needs no library and no drive attached.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Written to a file rather than piped into `sh -s`. A script on stdin is a
# script any command in it can eat: ffmpeg reads stdin for keyboard control
# unless told not to, and swallowed the next line of this file when it was fed
# that way. lib/dovi.ts passes `-nostdin` and lib/convert.ts spawns with
# `stdio: ["ignore", ...]` for exactly this reason — the harness should not be
# the one place that forgets.
cat > "$WORK/sandbox.sh" <<'SANDBOX'
set -eu
WORK="$1"; cd "$WORK"
fail=0
ok()   { printf '  \033[32mok\033[0m    %s\n' "$1"; }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; fail=1; }

printf '\n\033[1mEnvironment\033[0m\n'
[ -z "$(command -v brew || true)" ] && ok "no brew on PATH" || bad "brew is on PATH — this test proves nothing"
ok "mkvmerge resolves to $(command -v mkvmerge)"

printf '\n\033[1mEach tool runs\033[0m\n'
mkvmerge --version   >/dev/null 2>&1 && ok "mkvmerge   $(mkvmerge --version | head -1)"        || bad "mkvmerge"
mkvextract --version >/dev/null 2>&1 && ok "mkvextract $(mkvextract --version | head -1)"      || bad "mkvextract"
mediainfo --version  >/dev/null 2>&1 && ok "mediainfo  $(mediainfo --version 2>&1 | tail -1)"  || bad "mediainfo"
dovi_tool --version  >/dev/null 2>&1 && ok "dovi_tool  $(dovi_tool --version)"                 || bad "dovi_tool"
ffmpeg -version      >/dev/null 2>&1 && ok "ffmpeg     $(ffmpeg -version 2>/dev/null | head -1 | cut -d' ' -f1-3)" || bad "ffmpeg"
python3 -c 'pass'    >/dev/null 2>&1 && ok "python3    $(python3 -c 'import sys;print(sys.version.split()[0])')"   || bad "python3"

printf '\n\033[1mdovi_convert dependency check\033[0m\n'
# It refuses to do anything until mkvmerge, mkvextract, dovi_tool, mediainfo and
# ffmpeg are all on PATH, so reaching "unknown command" means all five resolved.
out="$(dovi_convert --version 2>&1 || true)"
case "$out" in
  *"Missing dependencies"*) bad "dovi_convert: $(printf '%s' "$out" | head -2 | tr '\n' ' ')" ;;
  *) ok "dovi_convert: all five dependencies resolved" ;;
esac

printf '\n\033[1mReal pipelines\033[0m\n'
ffmpeg -nostdin -y -hide_banner -loglevel error -f lavfi -i testsrc=size=640x360:rate=24:duration=2 \
  -c:v libx265 -x265-params log-level=none -pix_fmt yuv420p10le test.mkv 2>/dev/null \
  && ok "generated a 10-bit HEVC test file" || bad "could not generate a test file"

mediainfo --Output=JSON test.mkv | python3 -c '
import sys, json
json.load(sys.stdin)["media"]["track"]
' 2>/dev/null && ok "lib/media.ts       mediainfo --Output=JSON parses" || bad "mediainfo JSON"

mkvmerge -J test.mkv | python3 -c '
import sys, json
assert json.load(sys.stdin)["tracks"][0]["codec"]
' 2>/dev/null && ok "lib/audio-strip.ts mkvmerge -J parses" || bad "mkvmerge -J"

# The pipe itself is what is under test. A file with no Dolby Vision in it makes
# dovi_tool say so, which is the correct answer and proves both ends ran.
piped="$(ffmpeg -nostdin -loglevel error -i test.mkv -map 0:v:0 -c copy -f hevc - \
         | dovi_tool extract-rpu -o rpu.bin - 2>&1 || true)"
case "$piped" in
  *"No RPU was found"*) ok "lib/dovi.ts        ffmpeg | dovi_tool pipe runs end to end" ;;
  *) bad "ffmpeg | dovi_tool: $piped" ;;
esac

printf '\n'
[ "$fail" = 0 ] && { printf '\033[32mAll checks passed.\033[0m\n\n'; exit 0; }
printf '\033[31mSome checks failed.\033[0m\n\n'; exit 1
SANDBOX

exec env -i HOME="$HOME" TMPDIR="$WORK" \
  PATH="$VENDOR/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  /bin/sh "$WORK/sandbox.sh" "$WORK" < /dev/null
