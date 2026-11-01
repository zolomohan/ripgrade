"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "glaceui";

import { beginGraft, stopGraft } from "@/app/actions";
import { BUTTON } from "@/app/button";
import { ConfirmModal } from "@/app/confirm";
import { size } from "@/app/format";
import { useJobs } from "@/app/jobs-provider";

/** One copy, as this control names it. */
type Copy = { path: string; fileName: string; sizeBytes: number };

/**
 * The compare page's other answer to a film held twice: when one copy has the
 * Dolby Vision and the other has the picture worth keeping, make a third that
 * has both.
 *
 * Under the table, beside nothing, because it is not a choice between the
 * columns — it is a way out of having to make one. And it says up front that
 * it deletes nothing, since this page's other buttons all do.
 *
 * Drawn even when the pair cannot be grafted, as a sentence saying why: a Dolby
 * Vision copy and an HDR10 remux side by side is exactly where somebody will
 * look for this, and an answer is better than an absence.
 *
 * The `{" "}` after a filename that a sentence carries on from is not Prettier
 * noise and must stay. Written as `</code> does` with the line breaking after
 * it, this compiler drops the space and the page reads "REMUX.mkvdoes not".
 */
export function AddDolbyVision({
  donor,
  target,
  refusal,
  newName,
  made,
}: {
  /** The copy the Dolby Vision is taken from. */
  donor: Copy;
  /** The copy whose picture, audio and subtitles the new file keeps. */
  target: Copy;
  /** Why this pair cannot be grafted, where it cannot. */
  refusal?: string;
  /** What the new file will be called. */
  newName: string;
  /** Whether a file of that name is already beside the target. */
  made: boolean;
}) {
  const router = useRouter();
  const { jobs, apply, subscribe } = useJobs();
  const [asking, setAsking] = useState(false);
  const [starting, setStarting] = useState(false);

  const job = jobs.graft;
  const mine = job.status === "running" && job.path === target.path;
  const busy = job.status === "running" && !mine;

  // The new copy is a new column, so the page has to be drawn again to show
  // it — on the edge, from the stream, whichever page started it.
  useEffect(
    () =>
      subscribe((next, prev) => {
        if (
          prev.graft.status !== "running" ||
          next.graft.status === "running" ||
          next.graft.path !== target.path
        ) {
          return;
        }
        if (next.graft.status === "done") {
          toast.success("Dolby Vision added", { description: newName });
          router.refresh();
        } else if (next.graft.status === "error") {
          toast.error("Dolby Vision not added", {
            description: next.graft.error,
          });
        }
      }),
    [subscribe, router, target.path, newName],
  );

  async function start() {
    setStarting(true);
    const result = await beginGraft(target.path, donor.path);
    setStarting(false);
    setAsking(false);
    if (!result.ok) {
      toast.error("Not started", { description: result.error });
      return;
    }
    apply({ graft: result.job });
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-lg font-semibold tracking-tight">
        Dolby Vision
      </h2>

      {refusal ? (
        <p className="max-w-prose text-sm opacity-60">
          <code className="font-mono text-xs">{donor.fileName}</code> has Dolby
          Vision, but it cannot be added to{" "}
          <code className="font-mono text-xs">{target.fileName}</code>.{" "}
          {refusal}
        </p>
      ) : made && !mine ? (
        <p className="max-w-prose text-sm opacity-60">
          Already done: <code className="font-mono text-xs">{newName}</code>{" "}
          sits beside{" "}
          <code className="font-mono text-xs">{target.fileName}</code>.
        </p>
      ) : (
        <>
          <p className="max-w-prose text-sm opacity-70">
            <code className="font-mono text-xs">{donor.fileName}</code> has
            Dolby Vision, and{" "}
            <code className="font-mono text-xs">{target.fileName}</code>{" "}
            does not. Ripgrade can add the first one&apos;s Dolby Vision to the
            second as a new file beside it — keeping the second one&apos;s
            picture, audio and subtitles. Neither copy is changed or removed.
          </p>

          {mine ? (
            <div className="flex max-w-prose flex-col gap-2">
              <div className="bar-track">
                <div
                  className="bar-fill motion-safe:transition-[width] motion-safe:duration-500"
                  style={{ width: `${Math.min(100, job.percent ?? 0)}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs tabular-nums opacity-55">
                  {[
                    job.label ?? "Starting",
                    job.step && job.steps
                      ? `step ${job.step} of ${job.steps}`
                      : undefined,
                    `${Math.round(job.percent ?? 0)}%`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void stopGraft().then((stopped) =>
                      apply({ graft: stopped }),
                    )
                  }
                  className={BUTTON.secondary}
                >
                  Stop
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                onClick={() => setAsking(true)}
                disabled={busy}
                title={
                  busy
                    ? "Dolby Vision is already being added to another film"
                    : undefined
                }
                className={BUTTON.secondary}
              >
                Add Dolby Vision
              </button>
            </div>
          )}
        </>
      )}

      <ConfirmModal
        open={asking}
        title="Add Dolby Vision to this copy?"
        confirmLabel={starting ? "Starting…" : "Add Dolby Vision"}
        busy={starting}
        onConfirm={start}
        onCancel={() => setAsking(false)}
      >
        <p>
          Both copies are read end to end first, to compare their video frame by
          frame. Nothing is written while that happens.
        </p>
        <p className="mt-2">
          If <code className="font-mono text-xs">{donor.fileName}</code>{" "}
          turns out to carry the same video with Dolby Vision added, its video
          track is taken as it is — a few minutes. If it is a different encode
          of the same frames, its Dolby Vision is read out and written into this
          copy&apos;s video instead, which is a much longer job and needs about
          twice the video&apos;s size in working space while it runs.
        </p>
        <p className="mt-2">
          Either way the result is{" "}
          <code className="font-mono text-xs">{newName}</code>, about{" "}
          {size(target.sizeBytes)}, written beside{" "}
          <code className="font-mono text-xs">{target.fileName}</code>. Both
          copies stay where they are.
        </p>
      </ConfirmModal>
    </section>
  );
}
