import "server-only";

import { readFile, writeFile } from "node:fs/promises";

import { getMatches, getTmdbMovies } from "./enrich";
import { isOurNfo, nfoPathFor, renderNfo } from "./infuse-nfo";

export type InfusePass = {
  /** Sidecars created or brought up to date. */
  written: number;
  /** Already saying what TMDb says. */
  unchanged: number;
  /** A sidecar somebody else wrote, left alone. */
  foreign: number;
  /** Could not be read or written — a drive away, a read-only folder. */
  failed: number;
};

/**
 * Writes the Infuse sidecar beside each of these films, from the TMDb record
 * its match points at.
 *
 * Asked after anything that can change what a film is matched to or what TMDb
 * says about it: every scan, a single film's rescan, and a match fixed by hand.
 * Unmatched films are passed over — a sidecar with nothing in it would only
 * stop Infuse looking the film up for itself.
 *
 * Never creates a folder. A drive that is not plugged in has no folder for the
 * file to land in, and the write failing is the correct answer to that; making
 * the path would leave a stub of the library on the internal disk where the
 * volume is mounted.
 */
export async function writeInfuseMetadata(
  videoPaths: string[],
): Promise<InfusePass> {
  const pass: InfusePass = { written: 0, unchanged: 0, foreign: 0, failed: 0 };
  if (videoPaths.length === 0) return pass;

  const matches = getMatches();
  const records = getTmdbMovies();

  for (const videoPath of videoPaths) {
    const tmdbId = matches.get(videoPath)?.tmdbId;
    const film = tmdbId ? records.get(tmdbId) : undefined;
    if (!film) continue;

    const target = nfoPathFor(videoPath);
    const next = renderNfo(film);

    let existing: string | undefined;
    try {
      existing = await readFile(target, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        pass.failed += 1;
        continue;
      }
    }

    if (existing !== undefined && !isOurNfo(existing)) {
      pass.foreign += 1;
      continue;
    }
    if (existing === next) {
      pass.unchanged += 1;
      continue;
    }

    try {
      await writeFile(target, next);
      pass.written += 1;
    } catch {
      // One folder refusing should not stop the rest of the pass.
      pass.failed += 1;
    }
  }

  return pass;
}
