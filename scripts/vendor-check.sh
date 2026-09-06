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

printf '\n\033[1mDolby Vision round trip\033[0m\n'
# The conversion is the thing this app exists to do, and until it has been run
# there is no evidence the vendored tools can do it — every check above proves
# only that the binaries start. There is no Dolby Vision file to hand here and
# none can be committed, so one is built: dovi_tool generates an 8.1 RPU, the
# editor's MEL mode turns it into a profile 7 one, that is injected into an
# enhancement layer, and the layers are muxed into the BL+EL+RPU shape a disc
# rip actually has. MediaInfo is asked to confirm it, rather than trusting the
# construction.
#
# It is synthetic, and that is a real limit: it exercises the plumbing, not the
# metadata a real disc carries. A conversion of a film off the drive is still
# the better test. This one runs anywhere, in seconds, with no drive attached.

cat > gen.json <<'GENJSON'
{
  "cm_version": "V29",
  "profile": "8.1",
  "length": 48,
  "level6": {
    "max_display_mastering_luminance": 1000,
    "min_display_mastering_luminance": 1,
    "max_content_light_level": 1000,
    "max_frame_average_light_level": 400
  }
}
GENJSON
echo '{"mode": 1}' > edit.json

hdr() { # hdr <file> <field>
  mediainfo --Output=JSON "$1" | python3 -c '
import sys, json
t = [x for x in json.load(sys.stdin)["media"]["track"] if x["@type"] == "Video"][0]
print(t.get(sys.argv[1], "-"))
' "$2"
}

{
  dovi_tool generate -j gen.json -o rpu81.bin
  dovi_tool editor -i rpu81.bin -j edit.json -o rpu7.bin
  ffmpeg -nostdin -y -hide_banner -loglevel error -f lavfi -i "testsrc2=size=1280x720:rate=24:duration=2" \
    -c:v libx265 -pix_fmt yuv420p10le -x265-params "log-level=none:vbv-bufsize=0" -f hevc bl.hevc
  ffmpeg -nostdin -y -hide_banner -loglevel error -f lavfi -i "color=c=gray:size=1280x720:rate=24:duration=2" \
    -c:v libx265 -pix_fmt yuv420p10le -x265-params "log-level=none:vbv-bufsize=0" -f hevc el.hevc
  dovi_tool inject-rpu -i el.hevc --rpu-in rpu7.bin -o el-rpu.hevc
  dovi_tool mux --bl bl.hevc --el el-rpu.hevc -o p7.hevc
  mkvmerge -q -o p7.mkv p7.hevc
} >/dev/null 2>&1

case "$(hdr p7.mkv HDR_Format_Profile)/$(hdr p7.mkv HDR_Format_Settings)" in
  "dvhe.07/BL+EL+RPU") ok "built a profile 7 dual-layer file (MediaInfo: dvhe.07, BL+EL+RPU)" ;;
  *) bad "synthesized file is not profile 7: $(hdr p7.mkv HDR_Format_Profile) $(hdr p7.mkv HDR_Format_Settings)" ;;
esac

# The same three arguments lib/convert.ts spawns.
if dovi_convert convert p7.mkv --include-simple --backup >conv.log 2>&1; then
  case "$(hdr p7.mkv HDR_Format_Profile)/$(hdr p7.mkv HDR_Format_Settings)" in
    "dvhe.08/BL+RPU") ok "lib/convert.ts     profile 7 -> 8.1 converted (dvhe.08, BL+RPU)" ;;
    *) bad "converted, but the output is $(hdr p7.mkv HDR_Format_Profile) $(hdr p7.mkv HDR_Format_Settings)" ;;
  esac
  [ -f p7.dovi ] && ok "                   enhancement layer archived to p7.dovi" \
                 || bad "no .dovi archive — the conversion is not reversible"
else
  bad "dovi_convert convert failed: $(tail -3 conv.log | tr '\n' ' ')"
fi

# lib/convert.ts:35 — the archive is what makes this reversible once the
# original has been deleted, so restoring it is part of the claim.
rm -f p7.mkv.bak.dovi_convert
if dovi_convert restore p7.mkv >rest.log 2>&1 && [ -f p7.restored.mkv ]; then
  case "$(hdr p7.restored.mkv HDR_Format_Profile)" in
    "dvhe.07") ok "lib/convert.ts     restore put profile 7 back" ;;
    *) bad "restored to $(hdr p7.restored.mkv HDR_Format_Profile), not dvhe.07" ;;
  esac
else
  bad "dovi_convert restore failed: $(tail -3 rest.log | tr '\n' ' ')"
fi

printf '\n\033[1mAudio strip\033[0m\n'
{
  ffmpeg -nostdin -y -hide_banner -loglevel error -f lavfi -i "sine=frequency=440:duration=2" -c:a ac3 a1.mka
  ffmpeg -nostdin -y -hide_banner -loglevel error -f lavfi -i "sine=frequency=880:duration=2" -c:a ac3 a2.mka
  printf '1\n00:00:00,000 --> 00:00:02,000\nhi\n\n'      > s1.srt
  printf '1\n00:00:00,000 --> 00:00:02,000\nbonjour\n\n' > s2.srt
  mkvmerge -q -o multi.mkv p7.restored.mkv --language 0:en a1.mka --language 0:fr a2.mka \
           --language 0:en s1.srt --language 0:fr s2.srt
} >/dev/null 2>&1

# --gui-mode and a keep list, exactly as lib/audio-strip.ts builds them. The
# progress lines it parses are what --gui-mode is there for.
if mkvmerge --gui-mode --output stripped.mkv --audio-tracks 1 --subtitle-tracks 3 multi.mkv >strip.log 2>&1; then
  grep -q '#GUI#progress' strip.log && ok "lib/audio-strip.ts --gui-mode emits the progress lines it parses" \
                                    || bad "no #GUI#progress lines to parse"
  kept="$(mkvmerge -J stripped.mkv | python3 -c '
import sys, json
print(",".join(t["type"] for t in json.load(sys.stdin)["tracks"]))
')"
  [ "$kept" = "video,audio,subtitles" ] && ok "                   4 tracks dropped, 3 kept" \
                                        || bad "kept the wrong tracks: $kept"
  [ "$(hdr stripped.mkv HDR_Format)" = "Dolby Vision" ] && ok "                   Dolby Vision survived the strip" \
                                        || bad "the strip lost the Dolby Vision metadata"
else
  bad "mkvmerge strip failed: $(tail -3 strip.log | tr '\n' ' ')"
fi

printf '\n'
[ "$fail" = 0 ] && { printf '\033[32mAll checks passed.\033[0m\n\n'; exit 0; }
printf '\033[31mSome checks failed.\033[0m\n\n'; exit 1
SANDBOX

exec env -i HOME="$HOME" TMPDIR="$WORK" \
  PATH="$VENDOR/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  /bin/sh "$WORK/sandbox.sh" "$WORK" < /dev/null
