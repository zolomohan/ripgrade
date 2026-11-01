"use client";

import {
  stopConvert,
  stopFullDoviScan,
  stopGraft,
  stopStripAudio,
  stopThumbRebuild,
  stopUpgradeSweep,
} from "@/app/actions";
import { count, size } from "@/app/format";
import type { ProcessDetail } from "@/app/process-details";
import type { JobsSnapshot } from "@/lib/job-events";

/**
 * The five long jobs, described once.
 *
 * Two places draw them now — the rail at the foot of every screen, and the Jobs
 * page — and a job is the same job wherever it is drawn. Left in the rail, the
 * second copy would have started as a duplicate and ended as a disagreement:
 * the rail's conversion was called "DV P7 → P8" until it was not, and a page
 * holding its own copy of that string would still be saying it.
 *
 * The scan is not here. It belongs to the rail alone: it is the one job that
 * reports its own outcome in a closing line rather than a row, and the Jobs
 * page deliberately leaves it out.
 *
 * `apply` is passed in rather than read from the context here, so this stays a
 * plain function that both a rail and a page can call from wherever they hold
 * their own hooks.
 */

/** A running job, as both the rail draws it and the dialog explains it. */
export type JobRow = {
  key: string;
  name: string;
  percent?: number;
  /**
   * The film it is working on, where it works on one — the same path the log
   * writes against a finished run.
   *
   * Named separately rather than dug back out of `detail.rows`, because it is
   * not being shown here: it is what the Jobs page looks the film up by, so
   * that a job in progress can carry the poster and title the same job carries
   * once it is history.
   */
  path?: string;
  detail: ProcessDetail;
  stop?: () => Promise<void>;
};

