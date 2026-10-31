"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "glaceui";

import { discardCopy } from "@/app/actions";
import { BUTTON } from "@/app/button";
import { ConfirmModal } from "@/app/confirm";
import { ICONS } from "@/app/controls";
import { size } from "@/app/format";

/**
 * One copy's way off the drive, at the foot of its column.
 *
 * Under every column, Keep included. The table says which copy scores better,
 * and that is usually the one to keep — but not always: the copy with the
 * commentary track, the cut you actually watch, the one already on the drive
 * you are keeping. So both are offered, and the dialog says so when the one
 * being thrown away is the one the table would have kept.
 *
 * `trash` is whether the server can put it in the Trash; where it cannot, the
 * button and the question both say Delete, because that is what will happen.
 */
export function DiscardCopy({
  path,
  fileName,
  sizeBytes,
  keep,
  others,
  trash,
}: {
  path: string;
  fileName: string;
  sizeBytes: number;
  /** Whether this is the copy the table heads Keep. */
  keep: boolean;
  /** How many copies there are besides this one. */
  others: number;
  trash: boolean;
}) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);

  async function run() {
    setWorking(true);
    const result = await discardCopy(path);
    setWorking(false);
    setAsking(false);
    if (!result.ok) {
      toast.error(trash ? "Not moved to the Trash" : "Not deleted", {
        description: result.error,
      });
      return;
    }
    // Said here rather than on the page, which by now has one column fewer
    // and no longer has anywhere this copy's name was.
    toast.success(result.trashed ? "Moved to the Trash" : "Deleted", {
      description: fileName,
    });
    router.refresh();
  }

  const verb = trash ? "Move to Trash" : "Delete";

  return (
    <>
      <button
        type="button"
        onClick={() => setAsking(true)}
        className={BUTTON.danger}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
          className="h-3.5 w-3.5"
        >
          <path d={ICONS.bin} />
        </svg>
        {verb}
      </button>

      <ConfirmModal
        open={asking}
        title={trash ? "Move this copy to the Trash?" : "Delete this copy?"}
        confirmLabel={working ? (trash ? "Moving…" : "Deleting…") : verb}
        tone="danger"
        busy={working}
        onConfirm={run}
        onCancel={() => setAsking(false)}
      >
        <p>
          <code className="font-mono text-xs">{fileName}</code>,{" "}
          {size(sizeBytes)}.
        </p>
        <p className="mt-2">
          {keep && "This is the copy the table would keep. "}
          {others === 1
            ? "The other copy stays where it is."
            : `The other ${others} copies stay where they are.`}{" "}
          {trash
            ? "Finder can put it back until the Trash is emptied, and the space comes back when it is."
            : "There is no Trash here, so this cannot be undone."}
        </p>
      </ConfirmModal>
    </>
  );
}
