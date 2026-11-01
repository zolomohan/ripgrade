import "server-only";

import { db } from "./db";
import type { VersionRow } from "./versions-plan";

/*
 * The rows behind versions — what you called each copy you kept on purpose,
 * and which one the library lists. What they mean is in lib/versions-plan.ts.
 *
 * Every write here is handed the paths of the whole group by its caller,
 * which has read them out of the library: a group is not stored, only worked
 * out, and this module stays below lib/library.ts so that the library can
 * read the rows without the two importing each other.
 */

export function versionRows(): Map<string, VersionRow> {
  const rows = db.prepare("SELECT path, label, main FROM versions").all() as {
    path: string;
    label: string | null;
    main: number;
  }[];
  return new Map(
    rows.map((row) => [
      row.path,
      { label: row.label ?? undefined, main: row.main === 1 },
    ]),
  );
}

const upsert = () =>
  db.prepare(
    `INSERT INTO versions (path, label, main, added_at) VALUES (@path, @label, @main, @at)
     ON CONFLICT(path) DO UPDATE SET label = excluded.label, main = excluded.main`,
  );

/** Only one main copy to a group: the rest are versions behind it. */
const clearMain = (group: string[]) => {
  const stmt = db.prepare("UPDATE versions SET main = 0 WHERE path = ?");
  for (const path of group) stmt.run(path);
};

/**
 * Keeps `path` as a version under `label`, with `main` as the copy the
 * library lists.
 *
 * The main copy keeps whatever name it already had; it gets a row if it did
 * not have one, because a group with versions and no main copy is a film the
 * library would have to choose for — and the copy you were looking at when you
 * answered is the one you meant.
 */
export function keepAsVersion(
  path: string,
  label: string | undefined,
  main: string,
  group: string[],
) {
  const rows = versionRows();
  const now = Date.now();
  db.transaction(() => {
    clearMain(group);
    upsert().run({
      path: main,
      label: rows.get(main)?.label ?? null,
      main: 1,
      at: now,
    });
    upsert().run({ path, label: label ?? null, main: 0, at: now });
  })();
}

/** Renames a version, or clears its name. */
export function labelVersion(path: string, label: string | undefined) {
  db.prepare("UPDATE versions SET label = ? WHERE path = ?").run(
    label ?? null,
    path,
  );
}

/** Makes `path` the copy the library lists for its film. */
export function makeMainVersion(path: string, group: string[]) {
  const rows = versionRows();
  db.transaction(() => {
    clearMain(group);
    upsert().run({
      path,
      label: rows.get(path)?.label ?? null,
      main: 1,
      at: Date.now(),
    });
  })();
}

/**
 * Turns a version back into a duplicate.
 *
 * Where that leaves one copy kept on purpose and nothing else, its row goes
 * too: a single version is not a choice between anything, and the copies are
 * back to being a duplicate to decide about, as they were before.
 */
export function dropVersion(path: string, group: string[]) {
  const rows = versionRows();
  db.transaction(() => {
    db.prepare("DELETE FROM versions WHERE path = ?").run(path);
    const left = group.filter((other) => other !== path && rows.has(other));
    if (left.length === 1) {
      db.prepare("DELETE FROM versions WHERE path = ?").run(left[0]);
    }
  })();
}

/** A file that has left the drive takes its row with it. */
export function forgetVersion(path: string) {
  db.prepare("DELETE FROM versions WHERE path = ?").run(path);
}
