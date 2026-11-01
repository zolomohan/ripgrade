import { keepsEnhancementLayer } from "@/lib/convert";
import { readLayout } from "@/lib/layout";
import { getLibrary } from "@/lib/library";
import { libraryTasks } from "@/lib/queue-tasks";
import { jobLog } from "../job-log";
import { JobsView } from "../jobs-view";

export const metadata = { title: "Dolby Vision — Ripgrade" };

// The log is read on every request, like the library itself: a job that ended
// while this page was open has already written its row.
export const dynamic = "force-dynamic";

/**
 * The Profile 7 films, in the two queues a conversion goes through: the ones a
 * full read could still rule out, and the ones ready to convert — with the
 * ones a read did rule out at the foot of the second, under "Don't convert".
 *
 * One list from the server, cut in two on the page: which queue a film is on
 * is a fact about the film the client already holds, and a film the read
 * clears moves between them without a second request — see `doviQueueOf`.
 */
export default function DolbyVisionPage() {
  const library = getLibrary();
  const { dovi, doviRuledOut } = libraryTasks(library);
  const { runs, films } = jobLog(library, ["dovi", "convert"]);

  return (
    // `flex-1` so an empty list has the window's height to stand in the middle
    // of; the layout's column is what holds it. See app/empty-state.tsx.
    <main className="mx-auto flex page-column flex-1 flex-col gap-8 px-6 py-8 sm:px-8">
      <JobsView
        subject="dovi"
        layout={readLayout()}
        runs={runs}
        films={films}
        dovi={dovi}
        ruledOut={doviRuledOut}
        // Not a per-film fact and not something the list can change: it is here
        // so the confirmation says what the job will actually do.
        keepingEl={keepsEnhancementLayer()}
      />
    </main>
  );
}
