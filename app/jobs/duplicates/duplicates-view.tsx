"use client";

import Link from "next/link";

import { Art } from "@/app/art";
import { EmptyState } from "@/app/empty-state";
import { size } from "@/app/format";
import { ListingControls, useListingOptions } from "@/app/listing";
import {
  PosterTile,
  TILE_GRID_RULED,
  TILE_NOTE,
  TILE_READING,
} from "@/app/poster-tile";
import { STATUS_THEME } from "@/app/score-circle";
import { byTitle, pickSort, type SortOption } from "@/app/sorts";
import { stagger } from "@/app/stagger";
import type { DuplicateCopy, DuplicateFilm } from "@/lib/dashboard";
import type { Layout } from "@/lib/layout";
import { compareId } from "@/lib/routes";
import { JobHistory, type LoggedRun } from "../jobs-view";

/**
 * Every film held more than once, and what was done about the ones that were.
 *
 * The dashboard has always carried six of these, as a shelf with the worst
 * waste at the front, and sent the rest to a filter on the library — which
 * listed the copies as films, one tile each, with nothing to say which of the
 * two was which or what keeping both cost. This is the list the shelf was the
 * front of.
 *
 * Nothing here deletes anything. The choice between two files is made on the
 * page that sets them side by side, forty rows of them, with a Move to Trash
 * at the foot of each column — so every row here opens that page, and what it
 * says on the way is the two lines that decide whether it is worth opening.
 *
 * Nothing runs here either, so there is no Running and no Queued: a copy goes
 * in the time it takes to move it, and what is left is the record of it.
 */

const SORTS: SortOption<DuplicateFilm>[] = [
  {
    // What deleting the extras gives back — the dashboard's order, for its
    // reason: one spare 60 GB remux is a disk you can use, and three copies of
    // a 4 GB encode is only a tidier library.
    key: "reclaim",
    label: "Most to reclaim",
    compare: (a, b) => b.reclaimBytes - a.reclaimBytes,
  },
  {
    key: "copies",
    label: "Most copies",
    compare: (a, b) => b.copies - a.copies || b.reclaimBytes - a.reclaimBytes,
  },
  {
    // When the film became a duplicate, which is when its newest copy came.
    key: "added",
    label: "Recently added",
    compare: (a, b) => b.addedAt - a.addedAt,
  },
  {
    key: "title",
    label: "Title",
    compare: (a, b) => byTitle(a.title, b.title),
  },
];

/**
 * No cuts. Every fact a section could be named after — how many copies, what
 * they are — is on the row already, and a list this short reads end to end.
 */
const GROUPS = [{ key: "none", label: "No grouping" }];

const copiesOf = (film: DuplicateFilm) => `${film.copies} copies`;

const hrefOf = (film: DuplicateFilm) => `/compare/${compareId(film.key)}`;

/**
 * One copy, as the dashboard's shelf prints it under a poster — the word in
 * front, then the score in its own tone and what the file is — with the size
 * it weighs, which on a row there is room for.
 *
 * `Keep` wears the app's green and `Drop` is turned down, for the dashboard's
 * reason: the two lines are one decision, and the score keeps its own colour
 * rather than one this list invents.
 */
function CopyLine({
  label,
  copy,
  keeping,
}: {
  label: string;
  copy: DuplicateCopy;
  keeping?: boolean;
}) {
  return (
    <span
      className={`flex min-w-0 items-baseline gap-2 ${keeping ? "" : "opacity-50"}`}
    >
      <span
        className={`w-9 shrink-0 text-[10px] font-medium tracking-[0.1em] uppercase ${
          keeping ? "text-emerald-600 dark:text-emerald-400" : "opacity-70"
        }`}
      >
        {label}
      </span>
      <span
        className={`w-8 shrink-0 font-score text-base leading-none ${STATUS_THEME[copy.status].text}`}
      >
        {copy.score}
      </span>
      <span className="min-w-0 truncate text-xs opacity-60">
        {copy.resolution} {copy.releaseType} · {size(copy.sizeBytes)}
      </span>
    </span>
  );
}

/**
 * A film held twice, as a row: the poster, the name, the pair of copies under
 * it, and what keeping both costs on the right.
 *
 * A link rather than a role, unlike the job lists' rows — there is no button
 * inside it to stop a click on its way up, and an anchor is what leaves the
 * crumb that brings the back button here. See app/return-to.tsx.
 */
