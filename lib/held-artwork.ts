import "server-only";

import { createHash } from "node:crypto";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { artworkTarget, reindexDir, type SAVED_NAMES } from "./artwork";
import { DATA_DIR } from "./data-dir";
import { db } from "./db";
import { driveAs } from "./drive";
import { heldFate, isUnder } from "./held-fate";
import { folderReachable } from "./reach";
import { getLibraryRoots } from "./roots";
import { cacheAhead } from "./thumbs";

/**
 * Artwork accepted for a folder that is not there, and put on the drive when
 * it is.
 *
 * The library survives an unplugged drive — every fact about every film was
 * written down, and the pages draw from the database and the thumbnail cache
 * without the volume being consulted. Choosing a poster was the one act that
 * did not survive it, and it failed in the worst available way: the dialog
 * offered you every image TMDb holds, took the one you picked, and came back
 * with `ENOENT` on a path you had no reason to be thinking about. The decision
 * was sound; only the destination was away.
 *
 * So the decision is kept and the destination is waited for. The picture goes
 * to the internal disk, the `artwork` row is written as though it had landed —
 * under the name it will have on the drive — and the cache is filled ahead of
 * every request that will be made for it, so the film wears its new poster
 * immediately and on every page. What is left over is a file to copy across,
 * which is what this module watches for the chance to do.
 */

type Kind = keyof typeof SAVED_NAMES;

/**
 * Beside the database rather than beside the films, for the reason
 * `collectionDir` gives: this is a picture with no drive to be on yet, and
 * `DATA_DIR` is the one directory this app always has.
 */
const HELD_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, "held-artwork");

/** A picture waiting for its drive. */
export type HeldArtwork = {
  dir: string;
  kind: Kind;
  /** Where it goes once the drive is back — also what the `artwork` row says. */
  target: string;
  /** Where the bytes are meanwhile. */
  file: string;
  heldAt: number;
};

type HeldRow = {
  dir: string;
  kind: string;
  target: string;
  file: string;
  held_at: number;
};

/** Everything still waiting, oldest first. */
export function heldArtwork(): HeldArtwork[] {
  const rows = db
    .prepare(
      "SELECT dir, kind, target, file, held_at FROM held_artwork ORDER BY held_at",
    )
    .all() as HeldRow[];

  return rows.map((row) => ({
    dir: row.dir,
    kind: row.kind as Kind,
    target: row.target,
    file: row.file,
    heldAt: row.held_at,
  }));
}

/**
 * What to call the thing a held picture is waiting for.
 *
 * The library root rather than the film's own folder, because the root is what
 * a person plugs in: under `/Volumes` the two give the same answer anyway, and
 * everywhere else — a bind mount in a container, a folder on the internal disk
 * — the film's folder would have this saying "the folder Heat (1995) is not
 * there", which names the one part of the path nobody can do anything about.
 */
export function heldUnder(dir: string): string {
  const under = getLibraryRoots()
    .filter((root) => isUnder(dir, root))
    // The deepest, for a library that has a folder inside a folder despite
    // `addLibraryRoot` refusing to make one.
    .sort((a, b) => b.length - a.length)[0];

  return driveAs(under ?? dir);
}

/**
 * How many pictures are waiting under each library folder, for the list in
 * Settings — the one place that says what is still owed to a drive after the
 * toast that announced it has gone.
 */
export function heldByRoot(): Record<string, number> {
  const roots = getLibraryRoots();
  const counts: Record<string, number> = {};
  for (const held of heldArtwork()) {
    const root = roots.find((r) => isUnder(held.dir, r));
    if (root) counts[root] = (counts[root] ?? 0) + 1;
  }
  return counts;
}

/**
 * Drops a held picture without putting it anywhere.
 *
 * For the case where the drive came back and something wrote to the folder
 * directly — a second choice made in the twenty seconds before the timer next
 * looked. Without this the timer would then copy the older picture over the
 * newer one, which is a poster changing back by itself some time after you
 * changed it.
 */
