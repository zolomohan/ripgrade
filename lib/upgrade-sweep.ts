import "server-only";

import path from "node:path";

import { db, getSetting, setSetting } from "./db";
import { duplicateKey, type ScorableFacts } from "./derive";
import { discIds, fetchDisc, getDisc, hasDisc } from "./disc";
import { notifyJobs } from "./job-events";
import { getMovies, listed, type LibraryItem } from "./library";
import { guessFromTitle } from "./release-title";
import { bestUpgrade, type ScoredRelease } from "./upgrades";

/**
 * The library-wide upgrade sweep.
 *
 * Finding a better copy was a per-film gesture: open the film, press Upgrade,
 * read the list. Useful when you already suspect a film; useless for the
 * question the app actually exists to answer, which is "across everything I
 * own, what is worth replacing?" The sweep runs that per-film search over
 * every film that wants attention and keeps the single best answer per film,
 * so the queue page can rank the library by what upgrading would gain —
 * without a search in sight.
 *
 * It runs like the Dolby Vision pass: one background job, progress over the
 * job stream, cancellable, resumable in effect because every film's result is
 * written as it lands and fresh checks are skipped on the next run.
 */

export type SweepJob = {
  status: "idle" | "running" | "done" | "cancelled" | "error";
  /**
   * Which part is running. A sweep fills the whole queue — the films you have
   * and then the films you want — and the two are counted separately because
   * they are different questions asked of the same indexers.
   *
   * `discs` comes before either, and is not a question for an indexer at all:
   * it is the ceiling the other two are scored against, fetched for the wants
   * that have none. See the phase itself for why it goes first.
   */
  phase: "discs" | "films" | "wishlist";
  total: number;
  done: number;
  /** Films where something better turned up, so far. */
  found: number;
  /** Checked recently enough to skip — see FRESH_MS. */
  skipped: number;
  /** The wishlist half's own counters, on the same terms. */
  wishTotal: number;
  wishDone: number;
  wishFound: number;
  /** The disc pass's, likewise. Zero when every want already had one. */
  discTotal: number;
  discDone: number;
  current?: string;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
};

const IDLE: SweepJob = {
  status: "idle",
  phase: "films",
  total: 0,
  done: 0,
  found: 0,
  skipped: 0,
  wishTotal: 0,
  wishDone: 0,
  wishFound: 0,
  discTotal: 0,
  discDone: 0,
};

/**
 * A check younger than this is not repeated. Indexer listings churn daily,
 * not hourly — and it is what makes a cancelled sweep resume where it left
 * off rather than starting over.
 */
const FRESH_MS = 24 * 60 * 60 * 1000;

/**
 * This many films failing in a row is not bad luck with titles, it is Jackett
 * being down — and four hundred more attempts against a dead proxy would take
 * an hour to say so.
 */
const ABORT_AFTER_FAILURES = 3;

/** On globalThis so a dev-reload mid-sweep keeps reporting; see scanner.ts. */
const globalForSweep = globalThis as unknown as {
  medlibSweep?: SweepJob;
  medlibSweepCancel?: boolean;
};

/**
 * Laid over `IDLE`, so a counter added to this type reads as zero on a job
 * written before it existed — the state outlives the code that shaped it, and
 * the rail formats these numbers without asking whether they are there.
 */
const current = (): SweepJob => ({ ...IDLE, ...globalForSweep.medlibSweep });

/**
 * Nothing is written to the job log here, and this is where it used to be.
 *
 * The sweep is the scan's case exactly, and the scan is kept out of that log
 * for exactly these reasons: it runs on a timer as much as on a click —
 * `sweepAfterScan` starts one behind every scan, and a scan runs on every boot
 * — so the log filled with a row per start, all saying the same thing, and the
 * conversions worth finding were pushed down the page by them and eventually
 * out of the log's own cap.
 *
 * What a sweep did is not lost by not being logged: it is the queue. Every
 * upgrade it found is a row on that page, kept until something is done about
 * it, which is a better record of the pass than a line saying how many it
 * found — and the one that is still true a week later.
 */
function setJob(next: SweepJob) {
  globalForSweep.medlibSweep = next;
  notifyJobs();
}

export function getSweepJob(): SweepJob {
  return current();
}

/**
 * The one best release, trimmed to what the queue row draws. Stored rather
 * than recomputed because each one cost an indexer search to learn.
 */
