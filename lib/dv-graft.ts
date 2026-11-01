import "server-only";

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { db, getSetting } from "./db";
import {
  compareStreams,
  graftOutputName,
  graftSpace,
  lengthRefusal,
  type GraftSizes,
} from "./dv-graft-plan";
import { notifyJobs } from "./job-events";
import { ended, recordRun } from "./job-history";
import { appendOutput, appendTail, commandLine } from "./job-output";
import { deriveAll, getLibrary } from "./library";
import { compareRuntime, probe } from "./media";
import { reprobeFile } from "./scanner";

/*
 * Adding one copy's Dolby Vision to another copy of the same film, as a new
 * file beside it.
 *
 * Two ways to get there, and the first job of every run is finding out which.
 * Both films' video streams are read frame by frame — sizes only, which costs
 * a pass over each container and writes nothing — and compared:
 *
 *   copy    the Dolby Vision copy's video is the other copy's video with an
 *           RPU on every frame. Common, because plenty of Dolby Vision
 *           releases are the disc's own video with metadata added and the
 *           disc's lossless audio thrown away. Its video track is taken as it
 *           stands and muxed with everything else from the other copy: one
 *           mkvmerge pass, nothing written but the new film.
 *
 *   inject  a different encode with the same frames. The RPUs are read out of
 *           the Dolby Vision copy, the other copy's video is written out as a
 *           raw stream, dovi_tool writes the RPUs into it, and mkvmerge puts
 *           the result back together with the rest of the film. The same
 *           pictures land on the same frames either way; this is just the
 *           long way round when the two pictures are not the same bytes.
 *
 * Neither copy is touched. The new file is named from the copy it was built
 * on and lands beside it, where the comparison page shows it as one more copy
 * of the film — and where the two it was made from can be thrown away, or not,
 * by the same buttons that throw away any copy.
 */

const execFileAsync = promisify(execFile);

export type GraftJob = {
  status: "idle" | "running" | "done" | "cancelled" | "error";
  /** The copy the new file is built on: its picture, its audio, its subtitles. */
  path?: string;
  /** The copy the Dolby Vision is taken from. */
  donor?: string;
  /** The new file, named before it exists so the rail can say where it goes. */
  newPath?: string;
  /** Which way it is going, once the two streams have been compared. */
  method?: "copy" | "inject";
  /** Unset while the streams are compared — until then nobody knows how many. */
  step?: number;
  steps?: number;
  /** How far through the step in hand. Each one is a pass over a film. */
  percent?: number;
  label?: string;
  /** Frames in the film, once counted. */
  frames?: number;
  /**
   * Every command this job has spawned so far, as each could be run by hand,
   * in order. Several, unlike the other jobs: this is a sequence of tools, and
   * a failure in the fourth only makes sense next to the three before it.
   */
  command?: string;
  /** The last lines the tool in hand printed — see `lib/job-output.ts`. */
  output?: string[];
  /** What the checks on the new file found. */
  check?: string;
  startedAt?: number;
  error?: string;
  finishedAt?: number;
};

const IDLE: GraftJob = { status: "idle" };

/**
 * On globalThis for the reason every job's state is — this module can exist
 * more than once in one server — and the processes with it, because the Stop
 * button reaches this module through a server action that may be holding a
 * different instance of it from the one that spawned them.
 */
const globalForGraft = globalThis as unknown as {
  medlibGraft?: GraftJob;
  medlibGraftChildren?: Set<ChildProcess>;
  medlibGraftCancelling?: boolean;
};

const current = (): GraftJob => globalForGraft.medlibGraft ?? IDLE;
const children = () => (globalForGraft.medlibGraftChildren ??= new Set());
const cancelling = () => globalForGraft.medlibGraftCancelling === true;

