import "server-only";

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import {
  copyFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

import { DATA_DIR } from "./data-dir";
import { db } from "./db";
import { notifyJobs } from "./job-events";
import { ended, recordRun } from "./job-history";

/**
 * Artwork, cached on the internal disk.
 *
 * The library's artwork lives beside the films on an external drive, so before
 * this every grid tile was a full-resolution poster read off a spinning disk —
 * and with the drive unplugged, off nothing at all. A copy made once and kept
 * under `data/` makes the shelf fast from then on, and keeps showing *your*
 * chosen artwork when the drive is away rather than falling back to whatever
 * TMDb serves.
 *
 * Two ways of copying, and the difference is what the picture is for. Anything
 * drawn small — a tile, a poster, a title treatment — is downscaled, because a
 * shelf asks for a hundred at once and none of them is inspected. A backdrop is
 * copied as it stands: it is drawn across the whole window, so there is no size
 * to save that is not size the eye gets back. See `THUMB_WIDTHS` and
 * `getFullArt`.
 *
 * The cache key is the source path hashed, which kind of copy it is, and the
 * source file's mtime — replace a poster and the next request regenerates; the
 * stale versions for that path and kind are removed as the new one lands.
 * Nothing here is precious: the whole directory can be deleted and it refills
 * itself.
 */

/**
 * Never hold the drive open.
 *
 * libvips reads a source image by memory-mapping it, and its operation cache
 * keeps that mapping alive after the call returns — a mapped file counts as in
 * use, so macOS refuses to eject the drive it lives on. The cache is a plain
 * LRU with no expiry: entries leave only when later work pushes them out, or
 * when the process ends. An idle server is therefore the worst case, and the
 * rebuild below is the very worst of it — the last posters it touches have
 * nothing behind them to do the pushing, so they stay mapped indefinitely.
 * That is the button you press *before* unplugging the drive.
 *
 * Turning it off costs nothing worth having. Every job here is a distinct
 * source × size, so there is little for an operation cache to hit, and each
 * result is already kept as a file — the second ask for a thumbnail never
 * reaches sharp at all. Measured over a rebuild-shaped run, on and off are
 * indistinguishable inside the run-to-run noise.
 */
sharp.cache(false);

/**
 * One libvips thread per resize, rather than one per core per resize.
 *
 * Sharp's default gives every operation as many threads as the machine has
 * cores, which is right when operations arrive one at a time. They do not here
 * — a cold shelf asks for a hundred at once, and the gate below still lets
 * three run together — so the default would put two dozen compute threads on
 * an eight-core machine and spend the difference on contention. Held at one
 * each, how many run at once is the gate's to say, and this is the unit it
 * deals in.
 */
sharp.concurrency(1);

/**
 * The widths that may be asked for, so a malformed query cannot fill the
 * cache with one file per pixel. Chosen at roughly 2× the largest size each
 * bucket is drawn at, which is what a retina screen actually samples.
 *
 * A backdrop is not one of them, and was: 1920 sat here as a cap rather than a
 * doubling, and behind it every hero in the app was a re-encode. That is the
 * one picture drawn at the size of the window, so it is also the one where a
 * re-encode's damage is drawn at the size of the window — banding across a
 * night sky, mush in the gradient the title sits over, and all of it at arm's
 * length rather than in a 40mm tile. Saving a megabyte on the single image a
 * page is mostly made of is the wrong trade. `getFullArt` below is the other
 * one: the file itself, copied to the internal disk and served from there.
 */
export const THUMB_WIDTHS = new Set([160, 640, 1280]);

const CACHE_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, "thumbs");
mkdirSync(CACHE_DIR, { recursive: true });

const hashOf = (filePath: string) =>
  createHash("sha1").update(filePath).digest("hex");

