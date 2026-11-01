import assert from "node:assert/strict";
import { test } from "node:test";

import { heldFate, isUnder } from "../lib/held-fate";

/*
 * What happens to a picture chosen while its drive was away. One of the three
 * answers throws away something somebody picked, so most of these are about
 * when it must not: a drive that is merely away, a folder the scan could not
 * read, a timer that cannot tell a rename from a delete.
 */

const ROOTS = ["/Volumes/Expansion/Movies", "/Volumes/Expansion/TV"];
const DUNE = "/Volumes/Expansion/Movies/Dune (2021)";

test("a folder that can be read is landed in", () => {
  assert.equal(heldFate(DUNE, { roots: ROOTS, reachable: true }), "land");
});

test("the timer waits for a missing folder rather than dropping it", () => {
  // Without a walk there is no telling a drive that is away from a folder
  // renamed on it, and the scan is what carries a rename to its new name.
  assert.equal(heldFate(DUNE, { roots: ROOTS, reachable: false }), "wait");
});

test("a folder a scan walked past and did not find is let go", () => {
  assert.equal(
    heldFate(DUNE, {
      roots: ROOTS,
      reachable: false,
      walk: { walked: ["/Volumes/Expansion/Movies"], unread: [] },
    }),
    "drop",
  );
});

test("a scan that did not walk the folder's root decides nothing", () => {
  // The TV root walked and the films' root did not: the films' drive may be a
  // different volume at a similar path, or a folder that failed to mount.
  assert.equal(
    heldFate(DUNE, {
      roots: ROOTS,
      reachable: false,
      walk: { walked: ["/Volumes/Expansion/TV"], unread: [] },
    }),
    "wait",
  );
});

test("a folder under one the scan could not read is still waited for", () => {
  assert.equal(
    heldFate(DUNE, {
      roots: ROOTS,
      reachable: false,
      walk: {
        walked: ["/Volumes/Expansion/Movies"],
        unread: ["/Volumes/Expansion/Movies"],
      },
    }),
    "wait",
  );
  assert.equal(
    heldFate(`${DUNE}/extras`, {
      roots: ROOTS,
      reachable: false,
      walk: { walked: ["/Volumes/Expansion/Movies"], unread: [DUNE] },
    }),
    "wait",
  );
});

test("a folder no library folder holds any more is let go", () => {
  assert.equal(
    heldFate(DUNE, { roots: ["/Volumes/Expansion/TV"], reachable: false }),
    "drop",
  );
});

test("even when it is there — the library was told to forget it", () => {
  assert.equal(
    heldFate(DUNE, { roots: ["/Volumes/Expansion/TV"], reachable: true }),
    "drop",
  );
});

test("a show's own folder counts as under its root", () => {
  assert.equal(
    heldFate("/Volumes/Expansion/TV/Severance", {
      roots: ROOTS,
      reachable: false,
      walk: { walked: ["/Volumes/Expansion/TV"], unread: [] },
    }),
    "drop",
  );
});

test("isUnder matches whole folder names, not prefixes", () => {
  assert.equal(
    isUnder("/Volumes/Expansion/Movies", "/Volumes/Expansion/Movies"),
    true,
  );
  assert.equal(isUnder(DUNE, "/Volumes/Expansion/Movies/"), true);
  assert.equal(
    isUnder("/Volumes/Expansion/Movies 4K/Dune", "/Volumes/Expansion/Movies"),
    false,
  );
});
