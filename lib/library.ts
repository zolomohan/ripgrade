import "server-only";

import path from "node:path";

import { db } from "./db";
import {
  derive,
  duplicateKey,
  parseEpisode,
  titleKey,
  type Derived,
  type TmdbFacts,
} from "./derive";
import { getDiscs } from "./disc";
import { getSeasonDiscs } from "./tv-disc";
import { getDoviScans } from "./dovi";
import { getMatches, getTmdbMovies } from "./enrich";
import { decodeMovieId } from "./routes";
import { getTriage } from "./triage";
import { versionRows } from "./versions";
import { placeVersions, type VersionPlace } from "./versions-plan";

export { isListed, listed } from "./versions-plan";

type ProbeRow = { path: string; size: number; mediainfo: string | null };

/**
 * Re-runs every heuristic over the stored MediaInfo output. Touches no disk and
 * no external tools, so it is cheap to call after any change to `derive.ts`.
 */
export function deriveAll(): number {
  const rows = db
    .prepare(
      "SELECT path, size, mediainfo FROM probes WHERE mediainfo IS NOT NULL",
    )
    .all() as ProbeRow[];

  const matches = getMatches();
  const tmdbMovies = getTmdbMovies();
  const discs = getDiscs();
  const seasonDiscs = getSeasonDiscs();
  const doviScans = getDoviScans();

  /**
   * The set an episode was released as, found without needing the show list —
   * which is itself built from these rows, so it cannot exist yet. The show key
   * and season number come straight off the filename, the same two facts
   * `getShows` groups by.
   */
  const seasonDiscFor = (filePath: string) => {
    const segments = filePath.split("/");
    const episode = parseEpisode(segments[segments.length - 1] ?? "", segments);
    return episode
      ? seasonDiscs.get(`${titleKey(episode.showTitle)}:${episode.season}`)
      : undefined;
  };

  const factsFor = (path: string): TmdbFacts | undefined => {
    const match = matches.get(path);
    if (!match?.tmdbId) return undefined;

    const movie = tmdbMovies.get(match.tmdbId);
    if (!movie) return undefined;

    return {
      id: movie.id,
      title: movie.title,
      year: movie.release_date
        ? Number(movie.release_date.slice(0, 4))
        : undefined,
      runtimeMinutes: movie.runtime ?? undefined,
      imdbId: movie.imdb_id ?? undefined,
      collection: movie.belongs_to_collection?.name,
      collectionId: movie.belongs_to_collection?.id,
      genres: movie.genres?.map((g) => g.name),
      posterPath: movie.poster_path ?? undefined,
      backdropPath: movie.backdrop_path ?? undefined,
      overview: movie.overview,
      // Straight off the record already cached, so every film has this after
      // one re-derive — no second pass over the API to learn what TMDb told us
      // the first time.
      originalLanguage: movie.original_language,
      // A manual correction is authoritative; otherwise trust the match method.
      confidence: match.manual
        ? "high"
        : (match.confidence as "high" | "medium" | "low"),
    };
  };

  const now = Date.now();
  const upsert = db.prepare(`
    INSERT INTO movies (path, first_seen, last_seen, present, derived)
    VALUES (@path, @now, @now, 1, @derived)
    ON CONFLICT(path) DO UPDATE SET
      last_seen = @now,
      present = 1,
      derived = excluded.derived
  `);

  const write = db.transaction((items: ProbeRow[]) => {
    for (const row of items) {
      const facts = factsFor(row.path);
      // Disc data is keyed by film, so it only applies once a film is matched;
      // an episode's comes from its season instead.
      const disc =
        seasonDiscFor(row.path) ?? (facts ? discs.get(facts.id) : undefined);

      const derived = derive(
        row.path,
        row.size,
        JSON.parse(row.mediainfo!),
        facts,
        disc?.best
          ? {
              uhdExists: disc.uhdExists,
              best: { ...disc.best, audioTracks: disc.best.audio },
            }
          : disc && { uhdExists: disc.uhdExists },
        doviScans.get(row.path),
      );
      upsert.run({ path: row.path, now, derived: JSON.stringify(derived) });
    }
    // Anything not refreshed in this pass no longer has a probe behind it.
    db.prepare("UPDATE movies SET present = 0 WHERE last_seen < ?").run(now);
  });

  write(rows);
  return rows.length;
}

/**
 * Artwork is a filesystem fact rather than a property of the media, so it is
 * joined on at read time instead of being baked into the derived payload.
 */