function DuplicateRow({ film, index }: { film: DuplicateFilm; index: number }) {
  return (
    <li>
      <Link
        href={hrefOf(film)}
        aria-label={`${film.title} — ${copiesOf(film)}, ${size(film.reclaimBytes)} to reclaim`}
        style={stagger(index)}
        className="glow row-enter group -mx-4 flex items-center gap-5 rounded-row px-4 py-4 transition-colors hover:bg-surface"
      >
        {film.poster || film.posterRemote ? (
          <Art
            src={film.poster}
            remote={film.posterRemote}
            version={film.artAt}
            size="w92"
            loading="lazy"
            className="h-24 w-16 shrink-0 rounded-control object-cover ring-1 ring-line"
          />
        ) : (
          <div className="h-24 w-16 shrink-0 rounded-control bg-surface-strong" />
        )}

        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate text-base font-medium">
              {film.title}
            </span>
            {film.year && (
              <span className="shrink-0 text-sm opacity-40">{film.year}</span>
            )}
          </p>

          <div className="mt-2.5 flex flex-col gap-1.5">
            <CopyLine label="Keep" copy={film.keep} keeping />
            <CopyLine label="Drop" copy={film.drop} />
          </div>
        </div>

        {/* The column the job lists rank by, at the width they keep it. */}
        <div className="flex w-28 shrink-0 flex-col items-end gap-0.5 text-right">
          <span className="text-sm font-medium tabular-nums">
            {size(film.reclaimBytes)}
          </span>
          <span className="text-xs opacity-40">
            {film.copies === 2 ? "to reclaim" : `${copiesOf(film)} held`}
          </span>
        </div>
      </Link>
    </li>
  );
}

export function DuplicatesView({
  films: unsorted,
  runs,
  layout,
}: {
  films: DuplicateFilm[];
  /** The copies thrown away from the comparison page, newest first. */
  runs: LoggedRun[];
  layout: Layout;
}) {
  const listing = useListingOptions(SORTS, GROUPS);
  const films = [...unsorted].sort(pickSort(SORTS, listing.sort).compare);

  return (
    <>
      {/* The furniture every list here has, less the switch — this page is one
          list — and so ranged right on its own. */}
      {films.length > 1 && (
        <div className="flex justify-end">
          <ListingControls listing={listing} />
        </div>
      )}

      <section className="flex flex-1 flex-col gap-1">
        {films.length === 0 ? (
          <EmptyState
            icon={
              <>
                <rect x="8" y="8" width="12" height="12" rx="2" />
                <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
              </>
            }
            title="No duplicates"
          >
            Every film in the library is on the drive once. Fetch a better copy
            of one you have and it lands here, beside the copy it replaces,
            until one of them goes.
          </EmptyState>
        ) : layout === "grid" ? (
          <div className={TILE_GRID_RULED}>
            {films.map((film, index) => (
              <PosterTile
                key={film.key}
                href={hrefOf(film)}
                poster={{
                  src: film.poster,
                  remote: film.posterRemote,
                  version: film.artAt,
                }}
                title={film.title}
                year={film.year}
                // How many there are, said only where it is not two — a pair
                // is what this page is for and does not need announcing.
                facts={film.copies === 2 ? [] : [copiesOf(film)]}
                // The space, in the corner every list here keeps its reading
                // in: gigabytes are what having them costs, and what puts one
                // of these ahead of another.
                badge={
                  <span className={TILE_READING}>
                    {size(film.reclaimBytes)}
                  </span>
                }
                // Which copy the table would keep, in the fewest words that
                // say it — the comparison behind the tile has the rest.
                note={
                  <span
                    className={TILE_NOTE}
                    title={`Keep the ${film.keep.resolution} ${film.keep.releaseType}, drop the ${film.drop.resolution} ${film.drop.releaseType}`}
                  >
                    {film.keep.score} over {film.drop.score}
                  </span>
                }
                label={`${film.title} — ${copiesOf(film)}, ${size(film.reclaimBytes)} to reclaim`}
                index={index}
              />
            ))}
          </div>
        ) : (
          <ul className="ruled flex flex-col">
            {films.map((film, index) => (
              <DuplicateRow key={film.key} film={film} index={index} />
            ))}
          </ul>
        )}
      </section>

      <JobHistory runs={runs} />
    </>
  );
}
