import type { Derived } from "./derive";

/**
 * Moving a film's Dolby Vision from one copy of it onto another.
 *
 * The case it exists for is common: one copy is the disc remux, in HDR10 only,
 * and the other carries Dolby Vision on a picture you would not otherwise keep
 * — a streaming pull, an encode, or a release that kept the disc's video and
 * threw away its lossless audio. The Dolby Vision itself is a few hundred bytes
 * of metadata per frame, and it does not care which of the two pictures it
 * rides on as long as the frames line up.
 *
 * Nothing here touches the disk. lib/dv-graft.ts reads the files and runs the
 * tools; the decisions are here on their own because each of them stands
 * between two films and a new file built from both, and every one can be
 * tested without a drive.
 */

/** What this module needs to know about a copy — no more than the library holds. */
export type GraftFacts = Pick<
  Derived,
  | "path"
  | "fileName"
  | "hdr"
  | "dvProfile"
  | "dvHasHdr10Fallback"
  | "width"
  | "height"
  | "frameRate"
  | "durationSec"
  | "releaseType"
  | "sizeBytes"
>;

/**
 * The two copies a graft would join, and why it cannot, where it cannot.
 *
 * Returned with a refusal rather than not at all, because a film held as a
 * Dolby Vision encode and an HDR10 remux is exactly the pair somebody will look
 * at and ask about — and "this one cannot be done, because" is an answer, where
 * an offer that silently does not appear is not.
 */
export type GraftOffer<T extends GraftFacts = GraftFacts> = {
  /** The copy whose Dolby Vision metadata is taken. */
  donor: T;
  /** The copy whose picture, audio and subtitles are kept. */
  target: T;
  refusal?: string;
};

/**
 * Seconds two copies' runtimes may differ by and still be offered.
 *
 * Generous, because it is only a first look: the container's duration counts
 * the longest track, and an audio track a second longer than the video is
 * ordinary. The job counts frames before it writes anything, and that count is
 * what actually decides.
 */
export const RUNTIME_SLACK = 5;

const RELEASE_ORDER: Record<string, number> = {
  REMUX: 3,
  "WEB-DL": 2,
  ENCODE: 1,
  UNKNOWN: 0,
};

const clock = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

/**
 * Which copy gives its Dolby Vision to which, among the copies of one film.
 *
 * Undefined unless there is something to say: one copy with Dolby Vision and
 * one in HDR10 without it. An SDR copy is never a target — Dolby Vision's
 * metadata describes how to map an HDR picture, and there is none under it.
 *
 * Where there is a choice, the target is the best picture there is — a remux
 * over anything else, then the larger file — because that is the copy worth
 * keeping and the reason for doing this at all. The donor is a Profile 8 copy
 * with an HDR10 base if there is one, since that is the only kind whose
 * metadata can be moved as it is.
 */
export function graftOffer<T extends GraftFacts>(
  copies: T[],
): GraftOffer<T> | undefined {
  const donors = copies.filter((copy) => copy.hdr === "Dolby Vision");
  const targets = copies.filter(
    (copy) => copy.hdr === "HDR10" || copy.hdr === "HDR10+",
  );
  if (donors.length === 0 || targets.length === 0) return undefined;

  const target = [...targets].sort(
    (a, b) =>
      (RELEASE_ORDER[b.releaseType] ?? 0) -
        (RELEASE_ORDER[a.releaseType] ?? 0) || b.sizeBytes - a.sizeBytes,
  )[0];
  const donor =
    donors.find((copy) => copy.dvProfile === 8 && copy.dvHasHdr10Fallback) ??
    donors[0];

  return { donor, target, refusal: graftRefusal(donor, target) };
}

/** Why `donor`'s Dolby Vision cannot be moved onto `target`, if it cannot. */
export function graftRefusal(
  donor: GraftFacts,
  target: GraftFacts,
): string | undefined {
  // Profile 5's picture is not HDR10 underneath — it is coded in Dolby's own
  // colour space, and its metadata describes how to get from that picture to a
  // display. Put on an HDR10 picture, it would be describing a different one.
  if (donor.dvProfile === 5) {
    return "Its Dolby Vision is Profile 5, which has no HDR10 picture underneath. Its metadata describes a different picture from this one and cannot be moved onto it.";
  }
  // Profile 7 can be, once it is 8.1, and this app already has the job that
  // makes it so. Two rewrites in one would be a job nobody could follow.
  if (donor.dvProfile === 7) {
    return "Its Dolby Vision is dual-layer Profile 7. Convert that copy to Profile 8.1 first, under Jobs → Dolby Vision, and it can be added from there.";
  }
  if (donor.dvProfile !== 8) {
    return donor.dvProfile === undefined
      ? "The profile of its Dolby Vision could not be read, so there is no telling whether it can be moved."
      : `Its Dolby Vision is Profile ${donor.dvProfile}, which this app cannot move onto an HDR10 picture.`;
  }
  // 8.2 and 8.4: the metadata maps an SDR or an HLG picture, not this one.
  if (!donor.dvHasHdr10Fallback) {
    return "Its Dolby Vision is built on an SDR or HLG picture rather than HDR10, so its metadata does not describe this one.";
  }

  // The metadata carries the picture's letterbox in pixels. Framed
  // differently, every one of those numbers would point at the wrong rows.
  if (donor.width !== target.width || donor.height !== target.height) {
    return `The two pictures are framed differently — ${donor.width ?? "?"}×${donor.height ?? "?"} against ${target.width ?? "?"}×${target.height ?? "?"} — so the metadata would not line up with this one.`;
  }
  if (
    donor.frameRate !== undefined &&
    target.frameRate !== undefined &&
    Math.abs(donor.frameRate - target.frameRate) > 0.01
  ) {
    return `They run at different frame rates — ${donor.frameRate} against ${target.frameRate} — so there is no frame of one for every frame of the other.`;
  }
  if (
    donor.durationSec !== undefined &&
    target.durationSec !== undefined &&
    Math.abs(donor.durationSec - target.durationSec) > RUNTIME_SLACK
  ) {
    return `They run for different lengths — ${clock(donor.durationSec)} against ${clock(target.durationSec)}. A different cut, or a different opening, and the metadata would land on the wrong frames.`;
  }

  return undefined;
}

