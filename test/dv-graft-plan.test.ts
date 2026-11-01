import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compareStreams,
  graftOffer,
  graftOutputName,
  graftSpace,
  HEADROOM,
  lengthRefusal,
  MAX_RPU_BYTES,
  type GraftFacts,
} from "../lib/dv-graft-plan";

/*
 * Moving Dolby Vision from one copy of a film onto another.
 *
 * Every answer here ends in a new file made from two films, so most of these
 * are about when not to make it: metadata that describes a different picture,
 * frames that would not line up, and two streams that only look alike.
 */

const copy = (over: Partial<GraftFacts> = {}): GraftFacts => ({
  path: "/m/HP3/remux.mkv",
  fileName: "remux.mkv",
  hdr: "HDR10",
  width: 3840,
  height: 2160,
  frameRate: 23.976,
  durationSec: 8502.5,
  releaseType: "REMUX",
  sizeBytes: 74e9,
  ...over,
});

const REMUX = copy();
const DV = copy({
  path: "/m/HP3/dv.mkv",
  fileName: "dv.mkv",
  hdr: "Dolby Vision",
  dvProfile: 8,
  dvHasHdr10Fallback: true,
  releaseType: "WEB-DL",
  sizeBytes: 65e9,
});

// ---------------------------------------------------------------------------
// Which pair
// ---------------------------------------------------------------------------

test("a Dolby Vision copy and an HDR10 remux are offered", () => {
  const offer = graftOffer([DV, REMUX]);

  assert.equal(offer?.donor, DV);
  assert.equal(offer?.target, REMUX);
  assert.equal(offer?.refusal, undefined);
});

test("nothing is offered without a copy on each side", () => {
  assert.equal(graftOffer([REMUX, copy({ path: "/m/b.mkv" })]), undefined);
  assert.equal(graftOffer([DV, { ...DV, path: "/m/c.mkv" }]), undefined);
});

test("an SDR copy is never a target", () => {
  // There is no HDR picture under it for the metadata to map.
  assert.equal(graftOffer([DV, copy({ hdr: "SDR" })]), undefined);
});

test("HDR10+ is a target like HDR10", () => {
  const target = copy({ hdr: "HDR10+" });
  assert.equal(graftOffer([DV, target])?.target, target);
});

test("the remux is the target over a larger encode", () => {
  const encode = copy({
    path: "/m/HP3/encode.mkv",
    releaseType: "ENCODE",
    sizeBytes: 90e9,
  });
  assert.equal(graftOffer([DV, encode, REMUX])?.target, REMUX);
});

test("a Profile 8 donor is preferred over a Profile 7 one", () => {
  const p7 = { ...DV, path: "/m/HP3/p7.mkv", dvProfile: 7 };
  assert.equal(graftOffer([p7, DV, REMUX])?.donor, DV);
});

// ---------------------------------------------------------------------------
// When it cannot be done
// ---------------------------------------------------------------------------

test("Profile 5 is refused: it has no HDR10 picture underneath", () => {
  const offer = graftOffer([{ ...DV, dvProfile: 5 }, REMUX]);
  assert.match(offer?.refusal ?? "", /Profile 5/);
});

test("Profile 7 is sent to the converter first", () => {
  const offer = graftOffer([{ ...DV, dvProfile: 7 }, REMUX]);
  assert.match(offer?.refusal ?? "", /Convert that copy to Profile 8\.1/);
});

test("Profile 8 on an HLG or SDR base is refused", () => {
  const offer = graftOffer([{ ...DV, dvHasHdr10Fallback: false }, REMUX]);
  assert.match(offer?.refusal ?? "", /SDR or HLG/);
});

test("an unread profile is refused rather than guessed at", () => {
  const offer = graftOffer([{ ...DV, dvProfile: undefined }, REMUX]);
  assert.match(offer?.refusal ?? "", /could not be read/);
});

test("a differently framed picture is refused", () => {
  // The letterbox the metadata carries would point at the wrong rows.
  const offer = graftOffer([{ ...DV, height: 1600 }, REMUX]);
  assert.match(offer?.refusal ?? "", /3840×1600 against 3840×2160/);
});

