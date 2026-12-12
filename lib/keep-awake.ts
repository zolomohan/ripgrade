import "server-only";

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

import { getStripJob } from "./audio-strip";
import { getConvertJob } from "./convert";
import { getDoviJob } from "./dovi";
import { getDoviRun } from "./dovi-run";
import { getGraftJob } from "./dv-graft";
import { subscribeJobs } from "./job-events";
import { isBusy } from "./keep-awake-plan";
import { getScanState } from "./scanner";
import { getThumbJob } from "./thumbs";
import { getSweepJob } from "./upgrade-sweep";

/*
 * Keeping the Mac awake while a job is running.
 *
 * A full Dolby Vision read of a shelf of films, or a night of conversions, is
 * exactly the kind of work someone starts and walks away from — and a Mac left
 * alone goes to sleep after a few idle minutes, freezing ffmpeg mid-file. With
 * the library on a network share it is worse than a pause: sleep drops the SMB
 * mount, and the job wakes up to a path that is no longer there.
 *
 * So while any job is busy this holds a `caffeinate` process, and lets it go
 * when the last one ends. `caffeinate` rather than an IOKit assertion because
 * the server is Node, and the system's own tool is the assertion without a
 * native module:
 *
 *   -i  no idle sleep — the one that bites when nobody is at the keyboard;
 *   -s  no system sleep either, while on mains power (macOS ignores it on
 *       battery, which is the right call for a laptop left unplugged);
 *   -w  ends by itself when this server does, so a crash or a force-quit can
 *       never leave the Mac unable to sleep.
 *
 * The display is still allowed to sleep, and closing a laptop's lid still
 * sleeps it — no assertion overrides that, short of clamshell mode.
 *
 * Level-triggered off the job stream, the same as lib/dovi-run.ts: every
 * notification asks "is anything busy", rather than catching particular
 * transitions a coalesced, payload-free signal could swallow.
 */

const CAFFEINATE = "/usr/bin/caffeinate";

/**
 * How long the Mac stays held after the last job ends.
 *
 * Jobs hand over to each other — a scan's phases, a run moving from one film
 * to the next — and there can be a beat in between where nothing reads
 * "running". Releasing and re-taking the hold on every one of those beats
 * would be harmless but noisy; a minute's grace covers them all.
 */
const RELEASE_AFTER_MS = 60_000;

type KeepAwake = {
  child: ChildProcess | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
  unsubscribe: (() => void) | null;
};

/** On globalThis for the reason every job's state is — see lib/job-events.ts. */
const globalForAwake = globalThis as unknown as { medlibKeepAwake?: KeepAwake };

const state = (): KeepAwake =>
  (globalForAwake.medlibKeepAwake ??= {
    child: null,
    releaseTimer: null,
    unsubscribe: null,
  });

const busyNow = () =>
  isBusy({
    scan: getScanState(),
    dovi: getDoviJob(),
    convert: getConvertJob(),
    strip: getStripJob(),
    graft: getGraftJob(),
    sweep: getSweepJob(),
    thumbs: getThumbJob(),
    dvRun: getDoviRun(),
  });

function hold() {
  const s = state();
  if (s.releaseTimer) {
    clearTimeout(s.releaseTimer);
    s.releaseTimer = null;
  }
  if (s.child) return;

  const child = spawn(CAFFEINATE, ["-i", "-s", "-w", String(process.pid)], {
    stdio: "ignore",
  });
  s.child = child;
  child.on("error", (err) => {
    console.error("Could not keep the Mac awake:", err);
  });
  // However it ends — released here, or killed from outside — the next busy
  // notification should be free to take a fresh hold.
  child.on("exit", () => {
    if (state().child === child) state().child = null;
  });
}

function release() {
  const s = state();
  if (s.releaseTimer || !s.child) return;
  s.releaseTimer = setTimeout(() => {
    s.releaseTimer = null;
    s.child?.kill();
    s.child = null;
  }, RELEASE_AFTER_MS);
  s.releaseTimer.unref();
}

function check() {
  if (busyNow()) hold();
  else release();
}

/**
 * Start watching the jobs. Called once, at server start, before the start-up
 * scan — so that scan is covered too. A no-op anywhere but macOS (the Docker
 * build has neither the tool nor a Mac to keep awake), and safe to call twice.
 */
export function keepAwakeWhileBusy(): void {
  if (process.platform !== "darwin" || !existsSync(CAFFEINATE)) return;
  const s = state();
  if (s.unsubscribe) return;
  s.unsubscribe = subscribeJobs(check);
  check();
}