/**
 * One cached file per source × kind, with a freshness stamp in the name.
 *
 * Two kinds of stamp, and which one is used decides whether serving a poster
 * touches the external drive at all.
 *
 * `v` is the artwork row's `found_at` — when the folder was last read — and it
 * arrives on the request as `?v=`, because it is already what tells a browser
 * its copy of `poster.jpeg` is a different picture now. The app has it in hand
 * before it looks at anything, so a file already made under that stamp is
 * served off the internal disk without the drive being consulted.
 *
 * `m` is the source file's own mtime, for a request that carries no version.
 * It is correct and it is expensive: the mtime can only be had by asking the
 * drive, which is the whole problem — see `cached`.
 *
 * Prefixed so the two cannot be confused for one another. Both are epoch
 * milliseconds and a bare number could plausibly be either, which would mean
 * serving a file that is current by one reckoning and stale by the other.
 *
 * `part` is what the source was turned into — a width, or `full` for a
 * backdrop kept as it is. It is also the prefix a sweep works in, so replacing
 * a picture never has one kind evicting another's copy of it.
 */
const cacheName = (
  hash: string,
  part: string,
  stamp: { kind: "v" | "m"; at: number },
  ext: string,
) => `${hash}-${part}-${stamp.kind}${Math.floor(stamp.at)}${ext}`;

/**
 * What a cached file is made of: the name it takes, and how it is written.
 *
 * Two of them, because there are two honest answers to "keep a copy of this on
 * the fast disk". A poster is asked for at a fraction of its size a hundred at
 * a time, so it is resized. A backdrop is asked for whole, once, and drawn
 * across the window — so the copy is the file.
 */
type Recipe = {
  /** Its place in a cache name, and the prefix its sweep works in. */
  part: string;
  /** The extension the cached file carries, which is also what it is served as. */
  ext: string;
  /**
   * Writes the cached file, from the source, at the given path.
   *
   * The source is a path on the drive for everything that goes through
   * `cached`, and the bytes themselves for `cacheAhead` — a picture accepted
   * for a folder that is not plugged in, which has to reach the cache before
   * it can reach the file it will be served under.
   */
  write: (source: string | Buffer, target: string) => Promise<unknown>;
};

const resized = (width: number): Recipe => ({
  part: `w${width}`,
  ext: ".webp",
  write: async (source, target) => {
    // `rotate()` bakes in any EXIF orientation, which the <img> tag would
    // otherwise apply twice.
    const image = sharp(source).rotate();

    /*
     * A logo is a cut-out, and it is read as an edge rather than as a picture.
     * Lossy compression puts its error where the contrast is, which on a title
     * treatment is the whole of the lettering — so the one kind of artwork
     * with transparency in it is also the one where 82 shows.
     */
    const { hasAlpha } = await image.metadata();

    await image
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: hasAlpha ? 92 : 82 })
      .toFile(target);
  },
});

/**
 * The picture unchanged, byte for byte.
 *
 * The extension comes off the source because it is what the route serves the
 * file as, and a JPEG under a `.webp` name is a picture no browser draws. The
 * gain here is not size — there is none — it is that the hero of a page is on
 * the internal disk, so the page draws with the drive asleep or unplugged,
 * which is the whole reason this cache exists.
 */
const verbatim = (source: string): Recipe => ({
  part: "full",
  ext: path.extname(source).toLowerCase(),
  write: (from, target) =>
    typeof from === "string" ? copyFile(from, target) : writeFile(target, from),
});

/**
 * How many cached files may be made at once, however many are asked for.
 *
 * Making one is a full-size read of a file on the external drive, and a shelf
 * that has never been browsed asks for a hundred in the same breath.
 * Unthrottled, all hundred start: they contend for libvips threads, and — the
 * part that is easy to miss — they occupy libuv's file thread pool, which is
 * four threads and is the same pool every other read in the process waits on.
 * The page you asked for is then slow because of its own pictures, and the
 * page you ask for next is slow because of the page before it.
 *
 * Three, the number the rebuild pass had already settled on, and now the same
 * three: both routes generate through this gate, so a rebuild running while
 * you browse cannot put twice the load on one drive.
 */
const GENERATE_CONCURRENCY = 3;