function setJob(next: GraftJob) {
  const was = current();
  globalForGraft.medlibGraft = next;

  if (was.status === "running" && ended(next.status)) {
    recordRun({
      kind: "graft",
      title: path.basename(next.newPath ?? next.path ?? "Dolby Vision"),
      // The copy it was built on, which is in the library to look the film up
      // by — the new file may not be, if the run did not finish.
      path: next.path,
      outcome: next.status,
      startedAt: next.startedAt,
      finishedAt: next.finishedAt ?? Date.now(),
      command: next.command,
      detail:
        next.error ||
        (next.status === "cancelled"
          ? `Stopped while ${(next.label ?? "starting").toLowerCase()}`
          : undefined) ||
        [
          next.donor &&
            (next.method === "inject"
              ? `Dolby Vision written in from ${path.basename(next.donor)}`
              : `Video taken from ${path.basename(next.donor)}`),
          next.check,
        ]
          .filter(Boolean)
          .join(" · ") ||
        undefined,
      output: next.output,
    });
  }

  notifyJobs();
}

const patch = (fields: Partial<GraftJob>) =>
  setJob({ ...current(), ...fields });

export function getGraftJob(): GraftJob {
  return current();
}

/** Where the new file goes: beside the copy it is built on, named from it. */
export const graftOutputPath = (targetPath: string) =>
  path.join(
    path.dirname(targetPath),
    graftOutputName(path.basename(targetPath)),
  );

/**
 * What a graft writes while it works, all named from the copy it is building
 * on so the Cleanup page can say which film a leftover belongs to.
 *
 * The new film is written beside that copy whatever the temp folder says, so
 * the last step is a rename on one drive rather than a copy between two. The
 * raw streams go to the temp folder where there is one: they are the size of
 * the film's video, twice over, and that is the setting's whole purpose.
 */
function workingFiles(targetPath: string, tempDir: string) {
  const name = path.basename(targetPath);
  return {
    mkv: `${targetPath}.dv-graft.tmp`,
    rpu: path.join(tempDir, `${name}.dv-graft.rpu`),
    bl: path.join(tempDir, `${name}.dv-graft-bl.hevc`),
    dv: path.join(tempDir, `${name}.dv-graft-dv.hevc`),
  };
}

// ---------------------------------------------------------------------------
// Running the tools
// ---------------------------------------------------------------------------

/**
 * Starts a tool in its own process group and keeps hold of it, so a cancel can
 * take it — and anything it spawned — down.
 */
function launch(command: string, args: string[], cwd: string): ChildProcess {
  // A Stop pressed between two steps has nothing running to kill, so it is
  // honoured here, before the next one starts.
  if (cancelling()) throw new Cancelled();
  const child = spawn(command, args, { cwd, detached: true });
  children().add(child);
  child.on("close", () => children().delete(child));
  child.on("error", () => children().delete(child));
  return child;
}

function kill(child: ChildProcess) {
  if (child.pid) {
    try {
      process.kill(-child.pid);
      return;
    } catch {
      // Already gone, or never got a group of its own.
    }
  }
  child.kill();
}

/** Resolves with the exit code, -1 for a tool that could not be started. */
const exitOf = (child: ChildProcess) =>
  new Promise<number>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", (code) => resolve(code ?? -1));
  });

/** Folds what a tool printed into the job's output, as every job here does. */
function relay(text: string) {
  patch({ output: appendOutput(current().output ?? [], text) });
}

/** Adds a command to the ones this run has spawned. */
function ran(line: string) {
  const held = current().command;
  patch({ command: held ? `${held}\n\n${line}` : line });
}

/**
 * Paths in the film's folder by name, everything else in full — the job runs
 * from that folder, and `commandLine` writes the `cd` into it. Safe to map over
 * a whole argument list: a flag's directory is ".", which is never the film's.
 */
const shown = (cwd: string) => (arg: string) =>
  path.dirname(arg) === cwd ? path.basename(arg) : arg;

/** A second command piped from the first, as one shell line. */
const piped = (first: string, second: string) =>
  `${first} \\\n  | ${second.slice(second.indexOf("\n") + 1)}`;