export type StoredHit = {
  title: string;
  /** Predicted, on the same scale as the film's own score. */
  score: number;
  relative: boolean;
  /** Above the copy at check time — recomputed live against today's score. */
  delta: number;
  seeders?: number;
  sizeBytes?: number;
  magnet?: string;
  detailsUrl?: string;
  indexer?: string;
  resolution?: string;
  hdr?: string;
  releaseType?: string;
  /** Optional because older rows predate them; the compare page shows "—". */
  scores?: { video: number; audio: number; release: number };
  audio?: string;
  /**
   * Everything the rubric read off the name, kept whole so the score can be
   * explained rather than merely reported. See app/score-why.tsx.
   *
   * The three sub-scores above are what the row *is*; these are what they were
   * made of, and one cannot be re-derived from the other. Nor can they honestly
   * be re-derived from the name at reading time: bitrate density needs the
   * film's runtime, which the row does not carry and the browser has no way to
   * ask for, so a re-guess would quietly disagree with the number beside it on
   * exactly the encodes where the disagreement matters most.
   *
   * Optional for the same reason `scores` is — a row stored before this existed
   * has none, and the dial falls back to reading the name again.
   */
  facts?: ScorableFacts;
  /** The disc's rubric total, where `score` is a share of it rather than a total. */
  discScore?: number;
  /**
   * The disc read on the same rubric, so the share can be explained as well as
   * reported — the meters in "why this score" are drawn against these.
   *
   * Stored beside the total for the reason the total is stored: it was learnt
   * from a disc page nothing in the browser can reach, and a row that knows
   * only its own denominator can say how much was lost but not to what.
   */
  discShape?: ScorableFacts;
};

/**
 * Exported for the wishlist's own pass, which stores the same shape from the
 * same search — a release is a release whether or not you own the film.
 */
export function trim(release: ScoredRelease): StoredHit {
  const { facts, scores } = release.guess;
  const bestAudio = facts.audio[0];
  return {
    title: release.title,
    score: release.score,
    relative: release.relative,
    delta: release.delta ?? 0,
    seeders: release.seeders,
    sizeBytes: release.sizeBytes,
    magnet: release.magnet,
    detailsUrl: release.detailsUrl,
    indexer: release.indexer,
    resolution: facts.resolution !== "unknown" ? facts.resolution : undefined,
    hdr: facts.hdr !== "SDR" ? facts.hdr : undefined,
    releaseType:
      facts.releaseType !== "UNKNOWN" ? facts.releaseType : undefined,
    scores: {
      video: scores.video,
      audio: scores.audio,
      release: scores.release,
    },
    audio: bestAudio
      ? [bestAudio.label, bestAudio.channels && `${bestAudio.channels}ch`]
          .filter(Boolean)
          .join(" · ")
      : undefined,
    facts,
    discScore: release.discScore,
    discShape: release.discShape,
  };
}

const upsertCheck = () =>
  db.prepare(`
    INSERT INTO upgrade_checks (path, checked_at, current_score, best)
    VALUES (@path, @checked_at, @current_score, @best)
    ON CONFLICT(path) DO UPDATE SET
      checked_at = excluded.checked_at,
      current_score = excluded.current_score,
      -- An empty search keeps the last find rather than wiping it: indexers
      -- and seeders come and go, and a release found once is still worth
      -- showing. Only a new find replaces it. The queue re-measures the gain
      -- against the copy's current score on read, so a kept find that is no
      -- longer an upgrade drops out on its own.
      best = COALESCE(excluded.best, upgrade_checks.best)
  `);

/**
 * The films a sweep would look at: matched, and with something to gain.
 *
 * The films arrive as a defaulted parameter for the reason given in
 * `lib/queue-tasks.ts`: a page asking this and half a dozen other questions at
 * once should read the table once, not once per question.
 */
export function sweepCandidates(
  movies: LibraryItem[] = listed(getMovies()),
): LibraryItem[] {
  return movies.filter((m) => m.tmdb?.id && m.priority !== "None");
}

/**
 * Which halves of a sweep to run.
 *
 * "all" is the sweep as it has always been, and stays the default: the pass
 * that follows a scan, and the wishlist page's own button, are both about the
 * whole queue. The other two exist for the library shelf's Scan menu, where
 * the films you have and the films you want are offered as separate presses —
 * each is four hundred searches or none, and pressing one should not spend the
 * other's time.
 *
 * The disc ceilings ride with "wishlist" rather than standing alone: they are
 * fetched for wants that have none, and a want cannot be scored without one.
 */
