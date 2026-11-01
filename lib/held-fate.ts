/**
 * What becomes of a picture held for a folder that could not be written to.
 *
 * Nothing here touches the database or the disk. lib/held-artwork.ts gathers
 * the facts and acts on the answer, and the answer is here on its own because
 * one of the three is throwing away a picture somebody chose — which is the
 * part worth being able to test without a drive to unplug.
 */

/** Whether `dir` is `root` or anywhere below it. */
export function isUnder(dir: string, root: string): boolean {
  const base = root.replace(/\/+$/, "");
  return dir === base || dir.startsWith(`${base}/`);
}

/**
 * `land`: copy it across now. `wait`: leave it for later. `drop`: it has
 * nowhere to go, and keeping it is a promise that cannot be kept.
 */
export type HeldFate = "land" | "wait" | "drop";

export function heldFate(
  dir: string,
  facts: {
    /** The library folders as they stand now. */
    roots: string[];
    /** Whether `dir` itself can be read at this moment. */
    reachable: boolean;
    /**
     * What a scan has just learned, when this is asked from one: the roots it
     * walked to the bottom, and the folders under them it could not read.
     */
    walk?: { walked: string[]; unread: string[] };
  },
): HeldFate {
  // A folder the library has been told to forget is not one to write into
  // later — not even when it is there. Removing it in Settings was the answer.
  if (!facts.roots.some((root) => isUnder(dir, root))) return "drop";

  if (facts.reachable) return "land";

  // Only a scan can tell a folder that is gone from a drive that is away. The
  // timer sees the same missing folder either way, and a rename it guessed at
  // would be thrown away before the scan could carry it to its new name. A
  // scan has walked the root and paired the renames already, so a folder it
  // cannot find under a root it walked — and not under a folder it failed to
  // read — is not coming back.
  const walk = facts.walk;
  if (
    walk &&
    walk.walked.some((root) => isUnder(dir, root)) &&
    !walk.unread.some((folder) => isUnder(dir, folder))
  ) {
    return "drop";
  }

  return "wait";
}