/** ffprobe's arguments for listing every frame's size, file last. */
const FRAME_SIZES = [
  "-v",
  "error",
  "-select_streams",
  "v:0",
  "-show_entries",
  "packet=size",
  "-of",
  "csv=p=0",
];

/**
 * Reads ffmpeg's `-progress` lines off its stderr, which is also where its
 * errors go. Anything that is not a key=value pair is an error line and is
 * passed on as one.
 */
function ffmpegReader(
  durationSec: number | undefined,
  onPercent: (percent: number) => void,
  onLine: (line: string) => void,
) {
  let pending = "";
  return (chunk: Buffer) => {
    pending += chunk.toString();
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const [key, value] = line.split("=");
      if (value === undefined) {
        if (line.trim()) onLine(line + "\n");
      } else if (key === "out_time_us" && durationSec) {
        const seconds = Number(value) / 1e6;
        if (Number.isFinite(seconds)) {
          onPercent(Math.min(99, (seconds / durationSec) * 100));
        }
      }
    }
  };
}

/**
 * The size of every frame of a file's first video stream, in the order they
 * are stored. A pass over the container and nothing more: ffprobe reads packet
 * headers, never the pictures in them.
 */
function frameSizes(
  file: string,
  onRead: (frames: number) => void,
): Promise<{ sizes: number[]; error?: string }> {
  const child = launch("ffprobe", [...FRAME_SIZES, file], path.dirname(file));

  const sizes: number[] = [];
  let pending = "";
  let errors = "";

  child.stdout?.on("data", (chunk: Buffer) => {
    pending += chunk.toString();
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const size = Number.parseInt(line, 10);
      if (Number.isFinite(size)) sizes.push(size);
    }
    onRead(sizes.length);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    errors = appendTail(errors, chunk.toString());
  });

  return exitOf(child).then((code) => {
    const last = Number.parseInt(pending, 10);
    if (Number.isFinite(last)) sizes.push(last);
    return code === 0
      ? { sizes }
      : { sizes, error: errors.trim() || `ffprobe exited ${code}` };
  });
}

/** What mkvmerge finds in a file — the few things a graft needs from it. */
type Container = {
  title?: string;
  video?: {
    id: number;
    language?: string;
    name?: string;
    /** Nanoseconds per frame, which a raw stream has no way to carry. */
    defaultDuration?: number;
  };
  audio: number;
  subtitles: number;
};

async function readContainer(file: string): Promise<Container> {
  const { stdout } = await execFileAsync("mkvmerge", ["-J", file], {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
  });
  // Parsed rather than validated, as `identify` in lib/audio-strip.ts parses
  // the same output: every field optional, and only a few of them read.
  const parsed = JSON.parse(stdout) as {
    container?: { properties?: { title?: string } };
    tracks?: {
      id?: number;
      type?: string;
      properties?: {
        language?: string;
        track_name?: string;
        default_duration?: number;
      };
    }[];
  };
  const tracks = parsed.tracks ?? [];
  const video = tracks.find(
    (t) => t.type === "video" && Number.isInteger(t.id),
  );

  return {
    title: parsed.container?.properties?.title,
    video: video && {
      id: video.id!,
      language: video.properties?.language,
      name: video.properties?.track_name,
      defaultDuration: video.properties?.default_duration,
    },
    audio: tracks.filter((t) => t.type === "audio").length,
    subtitles: tracks.filter((t) => t.type === "subtitles").length,
  };
}

/**
 * A frame duration as mkvmerge should be told it.
 *
 * The NTSC rates as the exact fractions they are, because a raw stream's
 * timestamps are counted from this one number for two hundred thousand frames,
 * and nanoseconds rounded once are rounded two hundred thousand times.
 */