export type SweepScope = "all" | "films" | "wishlist";

/**
 * @param force Ask the indexers about every candidate, however recently it was
 *   checked. FRESH_MS is right for the sweep that runs itself after a scan —
 *   nobody asked for it, so it should not spend four hundred searches on
 *   listings that were read this morning. It is wrong for a sweep somebody
 *   pressed a button for: "checked 3 h ago" is precisely the row they are
 *   trying to get past, and a pass that skipped it would report itself done in
 *   a second having changed nothing.
 */
export function startSweep({
  force = false,
  scope = "all",
}: { force?: boolean; scope?: SweepScope } = {}): SweepJob {
  if (current().status === "running") return current();

  globalForSweep.medlibSweepCancel = false;
  setJob({
    ...IDLE,
    status: "running",
    // Where this sweep actually begins. A films-only pass never fetches a
    // ceiling, and a rail announcing "Discs" over a job that will not look one
    // up is the job describing somebody else's work.
    phase: scope === "films" ? "films" : "discs",
    startedAt: Date.now(),
  });

  // Not awaited: the caller returns at once and the job stream reports.
  void (async () => {
    try {
      // The ceilings are fetched for the wants, so a films-only sweep has no
      // use for them — see `sweepDiscs`.
      if (scope !== "films") await sweepDiscs();

      // Each half is a press of its own on the shelf; see `SweepScope`.
      if (scope !== "wishlist" && !(await sweepFilms(force))) return;

      if (scope !== "films") await sweepWishlist(force);

      setJob({
        ...current(),
        status: globalForSweep.medlibSweepCancel ? "cancelled" : "done",
        current: undefined,
        finishedAt: Date.now(),
      });
    } catch (err) {
      setJob({
        ...current(),
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        finishedAt: Date.now(),
      });
    }
  })();

  return current();
}

/**
 * The queue's other half: what the indexers have for the films you want.
 *
 * Part of a sweep because a sweep is what the queue's own button runs, and the
 * queue has three sections — leaving one of them to be filled only by a scan
 * of the drive made the button a half-answer to the question it appears to
 * ask. A scan still runs the same pass; whichever you reach for, the whole
 * queue is refreshed.
 *
 * Imported here rather than at the top of the file: wishlist-search reads this
 * module for the stored-release shape, and statically it would be a cycle —
 * the same reason dovi.ts reaches for library.ts this way.
 */
/**
 * The ceilings, before a single indexer is asked anything.
 *
 * A release is scored one of two ways — as a fraction of the disc where one is
 * known, on the bare rubric where none is — and which of those a search used is
 * frozen into the result it stores. So the disc has to exist *before* the
 * search, or the whole pass writes numbers on the wrong scale and goes on
 * showing them until the check expires a day later.
 *
 * Wants are where they go missing. `addWish` fetches the disc as a film joins
 * the list, but only for films added since that was written; the scan's disc
 * pass walks the drive, and a want is by definition not on it. That left the
 * gap this fills: a want nobody had opened the page for had no ceiling, and
 * every sweep searched it blind, forever.
 *
 * First rather than alongside, and this is the part that matters. Blu-ray.com
 * and Jackett are unrelated services, but the film pass gives up after three
 * failures in a row — the right call when Jackett is down, and it returns from
 * the whole job when it does. Anything downstream of that never runs. Putting
 * the scrape here means a dead Jackett costs you the searches and nothing else:
 * the ceilings still land, and the next sweep with Jackett up scores against
 * them.
 *
 * Nothing here can fail the sweep either. A ceiling that could not be fetched
 * leaves the film exactly as it was — scored on the rubric, which is what it
 * was already — so it is not a reason to stop asking about the rest.
 */
async function sweepDiscs(): Promise<void> {
  // Dynamically, for the cycle described on sweepWishlist below.
  const { wishlistCandidates } = await import("./wishlist-search");

  const pending = wishlistCandidates().filter(
    (entry) => !hasDisc(entry.tmdbId),
  );
  if (pending.length === 0) return;

  setJob({ ...current(), discTotal: pending.length, discDone: 0 });

  for (const entry of pending) {
    if (globalForSweep.medlibSweepCancel) return;

    setJob({ ...current(), current: entry.title });
    try {
      await fetchDisc(entry.tmdbId, entry.title, entry.year);
    } catch {
      // Left with no ceiling, to be tried again by the next sweep. A lookup
      // that merely found nothing is not this: that answer is cached, and the
      // film is not asked about again.
    }
    setJob({ ...current(), discDone: current().discDone + 1 });
  }
}

