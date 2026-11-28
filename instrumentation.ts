/**
 * A scan on every start.
 *
 * The library is a picture of a drive, and the drive changes while the app is
 * not running — films land in it, get renamed, get deleted. Asking someone to
 * press a button to correct that made the freshness of the whole app a chore
 * they had to remember; now booting it is what refreshes it, and the button is
 * in Settings for the times you have just moved a file and do not want to wait.
 *
 * `register` runs once per server instance and holds up readiness until it
 * returns, so this only *starts* the scan — `startScan` returns the moment the
 * job is running, and the rail follows it from there.
 */
export async function register() {
  // Node only: nothing here can run at the edge, and there is no drive there
  // to walk. And not during a build — `next build` spins up its own workers,
  // and a build is not the app starting.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  shutdownOnSignals();

  // Imported here rather than at the top of the file: these reach the database
  // and the filesystem, which the edge bundle must never pull in.
  const { getLibraryRoots } = await import("@/lib/roots");
  const { startScan } = await import("@/lib/scanner");
  const { watchForDrives } = await import("@/lib/held-artwork");
  const { watchForFinishes } = await import("@/lib/qbittorrent");

  // Artwork chosen while a drive was away outlives the process that took it —
  // that is the promise the queue makes — so the waiting starts again here.
  // Nothing is armed when nothing is held, which is almost always.
  watchForDrives();

  // A download that finishes stops seeding then, not the next time somebody
  // opens the Downloads page. Started before the roots check below: a client
  // can be connected before any library folder is chosen.
  watchForFinishes();

  try {
    const roots = getLibraryRoots();
    // No folder chosen yet — Settings is where that starts, and a scan of
    // nothing would only report an error nobody asked for.
    if (roots.length === 0) return;

    startScan(roots);
  } catch (err) {
    // A failed scan is reported in the app; a failed *start* must not be the
    // reason the app does not come up at all.
    console.error("Start-up scan could not begin:", err);
  }
}

/**
 * What to do on the way out.
 *
 * Three of the jobs in this app drive a subprocess that drives subprocesses of
 * its own — dovi_convert has ffmpeg and dovi_tool under it, mkvmerge has a
 * drive under it — and each is spawned `detached` into its own process group
 * precisely so a Stop button can take the whole tree down. Nothing was doing
 * that on the way out. A `docker stop` sends SIGTERM, the Node process ends,
 * and the group it started carries on: a mux still writing to the drive with
 * nothing left to hand its work to, and the half-built files
 * `lib/convert.ts:336` knows how to clean up sitting there forever because the
 * code that cleans them up died first.
 *
 * The macOS app makes this louder rather than new. Closing a window is a thing
 * people do without ceremony, far more often than they stop a container, and
 * the sidecar has to come down with it.
 *
 * So quitting runs what Stop runs. The cancels are the same functions the
 * buttons call, each of which kills its process group and lets the child's own
 * close handler do the tidying; `clearDoviRun` empties the queue first, so the
 * pump wakes to nothing left to take, in the order `stopConvert` established.
 * Then the process is left to end on its own — a second signal is not sent,
 * and nothing is force-killed, because the cleanup being interrupted is the
 * thing this exists to prevent.
 */
function shutdownOnSignals() {
  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals) => {
    // A second Ctrl-C, or a signal arriving while the first is still being
    // handled. Ignored rather than escalated: the first one is doing the work.
    if (shuttingDown) return;
    shuttingDown = true;

    try {
      const [{ clearDoviRun }, convert, strip, dovi, thumbs, sweep] =
        await Promise.all([
          import("@/lib/dovi-run"),
          import("@/lib/convert"),
          import("@/lib/audio-strip"),
          import("@/lib/dovi"),
          import("@/lib/thumbs"),
          import("@/lib/upgrade-sweep"),
        ]);

      clearDoviRun();
      convert.cancelConvert();
      strip.cancelStrip();
      dovi.cancelDoviScan();
      thumbs.cancelThumbRebuild();
      sweep.cancelSweep();
    } catch (err) {
      // Whatever happens here, the process still has to go. A failure to tidy
      // is worth printing and is not worth hanging on to a server for.
      console.error("Could not stop running jobs cleanly:", err);
    }

    // Long enough for a killed process group to be reaped and its close
    // handler to delete what it left behind, short enough that nobody watching
    // a window disappear would call it a hang.
    setTimeout(() => process.exit(0), 2000).unref();

    process.removeListener(signal, handlers[signal]);
  };

  const handlers: Record<string, () => void> = {};
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    handlers[signal] = () => void shutdown(signal);
    process.on(signal, handlers[signal]);
  }
}