/**
 * What the new file is called: the target's name, marked.
 *
 * Beside the target and named from it, so it sorts next to it in Finder and
 * reads as the same release with something added — which is what it is. Always
 * Matroska, since that is all mkvmerge writes.
 */
export function graftOutputName(targetName: string): string {
  return `${targetName.replace(/\.[^.]+$/, "")}.DV.mkv`;
}

/**
 * The most an RPU can add to one frame and still be counted as one.
 *
 * A Profile 8 RPU is a hundred-odd bytes on a CM v2.9 grade and grows with the
 * trims a CM v4.0 grade carries, to the better part of a kilobyte. The ceiling
 * is set well above that and far below any real difference between two
 * encodes of a 4K frame, which runs to tens of kilobytes.
 */
export const MAX_RPU_BYTES = 4096;

/** What comparing the two video streams frame by frame found. */
export type StreamMatch =
  /**
   * The donor's video is the target's, byte for byte, with one RPU on every
   * frame. Its video track can be taken as it is: nothing to extract, nothing
   * to inject, and nothing on the target's picture to lose.
   */
  | { kind: "same"; frames: number; rpuBytes: number }
  /**
   * The same number of frames and a different encode. The metadata has to be
   * read out of one and written into the other.
   */
  | { kind: "different"; frames: number }
  /** Not the same number of frames, which ends it. */
  | { kind: "length"; donorFrames: number; targetFrames: number };

/**
 * Compares the size of every frame in the two streams, in the order they are
 * stored.
 *
 * Sizes rather than contents, because reading sizes costs a pass over the
 * container's index and reading contents costs a pass over the film twice. A
 * re-encode cannot reproduce a stream's frame sizes 200,000 times over; a
 * stream that is the other one plus a small, always-positive amount on every
 * frame is that stream with something added to each frame — and in a Dolby
 * Vision file, that something is the RPU.
 */
export function compareStreams(
  donor: readonly number[],
  target: readonly number[],
): StreamMatch {
  if (donor.length !== target.length || donor.length === 0) {
    return {
      kind: "length",
      donorFrames: donor.length,
      targetFrames: target.length,
    };
  }

  let rpuBytes = 0;
  for (let i = 0; i < donor.length; i++) {
    const added = donor[i] - target[i];
    if (added <= 0 || added > MAX_RPU_BYTES) {
      return { kind: "different", frames: donor.length };
    }
    rpuBytes += added;
  }
  return { kind: "same", frames: donor.length, rpuBytes };
}

/** What a frame-count mismatch means, in a sentence. */
export function lengthRefusal(donorFrames: number, targetFrames: number) {
  const apart = Math.abs(donorFrames - targetFrames);
  return `The two videos are ${apart.toLocaleString("en-GB")} frame${
    apart === 1 ? "" : "s"
  } apart (${donorFrames.toLocaleString("en-GB")} against ${targetFrames.toLocaleString("en-GB")}), so the metadata would land on the wrong frames. Usually a different opening — a studio logo one copy has and the other does not.`;
}

/**
 * Room a graft needs left over on top of what it writes, so that finishing
 * one never leaves the drive with nothing at all.
 */
export const HEADROOM = 1e9;

/** The sizes the space a graft needs is worked out from. */
export type GraftSizes = {
  /** The whole target file. */
  targetBytes: number;
  /** Its video stream alone, which is what the inject path writes out twice. */
  videoBytes: number;
  /** What the RPUs add, which the new file carries on top of the target. */
  rpuBytes: number;
};

/**
 * Bytes that have to be free, on the drive the new file goes to and on the one
 * the working files go to.
 *
 * The copy path writes one file: the target again, with the RPUs in it.
 *
 * The inject path writes three, and holds two of them at once. The target's
 * video comes out as a raw stream; the RPUs go into a copy of that; the first
 * is deleted; and only then is the new film muxed from the second. So the
 * working drive's high point is two video streams, and the film's drive has to
 * hold the new file — and where both are the same drive, the high point is the
 * new file being written while the injected stream it is read from is still
 * there.
 */
export function graftSpace(
  method: "same" | "different",
  sizes: GraftSizes,
  sameVolume: boolean,
): { output: number; temp: number } {
  const output = sizes.targetBytes + sizes.rpuBytes + HEADROOM;
  if (method === "same") return { output, temp: 0 };

  const injected = sizes.videoBytes + sizes.rpuBytes;
  const temp = sizes.videoBytes + injected + sizes.rpuBytes + HEADROOM;
  return sameVolume
    ? { output: Math.max(temp, injected + output), temp: 0 }
    : { output, temp };
}