export function forgetHeld(dir: string, kind: Kind): void {
  const row = db
    .prepare("SELECT file FROM held_artwork WHERE dir = ? AND kind = ?")
    .get(dir, kind) as { file: string } | undefined;
  if (!row) return;

  db.prepare("DELETE FROM held_artwork WHERE dir = ? AND kind = ?").run(
    dir,
    kind,
  );
  void rm(row.file, { force: true }).catch(() => {});
}

/**
 * Takes a picture for a folder that cannot be written to, and shows it as
 * though it had been.
 *
 * The three writes are one thought. The bytes go somewhere they can be kept;
 * the `artwork` row says this folder's poster is `<dir>/poster.jpeg` as of now,
 * which is true of everything except the drive; and the cache is filled under
 * that name and that stamp, so the pages draw the picture without ever asking
 * the drive for a file that is not on it yet.
 *
 * The stamp is the clock rather than a file's mtime — the exception
 * `artworkStamp` exists to avoid, and the one case that earns it: nothing on
 * the drive changed because the drive is not here, and the browser still has to
 * be told that the poster it is holding is a different picture now.
 */
export async function holdArtwork(
  dir: string,
  kind: Kind,
  bytes: Buffer,
  /** The TMDb path it came from, or null for an image of your own. */
  source: string | null,
): Promise<string> {
  const target = artworkTarget(dir, kind);

  // Named for where it is going, so two films with a `poster.jpeg` each cannot
  // collide, and so the same choice made twice replaces itself rather than
  // leaving the first copy behind.
  const file = path.join(
    /*turbopackIgnore: true*/ HELD_DIR,
    `${createHash("sha1").update(target).digest("hex")}${path.extname(target)}`,
  );

  await mkdir(HELD_DIR, { recursive: true });
  await writeFile(file, bytes);

  // A row carried here from a folder's old name keeps the file it was held
  // under, which is named for the old target — so replacing it does not
  // overwrite it, and it would outlive the row that pointed at it.
  const before = db
    .prepare("SELECT file FROM held_artwork WHERE dir = ? AND kind = ?")
    .get(dir, kind) as { file: string } | undefined;
  if (before && before.file !== file) {
    await rm(before.file, { force: true }).catch(() => {});
  }

  const at = Date.now();

  db.prepare(
    `INSERT INTO held_artwork (dir, kind, target, file, held_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(dir, kind) DO UPDATE SET
       target = excluded.target,
       file = excluded.file,
       held_at = excluded.held_at`,
  ).run(dir, kind, target, file, at);

  // One statement rather than `reindexDir` and `recordArtworkSource`: the first
  // rebuilds the row from what is in the folder, and the folder is exactly what
  // cannot be read. Only this kind's two columns are touched, so a poster held
  // today leaves alone the backdrop that is already on the drive.
  db.prepare(
    `INSERT INTO artwork (dir, found_at, ${kind}, ${kind}_src) VALUES (?, ?, ?, ?)
     ON CONFLICT(dir) DO UPDATE SET
       found_at = excluded.found_at,
       ${kind} = excluded.${kind},
       ${kind}_src = excluded.${kind}_src`,
  ).run(dir, at, target, source);

  await cacheAhead(target, at, bytes);

  watchForDrives();
  return target;
}

/** In flight, so a slow copy is not started twice by an impatient timer. */
let running: Promise<number> | null = null;

/** What a scan learned that the timer cannot; see `heldFate`. */
type Walk = { walked: string[]; unread: string[] };

/**
 * Puts across everything whose folder can now be written to, and says how much
 * is still waiting.
 *
 * A row is dropped once its file is on the drive, and otherwise only when it
 * has nowhere left to go: its library folder was removed, or a scan walked the
 * drive and its folder was not there under any name. Anything else — the volume
 * still away, a disk that is full or mounted read-only — leaves it exactly where
 * it is to be tried again, which is the whole of what was promised.
 *
 * A scan's call is never folded into a timer's already in flight. That one was
 * started without `walk`, so it cannot settle anything, and the scan is the one
 * moment the folders that are gone can be told apart from the drives that are
 * away; it runs after the other instead.
 */