type ThumbGate = {
  /** Generations under way, by the file each is making. */
  inFlight: Map<string, Promise<string | null>>;
  active: number;
  waiting: (() => void)[];
};

/** On globalThis for the reason the job is: this module can exist twice. */
const globalForGate = globalThis as unknown as { medlibThumbGate?: ThumbGate };

const gate = (): ThumbGate =>
  (globalForGate.medlibThumbGate ??= {
    inFlight: new Map(),
    active: 0,
    waiting: [],
  });

/**
 * Runs `work` when there is room, and hands its place straight to whoever is
 * next rather than releasing it into the open. Released, a caller arriving in
 * the same tick could take the slot ahead of something already queued — which
 * is how a limit of three becomes a limit of three most of the time.
 */
async function admitted<T>(work: () => Promise<T>): Promise<T> {
  const g = gate();
  if (g.active >= GENERATE_CONCURRENCY) {
    await new Promise<void>((go) => g.waiting.push(go));
  } else {
    g.active += 1;
  }

  try {
    return await work();
  } finally {
    const next = g.waiting.shift();
    if (next) next();
    else g.active -= 1;
  }
}

/**
 * Makes one cached file, and makes it once.
 *
 * A page draws the same poster in two places often enough to matter, and a
 * browser asks for both in the same moment. Without this, each ask is its own
 * read of the same file, writing the same bytes to the same path — work
 * doubled to produce a file that already had an author.
 */
function generate(
  recipe: Recipe,
  source: string,
  target: string,
  prefix: string,
): Promise<string | null> {
  const g = gate();
  const already = g.inFlight.get(target);
  if (already) return already;

  const work = admitted(() => write(recipe, source, target, prefix)).finally(
    () => {
      g.inFlight.delete(target);
    },
  );
  g.inFlight.set(target, work);
  return work;
}

/** The write itself, once the gate has said when. */
async function write(
  recipe: Recipe,
  source: string | Buffer,
  target: string,
  prefix: string,
): Promise<string | null> {
  try {
    // Written beside its final name and renamed into place, so a request that
    // arrives mid-write never reads half an image.
    const tmp = `${target}.${process.pid}.tmp`;
    await recipe.write(source, tmp);
    await rename(tmp, target);
  } catch {
    // Unreadable or unsupported image — let the caller serve the original.
    return null;
  }

  // The poster changed, so every file made from its previous versions is now
  // unreachable by name. Swept here, where the replacement just landed.
  void sweepStale(prefix, path.basename(target));

  return target;
}

/**
 * The cached file for a source image, generating it on first ask.
 *
 * Returns the path of a file that is current with the source — or, when the
 * source cannot be read at all (the drive is unplugged), whatever cached copy
 * exists from when it could. `null` means there is nothing to serve and the
 * caller should fall back to the original.
 *
 * `version` is what keeps a hit off the drive, and it is the point of the
 * whole arrangement. Without it this had to stat the original before it could
 * so much as name the file it wanted, because the mtime it stats for is half
 * of that name — so every poster on a shelf woke a sleeping disk to be told
 * something the internal disk already knew.
 *
 * That is not a slow request; it is a stalled application. macOS spins an idle
 * disk down after ten minutes, a shelf asks for a hundred images at once, and
 * `stat` runs on libuv's thread pool — four threads by default. A hundred
 * blocked stats behind four threads is every other file operation in the
 * process queued behind a drive that is still getting up to speed, page
 * navigations included. The server is doing nothing and answering nothing.
 *
 * So a request that knows its version asks the internal disk first and stops
 * there when the answer is yes. The drive is touched only to make a file that
 * does not exist yet, which is work that has to read the original anyway.
 */
