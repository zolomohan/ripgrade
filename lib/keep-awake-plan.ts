/**
 * Whether the jobs on the rail add up to "the Mac must stay awake".
 *
 * Kept apart from lib/keep-awake.ts, which holds the process, so the decision
 * can be tested without a Mac, a job, or `server-only` in the way. The shape is
 * the job stream's own (`JobsSnapshot`), narrowed to the one field per job this
 * reads, so a snapshot can be passed straight in.
 */

/** A scan is busy in every one of its phases but the three resting ones. */
const SCAN_RESTING = new Set(["idle", "done", "error"]);

type Status = { status: string };

export type BusySnapshot = {
  scan: Status;
  dovi: Status;
  convert: Status;
  strip: Status;
  graft: Status;
  sweep: Status;
  thumbs: Status;
  /** A run of reads or conversions, non-null for as long as it has films. */
  dvRun: unknown;
};

/**
 * True while anything is reading or writing the library.
 *
 * A run counts even between its two steps, when neither the read nor the
 * convert job reads "running": the gap is the run choosing the next film, and
 * letting the Mac sleep there would end the night's work on the first one.
 */
export function isBusy(jobs: BusySnapshot): boolean {
  if (!SCAN_RESTING.has(jobs.scan.status)) return true;
  if (jobs.dvRun) return true;
  return [jobs.dovi, jobs.convert, jobs.strip, jobs.graft, jobs.sweep, jobs.thumbs].some(
    (job) => job.status === "running",
  );
}