function frameRateArg(defaultDuration: number): string {
  for (const [num, den] of [
    [24000, 1001],
    [30000, 1001],
    [60000, 1001],
  ]) {
    if (Math.abs(defaultDuration - (1e9 * den) / num) < 10) {
      return `${num}/${den}p`;
    }
  }
  return `${Math.round(defaultDuration)}ns`;
}

/**
 * mkvmerge's `--gui-mode` progress, and a failure message worth reading out of
 * what else it said — the same reading lib/audio-strip.ts makes of it.
 */
const PROGRESS = /#GUI#progress\s+(\d+)%/g;

function mkvmergeFailure(tail: string, code: number): string {
  const marked = [...tail.matchAll(/#GUI#(?:error|warning)\s+(.+)/g)].map((m) =>
    m[1].trim(),
  );
  const lines = marked.length
    ? marked
    : tail
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
  return lines.slice(-3).join(" ") || `mkvmerge exited ${code}`;
}

async function runMkvmerge(args: string[], cwd: string): Promise<void> {
  ran(commandLine(cwd, "mkvmerge", args));
  const child = launch("mkvmerge", args, cwd);

  let tail = "";
  const read = (chunk: Buffer) => {
    const text = chunk.toString();
    tail = appendTail(tail, text);

    let percent = current().percent;
    let match: RegExpExecArray | null;
    PROGRESS.lastIndex = 0;
    while ((match = PROGRESS.exec(text)) !== null) percent = Number(match[1]);

    patch({
      percent: percent === undefined ? undefined : Math.min(99, percent),
      output: appendOutput(current().output ?? [], text),
    });
  };
  child.stdout?.on("data", read);
  child.stderr?.on("data", read);

  const code = await exitOf(child);
  if (cancelling()) throw new Cancelled();
  // 1 is warnings — a file mkvmerge wrote and stands behind — and 2 an error.
  if (code !== 0 && code !== 1) throw new Error(mkvmergeFailure(tail, code));
}

/** Thrown out of a step that was stopped, so the run unwinds to one place. */
class Cancelled extends Error {}

/**
 * Reads every RPU out of a file's video stream without writing the stream
 * anywhere — ffmpeg demuxes it straight into dovi_tool, as the Dolby Vision
 * read in lib/dovi.ts does. Spawned here rather than borrowed from there,
 * because that one's Stop button belongs to the read, and pressing it must not
 * reach into this.
 */
async function extractRpu(
  donor: string,
  rpuPath: string,
  durationSec: number | undefined,
  cwd: string,
): Promise<void> {
  const show = shown(cwd);
  const ffArgs = [
    "-nostdin",
    "-loglevel",
    "error",
    "-progress",
    "pipe:2",
    "-i",
    donor,
    "-map",
    "0:v:0",
    "-c",
    "copy",
    "-f",
    "hevc",
    "-",
  ];
  const doviArgs = ["extract-rpu", "-o", rpuPath, "-"];
  ran(
    piped(
      commandLine(cwd, "ffmpeg", ffArgs.map(show)),
      commandLine(cwd, "dovi_tool", doviArgs.map(show)),
    ),
  );

  const ff = launch("ffmpeg", ffArgs, cwd);
  const dovi = launch("dovi_tool", doviArgs, cwd);
  ff.stdout?.pipe(dovi.stdin!);
  // A dovi_tool that dies closes the pipe under ffmpeg, which would otherwise
  // surface as an unhandled error and take the server with it.
  ff.stdout?.on("error", () => {});
  dovi.stdin?.on("error", () => {});
  // And an ffmpeg left writing into a pipe nobody reads blocks for ever, so it
  // goes when dovi_tool does — the same rule lib/dovi.ts keeps.
  dovi.on("close", () => {
    ff.stdout?.destroy();
    kill(ff);
  });

  let errors = "";
  ff.stderr?.on(
    "data",
    ffmpegReader(
      durationSec,
      (percent) => patch({ percent }),
      (line) => {
        errors = appendTail(errors, line);
        relay(line);
      },
    ),
  );
  dovi.stderr?.on("data", (chunk: Buffer) => {
    errors = appendTail(errors, chunk.toString());
    relay(chunk.toString());
  });

  // dovi_tool's code decides. ffmpeg's is whatever the kill above left it,
  // and an ffmpeg that failed half-way shows up as RPUs missing from the
  // count that follows this.
  const [, doviCode] = await Promise.all([exitOf(ff), exitOf(dovi)]);
  if (cancelling()) throw new Cancelled();
  if (doviCode !== 0) {
    throw new Error(
      `Reading the Dolby Vision metadata failed: ${errors.trim().split("\n").slice(-2).join(" ") || `dovi_tool exited ${doviCode}`}`,
    );
  }
}

/** Frames and profile, off the summary dovi_tool prints for people. */
async function rpuSummary(
  rpuPath: string,
): Promise<{ frames?: number; profile?: number }> {
  const { stdout } = await execFileAsync(
    "dovi_tool",
    ["info", "-i", rpuPath, "--summary"],
    { maxBuffer: 4 * 1024 * 1024, timeout: 300_000 },
  );
  const one = (pattern: RegExp) => {
    const match = stdout.match(pattern);
    return match ? Number(match[1]) : undefined;
  };
  return { frames: one(/Frames:\s*(\d+)/i), profile: one(/Profile:\s*(\d+)/i) };
}

/** Writes a file's first video stream out as a raw HEVC stream. */
async function extractVideo(
  target: string,
  out: string,
  durationSec: number | undefined,
  cwd: string,
): Promise<void> {
  const show = shown(cwd);
  const args = [
    "-nostdin",
    "-loglevel",
    "error",
    "-progress",
    "pipe:2",
    "-y",
    "-i",
    target,
    "-map",
    "0:v:0",
    "-c",
    "copy",
    "-f",
    "hevc",
    out,
  ];
  ran(commandLine(cwd, "ffmpeg", args.map(show)));
  const ff = launch("ffmpeg", args, cwd);

  let errors = "";
  ff.stderr?.on(
    "data",
    ffmpegReader(
      durationSec,
      (percent) => patch({ percent }),
      (line) => {
        errors = appendTail(errors, line);
        relay(line);
      },
    ),
  );

  const code = await exitOf(ff);
  if (cancelling()) throw new Cancelled();
  if (code !== 0) {
    throw new Error(
      `Writing out the video failed: ${errors.trim().split("\n").slice(-2).join(" ") || `ffmpeg exited ${code}`}`,
    );
  }
}

/**
 * Writes the RPUs into the raw stream. dovi_tool draws a bar of its own, which
 * is no use here, so progress is the new stream's size against the old one's.
 */
async function injectRpu(
  bl: string,
  rpu: string,
  out: string,
  cwd: string,
): Promise<void> {
  const args = ["inject-rpu", "-i", bl, "--rpu-in", rpu, "-o", out];
  // Measured before the spawn: nothing may be awaited between starting a tool
  // and listening for it to end, or a quick failure ends unheard.
  const total = (await stat(bl)).size;
  ran(commandLine(cwd, "dovi_tool", args.map(shown(cwd))));
  const child = launch("dovi_tool", args, cwd);
  const exit = exitOf(child);

  const ticker = setInterval(() => {
    stat(out)
      .then((s) => patch({ percent: Math.min(99, (s.size / total) * 100) }))
      .catch(() => {});
  }, 1000);

  let errors = "";
  const read = (chunk: Buffer) => {
    errors = appendTail(errors, chunk.toString());
  };
  child.stdout?.on("data", read);
  child.stderr?.on("data", read);

  const code = await exit;
  clearInterval(ticker);
  if (cancelling()) throw new Cancelled();
  if (code !== 0) {
    throw new Error(
      `Writing the metadata in failed: ${errors.trim().split("\n").slice(-2).join(" ") || `dovi_tool exited ${code}`}`,
    );
  }
}

/** Bytes free on the drive holding `dir`, for a user rather than for root. */
async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
}

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/**
 * The copy the new file is built on is the same film, so it is matched to the
 * same TMDb entry rather than left for the next scan to guess at from a name.
 * That is also what puts it in the same duplicate group — a group is a title
 * and a year, and the match is where both come from.
 */