/**
 * The films pass: what the indexers have that beats the copy on the shelf.
 *
 * Its own function so a sweep can be asked for one half of itself — the shelf's
 * Scan menu offers the films and the wants as separate presses, because they
 * are separate questions and each costs real time at the indexers. `sweepDiscs`
 * and `sweepWishlist` were already shaped this way; this was the odd one left
 * inline, which is the only reason `startSweep` could not be given a scope.
 *
 * Returns false when it has already written the job's ending — cancelled, or
 * given up on an unreachable Jackett — so the caller stops rather than running
 * the wishlist half against a machine that has stopped answering.
 */
async function sweepFilms(force: boolean): Promise<boolean> {
  const candidates = sweepCandidates();

  const checked = new Map(
    (
      db.prepare("SELECT path, checked_at FROM upgrade_checks").all() as {
        path: string;
        checked_at: number;
      }[]
    ).map((r) => [r.path, r.checked_at]),
  );

  const now = Date.now();
  const stale = candidates
    .filter((m) => force || now - (checked.get(m.path) ?? 0) > FRESH_MS)
    // Never-checked first, then oldest check first: the films the queue
    // knows least about are the ones a cancelled sweep should have
    // reached before it stopped.
    .sort((a, b) => (checked.get(a.path) ?? 0) - (checked.get(b.path) ?? 0));

  setJob({
    ...current(),
    phase: "films",
    current: undefined,
    total: stale.length,
    skipped: candidates.length - stale.length,
  });

  const stmt = upsertCheck();
  let failures = 0;

  for (const movie of stale) {
    if (globalForSweep.medlibSweepCancel) {
      setJob({
        ...current(),
        status: "cancelled",
        current: undefined,
        finishedAt: Date.now(),
      });
      return false;
    }

    setJob({ ...current(), current: movie.tmdb?.title ?? movie.title });

    try {
      // The same target the film's own Upgrade button builds, so the
      // queue and the modal can never disagree about what "better" means.
      const best = await bestUpgrade({
        kind: "movie",
        title: movie.tmdb?.title ?? movie.title,
        year: movie.tmdb?.year ?? movie.year,
        imdbId: movie.imdbId,
        runtimeMinutes:
          movie.tmdb?.runtimeMinutes ??
          (movie.durationSec
            ? Math.round(movie.durationSec / 60)
            : undefined),
        currentScore: movie.scores.overall,
        disc: getDisc(movie.tmdb!.id),
      });

      const hit =
        best && best.delta !== undefined && best.delta > 0
          ? trim(best)
          : null;

      stmt.run({
        path: movie.path,
        checked_at: Date.now(),
        current_score: movie.scores.overall,
        best: hit ? JSON.stringify(hit) : null,
      });

      failures = 0;
      setJob({
        ...current(),
        done: current().done + 1,
        found: current().found + (hit ? 1 : 0),
      });
    } catch (err) {
      failures += 1;
      if (failures >= ABORT_AFTER_FAILURES) {
        setJob({
          ...current(),
          status: "error",
          current: undefined,
          error: `Search keeps failing — is Jackett reachable? (${
            err instanceof Error ? err.message : String(err)
          })`,
          finishedAt: Date.now(),
        });
        return false;
      }
      // One bad title should not end the sweep; it counts as done and
      // stays unchecked, so the next run tries it again.
      setJob({ ...current(), done: current().done + 1 });
    }
  }

  return true;
}

async function sweepWishlist(force: boolean): Promise<void> {
  setJob({ ...current(), phase: "wishlist", current: undefined });

  const { searchWishlist } = await import("./wishlist-search");

  const wishes = await searchWishlist({
    // A forced sweep forces both halves. The button is on the whole queue, and
    // a want checked this morning is as stale to whoever pressed it as a film.
    force,
    shouldStop: () => Boolean(globalForSweep.medlibSweepCancel),
    onProgress: (p) =>
      setJob({
        ...current(),
        wishTotal: p.total,
        wishDone: p.done,
        wishFound: p.found,
        current: p.current,
      }),
  });

  setJob({
    ...current(),
    wishTotal: wishes.total,
    wishDone: wishes.done,
    wishFound: wishes.found,
    current: undefined,
  });
}

export function cancelSweep(): SweepJob {
  if (current().status !== "running") return current();
  globalForSweep.medlibSweepCancel = true;
  return current();
}

