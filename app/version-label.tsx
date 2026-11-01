"use client";

import { useState } from "react";

import { BUTTON } from "@/app/button";
import { ConfirmModal } from "@/app/confirm";
import { FIELD } from "@/app/controls";
import { cleanLabel, LABEL_MAX } from "@/lib/versions-plan";

/**
 * The one question every version is asked: what is it called?
 *
 * The names worth offering come first, as buttons that fill the field in — the
 * guesses this copy's own name and frame suggest, then the usual ones — and the
 * field is always there under them, because the right name for a version is
 * very often one nobody would have thought to put on a list: "4K Restoration",
 * "Mum's DVD", "the one with the commentary".
 *
 * Shared by the comparison page, where a duplicate is first kept as a version,
 * and the film's own page, where a version is renamed.
 */
export function VersionLabelDialog({
  open,
  title,
  confirmLabel,
  initial,
  suggestions,
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  /** The name it has now, when it is being renamed. */
  initial?: string;
  /** Best guess first — see `suggestLabels`. */
  suggestions: string[];
  busy?: boolean;
  /** Called with the label as it will be kept, or undefined for none. */
  onConfirm: (label: string | undefined) => void;
  onCancel: () => void;
  /** What the dialog says above the names — which copy, and what happens. */
  children?: React.ReactNode;
}) {
  const [label, setLabel] = useState(initial ?? "");
  // Opening it again starts from the name it has, not from what was typed and
  // abandoned last time — set during render, as `useClosing` does, rather than
  // in an effect that would paint the stale field first.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setLabel(initial ?? "");
  }

  const chosen = cleanLabel(label);

  return (
    <ConfirmModal
      open={open}
      title={title}
      confirmLabel={confirmLabel}
      busy={busy}
      onConfirm={() => onConfirm(chosen)}
      onCancel={onCancel}
    >
      {children}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {suggestions.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setLabel(name)}
            aria-pressed={chosen === name}
            className={`${BUTTON.small} ${
              chosen === name ? "border-line-strong bg-surface-strong" : ""
            }`}
          >
            {name}
          </button>
        ))}
      </div>

      <input
        type="text"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !busy) onConfirm(chosen);
        }}
        maxLength={LABEL_MAX}
        placeholder="Or a name of your own"
        aria-label="Version name"
        className={`${FIELD.text} mt-3 w-full`}
      />
    </ConfirmModal>
  );
}