async function cached(
  source: string,
  recipe: Recipe,
  /**
   * The artwork row's `found_at`, from the request's own `?v=`. Absent for a
   * caller that does not know it, which falls back to the mtime and pays the
   * drive for it.
   */
  version?: number,
): Promise<string | null> {
  const hash = hashOf(source);
  const prefix = `${hash}-${recipe.part}-`;

  // The fast path, and the common one: a shelf being browsed a second time,
  // a library that no scan has touched since. Nothing below here runs.
  if (version) {
    const versioned = path.join(
      CACHE_DIR,
      cacheName(hash, recipe.part, { kind: "v", at: version }, recipe.ext),
    );
    try {
      await stat(versioned);
      return versioned;
    } catch {
      // Not made yet, or made before this folder was last read. Either way the
      // original has to be opened, so the drive is unavoidable from here.
    }
  }

  let mtimeMs: number;
  try {
    mtimeMs = (await stat(source)).mtimeMs;
  } catch {
    // The drive is not there. A stale copy of your own artwork beats the
    // remote fallback, and far beats an empty frame.
    return findExisting(prefix);
  }

  const stamp = version
    ? ({ kind: "v", at: version } as const)
    : ({ kind: "m", at: mtimeMs } as const);

  const target = path.join(
    CACHE_DIR,
    cacheName(hash, recipe.part, stamp, recipe.ext),
  );
  try {
    await stat(target);
    return target;
  } catch {
    // Not cached yet — fall through to generate.
  }

  return generate(recipe, source, target, prefix);
}

/** A downscaled copy at one of `THUMB_WIDTHS`, for tiles, posters and logos. */
export const getThumb = (source: string, width: number, version?: number) =>
  cached(source, resized(width), version);

/**
 * The picture itself, on the internal disk — what a hero is served from.
 *
 * Same cache and same freshness rules as a thumbnail, and the same reason for
 * existing: the file is on a drive that may be asleep or absent, and a page
 * should not depend on it to draw. What is different is that nothing is done
 * to the picture on the way through, because there is nothing to be gained by
 * doing it — a backdrop is drawn full-width, and every artefact would be too.
 */
export const getFullArt = (source: string, version?: number) =>
  cached(source, verbatim(source), version);

/**
 * Caches a picture for a file that is not on the drive yet.
 *
 * Artwork chosen while its drive is unplugged is held on the internal disk
 * until the drive comes back — see lib/held-artwork.ts — but it is addressed
 * from the first moment by the name it will have on the drive, so that nothing
 * downstream has to learn a second one. That leaves exactly one problem: `?p=`
 * then names a file that is not there, and every read of it would fail until
 * the drive returned.
 *
 * So the cache is written before anything asks for it, at every size the route
 * serves — the three widths and the picture whole, which is the whole
 * vocabulary of `?w=`. A request carrying the version stamp finds its file and
 * stops, which is the fast path this cache exists for; one without a version
 * stats the absent original, fails, and `findExisting` lands on the same
 * files.
 *
 * Four small encodes from memory, and no drive is touched by any of them.
 */
export async function cacheAhead(
  source: string,
  /** The artwork row's `found_at`, which is what `?v=` will carry. */
  version: number,
  bytes: Buffer,
): Promise<void> {
  const hash = hashOf(source);

  await Promise.all(
    [verbatim(source), ...[...THUMB_WIDTHS].map(resized)].map((recipe) =>
      write(
        recipe,
        bytes,
        path.join(
          CACHE_DIR,
          cacheName(hash, recipe.part, { kind: "v", at: version }, recipe.ext),
        ),
        `${hash}-${recipe.part}-`,
      ),
    ),
  );
}

/** Any cached file for this source and kind, freshness unknown. */
async function findExisting(prefix: string): Promise<string | null> {
  try {
    const entries = await readdir(CACHE_DIR);
    const hit = entries.find((name) => name.startsWith(prefix));
    return hit ? path.join(CACHE_DIR, hit) : null;
  } catch {
    return null;
  }
}

async function sweepStale(prefix: string, keep: string): Promise<void> {
  try {
    const entries = await readdir(CACHE_DIR);
    await Promise.all(
      entries
        .filter((name) => name.startsWith(prefix) && name !== keep)
        .map((name) => unlink(path.join(CACHE_DIR, name)).catch(() => {})),
    );
  } catch {
    // A missed sweep costs disk, not correctness.
  }
}

