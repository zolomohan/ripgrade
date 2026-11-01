"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { useNow } from "@/app/clock";
import { EL_LABEL, EL_TITLE } from "@/app/dovi-convert";
import { size } from "@/app/format";
import { jobRows, type JobRow } from "@/app/job-rows";
import { useJobs } from "@/app/jobs-provider";
import { ListingBar, useListing, type Choice } from "@/app/listing";
import type { Layout } from "@/lib/layout";
import { PosterTile, TILE_GRID_RULED, TILE_READING } from "@/app/poster-tile";
import { ProcessDetails, type ProcessDetail } from "@/app/process-details";
import { CollapsibleSection, SectionHeading } from "@/app/section-heading";
import { stagger } from "@/app/stagger";
import { visibleOutput } from "@/lib/job-output";
import type { JobKind, JobRun } from "@/lib/job-history";
import type {
  AudioTask,
  CleanupFile,
  CleanupKind,
  DoviTask,
  TaskFilm,
} from "@/lib/queue-tasks";
import { posterName } from "@/lib/routes";
import {
  CLEANUP_GROUPS,
  CLEANUP_SORTS,
  CleanupList,
  cleanupOrder,
  CleanupRun,
  SweepLeftovers,
} from "./cleanup-list";
import { Poster } from "./poster";
import {
  AUDIO_SORTS,
  audioOrder,
  AudioQueued,
  AudioRun,
  AudioTasks,
  Chip,
  CONVERT_GROUPS,
  DOVI_SORTS,
  doviOrder,
  DoviQueued,
  doviQueueOf,
  DoviRun,
  DoviTasks,
  FILM_AUDIO_GROUPS,
  READ_GROUPS,
  READ_SORTS,
  RunAll,
  SelectFilms,
  SHOW_AUDIO_GROUPS,
} from "./task-list";

/** A run, with whatever the library still knows about the file it worked on. */
export type LoggedRun = JobRun & {
  film?: TaskFilm;
  /**
   * What a cleanup row threw away, read off the name it was logged under —
   * which is what puts it on the matching tab of the Cleanup page. Absent on
   * every other kind of run, and on a name nothing recognises any more.
   */
  discarded?: CleanupKind;
};

/**
 * A kind of work the library can do to its own files: what is outstanding,
 * what is happening now, and what happened.
 *
 * Those were two pages. The queue listed the Profile 7 files worth converting,
 * the audio nobody here will ever play and the originals both of those leave
 * behind; this page listed the jobs that did something about them. Which meant
 * the film you converted was on one page as a row to act on and on another as a
 * row that had been acted on, and the question you actually arrive with — is
 * this film done, and did it work — was answered half in each.
 *
 * So a tab is one subject end to end: what is left, then what is running, then
 * what ran. The two lists that are genuinely about somewhere else — a better
 * copy of a film you own, and a film you do not own — stay on the queue, which
 * is now a page about fetching and nothing else.
 *
 * The rail answers "what is running" in the corner of every screen and
 * deliberately answers nothing else — it is a glance, not a record. This is the
 * page you come to on purpose, so it can afford the rest: a conversion that
 * failed at four in the morning is exactly the thing nobody was watching the
 * corner of the screen for.
 *
 * The scan is not here, and neither is the upgrade sweep. Both run on a timer
 * as much as on a click — a sweep starts behind every scan, and a scan runs on
 * every boot — so a page listing them says "scanned 418 files" and "12
 * upgrades found" over and over, with the conversion that failed at four in the
 * morning somewhere underneath. Both are still in the rail while they run,
 * which is the right place for a job nobody asked for.
 *
 * The sweep also has a better record of itself than a row here would be. What
 * it found is the queue, kept until something is done about it; the row only
 * ever said how many.
 *
 * One kind of row was never in the running half at all: an original thrown away
 * is over in the time it takes to unlink it, so there is nothing for the rail to
 * have shown. It is here because this is the page that answers "what happened
 * to that file", and it is the only answer this app cannot give a second time.
 *
 * The running half is drawn from the same `jobRows` the rail uses, so the two
 * cannot end up describing the same job differently.
 *
 * It was one page with a tab per kind of work. Each kind is a page of its own
 * now, a row in the rail apiece — see `JOBS` in app/sidebar.tsx — and the tabs
 * that are left cut one kind of work in two: the Dolby Vision films still to be
 * read and the ones ready to convert, and the films and the shows whose tracks
 * could go. Cleanup is one list and has none. The duplicates are their own
 * view, since nothing about them runs — see ./duplicates/duplicates-view.tsx.
 */

/** Which page this is, by the work it is about. */
export type JobSubject = "dovi" | "tracks" | "cleanup";

/**
 * Each page's own lists, in the order its switch draws them.
 *
 * Read ahead of Convert because that is the order a film goes through them:
 * the read is what settles whether the conversion may happen, and a film it
 * has read moves one tab to the right — to Safe to convert or Don't convert. Named for what the tab does rather
 * than what it holds, as the Strip Tracks page itself is — every page here is a
 * job.
 */
const TABS = {
  dovi: [
    { key: "read", label: "Read" },
    { key: "convert", label: "Convert" },
  ],
  tracks: [
    { key: "films", label: "Films" },
    { key: "shows", label: "Shows" },
  ],
  // Everything first, then one tab per kind of file — named after the page
  // whose job left it, as the rail names them, with the wreckage last. An
  // original kept beside a conversion and one kept beside a track removal are
  // the same decision about different films, and a list of one kind is the
  // one where "delete the lot" is a single thought.
  cleanup: [
    { key: "all", label: "All" },
    { key: "dolby-vision", label: "Dolby Vision" },
    { key: "strip-tracks", label: "Strip Tracks" },
    { key: "leftovers", label: "Leftovers" },
  ],
} as const;

type Tab = (typeof TABS)[JobSubject][number]["key"];

/** Which kind of file each Cleanup tab past the first holds. */
const CLEANUP_TAB_KIND: Partial<Record<Tab, CleanupKind>> = {
  "dolby-vision": "dovi-backup",
  "strip-tracks": "audio-backup",
  leftovers: "leftover",
};