// ---------------------------------------------------------------------------
// What is allowed onto the queue
// ---------------------------------------------------------------------------

const THRESHOLD_KEY = "queueThreshold";
const DISC_ONLY_KEY = "queueDiscOnly";

/** Everything the sweep finds — the queue's behaviour before the setting. */
export const DEFAULT_QUEUE_THRESHOLD = 0;

/**
 * A release that reaches this leaves the film with nothing left to want.
 *
 * Two different things arrive at it — the disc matched, or the rubric maxed
 * with no disc known — and the queue deliberately does not distinguish them.
 * Both mean the same thing to you: this is the best there is, stop looking.
 */
export const TOPS_OUT = 100;

export type QueueRules = {
  /** The predicted score a find has to reach before the queue will carry it. */
  threshold: number;
  /** Keep only films a disc release has been found for. */
  discOnly: boolean;
};

export function getQueueRules(): QueueRules {
  const stored = Number(getSetting(THRESHOLD_KEY));
  return {
    threshold: Number.isFinite(stored)
      ? Math.min(100, Math.max(0, stored))
      : DEFAULT_QUEUE_THRESHOLD,
    discOnly: getSetting(DISC_ONLY_KEY) === "on",
  };
}

export function setQueueRules(rules: Partial<QueueRules>): void {
  if (rules.threshold !== undefined) {
    const clamped = Math.round(Math.min(100, Math.max(0, rules.threshold)));
    setSetting(THRESHOLD_KEY, String(clamped));
  }
  if (rules.discOnly !== undefined) {
    setSetting(DISC_ONLY_KEY, rules.discOnly ? "on" : "off");
  }
}

/**
 * The rules as a test to run over a list of finds.
 *
 * Applied when the queue is read rather than when the sweep writes, so moving
 * the slider re-answers the question immediately — the searches have already
 * been paid for, and re-running four hundred of them to change your mind about
 * a number would be the wrong price for a preference.
 *
 * The disc question is asked of the disc table as it stands now, not of the
 * find. A stored hit carries `relative`, which looks like the answer and is
 * not: it records whether the sweep *happened to have* a disc when it ran, so
 * a disc linked after that check — or linked by hand a minute ago — reads as
 * "no disc" until the check expires a day later. What you want to know is
 * whether the film has a disc, and that is a fact about the film.
 *
 * A find that tops out is exempt from the disc question entirely. The toggle
 * is there because a rubric score with no disc behind it is an *uncertain*
 * number — good against an abstract ideal, unknown against what you could
 * actually buy. At 100 that uncertainty is gone: nothing scores higher, so
 * there is no disc that could turn out to beat it. Hiding those would be the
 * toggle doing the opposite of its job, dropping the finished films and
 * keeping the arguable ones.
 *
 * Built once per read so the disc table is asked once rather than per row, and
 * not at all when the toggle is off.
 */
