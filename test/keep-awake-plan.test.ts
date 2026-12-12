import assert from "node:assert/strict";
import { test } from "node:test";

import { isBusy, type BusySnapshot } from "../lib/keep-awake-plan";

const idle: BusySnapshot = {
  scan: { status: "idle" },
  dovi: { status: "idle" },
  convert: { status: "idle" },
  strip: { status: "idle" },
  graft: { status: "idle" },
  sweep: { status: "idle" },
  thumbs: { status: "idle" },
  dvRun: null,
};

test("nothing running lets the Mac sleep", () => {
  assert.equal(isBusy(idle), false);
  assert.equal(isBusy({ ...idle, scan: { status: "done" }, convert: { status: "error" } }), false);
});

test("every phase of a scan keeps it awake", () => {
  for (const status of ["scanning", "dovi", "matching", "artwork", "discs", "wishlist"]) {
    assert.equal(isBusy({ ...idle, scan: { status } }), true, status);
  }
});

test("any running job keeps it awake", () => {
  for (const key of ["dovi", "convert", "strip", "graft", "sweep", "thumbs"] as const) {
    assert.equal(isBusy({ ...idle, [key]: { status: "running" } }), true, key);
  }
});

test("a run between films still keeps it awake", () => {
  assert.equal(isBusy({ ...idle, dvRun: { mode: "convert" } }), true);
});