/** One empty set for every list not being ticked, rather than one per render. */
const EMPTY: ReadonlySet<string> = new Set();

/**
 * What ticking rows on each tab is for, said on the button that starts it.
 *
 * One button, three meanings, and an icon that can say none of them. The
 * difference matters most on the tab where the answer is irreversible.
 */
const PICKING: Record<Tab, string> = {
  read: "Tick several films and read each of them end to end, one after another",
  convert: "Tick several films and convert them one after another",
  films:
    "Tick several films and remove the tracks each of them proposes, one after another",
  shows:
    "Tick several episodes and remove the tracks each of them proposes, one after another",
  all: "Tick several rows and delete them together",
  "dolby-vision": "Tick several originals and delete them together",
  "strip-tracks": "Tick several originals and delete them together",
  leftovers: "Tick several leftovers and delete them together",
};

/**
 * A Cleanup tab of one kind has no use for ordering or cutting by kind — every
 * row on it is the same one.
 */
const ONE_KIND_SORTS = CLEANUP_SORTS.filter((option) => option.key !== "kind");
const ONE_KIND_GROUPS = CLEANUP_GROUPS.filter(
  (option) => option.key !== "kind",
);

/** Each list's own orders and cuts; the first of each is what it opens in. */
const SORTS: Record<Tab, Choice[]> = {
  read: READ_SORTS,
  convert: DOVI_SORTS,
  films: AUDIO_SORTS,
  shows: AUDIO_SORTS,
  all: CLEANUP_SORTS,
  "dolby-vision": ONE_KIND_SORTS,
  "strip-tracks": ONE_KIND_SORTS,
  leftovers: ONE_KIND_SORTS,
};

const GROUPS: Record<Tab, Choice[]> = {
  read: READ_GROUPS,
  convert: CONVERT_GROUPS,
  films: FILM_AUDIO_GROUPS,
  shows: SHOW_AUDIO_GROUPS,
  all: CLEANUP_GROUPS,
  "dolby-vision": ONE_KIND_GROUPS,
  "strip-tracks": ONE_KIND_GROUPS,
  leftovers: ONE_KIND_GROUPS,
};

/**
 * Thumbnails are under Cleanup for want of a truer home: a rebuild is the one
 * job here that is about this app's own cache rather than about the films, and
 * a page of its own for a job you run twice a year is a page that is empty
 * every other day of it. Cleanup is where the app's housekeeping already lives.
 */
const CLEANUP_KINDS: JobKind[] = ["cleanup", "thumbs"];

const KIND_LABEL: Record<string, string> = {
  convert: "Dolby Vision conversion",
  strip: "Audio removal",
  dovi: "Dolby Vision read",
  thumbs: "Thumbnails",
  // The only kind here that never had a running half. It is the name the page
  // that sweeps these files carries, because that is where most of them are
  // deleted from and the word someone would come here looking for.
  cleanup: "Cleanup",
  // The other kind with no running half, which the Duplicates page keeps.
  duplicate: "Duplicate removed",
  // And the job that page starts, which it keeps the record of too.
  graft: "Dolby Vision added",
};

/** The outcome, as a word and the colour that word is worth. */
const OUTCOME: Record<string, { label: string; tone: string }> = {
  done: { label: "Done", tone: "text-emerald-600 dark:text-emerald-400" },
  error: { label: "Failed", tone: "text-red-600 dark:text-red-400" },
  cancelled: { label: "Stopped", tone: "opacity-50" },
};

/**
 * 4m 12s, or 1h 22m once it has been going long enough to need the hours.
 *
 * Two ends rather than a run, because a job that is still going has no
 * finishing time to be measured against and the clock stands in for one — the
 * same figure either way, which is the point: a conversion reads as forty
 * minutes in whether it is running or over.
 */
function took(startedAt: number | undefined, endedAt: number) {
  if (startedAt === undefined || !endedAt) return undefined;
  const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * When it finished, in the terms the answer is wanted in: minutes ago while it
 * is still this hour, then a clock time, then a date. Nobody reading a job log
 * wants "14/08/2026, 04:12" for something that ended while they were reading.
 */
function when(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const day = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });

  // No clock yet — the server, and the first paint after it. The absolute form
  // is true whenever it is read, which is what a server-rendered time has to be.
  if (!now) return `${day}, ${time}`;

  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return time;
  return `${day}, ${time}`;
}

/**
 * The figure a fact leads with, split from the words around it.
 *
 * "6.38 GB discarded" is a number and a caption for it, and the number is the
 * part anyone scanning the list is looking for. A fact with no figure — "runtime
 * matched" — comes back whole and is simply muted.
 */
const FIGURE = /^([\d.,]+(?:\s?[A-Za-z%]+)?)\s+(.+)$/;

/**
 * What the run did.
 *
 * Every job writes its closing facts as one string joined by a middle dot,
 * which is one thing to store and the wrong thing to read: a row of uniform
 * grey where the only parts that matter are the measurements.
 *
 * So the type does the separating rather than a box around each fact — the
 * figures at full strength, the words that caption them dropped back, the dots
 * dropped further still. Nothing is boxed, because none of these are labels;
 * they are readings, and a reading wants weight, not an outline.
 *
 * A failure is left as prose, in red. It is one fact, a sentence rather than a
 * measurement, and it is the row's whole point.
 */
function Detail({ run }: { run: LoggedRun }) {
  if (run.outcome === "error") {
    return (
      <p className="text-xs break-words text-red-600 dark:text-red-400">
        {run.detail}
      </p>
    );
  }

  const facts = run.detail?.split(" · ") ?? [];

  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
      {facts.map((fact, index) => {
        const [, figure, words] = FIGURE.exec(fact) ?? [];

        return (
          <span key={fact} className="flex items-baseline gap-1.5">
            {index > 0 && <span className="opacity-20">·</span>}
            {figure ? (
              <>
                <span className="font-medium tabular-nums">{figure}</span>
                <span className="opacity-45">{words}</span>
              </>
            ) : (
              <span className="opacity-45">{fact}</span>
            )}
          </span>
        );
      })}
    </p>
  );
}

