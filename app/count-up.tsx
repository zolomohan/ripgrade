"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A figure arriving at its value, counted frame by frame.
 *
 * The ring's number used to be drawn by CSS alone: a registered `<integer>`
 * custom property animated from zero, read back through `counter-reset` and
 * printed by `content: counter(score)`. It is the better way to write it and it
 * works in Chrome, which is why it survived until the app shipped.
 *
 * WebKit interpolates the property and never re-resolves the counter from it.
 * The value ticks — JavaScript can read `--count` climbing 0…87 across the
 * whole 1400ms — and the glyphs on screen stay at the from-keyframe's 0 until
 * the animation ends, when ordinary style resolution finally prints 87. So the
 * number sat still and snapped, in Safari and in the WKWebView the Tauri build
 * puts it in, while the arc beside it filled correctly: `score-arc` animates
 * `stroke-dashoffset` itself, and only reads a variable for its starting value.
 *
 * Nothing declarative gets round it — `counter-set` behaves the same, and so
 * does inheriting the property from a parent. The frames have to be ours. The
 * dashboard's headline figures already counted themselves for a different
 * reason (`counter()` cannot draw a comma), so this is that same clock, moved
 * somewhere both callers can reach it.
 */

/** The rings' own clock, from globals.css: --score-fill and the mount delay. */
const FILL_MS = 1400;
const DELAY_MS = 217; // calc(var(--morph) * 0.35), the beat the rings wait

/**
 * cubic-bezier(0.25, 0.55, 0.35, 1) — the same curve `--score-ease` runs.
 *
 * Solved here rather than left to CSS because the number has to be formatted on
 * every frame, so the frames have to be ours.
 */
function ease(x: number): number {
  const cx = 3 * 0.25;
  const bx = 3 * (0.35 - 0.25) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * 0.55;
  const by = 3 * (1 - 0.55) - cy;
  const ay = 1 - cy - by;

  // Newton–Raphson on the curve's x(t), then y at that t.
  let t = x;
  for (let i = 0; i < 5; i++) {
    const xt = ((ax * t + bx) * t + cx) * t - x;
    const dx = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(xt) < 1e-4 || dx === 0) break;
    t -= xt / dx;
  }
  return ((ay * t + by) * t + cy) * t;
}

/**
 * A figure counted up from nothing, exactly as a score ring's is.
 *
 * Arriving, it starts at zero after the beat the rings wait. Afterwards a
 * change is travelled rather than replayed: the card is already showing a
 * number, and starting it again from zero says the whole thing has just
 * loaded — which is what the stylesheet's `transition: --count` said when this
 * was CSS. Interrupted halfway, it travels on from wherever it had got to.
 */
export function useCountUp(target: number): number {
  const [shown, setShown] = useState(0);
  // Where the next run starts from, kept current so an interrupted one is
  // continued rather than restarted.
  const at = useRef(0);
  // The last value asked for. Null means nothing has been asked for yet, and
  // an unchanged one means React re-ran the effect without the score moving —
  // a Strict Mode remount, which is an arrival and should keep the beat.
  const asked = useRef<number | null>(null);

  useEffect(() => {
    // Without motion the figure simply is its value, as the rings' is.
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const arriving = asked.current === null || asked.current === target;
    asked.current = target;

    const from = at.current;
    const start = performance.now() + (arriving ? DELAY_MS : 0);

    let frame: number;
    const tick = (now: number) => {
      const t = (now - start) / FILL_MS;
      if (reduce || t >= 1) {
        at.current = target;
        setShown(target);
        return;
      }
      const value = t <= 0 ? from : from + (target - from) * ease(t);
      at.current = value;
      setShown(value);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return shown;
}

/**
 * The figure inside a score ring.
 *
 * Hidden from screen readers, and the real score sits beside it in `ScoreRing`
 * — a number ticking through eighty-six wrong values on its way to the right
 * one is worth watching and no use at all being read.
 */
export function ScoreCount({ score }: { score: number }) {
  const shown = useCountUp(score);

  return (
    <span
      aria-hidden
      className="inline-block min-w-[2ch] font-score text-3xl font-semibold tabular-nums"
    >
      {Math.round(shown)}
    </span>
  );
}