test("a different frame rate is refused", () => {
  const offer = graftOffer([{ ...DV, frameRate: 25 }, REMUX]);
  assert.match(offer?.refusal ?? "", /frame rates/);
});

test("a runtime a few seconds out is still offered", () => {
  // The container counts its longest track; the frame count decides.
  const offer = graftOffer([{ ...DV, durationSec: 8505 }, REMUX]);
  assert.equal(offer?.refusal, undefined);
});

test("a different cut is refused", () => {
  const offer = graftOffer([{ ...DV, durationSec: 8530 }, REMUX]);
  assert.match(
    offer?.refusal ?? "",
    /different lengths — 2:22:10 against 2:21:43/,
  );
});

// ---------------------------------------------------------------------------
// Comparing the streams
// ---------------------------------------------------------------------------

test("the target plus an RPU on every frame is the same stream", () => {
  const target = [250_000, 40_000, 38_000, 41_000];
  const donor = target.map((size, i) => size + 152 + (i % 3));

  assert.deepEqual(compareStreams(donor, target), {
    kind: "same",
    frames: 4,
    rpuBytes: 152 * 4 + 0 + 1 + 2 + 0,
  });
});

test("a frame with nothing added is a different stream", () => {
  // Profile 8 carries an RPU on every frame. One without is not this stream
  // with Dolby Vision added, whatever the rest look like.
  const target = [250_000, 40_000, 38_000];
  const donor = [250_152, 40_000, 38_152];
  assert.equal(compareStreams(donor, target).kind, "different");
});

test("a frame that shrank is a different stream", () => {
  const target = [250_000, 40_000];
  const donor = [250_152, 39_900];
  assert.equal(compareStreams(donor, target).kind, "different");
});

test("a frame that grew by more than an RPU is a different stream", () => {
  const target = [250_000, 40_000];
  const donor = [250_152, 40_000 + MAX_RPU_BYTES + 1];
  assert.equal(compareStreams(donor, target).kind, "different");
});

test("a different count of frames is reported as such", () => {
  assert.deepEqual(compareStreams([1, 2, 3], [1, 2]), {
    kind: "length",
    donorFrames: 3,
    targetFrames: 2,
  });
});

test("two empty streams are not the same stream", () => {
  // A probe that read nothing is a failure to read, not a match.
  assert.equal(compareStreams([], []).kind, "length");
});

test("a frame-count mismatch says how far apart", () => {
  assert.match(lengthRefusal(203_880, 203_856), /24 frames apart/);
  assert.match(lengthRefusal(10, 11), /1 frame apart/);
});

// ---------------------------------------------------------------------------
// The new file, and the room it needs
// ---------------------------------------------------------------------------

test("the new file is the target's name, marked and in Matroska", () => {
  assert.equal(
    graftOutputName("Harry.Potter.2004.2160p.BluRay.REMUX.HEVC-FGT.mkv"),
    "Harry.Potter.2004.2160p.BluRay.REMUX.HEVC-FGT.DV.mkv",
  );
  assert.equal(graftOutputName("Film.2004.m2ts"), "Film.2004.DV.mkv");
});

const SIZES = { targetBytes: 74e9, videoBytes: 63.5e9, rpuBytes: 31e6 };

test("the copy path needs room for one new film", () => {
  assert.deepEqual(graftSpace("same", SIZES, true), {
    output: 74e9 + 31e6 + HEADROOM,
    temp: 0,
  });
});

test("the inject path on one drive needs the new film and the stream it comes from", () => {
  const { output, temp } = graftSpace("different", SIZES, true);
  assert.equal(temp, 0);
  // The injected stream and the new film exist together while it is muxed.
  assert.equal(output, 63.5e9 + 31e6 + (74e9 + 31e6 + HEADROOM));
});

test("the inject path with a separate working drive splits the room", () => {
  const { output, temp } = graftSpace("different", SIZES, false);
  assert.equal(output, 74e9 + 31e6 + HEADROOM);
  // The raw stream and its injected copy, together, plus the RPU file.
  assert.equal(temp, 63.5e9 * 2 + 31e6 * 2 + HEADROOM);
});
