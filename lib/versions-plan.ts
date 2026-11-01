import type { Derived } from "./derive";

/**
 * Copies of one film or episode kept on purpose, rather than by accident.
 *
 * A duplicate is a question — which of these do you keep? — and until now the
 * only answers were "this one" and "that one". Some films are worth keeping
 * twice: the IMAX cut beside the scope one, the theatrical release beside the
 * director's, an open-matte transfer for the television that fills with it. A
 * version is a duplicate that has been answered "both", with a name for each.
 *
 * The library lists a film once however many versions it has — one of them is
 * the main copy, and the rest are reached from its page. Nothing about the
 * files changes: every one is still scanned, scored, converted and stripped
 * like any other, and only the shelves stop drawing it twice.
 *
 * Nothing here touches the database. lib/versions.ts keeps the rows, and the
 * decisions are here because they are what every shelf in the app reads.
 */

/** What you said about one copy: its name, and whether it is the main one. */
export type VersionRow = { label?: string; main: boolean };

/** Where a file sits among its film's versions, as the library carries it. */
export type VersionPlace = {
  label?: string;
  /**
   * The copy the library lists for this film, where it is not this one. Set on
   * every version but the main copy, and the only thing a shelf needs to know
   * to leave a file off it.
   */
  listedAs?: string;
};

/**
 * Which copy each group lists, and where the rest of them sit.
 *
 * Only the copies with a row take part. A copy nobody has answered for is a
 * duplicate still, listed as one and offered on the Duplicates page as one —
 * keeping two copies as versions says nothing about a third that arrived
 * since.
 *
 * The listed copy is the one you made main. Where none is — the main copy was
 * thrown away, or moved off a drive that is now unplugged — it is the best of
 * the versions that are left, so the film never drops off the shelf for want
 * of a choice nobody can make any more.
 */
export function placeVersions(
  groups: readonly (readonly { path: string; score: number }[])[],
  rows: ReadonlyMap<string, VersionRow>,
): Map<string, VersionPlace> {
  const placed = new Map<string, VersionPlace>();

  for (const group of groups) {
    const kept = group.filter((copy) => rows.has(copy.path));
    if (kept.length === 0) continue;

    const listed =
      kept.find((copy) => rows.get(copy.path)!.main) ??
      [...kept].sort((a, b) => b.score - a.score)[0];

    for (const copy of kept) {
      const label = rows.get(copy.path)!.label;
      placed.set(
        copy.path,
        copy === listed ? { label } : { label, listedAs: listed.path },
      );
    }
  }

  return placed;
}

/** Whether a shelf draws this file, rather than its film's main copy. */
export const isListed = (item: { version?: VersionPlace }) =>
  !item.version?.listedAs;

/** The files a shelf draws: every one, less the versions behind a main copy. */
export const listed = <T extends { version?: VersionPlace }>(items: T[]) =>
  items.filter(isListed);

/** Long enough for "Director's Cut — 4K Restoration", short enough for a chip. */
export const LABEL_MAX = 40;

/**
 * A label as it is kept: one line, trimmed, and nothing at all rather than an
 * empty name — a version with no label is shown as one, not as a blank.
 */
export function cleanLabel(input: string | undefined): string | undefined {
  const label = (input ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LABEL_MAX)
    .trim();
  return label || undefined;
}

/** The names most versions are known by, offered whatever the files say. */
export const PRESET_LABELS = [
  "IMAX",
  "Scope",
  "Open Matte",
  "Theatrical",
  "Extended",
  "Director's Cut",
  "Unrated",
  "Remastered",
];

/** What a copy offers to suggest a name from. */
export type LabelFacts = Pick<
  Derived,
  "fileName" | "edition" | "aspectRatio" | "width" | "height"
>;

/** The edition parser's spellings, as a person would write them. */
const EDITION_LABELS: Record<string, string> = {
  "Directors Cut": "Director's Cut",
  "Extended Cut": "Extended",
};

/** Names a release carries in its file name, with the words that say so. */
const NAMED: [RegExp, string][] = [
  [/(?:^|[.\s_-])IMAX(?=$|[.\s_-])/i, "IMAX"],
  [/open[.\s_-]?matte/i, "Open Matte"],
  [/(?:^|[.\s_-])theatrical(?=$|[.\s_-])/i, "Theatrical"],
  [/(?:^|[.\s_-])extended(?=$|[.\s_-])/i, "Extended"],
  [/director'?s[.\s_-]?cut/i, "Director's Cut"],
  [/(?:^|[.\s_-])unrated(?=$|[.\s_-])/i, "Unrated"],
  [/(?:^|[.\s_-])remastered(?=$|[.\s_-])/i, "Remastered"],
];

/** Scope films are 2.39:1, encoded 3840×1600 or thereabouts. */
const SCOPE_FROM = 2.2;
/** IMAX's expanded frame is 1.90:1; 1.85:1 flat films sit just under it. */
const IMAX_FROM = 1.85;

const ratioOf = (copy: LabelFacts) =>
  copy.aspectRatio ??
  (copy.width && copy.height ? copy.width / copy.height : undefined);

/**
 * Names worth offering for one copy, best guess first, then the usual ones.
 *
 * The guesses come from what the copy says about itself — an edition in its
 * name — and from how it differs from the others: a frame noticeably taller
 * than a scope sibling's is the IMAX or open-matte transfer of the same film,
 * and the sibling is the scope one. Only ever suggestions. A frame encoded
 * with its letterbox bars in it reads 16:9 whatever is inside, so the label
 * field takes anything, and these are buttons that fill it in.
 */
export function suggestLabels(
  copy: LabelFacts,
  others: readonly LabelFacts[],
): string[] {
  const guesses: string[] = [];

  if (copy.edition) guesses.push(EDITION_LABELS[copy.edition] ?? copy.edition);
  for (const [pattern, label] of NAMED) {
    if (pattern.test(copy.fileName)) guesses.push(label);
  }

  const ratio = ratioOf(copy);
  const theirs = others
    .map(ratioOf)
    .filter((r): r is number => r !== undefined);
  if (ratio !== undefined && theirs.length > 0) {
    if (ratio >= SCOPE_FROM && theirs.some((r) => r < SCOPE_FROM - 0.1)) {
      guesses.push("Scope");
    } else if (
      ratio < SCOPE_FROM - 0.1 &&
      theirs.some((r) => r >= SCOPE_FROM)
    ) {
      guesses.push(ratio >= IMAX_FROM ? "IMAX" : "Open Matte");
    }
  }

  const seen = new Set<string>();
  return [...guesses, ...PRESET_LABELS].filter((label) => {
    const key = label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