export function jobRows(
  jobs: JobsSnapshot,
  apply: (patch: Partial<JobsSnapshot>) => void,
): JobRow[] {
  const { dovi, convert, strip, graft, sweep, thumbs, dvRun } = jobs;
  const rows: JobRow[] = [];

  /**
   * Where a run of conversions has got to, for whichever of its two jobs is
   * running at the moment.
   *
   * Both wear it, because both are the run: a film being read is the run
   * working on that film as much as the rewrite that follows is. Without this
   * the bar would say "3 of 12" for twenty minutes, then drop to nothing for
   * the twenty before it while the next film was read.
   */
  const runPlace = dvRun ? `${dvRun.index} of ${dvRun.total}` : undefined;
  const runRows = dvRun
    ? [
        { label: "In this run", value: runPlace! },
        { label: "Failed", value: count(dvRun.failed), quiet: !dvRun.failed },
        {
          label: "Ruled out",
          value: count(dvRun.ruledOut),
          quiet: !dvRun.ruledOut,
        },
        // Only once it has been asked: the rest of the time the run carries on
        // after this film, which is what a run is and needs no row to say.
        ...(dvRun.finishing
          ? [{ label: "After this film", value: "The run ends" }]
          : []),
      ]
    : [];

  if (dovi.status === "running") {
    rows.push({
      key: "dovi",
      name: runPlace
        ? `Reading DV · ${runPlace}`
        : `Reading DV · ${Math.round(dovi.percent)}%`,
      percent: dovi.percent,
      path: dovi.path,
      detail: {
        title: "Reading Dolby Vision",
        percent: dovi.percent,
        // What the reading is the first step of, where it is a step of
        // something: on its own a pass is a question being answered, and in a
        // run it is the half of a conversion that has to happen first.
        // A read run's passes are the whole job, and say nothing about after.
        stage:
          runPlace && dvRun?.mode === "convert"
            ? "Before converting it"
            : undefined,
        rows: [
          // One film for the whole pass, so it is the subject rather than the
          // thing in hand this second.
          ...(dovi.path
            ? [{ label: "File", value: dovi.path, mono: true }]
            : []),
          { label: "Frames read", value: count(dovi.frames) },
          ...runRows,
        ],
        startedAt: dovi.startedAt,
        note: runPlace
          ? "Stopping ends the run — the films it had not reached go back to the list."
          : undefined,
      },
      stop: () => stopFullDoviScan().then((job) => apply({ dovi: job })),
    });
  }

  if (sweep.status === "running") {
    // One job, three parts. The rail names whichever is running rather than
    // averaging them into a number that describes neither.
    const wishing = sweep.phase === "wishlist";
    const discing = sweep.phase === "discs";
    const done = discing
      ? sweep.discDone
      : wishing
        ? sweep.wishDone
        : sweep.done;
    const total = discing
      ? sweep.discTotal
      : wishing
        ? sweep.wishTotal
        : sweep.total;

    rows.push({
      key: "sweep",
      // What it is doing, not how far along it is: the bar under this line is
      // already the fraction, and saying it twice makes the name a readout.
      name: discing
        ? "Finding Discs"
        : wishing
          ? "Finding Wishlist"
          : "Finding Upgrades",
      percent: total ? (done / total) * 100 : 0,
      detail: {
        title: discing
          ? "Looking up the best releases"
          : wishing
            ? "Searching for wanted films"
            : "Sweeping for upgrades",
        percent: total ? (done / total) * 100 : 0,
        rows: [
          ...(sweep.current
            ? [{ label: "Film", value: sweep.current, mono: true }]
            : []),
          ...(discing
            ? [
                { label: "Looked up", value: count(sweep.discDone) },
                { label: "To look up", value: count(sweep.discTotal) },
              ]
            : wishing
              ? [
                  { label: "Searched", value: count(sweep.wishDone) },
                  { label: "To search", value: count(sweep.wishTotal) },
                  { label: "Found", value: count(sweep.wishFound) },
                  { label: "Upgrades found", value: count(sweep.found) },
                ]
              : [
                  { label: "Checked", value: count(sweep.done) },
                  { label: "To check", value: count(sweep.total) },
                  { label: "Found", value: count(sweep.found) },
                  {
                    label: "Fresh enough",
                    value: count(sweep.skipped),
                    quiet: !sweep.skipped,
                  },
                ]),
        ],
        startedAt: sweep.startedAt,
        note: discing
          ? "The ceiling each search is scored against, fetched from Blu-ray.com before any indexer is asked."
          : wishing
            ? "Films you want but do not have, asked of the same indexers."
            : "Stopping keeps every check already made; the next run resumes.",
      },
      stop: () => stopUpgradeSweep().then((job) => apply({ sweep: job })),
    });
  }

  if (thumbs.status === "running") {
    rows.push({
      key: "thumbs",
      name: `Thumbnails · ${count(thumbs.done)} of ${count(thumbs.total)}`,
      percent: thumbs.total ? (thumbs.done / thumbs.total) * 100 : 0,
      detail: {
        title: "Rebuilding thumbnails",
        percent: thumbs.total ? (thumbs.done / thumbs.total) * 100 : 0,
        rows: [
          ...(thumbs.current
            ? [{ label: "Folder", value: thumbs.current, mono: true }]
            : []),
          { label: "Done", value: count(thumbs.done) },
          { label: "To make", value: count(thumbs.total) },
          { label: "Ready", value: count(thumbs.ready) },
          {
            label: "Unreadable",
            value: count(thumbs.failed),
            quiet: !thumbs.failed,
          },
        ],
        startedAt: thumbs.startedAt,
        note: "Three widths per poster. What is made is kept if you stop.",
      },
      stop: () => stopThumbRebuild().then((job) => apply({ thumbs: job })),
    });
  }

  if (convert.status === "running") {
    // Bytes written, which both directions now report from their first second
    // — the step is only a backstop for a job that somehow arrives without a
    // figure, since a conversion with no bar at all reads as one that is not
    // running. It is deliberately not the primary: a step drawn as a fraction
    // is a bar that holds still for a whole pass and then jumps, and it jumps
    // *backwards* the moment a measured figure lands under it.
    const percent =
      convert.percent ??
      (convert.steps ? (convert.step / convert.steps) * 100 : 0);

    // The same job slot runs the conversion and the rebuild back out of it, so
    // the direction is the first thing the rail has to get right — the two
    // leave the film in opposite states and neither is the other's progress.
    const rebuild = convert.mode === "rebuild";

    rows.push({
      key: "convert",
      path: convert.path,
      // What is being done to the file, not how far in it is: the bar under
      // the line already says that, and "step 2 of 4" says nothing about which
      // four. The dialog is where the steps are named, and where the profiles
      // either side of the conversion are spelled out.
      name: rebuild
        ? "Dolby Vision Rebuild"
        : runPlace
          ? `Dolby Vision · ${runPlace}`
          : "Dolby Vision Conversion",
      percent,
      detail: {
        title: rebuild ? "Rebuilding Profile 7" : "Converting to Profile 8.1",
        percent,
        // What it is doing and how far in, in one line beside the figure. It
        // was two facts under two captions, one of them called "Step" sitting
        // directly under another called "Step".
        //
        // The readout goes between the two, where a job has one: it is a
        // measurement, so it belongs next to the percentage rather than tacked
        // onto the end of the name of what is happening.
        stage: [
          convert.label ?? "Starting",
          convert.readout,
          `step ${convert.step} of ${convert.steps}`,
        ]
          .filter(Boolean)
          .join(" · "),
        rows: [
          ...(convert.path
            ? [{ label: "File", value: convert.path, mono: true }]
            : []),
          ...runRows,
        ],
        command: convert.command,
        startedAt: convert.startedAt,
        output: convert.output,
        note: rebuild
          ? "The converted file is replaced only once the rebuild has been checked. Cancelling leaves it untouched."
          : runPlace
            ? "The original of each is kept beside it. Stopping ends the run — the films it had not reached go back to the list."
            : "The original is kept beside it. Cancelling leaves it untouched.",
      },
      stop: () => stopConvert().then((job) => apply({ convert: job })),
    });
  }

  if (strip.status === "running") {
    rows.push({
      key: "strip",
      path: strip.path,
      // What is being done, in the fewest words that still say which tracks:
      // "Remuxing" alone would not distinguish this from the conversion's own
      // second step, and the rail has room for one line.
      //
      // A run of them says where it has got to, because that is the one thing
      // the bar underneath cannot: it measures this file, and starts again at
      // nothing twenty times over.
      name: strip.batch
        ? `Removing audio · ${strip.batch.index} of ${strip.batch.total}`
        : "Removing audio",
      percent: strip.percent,
      detail: {
        title: "Removing audio tracks",
        percent: strip.percent,
        stage: [
          strip.label ?? "Starting",
          strip.batch &&
            `file ${strip.batch.index} of ${strip.batch.total}${
              strip.batch.failed ? ` · ${strip.batch.failed} failed so far` : ""
            }`,
        ]
          .filter(Boolean)
          .join(" · "),
        command: strip.command,
        output: strip.output,
        rows: [
          ...(strip.path
            ? [{ label: "File", value: strip.path, mono: true }]
            : []),
          ...(strip.removed !== undefined
            ? [{ label: "Removing", value: count(strip.removed) }]
            : []),
          ...(strip.kept !== undefined
            ? [{ label: "Keeping", value: count(strip.kept) }]
            : []),
          ...(strip.freedBytes !== undefined
            ? [{ label: "Frees", value: size(strip.freedBytes) }]
            : []),
          ...(strip.batch
            ? [
                {
                  label: "In this run",
                  value: `${strip.batch.index} of ${strip.batch.total}`,
                },
                {
                  label: "Failed",
                  value: count(strip.batch.failed),
                  quiet: !strip.batch.failed,
                },
              ]
            : []),
        ],
        startedAt: strip.startedAt,
        note: strip.batch
          ? "The original of each is kept beside it. Stopping ends the run — the files it had not reached go back to the list."
          : "The original is kept beside it. Cancelling leaves it untouched.",
      },
      stop: () => stopStripAudio().then((job) => apply({ strip: job })),
    });
  }

  if (graft.status === "running") {
    // Which step of how many, once anyone knows: the count depends on what
    // comparing the two videos finds, and that is the first step.
    const place =
      graft.step && graft.steps
        ? `step ${graft.step} of ${graft.steps}`
        : graft.step
          ? `step ${graft.step}`
          : undefined;
    rows.push({
      key: "graft",
      path: graft.path,
      name: "Adding Dolby Vision",
      percent: graft.percent,
      detail: {
        title: "Adding Dolby Vision",
        percent: graft.percent,
        stage: [graft.label ?? "Starting", place].filter(Boolean).join(" · "),
        command: graft.command,
        output: graft.output,
        rows: [
          ...(graft.path
            ? [{ label: "Building on", value: graft.path, mono: true }]
            : []),
          ...(graft.donor
            ? [{ label: "Dolby Vision from", value: graft.donor, mono: true }]
            : []),
          ...(graft.newPath
            ? [{ label: "New file", value: graft.newPath, mono: true }]
            : []),
          ...(graft.method
            ? [
                {
                  label: "How",
                  value:
                    graft.method === "copy"
                      ? "Same video — taking the Dolby Vision copy's video track"
                      : "Different encode — writing the metadata into this video",
                },
              ]
            : []),
          ...(graft.frames !== undefined
            ? [{ label: "Frames", value: count(graft.frames) }]
            : []),
        ],
        startedAt: graft.startedAt,
        note: "Neither copy is touched. Stopping throws away the half-made file.",
      },
      stop: () => stopGraft().then((job) => apply({ graft: job })),
    });
  }

  return rows;
}
