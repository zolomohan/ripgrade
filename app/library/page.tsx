import Link from "next/link";

import { getLibraryFolders } from "@/app/actions";
import { hasJackett } from "@/lib/jackett";
import { forShelf, getMovies, listed } from "@/lib/library";
import { forShelfShow, getShows } from "@/lib/shows";
import { getUpgradeQueue } from "@/lib/upgrade-sweep";
import { LibraryTabs } from "@/app/library-tabs";
import { BUTTON } from "@/app/button";
import { EmptyState } from "@/app/empty-state";

// Every render reads the local database, so there is nothing worth prerendering.
export const dynamic = "force-dynamic";

export const metadata = { title: "Library — Ripgrade" };

export default async function Page() {
  const roots = await getLibraryFolders();
  // One tile a film, however many versions of it you keep.
  const movies = listed(getMovies());
  const shows = getShows();

  /*
   * What the sweep found for the films on this shelf.
   *
   * The read the queue page used to make, against the same list of films —
   * which is why that page has gone: everything on it was about a film already
   * on this shelf, and the shelf can say so on the film itself.
   *
   * A release already in qBittorrent stays on the shelf. It used to come off,
   * on the reading that it had stopped being an upgrade to find and become one
   * to watch arrive — but the film's own page never agreed: `upgradeFor` asks
   * the sweep's table and nothing else, so `/film/…` kept showing a find this
   * shelf had dropped. What the sweep found is a fact about the copy on the
   * drive, and it holds until a better file lands and the next scan rescores
   * the film. A send is not an arrival.
   *
   * One local read: the sweep's own table. It goes nowhere near an indexer, and
   * no longer near the download client either — which also means this shelf
   * reads the same whether or not qBittorrent is answering.
   */
  const upgrades = getUpgradeQueue(movies);

  return (
    // `flex-1` the way every other listing page says it: the empty state below
    // takes the height that is going and stands in the middle of it, and a main
    // sized to its contents has none to give.
    <main className="mx-auto flex page-column flex-1 flex-col gap-8 px-6 py-8 sm:px-8">
      {movies.length > 0 || shows.length > 0 ? (
        <LibraryTabs
          // Trimmed on the way across, and only on the way across: the reads
          // above want whole files — `getUpgradeQueue` scores against them —
          // and it is the crossing into the client that is expensive. See
          // `ShelfItem` in lib/library.ts.
          movies={movies.map(forShelf)}
          shows={shows.map(forShelfShow)}
          upgrades={upgrades}
          jackettReady={hasJackett()}
        />
      ) : (
        // The folder picker lives in Settings, so an empty library has to say
        // where to go rather than simply being blank. Scanning happens on
        // start-up and is triggered from Settings, so this offers the one
        // thing that is not already under way: somewhere to point it.
        //
        // The app's own empty state, like every other empty page here — a mark
        // that reads before the words do, and the way out as an action rather
        // than a link trailing a paragraph.
        <EmptyState
          className="mt-4"
          icon={
            <>
              <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h9a1.5 1.5 0 0 1 1.5 1.5v7.5A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" />
            </>
          }
          title={
            roots.length > 0 ? "Nothing scanned yet" : "No library folder yet"
          }
          action={
            <Link href="/settings" className={BUTTON.primary}>
              {roots.length > 0 ? "Manage folders" : "Choose a folder"}
            </Link>
          }
        >
          {roots.length > 0
            ? "The scan runs when the app starts, or on demand from Settings."
            : "Point the app at where the films are and a scan will read them."}
        </EmptyState>
      )}
    </main>
  );
}