/**
 * One job in progress, drawn as the run it is about to become.
 *
 * It used to be a title, a percentage and a bar — which said what was happening
 * but not what it was happening *to*, so the film you started a conversion on
 * was named only in the dialog behind a Details link, and the row above it in
 * the history had its poster. One list, two ways of describing the same film.
 *
 * So the layout is the finished row's, fact for fact: the poster on the left,
 * the film's title and file under it, and what the job is doing where the
 * finished row says what it did. A Dolby Vision job swaps the file for its
 * layer and its size — see `RunningFacts`. What differs is only what a running job can
 * answer — a percentage rather than an outcome, the time so far rather than the
 * time it took, and a bar under it all.
 */
/**
 * What a Dolby Vision job says under the film's name in place of the file's:
 * the layer and the size, which are what its pending row said a moment before.
 *
 * The file's name is a release tag — the same forty characters of dots and
 * group names on every film on these two queues — and it was the one line on
 * the running row that changed nothing about what you would do. The layer is
 * the reason the film is on the list at all, and the size is how long it is
 * going to take; a film that moves from pending to running keeps both.
 */
type RunningFacts = { layer?: string; layerTitle?: string; bytes?: number };

function Running({
  row,
  film,
  facts,
  now,
  index,
  onDetails,
}: {
  row: JobRow;
  film?: TaskFilm;
  /** Set on a Dolby Vision job, and drawn instead of the file's name. */
  facts?: RunningFacts;
  now: number;
  index: number;
  onDetails: () => void;
}) {
  const elapsed = took(row.detail.startedAt, now);
  // The file's own name, which is what the log shows on the line under the
  // title. A job with no film — a sweep, a thumbnail rebuild — has none, and
  // the layout closes up around it rather than printing an empty line.
  const fileName = row.path?.split("/").pop();

  return (
    // The whole row opens the dialog, drawn the way the queue draws a row that
    // opens something: a Details link beside a poster and a title was a target
    // the size of a word inside a target the size of the row, and only the word
    // did anything.
    <li
      role="button"
      tabIndex={0}
      onClick={onDetails}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onDetails();
        }
      }}
      aria-label={`${row.detail.title} — progress`}
      style={stagger(index)}
      className="glow row-enter group -mx-4 flex cursor-pointer items-start gap-4 rounded-row px-4 py-4 transition-colors hover:bg-surface"
    >
      <Poster film={film} />

      <div className="flex min-h-24 min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          {/* The clock rides the title line, at the far end of it. It was a
              line of its own under the file name, behind the job's own name —
              "Converting to Profile 8.1 · 4m 12s" — which put the one figure
              that changes while you watch at the end of a sentence that never
              does. The name went with it: what the job is doing is said twice
              more in this row, by the stage under the bar and by the dialog
              the row opens, and a third telling in smaller type was the row
              explaining itself rather than reporting. */}
          <div className="flex min-w-0 items-baseline justify-between gap-3">
            <p className="min-w-0 truncate text-sm font-medium">
              {film?.title ?? fileName ?? row.detail.title}
              {film?.year && (
                <span className="ml-2 text-xs opacity-40">{film.year}</span>
              )}
            </p>
            {elapsed && (
              <span className="shrink-0 text-xs tabular-nums opacity-45">
                {elapsed}
              </span>
            )}
          </div>
          {facts ? (
            // The pending row's chip and figure, in the pending row's order.
            <p className="mt-1 flex min-w-0 items-center gap-2">
              {facts.layer && (
                <Chip title={facts.layerTitle}>{facts.layer}</Chip>
              )}
              {facts.bytes !== undefined && (
                <span className="text-xs tabular-nums opacity-40">
                  {size(facts.bytes)}
                </span>
              )}
            </p>
          ) : (
            fileName && (
              <p
                className="min-w-0 truncate font-mono text-xs opacity-55"
                title={row.path}
              >
                {fileName}
              </p>
            )
          )}
        </div>

        {/* Ranged off the bottom, so what the job is doing lands on the
            poster's foot exactly where a finished row's facts do. */}
        <div className="mt-auto flex flex-col gap-1.5">
          {row.detail.stage && (
            <p className="text-xs opacity-45">{row.detail.stage}</p>
          )}

          {/* The figure at the end of the bar rather than up in the corner: it
              is a reading of the bar, and read beside it there is nothing to
              carry across the row. A fixed column for it, so the bar does not
              shorten by a character as the number passes ten and a hundred. */}
          {row.percent !== undefined && (
            <div className="flex items-center gap-3">
              <div className="bar-track bar-track-thin flex-1">
                <div
                  className="bar-fill motion-safe:transition-[width] motion-safe:duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(0, row.percent))}%`,
                  }}
                />
              </div>
              <span className="w-9 shrink-0 text-right text-xs tabular-nums opacity-55">
                {Math.round(row.percent)}%
              </span>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * The same job in progress, as the poster of the film it is working on.
 *
 * The running half of this page has always been the finished row's layout with
 * the facts a job can answer swapped in, and that holds a step further: this is
 * the pending tile with the same swap made. What is outstanding and what is
 * under way sit one section apart on the same grid, and a film that moves from
 * one to the other should not change shape on the way.
 *
 * A sweep or a thumbnail rebuild has no film and so no picture — the empty frame
 * stands for it, as it does on the cleanup grid, and the title falls back to the
 * job's own name.
 */
