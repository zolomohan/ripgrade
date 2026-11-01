import { readLayout } from "@/lib/layout";
import { getLibrary } from "@/lib/library";
import { cleanupFiles } from "@/lib/queue-tasks";
import { jobLog } from "../job-log";
import { JobsView } from "../jobs-view";

export const metadata = { title: "Cleanup — Ripgrade" };

// The log is read on every request, like the library itself: a job that ended
// while this page was open has already written its row.
export const dynamic = "force-dynamic";

/**
 * What the other jobs leave behind — the originals kept beside a conversion or
 * a removal, and the wreckage of ones that never finished — and the thumbnail
 * rebuild, which is this app's own housekeeping.
 *
 * The scan behind the list is one directory read per folder the library lives
 * in, and touches nothing but the database and a stat per candidate.
 */
export default function CleanupPage() {
  const library = getLibrary();
  const cleanup = cleanupFiles(library);
  const { runs, films } = jobLog(library, ["cleanup", "thumbs"]);

  return (
    // `flex-1` so an empty list has the window's height to stand in the middle
    // of; the layout's column is what holds it. See app/empty-state.tsx.
    <main className="mx-auto flex page-column flex-1 flex-col gap-8 px-6 py-8 sm:px-8">
      <JobsView
        subject="cleanup"
        layout={readLayout()}
        runs={runs}
        films={films}
        cleanup={cleanup}
      />
    </main>
  );
}