export type LibraryItem = Derived & {
  poster?: string;
  fanart?: string;
  /** Title treatment, when one has been downloaded or was already there. */
  logo?: string;
  /**
   * The TMDb path behind each image, where one is known — what the pages fall
   * back to when the drive is unplugged and the local file cannot be read.
   */
  art: { poster?: string; fanart?: string; logo?: string };
  /**
   * When the folder's artwork was last read from disk. The images above keep
   * their names when they are replaced, so this is what tells a browser holding
   * the old `poster.jpg` that it is looking at a different picture now.
   */
  artAt?: number;
  /** You have looked at this one and accepted it as-is, issues and all. */
  acknowledged: boolean;
  /**
   * Your answer to "is this an extended cut?", where you have given one.
   * Undefined is a question not yet put to you — which is what the film page
   * asks on, so it must stay distinct from a plain "no".
   */
  extendedCut?: boolean;
  /**
   * When the file first appeared in the library. Every row inserted by one
   * `deriveAll` pass carries the same timestamp, so films added by the same
   * scan share this value exactly — which is what "added in the last scan"
   * means without needing a scan history table.
   */
  addedAt: number;
  /**
   * Where this file sits among its film's versions, if you kept it as one.
   * A version behind the main copy carries `listedAs`, and the shelves leave
   * it off — see `listed`.
   */
  version?: VersionPlace;
};

/**
 * Every file in the library — versions included. Anything that draws films as
 * a list wants `listed(...)` of this: a film kept twice as versions is two
 * files here, because every job that works on files has to see both, and one
 * film on a shelf.
 */
export function getLibrary(): LibraryItem[] {
  return withVersions(readLibrary());
}

/**
 * Marks each file kept as a version with its place among them.
 *
 * Grouped the way duplicates are, and only where a group has a row at all —
 * a library with no versions in it pays for one empty read and nothing else.
 */