export function queueFilter(): (hit: StoredHit, tmdbId?: number) => boolean {
  const rules = getQueueRules();
  const discs = rules.discOnly ? discIds() : null;

  return (hit, tmdbId) => {
    if (hit.score < rules.threshold) return false;
    if (hit.score >= TOPS_OUT) return true;
    // No TMDb id is no disc: nothing has been looked up for it.
    if (discs && (tmdbId === undefined || !discs.has(tmdbId))) return false;
    return true;
  };
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

export type UpgradeQueueItem = {
  path: string;
  /** The duplicate-group key, which is the compare page's address. */
  compareKey: string;
  title: string;
  year?: number;
  /** Local poster file and its TMDb source, exactly as a shelf tile gets. */
  poster?: string;
  posterRemote?: string;
  artAt?: number;
  currentScore: number;
  checkedAt: number;
  hit: StoredHit;
};

/**
 * Every film the last sweep found something better for, best gain first.
 *
 * The delta is recomputed against the film's score *today*, not the score at
 * check time — replace the file and rescan, and the entry falls out of the
 * queue by itself instead of celebrating an upgrade you already made.
 */
/**
 * One stored check, as the queue would carry it — or null where the find no
 * longer earns a place: it fails the rules the queue is read under, or the
 * copy on the drive has caught up with it since the sweep ran.
 *
 * Shared with `upgradeFor` below, so a film's own page and the shelf can never
 * disagree about whether there is something better to be had.
 */
function queueItem(
  movie: LibraryItem,
  row: { checked_at: number; best: string },
  passes: ReturnType<typeof queueFilter>,
): UpgradeQueueItem | null {
  const hit = JSON.parse(row.best) as StoredHit;
  if (!passes(hit, movie.tmdb?.id)) return null;

  const delta = hit.score - movie.scores.overall;
  if (delta <= 0) return null;

  return {
    path: movie.path,
    compareKey: duplicateKey(movie),
    title: movie.tmdb?.title ?? movie.title,
    year: movie.tmdb?.year ?? movie.year,
    poster: movie.poster,
    posterRemote: movie.art.poster,
    artAt: movie.artAt,
    currentScore: movie.scores.overall,
    checkedAt: row.checked_at,
    hit: { ...hit, delta },
  };
}

/**
 * What the sweep found for this one film, on the queue's own terms.
 *
 * The film page asks it of the film it is already drawing, which is why this
 * takes the item rather than a path: the delta is measured against the score
 * that page is showing, not the one the sweep saw.
 */
export function upgradeFor(movie: LibraryItem): UpgradeQueueItem | null {
  const row = db
    .prepare(
      "SELECT checked_at, best FROM upgrade_checks WHERE path = ? AND best IS NOT NULL",
    )
    .get(movie.path) as { checked_at: number; best: string } | undefined;

  return row ? queueItem(movie, row, queueFilter()) : null;
}

export function getUpgradeQueue(
  movies: LibraryItem[] = listed(getMovies()),
): UpgradeQueueItem[] {
  const rows = db
    .prepare(
      "SELECT path, checked_at, best FROM upgrade_checks WHERE best IS NOT NULL",
    )
    .all() as { path: string; checked_at: number; best: string }[];

  const byPath = new Map(movies.map((m) => [m.path, m]));
  const passes = queueFilter();

  const items: UpgradeQueueItem[] = [];
  for (const row of rows) {
    const movie = byPath.get(row.path);
    if (!movie) continue; // Deleted or unplugged since the sweep.

    const item = queueItem(movie, row, passes);
    if (item) items.push(item);
  }

  return items.sort((a, b) => {
    // Releases that would reach 100 come first, whatever their gain: a 100
    // is the disc matched (or the rubric maxed) — the film is *finished*,
    // taken off the hunt for good, and finishing outranks improving. Within
    // each band, best gain first as before.
    const finishes =
      Number(b.hit.score >= TOPS_OUT) - Number(a.hit.score >= TOPS_OUT);
    if (finishes !== 0) return finishes;

    return (
      b.hit.delta - a.hit.delta ||
      (b.hit.seeders ?? 0) - (a.hit.seeders ?? 0) ||
      path.basename(a.path).localeCompare(path.basename(b.path))
    );
  });
}

/**
 * Fills the fields a row written by an older sweep never stored.
 *
 * The whole prediction is read off the release name, and the name is stored —
 * so the sub-scores and audio it lacked are re-read here, the same reading
 * the sweep itself made. Only the headline score is left as stored: it may be
 * disc-relative, which a bare name cannot reproduce.
 */
function hydrate(hit: StoredHit): StoredHit {
  if (hit.scores) return hit;

  const guess = guessFromTitle(hit.title, { sizeBytes: hit.sizeBytes });
  const { facts, scores } = guess;
  const bestAudio = facts.audio[0];

  return {
    ...hit,
    scores: {
      video: scores.video,
      audio: scores.audio,
      release: scores.release,
    },
    audio:
      hit.audio ??
      (bestAudio
        ? [bestAudio.label, bestAudio.channels && `${bestAudio.channels}ch`]
            .filter(Boolean)
            .join(" · ")
        : undefined),
  };
}

/**
 * The sweep's best find for any of these paths — the compare page passes a
 * duplicate group's copies, and the strongest stored hit stands for the film.
 */
export function storedHitFor(paths: string[]): StoredHit | null {
  if (paths.length === 0) return null;

  const rows = db
    .prepare(
      `SELECT best FROM upgrade_checks
       WHERE best IS NOT NULL AND path IN (${paths.map(() => "?").join(",")})`,
    )
    .all(...paths) as { best: string }[];

  const hits = rows.map((r) => JSON.parse(r.best) as StoredHit);
  const best = hits.sort((a, b) => b.score - a.score)[0];
  return best ? hydrate(best) : null;
}

/** How many films have ever been checked, for the page to say so. */
export function checkedCount(): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM upgrade_checks").get() as {
    n: number;
  };
  return row.n;
}