function copyMatch(from: string, to: string) {
  db.prepare(
    `INSERT INTO tmdb_matches (path, tmdb_id, method, confidence, manual, matched_at)
     SELECT ?, tmdb_id, method, confidence, manual, ? FROM tmdb_matches WHERE path = ?
     ON CONFLICT(path) DO NOTHING`,
  ).run(to, Date.now(), from);
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------

/**
 * Stops a graft and sweeps up after it. Safe at any point: neither film is
 * touched until the very end, and that end is a rename of a finished, checked
 * file to a name nothing else holds.
 */
export function cancelGraft(): GraftJob {
  if (current().status !== "running") return current();
  globalForGraft.medlibGraftCancelling = true;
  for (const child of children()) kill(child);
  return current();
}

/**
 * Builds a new file from `targetPath`'s picture, audio and subtitles and
 * `donorPath`'s Dolby Vision. Hours of disk on the long path, so it starts
 * and returns; the job stream is how a page follows it.
 *
 * The caller has already asked `graftOffer` whether this pair can be grafted
 * at all. What is checked here is what only reading the files can answer.
 */
export function startGraft(targetPath: string, donorPath: string): GraftJob {
  if (current().status === "running") return current();

  const library = getLibrary();
  const target = library.find((item) => item.path === targetPath);
  const donor = library.find((item) => item.path === donorPath);
  const newPath = graftOutputPath(targetPath);

  globalForGraft.medlibGraftCancelling = false;
  setJob({
    status: "running",
    path: targetPath,
    donor: donorPath,
    newPath,
    step: 1,
    percent: 0,
    label: "Comparing the two videos frame by frame",
    startedAt: Date.now(),
  });

  const tempDir = getSetting("convertTempDir") || path.dirname(targetPath);
  const working = workingFiles(targetPath, tempDir);
  const sweep = () =>
    Promise.all(
      Object.values(working).map((file) => rm(file, { force: true })),
    );

  void (async () => {
    try {
      if (!target || !donor) {
        throw new Error("One of the two copies is no longer in the library.");
      }
      if (!existsSync(targetPath) || !existsSync(donorPath)) {
        throw new Error("One of the two copies cannot be found on its drive.");
      }
      if (existsSync(newPath)) {
        throw new Error(
          `${path.basename(newPath)} is already there. Move it or throw it away first.`,
        );
      }
      await sweep();
      await run();
    } catch (err) {
      await sweep().catch(() => {});
      if (err instanceof Cancelled || cancelling()) {
        patch({ status: "cancelled", finishedAt: Date.now() });
      } else {
        patch({
          status: "error",
          error: err instanceof Error ? err.message : String(err),
          finishedAt: Date.now(),
        });
      }
    }
  })();

  async function run() {
    const cwd = path.dirname(targetPath);
    const durationSec = target!.durationSec;

    // ---- 1. Compare -------------------------------------------------------

    const expected =
      durationSec && target!.frameRate
        ? Math.round(durationSec * target!.frameRate)
        : undefined;
    const read = { donor: 0, target: 0 };
    const progress = () => {
      if (expected) {
        patch({
          percent: Math.min(
            99,
            ((read.donor + read.target) / (2 * expected)) * 100,
          ),
        });
      }
    };

    ran(
      [donorPath, targetPath]
        .map((file) =>
          commandLine(cwd, "ffprobe", [...FRAME_SIZES, shown(cwd)(file)]),
        )
        .join("\n\n"),
    );
    const [fromDonor, fromTarget] = await Promise.all([
      frameSizes(donorPath, (frames) => {
        read.donor = frames;
        progress();
      }),
      frameSizes(targetPath, (frames) => {
        read.target = frames;
        progress();
      }),
    ]);
    if (cancelling()) throw new Cancelled();
    const failed = fromDonor.error ?? fromTarget.error;
    if (failed) throw new Error(`Reading the frames failed: ${failed}`);

    const match = compareStreams(fromDonor.sizes, fromTarget.sizes);
    if (match.kind === "length") {
      throw new Error(lengthRefusal(match.donorFrames, match.targetFrames));
    }

    const method = match.kind === "same" ? "copy" : "inject";
    const sizes: GraftSizes = {
      targetBytes: target!.sizeBytes,
      videoBytes: fromTarget.sizes.reduce((sum, size) => sum + size, 0),
      // Not known until it is read on the long path; a kilobyte a frame is
      // more than any Profile 8 grade carries.
      rpuBytes: match.kind === "same" ? match.rpuBytes : match.frames * 1024,
    };
    patch({ method, frames: match.frames, steps: method === "copy" ? 3 : 6 });

    // ---- Room ---------------------------------------------------------------

    let sameVolume: boolean;
    try {
      sameVolume = (await stat(cwd)).dev === (await stat(tempDir)).dev;
    } catch {
      throw new Error(`The temp folder ${tempDir} cannot be reached.`);
    }
    const need = graftSpace(match.kind, sizes, sameVolume);
    const freeHere = await freeBytes(cwd);
    if (freeHere < need.output) {
      throw new Error(
        `There is not enough room beside the film: this needs ${gb(need.output)} free and the drive has ${gb(freeHere)}.`,
      );
    }
    if (need.temp > 0) {
      const freeThere = await freeBytes(tempDir);
      if (freeThere < need.temp) {
        throw new Error(
          `There is not enough room in the temp folder: this needs ${gb(need.temp)} free and it has ${gb(freeThere)}.`,
        );
      }
    }

    // ---- 2. Build -----------------------------------------------------------

    const [donorBox, targetBox] = await Promise.all([
      readContainer(donorPath),
      readContainer(targetPath),
    ]);
    if (!donorBox.video || !targetBox.video) {
      throw new Error("mkvmerge found no video track in one of the copies.");
    }

    // The new film is the copy it was built on, so it carries that copy's
    // title and its video track's name and language, not the donor's.
    const title = ["--title", targetBox.title ?? ""];
    const naming = (id: number) => [
      ...(targetBox.video!.language
        ? ["--language", `${id}:${targetBox.video!.language}`]
        : []),
      "--track-name",
      `${id}:${targetBox.video!.name ?? ""}`,
    ];

    if (method === "copy") {
      patch({ step: 2, percent: 0, label: "Muxing the new file" });
      const id = donorBox.video.id;
      await runMkvmerge(
        [
          "--gui-mode",
          "--output",
          path.basename(working.mkv),
          ...title,
          // The video and nothing else from the donor: its audio and
          // subtitles are exactly what this is meant to leave behind.
          "--video-tracks",
          String(id),
          "--no-audio",
          "--no-subtitles",
          "--no-chapters",
          "--no-attachments",
          "--no-global-tags",
          ...naming(id),
          shown(cwd)(donorPath),
          "--no-video",
          path.basename(targetPath),
        ],
        cwd,
      );
    } else {
      patch({
        step: 2,
        percent: 0,
        label: "Reading the Dolby Vision metadata",
      });
      await extractRpu(donorPath, working.rpu, donor!.durationSec, cwd);

      // The count that matters. The frames matched, but an RPU missing from
      // even one of them would shift every one after it onto the wrong
      // picture.
      const summary = await rpuSummary(working.rpu);
      if (summary.frames !== match.frames) {
        throw new Error(
          `The other copy carries Dolby Vision on ${summary.frames?.toLocaleString("en-GB") ?? "an unknown number of"} frames, not all ${match.frames.toLocaleString("en-GB")} of them, so it would land on the wrong ones.`,
        );
      }
      if (summary.profile !== 8) {
        throw new Error(
          `The metadata read out is Profile ${summary.profile ?? "unknown"}, not 8, so it cannot be put on an HDR10 picture.`,
        );
      }

      patch({ step: 3, percent: 0, label: "Writing out this copy's video" });
      await extractVideo(targetPath, working.bl, durationSec, cwd);

      patch({ step: 4, percent: 0, label: "Writing the metadata into it" });
      await injectRpu(working.bl, working.rpu, working.dv, cwd);
      // Half the room this path needs, back as soon as it is not.
      await rm(working.bl, { force: true });

      patch({ step: 5, percent: 0, label: "Muxing the new file" });
      const rate = targetBox.video.defaultDuration;
      await runMkvmerge(
        [
          "--gui-mode",
          "--output",
          path.basename(working.mkv),
          ...title,
          // A raw stream has no timestamps of its own, and mkvmerge assumes
          // 25 fps for one it is told nothing about.
          ...(rate ? ["--default-duration", `0:${frameRateArg(rate)}`] : []),
          ...naming(0),
          shown(cwd)(working.dv),
          "--no-video",
          path.basename(targetPath),
        ],
        cwd,
      );
      await rm(working.dv, { force: true });
      await rm(working.rpu, { force: true });
    }

    // ---- 3. Check -----------------------------------------------------------

    const steps = current().steps!;
    patch({ step: steps, percent: 99, label: "Checking the new file" });

    const written = await readContainer(working.mkv);
    if (!written.video) throw new Error("The new file came out with no video.");
    if (
      written.audio !== targetBox.audio ||
      written.subtitles !== targetBox.subtitles
    ) {
      throw new Error(
        `The new file came out with ${written.audio} audio and ${written.subtitles} subtitle tracks, not the ${targetBox.audio} and ${targetBox.subtitles} it was built from. Neither copy has been touched.`,
      );
    }

    // MediaInfo is the library's own reader, so this is the question the
    // library will ask of the new file — answered before it is named.
    const { mediainfo } = await probe(working.mkv);
    const video = (
      mediainfo as { media?: { track?: Record<string, unknown>[] } }
    )?.media?.track?.find((t) => t["@type"] === "Video");
    const format = String(video?.["HDR_Format"] ?? "");
    const profile = String(video?.["HDR_Format_Profile"] ?? "");
    const compat = String(video?.["HDR_Format_Compatibility"] ?? "");
    if (!/dolby vision/i.test(format) || !/dvhe\.08/i.test(profile)) {
      throw new Error(
        "The new file does not read as Dolby Vision Profile 8. Neither copy has been touched.",
      );
    }
    const frameCount = Number(video?.["FrameCount"]);
    if (Number.isFinite(frameCount) && frameCount !== match.frames) {
      throw new Error(
        `The new file has ${frameCount.toLocaleString("en-GB")} frames, not ${match.frames.toLocaleString("en-GB")}. Neither copy has been touched.`,
      );
    }

    const runtime = await compareRuntime(targetPath, working.mkv);
    if (!runtime.ok)
      throw new Error(`The new file was built, but ${runtime.message}`);

    if (existsSync(newPath)) {
      throw new Error(
        `${path.basename(newPath)} appeared while this was running.`,
      );
    }
    await rename(working.mkv, newPath);

    copyMatch(targetPath, newPath);
    try {
      await reprobeFile(newPath);
      deriveAll();
    } catch {
      // The file is made and named; the next scan will find it. Not a failure
      // of the graft, only of the shortcut into the library.
    }

    patch({
      status: "done",
      percent: 100,
      check: `Dolby Vision Profile ${/HDR10/i.test(compat) ? "8.1" : "8"} on all ${match.frames.toLocaleString("en-GB")} frames · ${runtime.message}`,
      finishedAt: Date.now(),
    });
  }

  return current();
}
