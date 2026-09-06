import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /*
   * A server that can be copied somewhere and run, rather than a project that
   * has to be installed first.
   *
   * `next build` traces what each route actually reaches and writes
   * `.next/standalone` — a `server.js` and the fraction of `node_modules` it
   * needs, out of a tree that is half a gigabyte here. That is what the macOS
   * app bundle carries: a Mac that has never had Node on it cannot run
   * `npm ci`, and an app that asked it to would not be an app.
   *
   * This is emitted *alongside* the ordinary build rather than in place of it.
   * `.next` still holds everything, so `next start` and the Dockerfile's
   * `COPY --from=builder /app/.next` are untouched by this line. The image
   * grows by the duplicated tree, which is the price of not having two build
   * configurations to keep true. Switching the runner over to `server.js` would
   * shrink it well below where it started — a later change, and not one this
   * needs.
   *
   * Two things `standalone` does not copy, and the bundler has to: `public/`
   * and `.next/static`. Next assumes a CDN is serving them, which is a fair
   * assumption about a deployment and a wrong one about an app on a laptop.
   * See scripts/build-app.sh.
   */
  output: "standalone",

  /*
   * The two native modules, named because tracing cannot see them.
   *
   * `@vercel/nft` follows `import` and `require` through the source. sharp and
   * better-sqlite3 both load a `.node` binary at runtime by a path they compute
   * — which is the point of a prebuild, and invisible to a static read of the
   * code. Left to the trace, the standalone server starts and then fails on the
   * first thumbnail and the first query: the two things this app does before it
   * does anything else. Next's own documentation names sharp here for the same
   * reason.
   *
   * `@img` is named separately, and naming `sharp` without it is worse than
   * naming neither. sharp's real work lives in two sibling packages — the
   * binding and the 17MB `libvips-cpp` dylib it links — and tracing took the
   * binding and left the dylib. sharp then does what it is designed to do when
   * the native path fails: falls back to its WebAssembly build, which is not
   * traced either, and the server dies during instrumentation with
   * `Cannot find module '@emnapi/runtime'` — three steps removed from the file
   * that was actually missing.
   *
   * darwin-arm64 by name rather than a wildcard over `@img`, because the
   * wildcard would carry every platform sharp publishes to serve one. That
   * makes this build Apple Silicon only, which the bundle is anyway: see
   * scripts/vendor.sh, which fetches arm64 binaries throughout.
   */
  outputFileTracingIncludes: {
    "/*": [
      "node_modules/sharp/**/*",
      "node_modules/better-sqlite3/**/*",
      "node_modules/@img/sharp-darwin-arm64/**/*",
      "node_modules/@img/sharp-libvips-darwin-arm64/**/*",
    ],
  },

  experimental: {
    /*
     * Turbopack's compilation cache, kept in memory rather than on disk.
     *
     * On by default in dev — and off by default for a build, which is the hint.
     * It is an incremental bundler's working state written down: every module
     * compiled, every dependency edge, every intermediate result, in a
     * log-structured store under `.next/dev/cache` so that a restart can skip
     * work it has already done.
     *
     * Appending is the part it is good at. Reclaiming is the part it is not:
     * this store reached a hundred gigabytes — 2,594 tables, growing since
     * August — which is a tenth of the disk, and the dev server maps the whole
     * thing at startup. That is where seven gigabytes of a freshly started
     * server came from, before it had served a single request, and why each
     * flush took longer than the one before it: thirty seconds to write into a
     * store that never got smaller.
     *
     * What turning it off costs is the first compile of each route after a
     * restart, which is seconds. What it buys is a dev server that starts at
     * its own size. Recompiles while the server runs are untouched — that
     * incrementality is in memory and is not this.
     */
    turbopackFileSystemCacheForDev: false,

    /*
     * How long the client keeps a page it has already been given.
     *
     * Stated rather than inherited, because the default moved under this app
     * once already: `dynamic` was thirty seconds until Next 15 and is zero
     * now, and zero means a page is thrown away the moment you leave it. Every
     * route here is dynamic, so nothing was ever kept and every visit to a tab
     * was a fresh fetch of the whole thing.
     *
     * `static` is the number that actually applies to the rail, since its
     * links prefetch in full — see `prefetch` in app/sidebar.tsx — and five
     * minutes of a library that changes only when a scan writes to it is not a
     * gamble. `dynamic` is raised off the floor for everything else: the film
     * pages, opened from a shelf and stepped back out of, where thirty seconds
     * covers the way you actually move through them.
     *
     * Neither number is load-bearing for freshness. The server actions call
     * `refresh()` after a write and the scan's end does the same through the
     * job stream, so a change on disk clears these rather than waiting them
     * out.
     */
    staleTimes: {
      dynamic: 30,
      static: 300,
    },
    // Lets a route change be a view transition, which is what carries a poster
    // from its tile in the library across to the page it opens. React's
    // <ViewTransition> does the pairing; this flag is what makes navigation
    // trigger it. See app/art.tsx and the morph rules in app/globals.css.
    viewTransition: true,
    serverActions: {
      // Artwork you upload travels as a server action, and one of those carries
      // 1MB by default — under a single 4K backdrop, so the feature would fail
      // on almost every file worth uploading. This is `MAX_UPLOAD_BYTES` in
      // lib/artwork.ts plus room for the multipart framing around it, so the
      // file that gets refused is refused by the app, with a sentence saying
      // how big it was, rather than by the body parser with nothing.
      bodySizeLimit: "34mb",
    },
  },
  async headers() {
    return [
      {
        // The service worker must never be served from cache: it is the file
        // that decides how everything else is fetched, so a stale copy is a
        // stale copy of the rules. Browsers already refuse to cache it for
        // long, and `updateViaCache: "none"` at registration says the same —
        // this is the third and last place that can get it wrong.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // The old address for every file's page. Bookmarks and history predate
      // the film/episode split; /film sorts an episode id onward itself.
      { source: "/movie/:id", destination: "/film/:id", permanent: false },
    ];
  },
};

export default nextConfig;