export function syncHeldArtwork(walk?: Walk): Promise<number> {
  if (running && !walk) return running;

  const next: Promise<number> = (running ?? Promise.resolve(0))
    .then(() => put(walk))
    .catch((err) => {
      // Nothing here is worth taking a server down for, and the answer to
      // "how many are left" when the counting itself failed is "assume one",
      // which keeps the timer looking rather than letting it conclude that the
      // queue is empty.
      console.error("Held artwork could not be put across:", err);
      return 1;
    })
    .then((left) => {
      if (running === next) running = null;
      return left;
    });

  running = next;
  return next;
}

async function put(walk?: Walk): Promise<number> {
  const waiting = heldArtwork();
  if (waiting.length === 0) return 0;

  const roots = getLibraryRoots();
  const forget = db.prepare(
    "DELETE FROM held_artwork WHERE dir = ? AND kind = ?",
  );
  const landed = new Set<string>();
  let left = 0;

  for (const held of waiting) {
    // One stat before each copy rather than one for the batch: these are
    // folders on different drives as often as not, and the answer for one says
    // nothing about the next.
    const fate = heldFate(held.dir, {
      roots,
      reachable: folderReachable(held.dir),
      walk,
    });

    if (fate === "drop") {
      forgetHeld(held.dir, held.kind);
      continue;
    }
    if (fate === "wait") {
      left += 1;
      continue;
    }

    try {
      await copyFile(held.file, held.target);
    } catch (err) {
      // Reachable and still not writable. Kept, and said once — a folder that
      // is refusing writes is a thing to know about, and a timer that reports
      // it every twenty seconds is a thing to turn off.
      console.error(`Could not put ${held.target} on the drive:`, err);
      left += 1;
      continue;
    }

    forget.run(held.dir, held.kind);
    await rm(held.file, { force: true }).catch(() => {});
    landed.add(held.dir);
  }

  // Now that the folder can be read, it is read: `found_at` goes back to being
  // the mtime of what is actually in there, which is what every other stamp in
  // the app means. The version the pages are holding stays servable either way
  // — the cache was filled under it, and a page that has not re-rendered is
  // still asking for a file that exists.
  for (const dir of landed) {
    // A folder that went away again between the copy and this reading leaves
    // its row as it stands, which still names the file that is on the drive.
    await reindexDir(dir).catch(() => {});
  }

  return left;
}

/** How often a held picture looks for its drive. */
const LOOK_EVERY_MS = 20_000;

/**
 * On globalThis for the reason the scan's own watcher is: this module can exist
 * more than once in one server, and two timers doing the same work would find
 * the same rows and copy the same files over each other.
 */
const globalForHeld = globalThis as unknown as {
  medlibHeldWatch?: ReturnType<typeof setInterval>;
};

/**
 * Waits for the drives that held pictures are addressed to.
 *
 * Unbounded in time, where `watchForRoots` in lib/scanner.ts is bounded to half
 * an hour, and the difference is what the two are waiting for. That one is
 * chasing a scan that failed; if the drive never comes back, nothing is lost by
 * giving up, and Settings has the button. This one is holding a file somebody
 * asked to be written, so the only honest moment to stop looking is when there
 * is nothing left to write — which is what ends it below.
 *
 * The cost of looking is a stat per waiting folder, and the common case is that
 * there are none: the timer is not armed at all unless something is held, and
 * it takes itself down the moment the last file has landed.
 */
export function watchForDrives(): void {
  if (globalForHeld.medlibHeldWatch) return;
  if (heldArtwork().length === 0) return;

  const timer = setInterval(() => {
    void syncHeldArtwork().then((left) => {
      if (left === 0) stopWatchingDrives();
    });
  }, LOOK_EVERY_MS);

  // Unreferenced, so waiting for a drive never holds the process open by
  // itself — the same terms the scan's watcher runs on.
  timer.unref?.();
  globalForHeld.medlibHeldWatch = timer;
}

function stopWatchingDrives(): void {
  if (globalForHeld.medlibHeldWatch) {
    clearInterval(globalForHeld.medlibHeldWatch);
  }
  globalForHeld.medlibHeldWatch = undefined;
}
