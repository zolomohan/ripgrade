import "server-only";

import { rm } from "node:fs/promises";
import path from "node:path";

import { sidecarFor } from "./cleanup-names";
import { filePresent } from "./convert";
import { db } from "./db";
import { duplicateKey } from "./derive";
import { recordRun } from "./job-history";
import { findDuplicateGroup, getLibrary } from "./library";
import { canTrash, missingFileReason, moveToTrash } from "./system";
import { forgetVersion } from "./versions";

/**
 * Throws away one copy of a film the drive holds more than once.
 *
 * The compare page has always answered which of two files to keep, and then
 * left the keeping to Finder. This is the other half of that answer, from the
 * page that gave it.
 *
 * Never the last copy. The group is read again here rather than taken from the
 * page, and the copy that would be left has to be on the drive now: a second
 * copy on a drive that is unplugged is one nothing can vouch for, and deleting
 * against it is how a film ends up with no copy at all.
 *
 * To the Trash where there is one — see `canTrash` — and deleted outright where
 * there is not, which the dialog that asks says before it is answered.
 */
export async function deleteCopy(
  filePath: string,
): Promise<{ trashed: boolean; bytes: number }> {
  const copy = getLibrary().find((item) => item.path === filePath);
  if (!copy) throw new Error("That file is not in the library.");
  if (!filePresent(filePath)) throw new Error(missingFileReason(filePath));

  const others = (findDuplicateGroup(duplicateKey(copy)) ?? []).filter(
    (item) => item.path !== filePath,
  );
  if (others.length === 0) {
    throw new Error("This is the only copy of the film.");
  }
  if (!others.some((item) => filePresent(item.path))) {
    throw new Error(
      others.length === 1
        ? "The other copy cannot be found right now, so this is the only one there is to keep."
        : "None of the other copies can be found right now, so this is the only one there is to keep.",
    );
  }

  if (canTrash) {
    await moveToTrash(filePath);
  } else {
    await rm(filePath);
    // And the sidecar macOS keeps beside it on an exFAT drive, for the reason
    // `deleteCleanupFiles` in lib/queue-tasks.ts gives.
    await rm(
      path.join(path.dirname(filePath), sidecarFor(path.basename(filePath))),
      { force: true },
    );
  }

  // The rows the next scan would prune, pruned now. Until then the library
  // would go on listing a copy that is in the Trash, and this page would go on
  // offering to throw it away.
  const dropProbe = db.prepare("DELETE FROM probes WHERE path = ?");
  const dropMovie = db.prepare("DELETE FROM movies WHERE path = ?");
  db.transaction(() => {
    dropProbe.run(filePath);
    dropMovie.run(filePath);
    // A version in the Trash is not one of the film's versions any more. The
    // copies left behind keep theirs, and the best of them is listed if this
    // was the main one — see `placeVersions`.
    forgetVersion(filePath);
  })();

  // Written down for the reason a discarded original is: it is over before the
  // rail could draw it, and "where did that copy go" is asked a week later.
  // Moved, not freed, while it is in the Trash — the space comes back when the
  // Trash is emptied, and not before.
  const gb = (copy.sizeBytes / 1e9).toFixed(1);
  recordRun({
    kind: "duplicate",
    title: copy.fileName,
    path: filePath,
    outcome: "done",
    finishedAt: Date.now(),
    detail: canTrash ? `${gb} GB moved to the Trash` : `${gb} GB freed`,
  });

  return { trashed: canTrash, bytes: copy.sizeBytes };
}
