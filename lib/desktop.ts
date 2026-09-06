import "server-only";

/**
 * Whether this server is the one inside Ripgrade.app.
 *
 * Set by the Tauri host when it spawns the sidecar, and by nothing else — a
 * container does not set it, `next dev` does not set it, and neither should.
 * The app is the same app either way; this is for the few places where the
 * surroundings differ enough to matter, and each of those should say why it
 * cares rather than reaching for a general idea of "desktop".
 *
 * Two so far: the service worker, which has nothing to do in a webview talking
 * to a server on the same machine, and the licences view, which only exists
 * because the bundle redistributes six binaries that a container installs from
 * its own package manager.
 */
export const IS_DESKTOP = process.env.RIPGRADE_DESKTOP === "1";