// ---------------------------------------------------------------------------
// Cache management, for the Settings page
// ---------------------------------------------------------------------------

/** What the cache is currently holding, for the setting to report. */
export async function thumbCacheStats(): Promise<{
  files: number;
  bytes: number;
}> {
  try {
    const entries = await readdir(CACHE_DIR);
    let bytes = 0;
    for (const name of entries) {
      try {
        bytes += (await stat(path.join(CACHE_DIR, name))).size;
      } catch {
        // Swept between readdir and stat — count what remains.
      }
    }
    return { files: entries.length, bytes };
  } catch {
    return { files: 0, bytes: 0 };
  }
}

/**
 * Empties the cache. Purely reclamation: everything here is derived, and the
 * next browse regenerates whatever is still looked at — which is also what
 * makes this the cure for a cache grown fat with thumbs of films since
 * deleted or re-organised, whose keys nothing will ever ask for again.
 */
export async function clearThumbCache(): Promise<{
  files: number;
  bytes: number;
}> {
  const removed = await thumbCacheStats();
  try {
    const entries = await readdir(CACHE_DIR);
    await Promise.all(
      entries.map((name) =>
        unlink(path.join(CACHE_DIR, name)).catch(() => {}),
      ),
    );
  } catch {
    // Nothing to clear.
  }
  return removed;
}

/** A spinning drive thrashes under parallel reads, exactly as in the scan. */
const REBUILD_CONCURRENCY = 3;

/**
 * The rebuild, as a job the rail can draw.
 *
 * It reads every poster in the library off the external drive, which on a
 * spinning disk is minutes rather than seconds — long enough that running it
 * silently behind a button that says "Rebuilding…" left no way to tell a slow
 * pass from a stuck one, and no way to stop it. Counted in cached files rather
 * than posters, because that is the unit of work.
 */
export type ThumbJob = {
  status: "idle" | "running" | "done" | "cancelled" | "error";
  total: number;
  done: number;
  /** Copies now on disk, and sources that could not be read. */
  ready: number;
  failed: number;
  /** The folder being read — a film or show name, not `poster.jpeg`. */
  current?: string;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
};

const IDLE_JOB: ThumbJob = {
  status: "idle",
  total: 0,
  done: 0,
  ready: 0,
  failed: 0,
};

/** On globalThis so a dev-reload mid-rebuild keeps reporting; see scanner.ts. */
const globalForThumbs = globalThis as unknown as {
  medlibThumbs?: ThumbJob;
  medlibThumbsCancel?: boolean;
};

const currentJob = (): ThumbJob => globalForThumbs.medlibThumbs ?? IDLE_JOB;

