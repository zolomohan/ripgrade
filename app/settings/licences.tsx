"use client";

import { useState } from "react";

import type { BundledTool } from "@/lib/licences";
import { SettingDialog } from "./dialog";
import { PRIMARY } from "./parts";

/**
 * The notice that comes with shipping somebody else's binary.
 *
 * Only the macOS app has one to give. A container installs mediainfo, ffmpeg
 * and mkvtoolnix from Debian's archive, so it hands on nothing and owes nobody
 * anything; the app carries all seven inside itself, and two of them are GPL.
 * The obligation is the licence text and a pointer to the source, and this is
 * both — the row says which licence and links the project, the dialog holds the
 * text.
 *
 * The texts are read on the server and passed down whole rather than fetched
 * when a row is opened. Together they are a hundred and fifty kilobytes, most
 * of it Node's; that is one page of a film's artwork, and it buys a tab with no
 * request in it and no state to be wrong.
 */
export function Licences({
  tools,
}: {
  tools: (BundledTool & { text: string })[];
}) {
  const [open, setOpen] = useState<string | null>(null);
  const showing = tools.find((t) => t.name === open);

  return (
    <>
      {tools.map((tool) => (
        <Row key={tool.name} tool={tool} onOpen={() => setOpen(tool.name)} />
      ))}

      <SettingDialog
        open={showing !== undefined}
        onClose={() => setOpen(null)}
        size="wide"
        title={showing ? `${showing.name} ${showing.version}` : ""}
        lede={
          showing
            ? `Licensed under ${showing.licence}. The source is at ${showing.source}.`
            : ""
        }
      >
        {/*
          Monospaced and preserved, because a licence is a document with its own
          line breaks and its own indentation, and reflowing it to the width of
          a dialog would be editing it. Scrolls inside the dialog rather than
          growing it — the GPL is thirty-five thousand characters.
        */}
        <pre className="max-h-[60vh] overflow-auto rounded-2xl border border-line p-4 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap opacity-80">
          {showing?.text}
        </pre>
      </SettingDialog>
    </>
  );
}

/**
 * One tool.
 *
 * Not a `Setting`: those rows are things you change, and every one of them ends
 * in a control that sets something. Nothing here is settable — it is a fact
 * about what is inside the app — so it is drawn as a plainer row that happens
 * to have a way of reading more.
 */
function Row({
  tool,
  onOpen,
}: {
  tool: BundledTool & { text: string };
  onOpen: () => void;
}) {
  return (
    <div className="flex items-center gap-4 border-b border-line py-4 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <span className="font-medium">{tool.name}</span>
          <span className="font-mono text-xs opacity-40">{tool.version}</span>
        </p>
        <p className="mt-1 text-sm opacity-60">{tool.role}</p>
        <p className="mt-1 text-xs opacity-40">
          {tool.licence} ·{" "}
          <a
            href={tool.source}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:opacity-80"
          >
            source
          </a>
        </p>
      </div>
      {/* Absent rather than disabled when there is no text to show: this is a
          dev tree where scripts/vendor.sh has not been run, and a button that
          opens an empty dialog is worse than no button. */}
      {tool.text ? (
        <button type="button" className={PRIMARY} onClick={onOpen}>
          Licence
        </button>
      ) : null}
    </div>
  );
}
