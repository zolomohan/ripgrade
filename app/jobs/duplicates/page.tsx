import { duplicateFilms } from "@/lib/dashboard";
import { readLayout } from "@/lib/layout";
import { getLibrary, listed } from "@/lib/library";
import { jobLog } from "../job-log";
import { DuplicatesView } from "./duplicates-view";

export const metadata = { title: "Duplicates — Ripgrade" };

// Read on every request, like the library itself: a copy thrown away on the
// comparison page is gone from this list by the time you come back to it.
export const dynamic = "force-dynamic";

/**
 * Every film held more than once — the dashboard's shelf, all of it.
 *
 * Films only, as the shelf is: a show's repeated episodes are a question about
 * a season, and its page can see them.
 */
export default function DuplicatesPage() {
  const library = getLibrary();
  // A film kept as versions has been answered, and is a duplicate again only
  // where a copy nobody has answered for sits beside them.
  const films = duplicateFilms(
    listed(library).filter((item) => item.kind === "movie"),
  );
  // A graft is started from the comparison page these films open, so its
  // record is kept here beside the copies thrown away from the same page.
  const { runs } = jobLog(library, ["duplicate", "graft"]);

  return (
    // `flex-1` so an empty list has the window's height to stand in the middle
    // of; the layout's column is what holds it. See app/empty-state.tsx.
    <main className="mx-auto flex page-column flex-1 flex-col gap-8 px-6 py-8 sm:px-8">
      <DuplicatesView films={films} runs={runs} layout={readLayout()} />
    </main>
  );
}
