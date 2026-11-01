import "server-only";

import { getStripJob } from "@/lib/audio-strip";
import { artefactOf } from "@/lib/cleanup-names";
import { getConvertJob } from "@/lib/convert";
import { getDoviJob } from "@/lib/dovi";
import { getGraftJob } from "@/lib/dv-graft";
import { getJobRuns, type JobKind } from "@/lib/job-history";
import type { LibraryItem } from "@/lib/library";
import { filmsByPath, type TaskFilm } from "@/lib/queue-tasks";
import type { LoggedRun } from "./jobs-view";

/**
 * What every job page reads besides its own list: the log of the jobs it is
 * about, and the films those jobs and the running ones were working on.
 *
 * It was the body of the one jobs page, when there was one. Four pages ask it
 * now, each of a different slice of the log, so it is said once here rather
 * than four times with the poster lookup copied into each.
 */
export function jobLog(
  library: LibraryItem[],
  kinds: JobKind[],
): { runs: LoggedRun[]; films: Record<string, TaskFilm> } {
  const runs = getJobRuns().filter((run) => kinds.includes(run.kind));

  /**
   * The film each of the three film-shaped jobs is working on, asked of the
   * server because the job stream carries a path and not a poster.
   *
   * Read here rather than sent down the stream for the reason the log's are
   * resolved here: the artwork is the library's to answer, it changes without
   * the job changing, and a snapshot pushed to every open tab several times a
   * second is the last place to put a picture. The page re-renders when a job
   * starts, which is when this answer changes — see `JobsView`.
   *
   * All three whichever page this is: one is a handful of database reads, and
   * which page a running job belongs on is the view's to say.
   */
  const running = [getConvertJob(), getDoviJob(), getStripJob(), getGraftJob()]
    .filter((job) => job.status === "running")
    .map((job) => job.path);

  // Resolved here rather than stored on the row: a poster that was not on disk
  // when the job ran is on disk now, and a log that kept its own copy of the
  // artwork would still be showing the gap.
  const films = filmsByPath(
    [...runs.map((run) => run.path), ...running].filter(
      (path): path is string => Boolean(path),
    ),
    library,
  );

  return {
    runs: runs.map((run) => ({
      ...run,
      film: run.path ? films.get(run.path) : undefined,
      // A delete is logged under the name of the file that went, and that
      // name is what says which kind it was — the same reading the Cleanup
      // list itself is built from, made here because it is the server's.
      discarded:
        run.kind === "cleanup" ? artefactOf(run.title)?.kind : undefined,
    })),
    // A plain object rather than the Map itself: this crosses to a client
    // component, and the running rows only ever look one path up at a time.
    films: Object.fromEntries(films),
  };
}