function withVersions(items: LibraryItem[]): LibraryItem[] {
  const rows = versionRows();
  if (rows.size === 0) return items;

  const keys = new Set(
    items.filter((item) => rows.has(item.path)).map(duplicateKey),
  );
  const groups = new Map<string, LibraryItem[]>();
  for (const item of items) {
    const key = duplicateKey(item);
    if (!keys.has(key)) continue;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const placed = placeVersions(
    [...groups.values()].map((group) =>
      group.map((item) => ({ path: item.path, score: item.scores.overall })),
    ),
    rows,
  );
  return items.map((item) => {
    const version = placed.get(item.path);
    return version ? { ...item, version } : item;
  });
}

function readLibrary(): LibraryItem[] {
  const rows = db
    .prepare(
      "SELECT derived, first_seen FROM movies WHERE present = 1 ORDER BY path",
    )
    .all() as { derived: string; first_seen: number }[];

  const artRows = db
    .prepare(
      "SELECT dir, poster, fanart, logo, poster_src, fanart_src, logo_src, found_at FROM artwork",
    )
    .all() as {
    dir: string;
    poster: string | null;
    fanart: string | null;
    logo: string | null;
    poster_src: string | null;
    fanart_src: string | null;
    logo_src: string | null;
    found_at: number;
  }[];
  const art = new Map(artRows.map((a) => [a.dir, a]));
  const triage = getTriage();

  const parsed = rows.map((r) => JSON.parse(r.derived) as Derived);

  /**
   * The original language of every matched film, for rows written before that
   * field existed.
   *
   * A derived row is a snapshot, and adding a field to it normally means waiting
   * for the next derive pass. That is fine for a fact nothing acts on yet — but
   * this one decides which files the audio queue will touch, and a queue that
   * silently holds nothing until somebody happens to rescan is indistinguishable
   * from a broken one. The answer is already in the cache the derive reads, so
   * it is read from there directly: one query, extracting one string per film in
   * SQLite rather than parsing a thousand full records here, and only when
   * something is actually missing it.
   */
  const stale = parsed.some(
    (d) => d.tmdb && d.tmdb.originalLanguage === undefined,
  );
  const languages = stale
    ? new Map(
        (
          db
            .prepare(
              "SELECT tmdb_id, json_extract(json, '$.original_language') AS lang FROM tmdb_movies",
            )
            .all() as { tmdb_id: number; lang: string | null }[]
        ).map((row) => [row.tmdb_id, row.lang ?? undefined]),
      )
    : undefined;

  return rows.map((r, i) => {
    const derived = parsed[i];
    const found = art.get(path.dirname(derived.path));
    const decided = triage.get(derived.path);
    return {
      ...derived,
      tmdb:
        derived.tmdb && derived.tmdb.originalLanguage === undefined
          ? {
              ...derived.tmdb,
              originalLanguage: languages?.get(derived.tmdb.id),
            }
          : derived.tmdb,
      poster: found?.poster ?? undefined,
      fanart: found?.fanart ?? undefined,
      logo: found?.logo ?? undefined,
      // Where each came from, so a page still has something to show when the
      // drive holding the file is not connected.
      art: {
        poster: found?.poster_src ?? derived.tmdb?.posterPath,
        fanart: found?.fanart_src ?? derived.tmdb?.backdropPath,
        logo: found?.logo_src ?? undefined,
      },
      artAt: found?.found_at,
      acknowledged: decided?.acknowledged ?? false,
      extendedCut: decided?.extendedCut,
      // Saying yes is what marks the film, so the edition it implies is filled
      // in here — after the filename, which is the more specific answer of the
      // two. A file already named "Directors Cut" keeps that name.
      edition:
        derived.edition ??
        (decided?.extendedCut ? "Extended Cut" : undefined),
      addedAt: r.first_seen,
    };
  });
}

/**
 * A file as a shelf needs it, which is a good deal less than a file.
 *
 * `LibraryItem` is written for the film's own page, where every fact about the
 * copy is on screen at once: why it scored what it did, line by line; every
 * subtitle track in the container; the sentences behind the verdict. A shelf
 * draws a poster, a title, a year and a number, and filters on a handful of
 * booleans — and it is handed four hundred of them at once.
 *
 * Handed the whole thing, `/library` serialised 2.7 MB into the page. Two
 * thirds of that was four fields no shelf reads: `breakdown` alone was a third
 * of it, sixteen scored lines per file each carrying a label, a detail
 * sentence and a spec, for a shelf that shows the total. The browser paid for
 * all of it — decompressing, parsing and building React elements — on the
 * click that asked for the page, which is what made the sidebar feel dead.
 *
 * An `Omit` rather than a hand-written type so this cannot drift from what it
 * is a projection of, and so that the compiler is what proves the claim above:
 * a shelf that starts reading one of these fields stops compiling, rather than
 * quietly putting the megabyte back.
 *
 * `issues` was on this list until the compiler said otherwise — the shelf reads
 * it for the state dot on a tile and for the "needs attention" filter. It is
 * under two per cent of the payload and it stays, which is the whole reason to
 * write this as a type the build checks rather than a list somebody maintains.
 */
export type ShelfItem = Omit<
  LibraryItem,
  "breakdown" | "subtitles" | "reasons"
>;

/**
 * The projection, done by destructuring so that a field added to `Derived`
 * arrives on the shelf by default. Dropping something is the deliberate act,
 * which is the right way round: a new field is far more likely to be a small
 * fact a shelf might want than another sixteen-line breakdown.
 */
export function forShelf(item: LibraryItem): ShelfItem {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  const { breakdown, subtitles, reasons, ...rest } = item;
  /* eslint-enable @typescript-eslint/no-unused-vars */
  return rest;
}

/** The films. Everything movie-shaped in this app means this, not every file. */
export function getMovies(): LibraryItem[] {
  return getLibrary().filter((m) => m.kind === "movie");
}

/** The episodes, ungrouped — `lib/shows.ts` is what turns them into shows. */
export function getEpisodes(): LibraryItem[] {
  return getLibrary().filter((m) => m.kind === "episode");
}

export function getMovie(id: string): LibraryItem | undefined {
  let target: string;
  try {
    target = decodeMovieId(id);
  } catch {
    return undefined;
  }
  return getLibrary().find((m) => m.path === target);
}

/** The grouping key a film belongs to — also its compare-page route id. */
export const groupKeyOf = (item: Derived) => titleKey(item.title, item.year);

/** One duplicate group by its key, best copy first. Undefined if it is gone. */
/**
 * Every copy under a grouping key, best first — one copy included. A single
 * copy is not a duplicate, but the compare page is still the place its full
 * attribute table lives, and the second column appears by itself the moment
 * a replacement lands and is scanned.
 */
export function findDuplicateGroup(key: string): LibraryItem[] | undefined {
  const copies = getLibrary()
    .filter((item) => duplicateKey(item) === key)
    .sort((a, b) => b.scores.overall - a.scores.overall);
  return copies.length > 0 ? copies : undefined;
}

/** Films appearing more than once, keyed by title + year. */
export function duplicateGroups<T extends Derived>(items: T[]): T[][] {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const key = duplicateKey(item);
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }

  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => [...g].sort((a, b) => b.scores.overall - a.scores.overall));
}
