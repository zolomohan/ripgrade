import { readLayout } from "@/lib/layout";
import { getLibrary } from "@/lib/library";
import { libraryTasks } from "@/lib/queue-tasks";
import { jobLog } from "../job-log";
import { JobsView } from "../jobs-view";

export const metadata = { title: "Strip Tracks — Ripgrade" };

// The log is read on every request, like the library itself: a job that ended
// while this page was open has already written its row.
export const dynamic = "force-dynamic";

/**
 * The files carrying tracks nobody here will play, the films and the shows in
 * a queue each.
 *
 * Two queues because they are two kinds of decision. A film is one rip and one
 * choice; a show is forty files pressed the same way, which is one choice made
 * forty times — and a list that interleaved them by size made both harder.
 */
export default function StripTracksPage() {
  const library = getLibrary();
  const { audio } = libraryTasks(library);
  const { runs, films } = jobLog(library, ["strip"]);

  return (
    // `flex-1` so an empty list has the window's height to stand in the middle
    // of; the layout's column is what holds it. See app/empty-state.tsx.
    <main className="mx-auto flex page-column flex-1 flex-col gap-8 px-6 py-8 sm:px-8">
      <JobsView
        subject="tracks"
        layout={readLayout()}
        runs={runs}
        films={films}
        audio={audio}
      />
    </main>
  );
}
