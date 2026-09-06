import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The six tools the macOS app carries, and the licences that come with them.
 *
 * Only the app needs this. A container installs mediainfo, ffmpeg and
 * mkvtoolnix from Debian's archive and curls the other two at build time, so it
 * redistributes nothing and owes nobody a notice. `Ripgrade.app` ships all six
 * inside itself, which is redistribution, and two of them are GPL: the bundle
 * has to carry their licence texts and an offer of source. That is what this is
 * for. See docs/TauriPort.md.
 *
 * The versions are the pins in scripts/vendor.sh, restated rather than read,
 * because a notice that quietly described a different build than the one it
 * shipped in would be worse than no notice.
 */
export type BundledTool = {
  name: string;
  version: string;
  /** What it does here, in a line. */
  role: string;
  licence: string;
  /** Where the source is, which is the whole of the obligation for the GPL two. */
  source: string;
  /** The file scripts/vendor.sh puts in `licenses/`. */
  file: string;
};

export const BUNDLED_TOOLS: BundledTool[] = [
  {
    name: "MediaInfo",
    version: "26.05",
    role: "Reads every file in the library. It is what grades a film.",
    licence: "BSD-2-Clause",
    source: "https://github.com/MediaArea/MediaInfo",
    file: "mediainfo-License.html",
  },
  {
    name: "MKVToolNix",
    version: "99.0",
    role: "mkvmerge and mkvextract: the audio strip, and half of a conversion.",
    licence: "GPL-2.0",
    source: "https://gitlab.com/mbunkus/mkvtoolnix",
    file: "mkvtoolnix-COPYING.txt",
  },
  {
    name: "FFmpeg",
    version: "6.0",
    role: "Demuxes the HEVC stream. Nothing here re-encodes anything.",
    licence: "GPL-2.0-or-later",
    source: "https://github.com/FFmpeg/FFmpeg",
    file: "ffmpeg.LICENSE",
  },
  {
    name: "dovi_tool",
    version: "2.3.3",
    role: "Reads and rewrites the Dolby Vision RPU.",
    licence: "MIT",
    source: "https://github.com/quietvoid/dovi_tool",
    file: "dovi_tool.LICENSE",
  },
  {
    name: "dovi_convert",
    version: "8.2.0",
    role: "Drives the Profile 7 to 8.1 conversion, and the restore back.",
    licence: "GPL-3.0",
    source: "https://github.com/cryptochrome/dovi_convert",
    file: "dovi_convert.LICENSE",
  },
  {
    name: "Python",
    version: "3.13.15",
    role: "Runs dovi_convert, which is one Python file.",
    licence: "PSF-2.0",
    source: "https://github.com/astral-sh/python-build-standalone",
    file: "python.LICENSE",
  },
  {
    name: "Node.js",
    version: "24.11.1",
    role: "Runs Ripgrade itself.",
    licence: "MIT",
    source: "https://github.com/nodejs/node",
    file: "node.LICENSE",
  },
];

/**
 * Where the texts are.
 *
 * Beside the server inside the bundle, and under `vendor/` when this is run
 * from the project — the same shape as everything else here, and set by the
 * host rather than guessed at for the same reason `RIPGRADE_DATA_DIR` is.
 */
const LICENCE_DIR =
  process.env.RIPGRADE_LICENSES_DIR ??
  path.join(/*turbopackIgnore: true*/ process.cwd(), "vendor", "licenses");

/**
 * One licence, as text.
 *
 * MediaInfo's is HTML, being the file MediaArea ships; the tags are stripped
 * rather than rendered, because this is a notice to be read and not a document
 * to be styled, and the alternative is putting somebody else's markup into the
 * page.
 */
export async function readLicence(tool: BundledTool): Promise<string> {
  try {
    const raw = await readFile(path.join(LICENCE_DIR, tool.file), "utf8");
    if (!tool.file.endsWith(".html")) return raw;
    return raw
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h\d|li)>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    // Missing rather than unreadable, in practice: a dev tree where
    // scripts/vendor.sh has not been run. The row still names the licence and
    // links to the source, which is the part that matters.
    return "";
  }
}
