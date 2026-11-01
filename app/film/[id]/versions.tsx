"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "glaceui";

import {
  keepVersion,
  makeMainVersion,
  renameVersion,
  unkeepVersion,
} from "@/app/actions";
import { BUTTON } from "@/app/button";
import { VersionLabelDialog } from "@/app/version-label";

/** One copy of the film, as this panel draws it. */
export type VersionCopy = {
  path: string;
  fileName: string;
  /** Its own page. */
  href: string;
  /** Kept as a version — or, if not, a duplicate nobody has answered for. */
  kept: boolean;
  label?: string;
  /** The copy the library lists for the film. */
  listed: boolean;
  /** The copy this page is about. */
  current: boolean;
  /** Its picture, sound and size in one line — what tells versions apart. */
  facts: string;
  score: number;
  /** Names worth offering it — see `suggestLabels`. */
  suggestions: string[];
};

/**
 * Every copy of this film or episode, on its page — the section the library
 * points at instead of listing a film twice.
 *
 * The main copy first, since it is the one the library shows; then the other
 * versions, each under its name; then any copy nobody has answered for, which
 * is still a duplicate and is offered the same choice here that the comparison
 * page offers it. Episodes have no comparison page to be offered it on, so for
 * them this is the only place it is.
 */
export function Versions({
  copies,
  noun,
}: {
  copies: VersionCopy[];
  /** What the copies are copies of, in the sentences that say so. */
  noun: "film" | "episode";
}) {
  const router = useRouter();
  /** Which copy's name is being asked for, and whether it is new or a rename. */
  const [asking, setAsking] = useState<{
    copy: VersionCopy;
    mode: "keep" | "rename";
  } | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  async function run(
    copy: VersionCopy,
    action: () => Promise<{ ok: true } | { ok: false; error: string }>,
    done: string,
  ) {
    setWorking(copy.path);
    const result = await action();
    setWorking(null);
    setAsking(null);
    if (!result.ok) {
      toast.error("Not changed", { description: result.error });
      return;
    }
    toast.success(done, { description: copy.fileName });
    router.refresh();
  }

  const ordered = [
    ...copies.filter((copy) => copy.kept && copy.listed),
    ...copies.filter((copy) => copy.kept && !copy.listed),
    ...copies.filter((copy) => !copy.kept),
  ];

  return (
    <>
      <ul className="ruled flex flex-col">
        {ordered.map((copy) => (
          <li key={copy.path} className="flex flex-col gap-1.5 py-3">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className={`font-medium ${copy.kept ? "" : "opacity-55"}`}>
                {copy.kept ? (copy.label ?? "No name") : "Duplicate"}
              </span>
              {copy.kept && copy.listed && (
                <span
                  className="text-xs opacity-45"
                  title={`The copy the library lists for this ${noun}`}
                >
                  main
                </span>
              )}
              {copy.current && (
                <span className="text-xs opacity-45">· this page</span>
              )}
              <span className="ml-auto font-score text-sm tabular-nums opacity-70">
                {copy.score}
              </span>
            </div>

            <p className="text-sm opacity-70">{copy.facts}</p>
            <p
              className="truncate font-mono text-xs opacity-45"
              title={copy.path}
            >
              {copy.fileName}
            </p>

            <div className="mt-1 flex flex-wrap gap-1.5">
              {copy.kept ? (
                <>
                  <button
                    type="button"
                    onClick={() => setAsking({ copy, mode: "rename" })}
                    disabled={working !== null}
                    className={BUTTON.small}
                  >
                    {copy.label ? "Rename" : "Name it"}
                  </button>
                  {!copy.listed && (
                    <button
                      type="button"
                      onClick={() =>
                        void run(
                          copy,
                          () => makeMainVersion(copy.path),
                          "Now the main copy",
                        )
                      }
                      disabled={working !== null}
                      title="List this copy in the library instead"
                      className={BUTTON.small}
                    >
                      Make main
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void run(
                        copy,
                        () => unkeepVersion(copy.path),
                        "Back to a duplicate",
                      )
                    }
                    disabled={working !== null}
                    title="Stop keeping it as a version — it goes back to being a duplicate"
                    className={BUTTON.small}
                  >
                    Not a version
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setAsking({ copy, mode: "keep" })}
                  disabled={working !== null}
                  className={BUTTON.small}
                >
                  Keep as version
                </button>
              )}
              {!copy.current && (
                <Link href={copy.href} className={BUTTON.small}>
                  Open
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>

      <VersionLabelDialog
        open={asking !== null}
        title={
          asking?.mode === "keep"
            ? "Keep this copy as a version?"
            : "What is this version called?"
        }
        confirmLabel={
          working
            ? "Saving…"
            : asking?.mode === "keep"
              ? "Keep as version"
              : "Save"
        }
        initial={asking?.mode === "rename" ? asking.copy.label : undefined}
        suggestions={asking?.copy.suggestions ?? []}
        busy={working !== null}
        onConfirm={(label) => {
          if (!asking) return;
          const { copy, mode } = asking;
          void run(
            copy,
            () =>
              mode === "keep"
                ? keepVersion(copy.path, label ?? "")
                : renameVersion(copy.path, label ?? ""),
            label ? `Named ${label}` : "Kept as a version",
          );
        }}
        onCancel={() => setAsking(null)}
      >
        {asking && (
          <p>
            <code className="font-mono text-xs">{asking.copy.fileName}</code>
          </p>
        )}
        {asking?.mode === "keep" && (
          <p className="mt-2">
            The library will list this {noun} once, and this copy will be here
            under its name. Nothing on the drive changes.
          </p>
        )}
      </VersionLabelDialog>
    </>
  );
}
