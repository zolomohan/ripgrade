"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "glaceui";

import { keepVersion } from "@/app/actions";
import { BUTTON } from "@/app/button";
import { VersionLabelDialog } from "@/app/version-label";

/**
 * A column's third answer, beside throwing it away: keep it, as a version of
 * the film, under a name.
 *
 * After it, the copy is not a duplicate any more — the library lists the other
 * copy as the film, this one moves to that film's page under Versions, and the
 * Duplicates page lets the film go. The drive is not touched, so the dialog
 * does not need the weight the Trash button's does.
 */
export function KeepAsVersion({
  path,
  fileName,
  listedName,
  suggestions,
}: {
  path: string;
  fileName: string;
  /** The copy the library lists once this one is a version. */
  listedName: string;
  suggestions: string[];
}) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);

  async function keep(label: string | undefined) {
    setWorking(true);
    const result = await keepVersion(path, label ?? "");
    setWorking(false);
    setAsking(false);
    if (!result.ok) {
      toast.error("Not kept as a version", { description: result.error });
      return;
    }
    toast.success(label ? `Kept as ${label}` : "Kept as a version", {
      description: fileName,
    });
    router.refresh();
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setAsking(true)}
        className={BUTTON.secondary}
      >
        Keep as version
      </button>

      <VersionLabelDialog
        open={asking}
        title="Keep this copy as a version?"
        confirmLabel={working ? "Keeping…" : "Keep as version"}
        suggestions={suggestions}
        busy={working}
        onConfirm={keep}
        onCancel={() => setAsking(false)}
      >
        <p>
          <code className="font-mono text-xs">{fileName}</code>
        </p>
        <p className="mt-2">
          The library will list the film once, as{" "}
          <code className="font-mono text-xs">{listedName}</code>, and this copy
          will be under Versions on its page. Nothing on the drive changes.
        </p>
        <p className="mt-2">What is this version called?</p>
      </VersionLabelDialog>
    </>
  );
}
