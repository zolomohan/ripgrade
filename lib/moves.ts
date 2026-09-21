/**
 * Files that left under one name and came back under another.
 *
 * A scan sees a rename as two events: a path that is no longer on the drive,
 * and a path that was never seen before. Read literally, that is a film
 * deleted and a film added — the new path is probed from scratch, matched from
 * scratch, and lands at the top of the "recently added" shelf, when all that
 * happened is that its folder was tidied. The pairing below is what tells the
 * two apart.
 *
 * Nothing here touches the database or the disk. The scanner hands over the
 * two lists and carries the rows across for whatever pairs come back.
 */

export type Fingerprint = { path: string; size: number; mtimeMs: number };

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Pairs each vanished path with the arrival that is the same file, keyed old
 * path to new.
 *
 * The same file means the same size and the same mtime to the millisecond: a
 * rename changes neither, and nothing else is likely to produce both. Where
 * that still leaves a choice — a season's episodes copied in one batch can
 * share an mtime — the file that kept its name is the one that moved, and a
 * choice that cannot be settled that way is left alone. A wrong pairing would
 * carry one film's history onto another; a missing one only costs a re-probe.
 *
 * Each arrival is spent at most once, so two vanished files cannot both claim
 * it.
 */
export function pairMoves(
  gone: Fingerprint[],
  arrived: Fingerprint[],
): Map<string, string> {
  const byStream = new Map<string, Fingerprint[]>();
  for (const file of arrived) {
    const key = `${file.size}:${file.mtimeMs}`;
    byStream.set(key, [...(byStream.get(key) ?? []), file]);
  }

  const pairs = new Map<string, string>();
  const claimed = new Set<string>();

  for (const old of gone) {
    const candidates = (
      byStream.get(`${old.size}:${old.mtimeMs}`) ?? []
    ).filter((f) => !claimed.has(f.path));
    if (candidates.length === 0) continue;

    const chosen =
      candidates.length === 1
        ? candidates[0]
        : single(
            candidates.filter((f) => basename(f.path) === basename(old.path)),
          );
    if (!chosen) continue;

    pairs.set(old.path, chosen.path);
    claimed.add(chosen.path);
  }

  return pairs;
}

const single = <T>(items: T[]) => (items.length === 1 ? items[0] : undefined);