function RunningTile({
  row,
  film,
  facts,
  now,
  index,
  onDetails,
}: {
  row: JobRow;
  film?: TaskFilm;
  /** See `Running`. On a tile they are the muted line a pending tile has. */
  facts?: RunningFacts;
  now: number;
  index: number;
  onDetails: () => void;
}) {
  const elapsed = took(row.detail.startedAt, now);
  const fileName = row.path?.split("/").pop();

  return (
    <PosterTile
      poster={
        film && {
          src: film.poster,
          remote: film.posterRemote,
          version: film.artAt,
        }
      }
      transitionName={film ? posterName(film.path) : undefined}
      title={film?.title ?? fileName ?? row.detail.title}
      year={film?.year}
      episode={film?.episode}
      fileName={facts ? undefined : fileName}
      facts={
        facts && [facts.layer, facts.bytes !== undefined && size(facts.bytes)]
      }
      factsTitle={facts?.layerTitle}
      // The clock, in the corner the pending tiles keep their reading in: on a
      // job that is running the one figure that changes while you watch is how
      // long it has been going, and the percentage belongs on the bar.
      badge={
        elapsed ? <span className={TILE_READING}>{elapsed}</span> : undefined
      }
      status={
        <>
          {row.percent !== undefined && (
            <div className="bar-track bar-track-thin">
              <div
                className="bar-fill motion-safe:transition-[width] motion-safe:duration-300"
                style={{
                  width: `${Math.min(100, Math.max(0, row.percent))}%`,
                }}
              />
            </div>
          )}
          <div className="flex items-baseline gap-2 text-[11px] text-white">
            <span className="min-w-0 truncate opacity-80">
              {row.detail.stage ?? row.detail.title}
            </span>
            {row.percent !== undefined && (
              <span className="ml-auto shrink-0 tabular-nums">
                {Math.round(row.percent)}%
              </span>
            )}
          </div>
        </>
      }
      label={`${row.detail.title} — progress`}
      index={index}
      onOpen={onDetails}
    />
  );
}

/**
 * One finished run, opening onto what it printed.
 *
 * The output used to unfold in place behind a Show output link, which is the
 * same mistake the running rows made with their Details link: a target the size
 * of a word inside a row that was doing nothing, and a log that pushed the rest
 * of the history down the page to be read in a strip four lines high. The row
 * is the target now, and the output is shown in the dialog a running job's is
 * shown in — one panel, whether the job is going or finished.
 *
 * What the dialog holds that the row cannot: the command the run actually was,
 * and the tail of what the tool said. A run with neither stays a row, because a
 * row that opens an empty dialog is worse than a row that does nothing.
 */
function Run({
  run,
  now,
  index,
  onOpen,
}: {
  run: LoggedRun;
  now: number;
  index: number;
  onOpen?: () => void;
}) {
  const outcome = OUTCOME[run.outcome] ?? OUTCOME.done;
  const duration = took(run.startedAt, run.finishedAt);

  return (
    <li
      {...(onOpen && {
        role: "button",
        tabIndex: 0,
        onClick: onOpen,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen();
          }
        },
        "aria-label": `${run.title} — output`,
      })}
      style={stagger(index)}
      className={`row-enter -mx-4 flex items-start gap-4 rounded-row px-4 py-4 ${
        onOpen
          ? "glow group cursor-pointer transition-colors hover:bg-surface"
          : ""
      }`}
    >
      {/* Not named for a transition. A row here opens a dialog rather than
          the film, and a film run twice — a conversion stopped, then run
          again — is two rows of one poster claiming one name, which aborts
          every transition on the page. See `Poster`. */}
      <Poster film={run.film} transition={false} />

      {/* At least as tall as the poster, so the column has two edges to range
          against rather than one: what the row is starts at the poster's top,
          what the run did sits at its foot, and the space between them is the
          poster rather than a gap. */}
      <div className="flex min-h-24 min-w-0 flex-1 flex-col gap-2">
        {/* Not wrapping, which is the bug you saw: a flex line breaks on its
            items' natural widths, and `truncate` does not make a long release
            name narrow — it is still max-content wide as far as the algorithm
            is concerned, it just paints an ellipsis afterwards. So a row whose
            filename ran long pushed the time onto a second line, where it came
            to rest beside the filename rather than up on the title.

            Held on one line, the left column shrinks instead — which is what
            the truncation was there for — and the time sits at the top right of
            every row in the log, however long the name beside it. */}
        <div className="flex justify-between gap-x-4">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {/* The film's name where the library still knows it, and the file's
                own where it does not — a log outlives what it describes. */}
            <p className="min-w-0 truncate text-sm font-medium">
              {run.film?.title ?? run.title}
              {run.film?.year && (
                <span className="ml-2 text-xs opacity-40">{run.film.year}</span>
              )}
            </p>
            <p
              className="min-w-0 truncate font-mono text-xs opacity-55"
              title={run.path}
            >
              {run.title}
            </p>
            {/* The job's name led a third line here — "Audio removal", "Dolby
                Vision read" — and it was the one fact on the row nobody was
                reading it for: the section is cut by kind, and each row already
                says what it did underneath. "3 audio removed · 4.2 GB freed" is
                not something a conversion says. The duration that shared that
                line has gone up beside the time it finished, where the other
                fact about when this happened already was. */}
          </div>

          {/* When it happened, and how long it took — one fact in two parts,
              so they sit in one line rather than at opposite corners of the
              row.

              The outcome only speaks when it is not "Done".

              It used to say all three, and "Done" is what almost every row in
              a log is: a word on forty rows out of forty-two says nothing
              about any of them, and putting it in green spent the one channel
              this row has on the case that needs no attention. The same
              argument that took the KEPT chip off the track picker's tables.
              What is left is the two that are worth spotting from across the
              page, in the colours this app already reads as "wrong" and
              "unfinished" — and a row saying nothing is a row that worked,
              which is the reading it had anyway once you had seen four greens
              in a row.

              Still said for anything not looking at the colour: the word is
              there for a screen reader on every row, and the dialog behind the
              row states the outcome outright in its table.

              Set like the two facts beside it and joined to them by the same
              bullet, rather than as a bolder word standing apart: what happened
              to this run, when, and how long it took are one reading. Only its
              colour separates it, which is the one thing about it worth
              separating. */}
          <div className="flex h-fit shrink-0 items-baseline gap-1.5 text-xs">
            {run.outcome === "done" ? (
              <span className="sr-only">{outcome.label}</span>
            ) : (
              <>
                <span className={outcome.tone}>{outcome.label}</span>
                <span aria-hidden className="opacity-20">
                  ·
                </span>
              </>
            )}

            <span className="tabular-nums opacity-40">
              {when(run.finishedAt, now)}
            </span>

            {duration && (
              <>
                <span aria-hidden className="opacity-20">
                  ·
                </span>
                <span className="tabular-nums opacity-40">{duration}</span>
              </>
            )}
          </div>
        </div>

        {/* `mt-auto` is what ranges this off the bottom: it takes the slack the
            poster's height leaves in the column, so what the run did lands on
            the poster's bottom edge however short the lines above it are. */}
        <div className="mt-auto flex flex-col gap-1.5">
          {run.detail && <Detail run={run} />}
        </div>
      </div>
    </li>
  );
}

