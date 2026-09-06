import { IS_DESKTOP } from "@/lib/desktop";

/**
 * The strip you drag the window by.
 *
 * `TitleBarStyle::Overlay` puts the page under the title bar, which is what
 * makes a film's backdrop reach the top of the frame — and it takes the title
 * bar's own job away while it is there. macOS deliberately makes a transparent
 * title bar click-through so the content beneath stays usable, so the window
 * could be resized and closed but not moved, and double-clicking the top of it
 * did nothing.
 *
 * So the page gives it back. `data-tauri-drag-region` is Tauri's own attribute:
 * a mousedown on an element carrying it starts a window drag, and a
 * double-click zooms, both by the same rules AppKit would have used. It reaches
 * the window over IPC, which is why src-tauri/capabilities/drag.json exists —
 * the page is served from a port on this machine rather than from Tauri's own
 * protocol, and a remote origin is given nothing it has not been named for.
 *
 * 28px is the height of the title bar it replaces. Above everything, because a
 * window is dragged by its top edge whatever is drawn there; the traffic lights
 * are not affected, being drawn by the system over the webview rather than in
 * it. Nothing in this app is clickable in that band — the rail is padded past
 * it by the same 28px, see `[data-desktop="on"]` in globals.css — so taking the
 * band costs nothing.
 */
export function TitleBarDrag() {
  if (!IS_DESKTOP) return null;

  return (
    <div
      data-tauri-drag-region
      aria-hidden
      className="fixed inset-x-0 top-0 z-[999] h-7"
    />
  );
}