function setJob(next: ThumbJob) {
  const was = currentJob();
  globalForThumbs.medlibThumbs = next;

  if (was.status === "running" && ended(next.status)) {
    recordRun({
      kind: "thumbs",
      title: "Thumbnail rebuild",
      outcome: next.status,
      startedAt: next.startedAt,
      finishedAt: next.finishedAt ?? Date.now(),
      detail:
        next.error ||
        [
          `${next.ready} made`,
          next.failed ? `${next.failed} unreadable` : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
    });
  }

  notifyJobs();
}

export function getThumbJob(): ThumbJob {
  return currentJob();
}

/**
 * Generates every thumbnail the app could ask for, ahead of being asked.
 *
 * The cache fills lazily as shelves are browsed, which is fine until the
 * drive is about to be unplugged — a shelf never visited has no thumbs to
 * survive on. This walks every image the library knows at every width the app
 * draws it, so the whole thing works offline afterwards.
 *
 * All three kinds, where it used to be posters alone. That was correct while
 * backdrops and logos were served whole and uncached — there was nothing to
 * make — and it meant this pass left the shelves working and every film page
 * behind them blank. A hero is what you see one click after the grid this was
 * run for.
 *
 * Returns as soon as the work is under way; the job stream carries the rest.
 */
export function startThumbRebuild(): ThumbJob {
  if (currentJob().status === "running") return currentJob();

  globalForThumbs.medlibThumbsCancel = false;
  setJob({ ...IDLE_JOB, status: "running", startedAt: Date.now() });

  // Not awaited: the caller returns at once and the job stream reports.
  void (async () => {
    try {
      // `found_at` alongside the files, because it is half the name of every
      // thumbnail this makes. Generating under the mtime instead would fill
      // the cache with thumbnails no request ever asks for by name — the pages
      // ask by version — and the pass would look like it worked while leaving
      // the shelves exactly as cold as it found them.
      const rows = db
        .prepare(
          "SELECT poster, fanart, logo, found_at FROM artwork WHERE poster IS NOT NULL OR fanart IS NOT NULL OR logo IS NOT NULL",
        )
        .all() as {
        poster: string | null;
        fanart: string | null;
        logo: string | null;
        found_at: number;
      }[];

      /*
       * Each kind at the sizes it is actually asked for, rather than every kind
       * at every width. A backdrop has no tile to be drawn in and a poster has
       * no hero, so generating the cross product would triple the pass and the
       * cache to make files nothing will ever request.
       *
       * `undefined` is the backdrop's size, and means the picture whole — the
       * hero is served from a straight copy rather than a re-encode, so this
       * pass makes the same copy the page will ask for. See `getFullArt`.
       */
      const POSTER_WIDTHS = [160, 640, 1280];
      const BACKDROP_WIDTHS = [undefined];
      // A logo is drawn at 384 across beside a backdrop that fills the window;
      // see `thumb` in app/art.tsx for why the two part company here.
      const LOGO_WIDTHS = [1280];

      const jobs = rows.flatMap((row) =>
        (
          [
            [row.poster, POSTER_WIDTHS],
            [row.fanart, BACKDROP_WIDTHS],
            [row.logo, LOGO_WIDTHS],
          ] as const
        ).flatMap(([source, widths]) =>
          source
            ? widths.map((width) => ({
                source,
                width,
                version: row.found_at,
              }))
            : [],
        ),
      );

      setJob({ ...currentJob(), total: jobs.length });

      let cursor = 0;

      async function worker() {
        while (cursor < jobs.length) {
          if (globalForThumbs.medlibThumbsCancel) return;

          const job = jobs[cursor++];
          // The folder, not the file: the sources here are called `poster.jpeg`
          // and `fanart.jpeg`, so the name of the film is the only useful
          // label — and naming the file would make the rail count to three per
          // film in words nobody is reading.
          setJob({
            ...currentJob(),
            current: path.basename(path.dirname(job.source)),
          });

          const made = await (job.width === undefined
            ? getFullArt(job.source, job.version)
            : getThumb(job.source, job.width, job.version));
          setJob({
            ...currentJob(),
            done: currentJob().done + 1,
            ready: currentJob().ready + (made ? 1 : 0),
            failed: currentJob().failed + (made ? 0 : 1),
          });
        }
      }

      await Promise.all(
        Array.from(
          { length: Math.min(REBUILD_CONCURRENCY, jobs.length) },
          worker,
        ),
      );

      // Cancelling stops the workers taking new jobs, so this is reached
      // either way — what is already on disk stays, and a later run picks up
      // from there rather than starting over.
      setJob({
        ...currentJob(),
        status: globalForThumbs.medlibThumbsCancel ? "cancelled" : "done",
        current: undefined,
        finishedAt: Date.now(),
      });
    } catch (err) {
      setJob({
        ...currentJob(),
        status: "error",
        current: undefined,
        error: err instanceof Error ? err.message : String(err),
        finishedAt: Date.now(),
      });
    }
  })();

  return currentJob();
}

export function cancelThumbRebuild(): ThumbJob {
  if (currentJob().status !== "running") return currentJob();
  globalForThumbs.medlibThumbsCancel = true;
  return currentJob();
}