/**
 * A finished run, said in the terms the running dialog says a job in.
 *
 * The same panel draws both, so the facts have to arrive in the same shape: the
 * measurements as a table, the output as the block under it. What a run has and
 * a job does not is an ending, so that is what the table leads with — and what
 * it did, which is the row's own line of facts, closes it, since the row it was
 * read on is behind the dialog now.
 */
function finished(run: LoggedRun, now: number): ProcessDetail {
  const duration = took(run.startedAt, run.finishedAt);

  return {
    title: run.film?.title ?? run.title,
    // The head every dialog about a file wears, where the library still knows
    // which file this was. A cleanup whose film has since been renamed away has
    // no film to show, and falls back to the plain title — which for that row
    // is the name of the file that went.
    film: run.film,
    rows: [
      { label: "Job", value: KIND_LABEL[run.kind] ?? run.kind },
      { label: "Outcome", value: (OUTCOME[run.outcome] ?? OUTCOME.done).label },
      { label: "Finished", value: when(run.finishedAt, now) },
      ...(duration ? [{ label: "Took", value: duration }] : []),
      { label: "File", value: run.title, mono: true },
    ],
    // Only the log has these — see `JobRun.removedTracks`. A run from before
    // they were kept simply draws no such block.
    removedTracks: run.removedTracks,
    // What was run, above what it printed — the same order and the same block
    // the running dialog puts them in, because they are the same two facts.
    // Null on the older rows, which were written before the log kept it.
    command: run.command,
    output: run.output,
    note: run.detail,
  };
}

/**
 * The record of what ran, shut until it is asked for, and the panel each row
 * opens onto.
 *
 * Its own component because two kinds of page draw it: the three where work
 * runs, and the duplicates, where nothing runs and the record of what was
 * thrown away is the only history there is.
 */
export function JobHistory({ runs }: { runs: LoggedRun[] }) {
  // The run whose output is being read, held by id: the log is re-fetched on
  // every refresh, so the object this page was rendered with is not the one it
  // will be holding a moment later.
  const [reading, setReading] = useState<number | null>(null);
  const now = useNow();
  const read = runs.find((run) => run.id === reading) ?? null;

  return (
    <>
      {/* Shut on arrival, unlike the sections above it: the running job and
          the work still outstanding are what these pages are opened for, and
          the record of what already ran is what you go looking for once — see
          `CollapsibleSection`. */}
      {runs.length > 0 && (
        <CollapsibleSection label="History" count={runs.length}>
          <ul className="ruled flex flex-col">
            {runs.map((run, index) => (
              <Run
                key={run.id}
                run={run}
                now={now}
                index={index}
                // Openable when the dialog would have something the row does
                // not: what was run, or what it printed. A run with neither —
                // a thumbnail rebuild, this app's own work — stays a row.
                onOpen={
                  run.command || visibleOutput(run.output).length > 0
                    ? () => setReading(run.id)
                    : undefined
                }
              />
            ))}
          </ul>
        </CollapsibleSection>
      )}

      {/* The panel a running job is shown in, for a job that is over. Nothing
          to stop and nothing left to count, so it arrives with neither — a
          table of what happened and the log under it. */}
      <ProcessDetails
        detail={read ? finished(read, now) : null}
        onClose={() => setReading(null)}
        label={read ? `${read.title} — output` : undefined}
      />
    </>
  );
}

