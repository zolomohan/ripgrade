import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanLabel,
  isListed,
  LABEL_MAX,
  listed,
  placeVersions,
  PRESET_LABELS,
  suggestLabels,
  type LabelFacts,
  type VersionRow,
} from "../lib/versions-plan";

/*
 * Copies of one film kept on purpose. What matters most is the shelf: a film
 * kept twice is listed once, a third copy nobody has answered for is still a
 * duplicate, and a film whose main copy has gone does not vanish with it.
 */

const IMAX = { path: "/m/Dune/imax.mkv", score: 92 };
const SCOPE = { path: "/m/Dune/scope.mkv", score: 97 };
const SPARE = { path: "/m/Dune/spare.mkv", score: 60 };

const rows = (entries: [string, VersionRow][]) => new Map(entries);

// ---------------------------------------------------------------------------
// Placing versions
// ---------------------------------------------------------------------------

test("the main copy is listed and the other version sits behind it", () => {
  const placed = placeVersions(
    [[SCOPE, IMAX]],
    rows([
      [SCOPE.path, { label: "Scope", main: true }],
      [IMAX.path, { label: "IMAX", main: false }],
    ]),
  );

  assert.deepEqual(placed.get(SCOPE.path), { label: "Scope" });
  assert.deepEqual(placed.get(IMAX.path), {
    label: "IMAX",
    listedAs: SCOPE.path,
  });
});

test("the main copy is the one you chose, not the best scored", () => {
  const placed = placeVersions(
    [[SCOPE, IMAX]],
    rows([
      [SCOPE.path, { main: false }],
      [IMAX.path, { label: "IMAX", main: true }],
    ]),
  );

  assert.equal(placed.get(IMAX.path)?.listedAs, undefined);
  assert.equal(placed.get(SCOPE.path)?.listedAs, IMAX.path);
});

test("without a main copy the best version left is listed", () => {
  // The main copy went to the Trash; the film must not drop off the shelf.
  const placed = placeVersions(
    [[SCOPE, IMAX]],
    rows([
      [SCOPE.path, { label: "Scope", main: false }],
      [IMAX.path, { label: "IMAX", main: false }],
    ]),
  );

  assert.equal(placed.get(SCOPE.path)?.listedAs, undefined);
  assert.equal(placed.get(IMAX.path)?.listedAs, SCOPE.path);
});

test("a copy nobody answered for is left as a duplicate", () => {
  const placed = placeVersions(
    [[SCOPE, IMAX, SPARE]],
    rows([
      [SCOPE.path, { main: true }],
      [IMAX.path, { label: "IMAX", main: false }],
    ]),
  );

  assert.equal(placed.has(SPARE.path), false);
});

test("a group with no rows is untouched", () => {
  assert.equal(placeVersions([[SCOPE, IMAX]], rows([])).size, 0);
});

test("a shelf draws the main copy and duplicates, never a version behind one", () => {
  const items = [
    { path: SCOPE.path, version: { label: "Scope" } },
    { path: IMAX.path, version: { label: "IMAX", listedAs: SCOPE.path } },
    { path: SPARE.path },
  ];

  assert.deepEqual(
    listed(items).map((item) => item.path),
    [SCOPE.path, SPARE.path],
  );
  assert.equal(isListed(items[1]), false);
});

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

test("a label is kept on one line, trimmed", () => {
  assert.equal(cleanLabel("  IMAX \n  Enhanced  "), "IMAX Enhanced");
});

test("an empty label is no label", () => {
  assert.equal(cleanLabel("   "), undefined);
  assert.equal(cleanLabel(undefined), undefined);
});

test("a label is cut to fit a chip", () => {
  assert.equal(cleanLabel("x".repeat(100))?.length, LABEL_MAX);
});

const facts = (over: Partial<LabelFacts> = {}): LabelFacts => ({
  fileName: "Dune.2021.2160p.BluRay.REMUX.mkv",
  width: 3840,
  height: 2160,
  ...over,
});

test("the presets are always offered, after any guess", () => {
  const offered = suggestLabels(facts(), []);
  assert.deepEqual(offered, PRESET_LABELS);
});

test("an edition in the name is the first guess, written as people write it", () => {
  const offered = suggestLabels(facts({ edition: "Directors Cut" }), []);
  assert.equal(offered[0], "Director's Cut");
  // Offered once, not again among the presets.
  assert.equal(offered.filter((label) => label === "Director's Cut").length, 1);
});

test("a name saying IMAX is guessed IMAX", () => {
  const offered = suggestLabels(
    facts({ fileName: "Dune.2021.IMAX.2160p.WEB-DL.mkv" }),
    [],
  );
  assert.equal(offered[0], "IMAX");
});

test("IMAX is not found inside another word", () => {
  const offered = suggestLabels(facts({ fileName: "Climax.2018.mkv" }), []);
  assert.deepEqual(offered, PRESET_LABELS);
});

test("a scope frame beside a taller one is guessed Scope", () => {
  const offered = suggestLabels(facts({ aspectRatio: 2.4 }), [
    facts({ aspectRatio: 1.9 }),
  ]);
  assert.equal(offered[0], "Scope");
});

test("a 1.90 frame beside a scope one is guessed IMAX", () => {
  const offered = suggestLabels(facts({ aspectRatio: 1.9 }), [
    facts({ aspectRatio: 2.39 }),
  ]);
  assert.equal(offered[0], "IMAX");
});

test("a 16:9 frame beside a scope one is guessed Open Matte", () => {
  const offered = suggestLabels(facts({ aspectRatio: 1.778 }), [
    facts({ aspectRatio: 2.39 }),
  ]);
  assert.equal(offered[0], "Open Matte");
});

test("two frames of the same shape guess nothing from it", () => {
  const offered = suggestLabels(facts({ aspectRatio: 2.4 }), [
    facts({ aspectRatio: 2.39 }),
  ]);
  assert.deepEqual(offered, PRESET_LABELS);
});
