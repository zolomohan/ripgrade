import assert from "node:assert/strict";
import { test } from "node:test";

import { pairMoves } from "../lib/moves";

/*
 * Whether a scan can tell a renamed folder from a film deleted and another
 * added. The cost of a wrong pairing is one film wearing another's history —
 * its match, its triage, its place on the "recently added" shelf — so the
 * cases are as much about what must not pair as what must.
 */

const file = (path: string, size = 1000, mtimeMs = 1_700_000_000_000) => ({
  path,
  size,
  mtimeMs,
});

test("a folder renamed around the file is the same file", () => {
  const pairs = pairMoves(
    [file("/lib/Dune (2021)/Dune.2021.mkv")],
    [file("/lib/Dune (2021) [Remux]/Dune.2021.mkv")],
  );
  assert.deepEqual(
    [...pairs],
    [
      [
        "/lib/Dune (2021)/Dune.2021.mkv",
        "/lib/Dune (2021) [Remux]/Dune.2021.mkv",
      ],
    ],
  );
});

test("a file renamed in place is the same file", () => {
  const pairs = pairMoves(
    [file("/lib/Dune/dune.mkv")],
    [file("/lib/Dune/Dune.2021.2160p.mkv")],
  );
  assert.equal(
    pairs.get("/lib/Dune/dune.mkv"),
    "/lib/Dune/Dune.2021.2160p.mkv",
  );
});

test("a different size or mtime is a different file", () => {
  assert.equal(
    pairMoves([file("/a/x.mkv", 1000)], [file("/b/x.mkv", 1001)]).size,
    0,
  );
  assert.equal(
    pairMoves([file("/a/x.mkv", 1000, 1)], [file("/b/x.mkv", 1000, 2)]).size,
    0,
  );
});

test("a batch that shares an mtime pairs by name", () => {
  const pairs = pairMoves(
    [file("/lib/Show/S01E01.mkv", 500), file("/lib/Show/S01E02.mkv", 500)],
    [
      file("/lib/Show (2019)/S01E02.mkv", 500),
      file("/lib/Show (2019)/S01E01.mkv", 500),
    ],
  );
  assert.equal(
    pairs.get("/lib/Show/S01E01.mkv"),
    "/lib/Show (2019)/S01E01.mkv",
  );
  assert.equal(
    pairs.get("/lib/Show/S01E02.mkv"),
    "/lib/Show (2019)/S01E02.mkv",
  );
});

test("a choice the name cannot settle is left alone", () => {
  const pairs = pairMoves(
    [file("/lib/Show/S01E01.mkv", 500)],
    [file("/lib/A/ep.mkv", 500), file("/lib/B/ep.mkv", 500)],
  );
  assert.equal(pairs.size, 0);
});

test("an arrival is spent once", () => {
  const pairs = pairMoves(
    [file("/a/x.mkv"), file("/a/y.mkv")],
    [file("/b/x.mkv")],
  );
  assert.equal(pairs.size, 1);
  assert.equal(pairs.get("/a/x.mkv"), "/b/x.mkv");
});