export function JobsView({
  subject,
  runs,
  films,
  dovi = [],
  ruledOut = [],
  keepingEl = false,
  audio = [],
  cleanup = [],
  layout,
}: {
  /** Which page this is, by the work it is about. */
  subject: JobSubject;
  /** The log, already cut to this page's kinds of job. */
  runs: LoggedRun[];
  /** What the library knows about the films the running jobs are working on. */
  films: Record<string, TaskFilm>;
  /** The outstanding work — only this page's list is handed down. */
  dovi?: DoviTask[];
  /** The Profile 7 films a read ruled out — see `doviRuledOut`. */
  ruledOut?: DoviTask[];
  /** Whether a conversion started from here keeps the layer it discards. */
  keepingEl?: boolean;
  /** Posters or rows, as answered once under Settings → Themes. */
  layout: Layout;
  audio?: AudioTask[];
  cleanup?: CleanupFile[];
}) {
  // The page's own switch. `subject` is fixed for the life of a page, so the
  // hook is asked about the same tabs on every render.
  const listing = useListing<Tab>(TABS[subject], SORTS, GROUPS);
  const tab = listing.tab;

  const { jobs, apply, subscribe } = useJobs();
  const router = useRouter();
  const [stopping, setStopping] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  /**
   * Which list is being ticked rather than read, and what has been ticked in
   * it.
   *
   * Here rather than in the lists because the button that turns it off is in
   * the bar over the page — the one slot on this layout that belongs to the tab
   * as a whole — and turning the boxes off has to drop what they were holding.
   * The lists are where a tick means something; this is where it is put down.
   *
   * The tab it belongs to travels with it, so the mode is a fact about one
   * list rather than about the page: the two halves of a page hold different
   * films, and a set ticked on the films means nothing to the shows.
   */
  const [picking, setPicking] = useState<{
    tab: Tab;
    chosen: ReadonlySet<string>;
  } | null>(null);

  const selecting = picking?.tab === tab;
  const chosen = selecting ? picking.chosen : EMPTY;
  const setChosen = (next: ReadonlySet<string>) =>
    setPicking({ tab, chosen: next });

  /** Out of the mode, and empty-handed. Both ends of it do the same thing. */
  const stopSelecting = () => setPicking(null);

  // Zero until the browser has one, which `when` reads as "print a time rather
  // than a distance from now": "3m ago" has no meaning on a server that
  // rendered it some unknown time before it was read.
  const now = useNow();

  /** Which of the two Dolby Vision queues this tab is, if it is one. */
  const dvQueue = tab === "read" || tab === "convert" ? tab : null;
  /** And which half of the library, on the page that strips tracks. */
  const audioKind =
    tab === "films" ? "movie" : tab === "shows" ? "episode" : null;
  /** And which kind of file, on a Cleanup tab past All. */
  const cleanupKind = CLEANUP_TAB_KIND[tab];

  const doviByPath = new Map(dovi.map((task) => [task.path, task]));

  /**
   * What a running Dolby Vision job prints under its film's name — see
   * `RunningFacts`. Undefined everywhere else, and where neither fact is known,
   * which leaves the row its file name rather than nothing.
   */
  const doviFacts = (row: JobRow): RunningFacts | undefined => {
    if (!dvQueue || !row.path) return undefined;
    const task = doviByPath.get(row.path);
    const bytes = task?.sizeBytes ?? films[row.path]?.sizeBytes;
    const layer = task?.el && EL_LABEL[task.el];
    if (!layer && bytes === undefined) return undefined;
    return {
      layer,
      layerTitle: task?.el ? EL_TITLE[task.el] : undefined,
      bytes,
    };
  };

  /**
   * Which Dolby Vision queue a full read belongs to.
   *
   * A conversion is always Convert's. A read is whichever queue its film is
   * on — a read started from Read is the whole job, and one on a film Convert
   * already holds is a re-read — except inside a run, where it is the run's:
   * a run of conversions reads what it has to on the way, and that read is
   * the conversion working, not a film that wandered onto the other list.
   */
  const doviSide = (path?: string): "read" | "convert" => {
    const run = jobs.dvRun;
    if (run && path && run.current === path) return run.mode;
    const task = path ? doviByPath.get(path) : undefined;
    return task ? doviQueueOf(task) : "read";
  };

  // Which half of the library a removal is working on, by the film the server
  // looked up for it. One it could not place is drawn on both halves rather
  // than on neither.
  const kindAt = (path?: string) => (path ? films[path]?.kind : undefined);

  /**
   * Whether a running job is this tab's, by the key `jobRows` gives it.
   *
   * Filtered here rather than asked of `jobRows`, because the rail is the one
   * that wants all of them and a shared list with a flag on it is two lists
   * pretending to be one. The sweep is on no tab, which is how these pages
   * leave it to the rail — see the note at the top.
   */
  function belongs(row: JobRow): boolean {
    switch (tab) {
      case "read":
        return row.key === "dovi" && doviSide(row.path) === "read";
      case "convert":
        return (
          row.key === "convert" ||
          (row.key === "dovi" && doviSide(row.path) === "convert")
        );
      case "films":
        return row.key === "strip" && kindAt(row.path) !== "episode";
      case "shows":
        return row.key === "strip" && kindAt(row.path) !== "movie";
      // A thumbnail rebuild is housekeeping of no one kind of file, so it is
      // on the tab that is all of them.
      case "all":
        return row.key === "thumbs";
      case "dolby-vision":
      case "strip-tracks":
      case "leftovers":
        return false;
    }
  }

  /**
   * And the tab's own history, cut the same way.
   *
   * A removal whose film has since left the library cannot say which half it
   * was, so it stays on both: a log that dropped it would be a log with a
   * hole where the one row somebody came looking for should be.
   */
  function logs(run: LoggedRun): boolean {
    switch (tab) {
      case "read":
        return run.kind === "dovi";
      case "convert":
        return run.kind === "convert";
      case "films":
        return run.kind === "strip" && run.film?.kind !== "episode";
      case "shows":
        return run.kind === "strip" && run.film?.kind !== "movie";
      case "all":
        return CLEANUP_KINDS.includes(run.kind);
      // Nothing logs a leftover — see lib/job-history.ts — so that tab's
      // history is always empty, and the section with it.
      case "dolby-vision":
      case "strip-tracks":
      case "leftovers":
        return run.kind === "cleanup" && run.discarded === cleanupKind;
    }
  }

  const jobbing = jobRows(jobs, apply);
  const running = jobbing.filter(belongs);
  const logged = runs.filter(logs);

  /**
   * The files something is being done to right now.
   *
   * The lists below were rendered by the server out of what the last scan
   * derived, and nothing about a file changes at the moment a job starts on it
   * — so a conversion or a removal left its film sitting in Pending, under a
   * Running section drawing the same film with the same progress bar. Twice on
   * one screen, and the second one saying it had not been started yet.
   *
   * Work that has started is not outstanding, so it leaves the list the instant
   * it starts and comes back only if it fails. Taken from every running job
   * rather than this tab's, because the answer is about the file: one rewrite
   * runs at a time across the whole app, and a film being stripped is not
   * pending anywhere.
   *
   * The gap between a Dolby Vision pass finishing and its conversion starting
   * is deliberately not covered: nothing is running during that round trip, so
   * the row stays where it is and says it is starting — see `DoviTasks`.
   */
  const inFlight = new Set(
    jobbing.map((row) => row.path).filter((path) => path !== undefined),
  );

  /**
   * The films a run of reads or conversions has been started on and not
   * reached yet.
   *
   * Out of the pending list for the reason the audio queue's are, and read from
   * its own corner of the snapshot rather than from a job: a run of conversions
   * spends half its life in the full pass, and the conversion job reads idle
   * throughout that. See lib/dovi-run.ts.
   *
   * Drawn on the queue whose run it is. Out of the other queue's pending list
   * too, which costs nothing: a run only ever takes films off one of them.
   */
  const dvRun = jobs.dvRun;
  const dvQueued = dvRun?.queue ?? [];
  const doviTab = dvQueue
    ? dovi.filter((task) => doviQueueOf(task) === dvQueue)
    : [];
  const doviPending = doviTab.filter(
    (task) => !inFlight.has(task.path) && !dvQueued.includes(task.path),
  );
  const doviQueued =
    dvRun && dvRun.mode === dvQueue
      ? dvQueued
          .map((path) => doviByPath.get(path))
          .filter((task) => task !== undefined)
      : [];

  /**
   * The films a run of removals has been started on and has not reached yet.
   *
   * Out of the pending list for the same reason the running one is out of it:
   * they have been acted on. A row still offering to start them would be a row
   * that starts them twice — and the second press would be refused by the
   * server anyway, which is a worse way to find out.
   *
   * In the queue's order rather than the tab's, because that is the only thing
   * this section knows that the one below it does not. The lookup is by path
   * against this half's own list, so a queued episode is not drawn among the
   * films, and a queued film whose row has since gone simply is not drawn.
   *
   * Read only while the removal is running. The job keeps its last state
   * forever after — that is how "done" can be reported to a page that has just
   * connected — so a run stopped halfway would otherwise go on holding the
   * films it never reached out of the list they belong back in.
   */
  const audioTab = audioKind
    ? audio.filter((task) => task.kind === audioKind)
    : [];
  const audioGroups = tab === "shows" ? SHOW_AUDIO_GROUPS : FILM_AUDIO_GROUPS;
  const queued =
    jobs.strip.status === "running" ? (jobs.strip.queue ?? []) : [];
  const byPath = new Map(audioTab.map((task) => [task.path, task]));
  const audioQueued = queued
    .map((path) => byPath.get(path))
    .filter((task) => task !== undefined);

  const audioPending = audioTab.filter(
    (task) => !inFlight.has(task.path) && !queued.includes(task.path),
  );

  /**
   * The pending rows in the order the list draws them, and which of them are
   * ticked.
   *
   * Worked out here as well as in the list because the button that starts a
   * run stands in the bar over it. Order matters as far as this: a run happens
   * in the order the rows are read in.
   *
   * A film on a drive that is away is not among the ones a run can take, so it
   * is not among the ones Select all takes either — the same refusal its own
   * dialog gives, made before the ticks rather than after.
   */
  const audioRows = audioOrder(
    audioPending,
    listing.sort,
    listing.group,
    audioGroups,
  );
  const audioChosen = audioRows.filter((task) => chosen.has(task.path));
  const audioPickable = audioRows.filter((task) => !task.offline);

  const doviGroups = dvQueue === "convert" ? CONVERT_GROUPS : READ_GROUPS;
  const doviRows = doviOrder(
    doviPending,
    listing.sort,
    listing.group,
    doviGroups,
  );
  const doviChosen = doviRows.filter((task) => chosen.has(task.path));
  const doviPickable = doviRows.filter((task) => !task.offline);

  const cleanupTab = cleanupKind
    ? cleanup.filter((file) => file.kind === cleanupKind)
    : cleanup;
  const cleanupRows = cleanupOrder(cleanupTab, listing.sort, listing.group);
  const cleanupChosen = cleanupRows.filter((file) => chosen.has(file.path));
  const cleanupPickable = cleanupRows.filter((file) => !file.offline);

  // How much outstanding work this tab has, which is the same question each
  // list asks itself before deciding to draw its empty state instead. Asked
  // here too so the heading above the list can go when the list does.
  const pending = dvQueue
    ? doviPending.length
    : audioKind
      ? audioPending.length
      : cleanupTab.length;

  /**
   * Everything this tab had to do is being done — the list is empty only
   * because the last thing in it started.
   *
   * The section goes entirely rather than falling back to its empty state,
   * which would be a flat lie for as long as the job took: "no tracks worth
   * removing", printed under a row removing some. What would have been listed
   * is on screen one section up.
   *
   * Not on Convert while it has films under "Don't convert": those are still
   * this tab's to show, and the list draws them alone when nothing is above.
   */
  const allBusy =
    pending === 0 &&
    !(dvQueue === "convert" && ruledOut.length > 0) &&
    (dvQueue ? doviTab.length > 0 : audioKind ? audioTab.length > 0 : false);

  /** Whether a run of this queue's is going, which keeps its Stop in the bar. */
  const runHere = dvQueue !== null && dvRun?.mode === dvQueue;

  // A run writes its row as it ends, so the log this page was rendered with is
  // one row short the moment anything finishes. Only the edge counts — see
  // `subscribe` for why a status alone cannot mean "just finished".
  //
  // A job *starting* matters for the same reason now: the running rows carry a
  // poster and a title, and those come from the server rather than from the job
  // stream. Without the second edge, a conversion started from a film's page
  // while this one was open would arrive as a row with a grey block where its
  // film should be.
  useEffect(
    () =>
      subscribe((next, prev) => {
        // The sweep is not among them: nothing on these pages changes when one
        // starts or ends, and refreshing for it would re-render the log every
        // time a scan finished.
        const turned = (
          ["dovi", "convert", "strip", "graft", "thumbs"] as const
        ).some(
          (key) =>
            (prev[key].status === "running") !==
            (next[key].status === "running"),
        );
        if (turned) router.refresh();
      }),
    [subscribe, router],
  );

  // A job that ends takes its dialog with it, the way the rail's does.
  if (open !== null && !running.some((row) => row.key === open)) setOpen(null);

  // A mode belongs to the list it was turned on over, so leaving that list
  // leaves the mode. Kept rather than merely ignored, because the ticks are
  // paths and the tab you moved to holds different ones — a set carried across
  // would come back meaning nothing.
  if (picking && picking.tab !== tab) setPicking(null);
  const shown = running.find((row) => row.key === open) ?? null;

  return (
    <>
      {/* Every list can be told which of its rows to act on, so every list gets
          the Select button. What differs is what Start then means: a run of
          reads, of conversions, of removals, or a delete — each list's own.

          Its button stands beside Select while the boxes are out. Two
          controls, in the order they are used: what you are choosing with,
          and what to do with what you chose.

          Nothing to select on an empty list, and nothing to select while every
          row on it is already running or queued — but a queue whose run is
          going keeps the bar, because its Stop is here and a Read all or a
          Convert all is exactly the press that leaves every row running or
          queued. */}
      <ListingBar
        listing={listing}
        action={
          pending > 0 || runHere ? (
            <div className="flex shrink-0 items-center gap-2">
              {selecting &&
                pending > 0 &&
                (dvQueue ? (
                  <DoviRun
                    mode={dvQueue}
                    tasks={doviChosen}
                    all={doviPickable}
                    keepingEl={keepingEl}
                    onChoose={setChosen}
                    onDone={stopSelecting}
                  />
                ) : audioKind ? (
                  <AudioRun
                    tasks={audioChosen}
                    all={audioPickable}
                    onChoose={setChosen}
                    onDone={stopSelecting}
                  />
                ) : (
                  <CleanupRun
                    files={cleanupChosen}
                    all={cleanupPickable}
                    onChoose={setChosen}
                    onDone={stopSelecting}
                  />
                ))}

              {/* The bulk presses that are not about a selection, on the lists
                  where "every one of them" is a set you can picture: a leftover
                  is wreckage nothing points at, and every row on either Dolby
                  Vision queue is the same step for a different film. Put down
                  while the boxes are out, where the ticks are the answer — all
                  but a run's Stop, which is not about which. */}
              {dvQueue && (
                <RunAll
                  mode={dvQueue}
                  tasks={doviPickable}
                  keepingEl={keepingEl}
                  selecting={selecting}
                />
              )}
              {!selecting && subject === "cleanup" && (
                <SweepLeftovers files={cleanupTab} />
              )}

              {pending > 0 && (
                <SelectFilms
                  selecting={selecting}
                  onToggle={() =>
                    selecting ? stopSelecting() : setChosen(EMPTY)
                  }
                  what={PICKING[tab]}
                />
              )}
            </div>
          ) : undefined
        }
      />

      {/*
       * There was a band of figures here, one per tab: how many files, what
       * they came to, how much a run of them would free.
       *
       * It has gone. Every number in it was the sum of a column already on the
       * page — the rows carry their own sizes and the section headings carry
       * their own counts — and it sat between the controls and the list saying
       * them again in a larger face. What it cost was the top of the page: on
       * the tab you opened to work down a list, the list started below a band
       * about the list.
       *
       * The run buttons it was holding have gone up into the bar, which is
       * where the page's controls live and where Clean all stood before them.
       * A selection's own figures are not lost either — each Run dialog opens
       * with the count and the total it is about to act on, which is the moment
       * those numbers are actually load-bearing.
       */}

      {/* No page title and no count above the sections, the way the downloads
          log has neither: the rail and the switch already say which list this
          is, and the headings below say what is on it. */}
      {running.length > 0 && (
        <section className="flex flex-col gap-5">
          <SectionHeading label="Running" />
          {/* Drawn the way the tab is being read, like everything under it. A
              page whose outstanding work is a grid and whose running job is a
              row is a page that has changed its mind halfway down — and the
              running film is very often the one that was at the top of that
              grid a moment ago. */}
          {layout === "grid" ? (
            <div className={TILE_GRID_RULED}>
              {running.map((row, index) => (
                <RunningTile
                  key={row.key}
                  row={row}
                  film={row.path ? films[row.path] : undefined}
                  facts={doviFacts(row)}
                  now={now}
                  index={index}
                  onDetails={() => setOpen(row.key)}
                />
              ))}
            </div>
          ) : (
            <ul className="ruled flex flex-col">
              {running.map((row, index) => (
                <Running
                  key={row.key}
                  row={row}
                  film={row.path ? films[row.path] : undefined}
                  facts={doviFacts(row)}
                  now={now}
                  index={index}
                  onDetails={() => setOpen(row.key)}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Between the two, which is where it belongs in every sense: these are
          started but not yet begun. Every list a run can be started on can have
          one; the cleanup list cannot, because a delete is over in the time it
          takes to unlink and there is nothing to wait behind. */}
      {(audioKind ? audioQueued : doviQueued).length > 0 && (
        <section className="flex flex-col gap-5">
          {/* No count beside it, for the reason the other two headings have
              none: the rows themselves say where in the run each of them is,
              and the job above says how far through the run the server is. */}
          <SectionHeading
            label="Queued"
            // A run told to end after the film in hand still holds these, so
            // that it can be told to carry on — but none of them will start
            // unless it is, and a list of films marked next and second says
            // otherwise.
            action={
              dvQueue && dvRun?.finishing ? (
                <span className="text-xs opacity-60">
                  Not starting — the run ends after the film in hand
                </span>
              ) : undefined
            }
          />
          {dvQueue ? (
            <DoviQueued mode={dvQueue} tasks={doviQueued} layout={layout} />
          ) : (
            <AudioQueued tasks={audioQueued} layout={layout} />
          )}
        </section>
      )}

      {/* What is still to do, under the one running and above the ones that
          ran. Always drawn, even when there is nothing in it: each list has its
          own empty state, and "no tracks worth removing" is an answer — a tab
          that showed only a history would leave you to infer it from the
          absence of a list.

          No heading over it. "Pending" is what the tab already is: you arrive
          on a list of outstanding work, and the two sections that do carry a
          name — Running, Queued — are the exceptions to it, announced because
          they are not what you came for.

          Which leaves the section free to take the page's spare height, so an
          empty state has something to fill and centre in rather than hanging
          under the running rows.

          And the whole section goes when the only reason it is empty is that
          its last row is the one running above — see `allBusy`. */}
      {!allBusy && (
        <section className="flex flex-1 flex-col gap-1">
          {dvQueue ? (
            <DoviTasks
              mode={dvQueue}
              tasks={doviPending}
              ruledOut={dvQueue === "convert" ? ruledOut : []}
              keepingEl={keepingEl}
              sort={listing.sort}
              group={listing.group}
              groups={doviGroups}
              layout={layout}
              selecting={selecting}
              chosen={chosen}
              onChoose={setChosen}
            />
          ) : audioKind ? (
            <AudioTasks
              tasks={audioPending}
              kind={audioKind}
              sort={listing.sort}
              group={listing.group}
              groups={audioGroups}
              layout={layout}
              selecting={selecting}
              chosen={chosen}
              onChoose={setChosen}
            />
          ) : (
            <CleanupList
              files={cleanupTab}
              kind={cleanupKind}
              sort={listing.sort}
              group={listing.group}
              layout={layout}
              selecting={selecting}
              chosen={chosen}
              onChoose={setChosen}
            />
          )}
        </section>
      )}

      <JobHistory runs={logged} />

      <ProcessDetails
        detail={shown?.detail ?? null}
        onClose={() => setOpen(null)}
        busy={stopping}
        onCancel={
          shown?.stop &&
          (() => {
            setStopping(true);
            void shown.stop!().finally(() => {
              setStopping(false);
              setOpen(null);
            });
          })
        }
      />
    </>
  );
}
