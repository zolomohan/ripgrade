import "server-only";

import { getSetting, setSetting, db } from "./db";
import {
  feedError,
  infoHashOf,
  magnetFromLocation,
  magnetFromTorrent,
  parseCaps,
  parseTorznab,
  type Caps,
  type IndexerResult,
  type ParsedResult,
} from "./torznab";

/**
 * Jackett, over its Torznab endpoint.
 *
 * Jackett is a local proxy: it holds the indexer logins and exposes them all as
 * one RSS feed, so this file talks to one URL on your own machine rather than
 * to anybody's tracker. Everything here is read-only — a search returns names,
 * sizes and links, and the app never fetches a torrent or contacts a peer.
 *
 * Reading the feed itself lives in `torznab.ts`; this is the half that knows
 * an address and a key. One thing worth keeping in mind about that key:
 * Jackett's own `link` on each item embeds it, so that URL is never carried on
 * a result — results are rendered in the browser and the key would go with
 * them. Magnets and info hashes carry no credential, so those are what the UI
 * gets. Where an indexer publishes neither, that link is followed here and the
 * magnet it redirects to is what leaves — see `resolveMagnets`.
 */

const URL_KEY = "jackettUrl";
const KEY_KEY = "jackettApiKey";

/** Aggregate feed across every indexer configured in Jackett itself. */
const ALL_INDEXERS = "all";

/** Torznab's category numbers. Only the two top-level ones are needed. */
export const CATEGORY = { movies: 2000, tv: 5000 } as const;

/**
 * A search can fan out to a dozen trackers, several of which are slow, and
 * Jackett only answers once the last one has. Generous on purpose.
 */
const TIMEOUT_MS = 60_000;

export type JackettConfig = { url: string; apiKey: string };

/**
 * What Settings saved wins; the environment is the default under it.
 *
 * It used to be the other way round, which made the environment a lock rather
 * than a default: a compose file that named these two turned the Settings page
 * into a sentence explaining why the field you were looking at could not be
 * used. A deployment naming a starting point is worth honouring — pointing an
 * install at the Jackett in the same compose file is the whole reason the
 * variables exist — but the key is per-install and rotates, and pasting the
 * new one into a field beats editing a file and restarting the server. So the
 * saved value is the one in force, and disconnecting falls back to the
 * environment rather than to nothing.
 *
 * Empty counts as absent on both sides, not as an answer. Compose hands a
 * container every variable it names whether or not the value was filled in, so
 * `??` would let an unset one in `.env` stand as a real setting — and the
 * failure looks like the key being wrong rather than being blank.
 */
export function getJackettConfig(): JackettConfig | undefined {
  const url = getSetting(URL_KEY) || process.env.JACKETT_URL;
  const apiKey = getSetting(KEY_KEY) || process.env.JACKETT_API_KEY;
  if (!url || !apiKey) return undefined;
  return { url: url.replace(/\/+$/, ""), apiKey };
}

/** Whether the environment names a whole config for Settings to fall back to. */
export function hasEnvJackett(): boolean {
  return Boolean(process.env.JACKETT_URL && process.env.JACKETT_API_KEY);
}

/**
 * Only what Settings stored, ignoring the environment behind it — what a save
 * that fails its live check has to put back. Restoring the *effective* config
 * would write the environment's own values into the settings table, quietly
 * pinning them to whatever they happened to be at the moment of a typo.
 */
export function getStoredJackettConfig(): JackettConfig | undefined {
  const url = getSetting(URL_KEY);
  const apiKey = getSetting(KEY_KEY);
  if (!url || !apiKey) return undefined;
  return { url, apiKey };
}

export function hasJackett(): boolean {
  return getJackettConfig() !== undefined;
}

export function setJackettConfig(config: JackettConfig): void {
  setSetting(URL_KEY, config.url.trim().replace(/\/+$/, ""));
  setSetting(KEY_KEY, config.apiKey.trim());
  capsCache = undefined;
}

export function clearJackettConfig(): void {
  db.prepare("DELETE FROM settings WHERE key IN (?, ?)").run(URL_KEY, KEY_KEY);
  capsCache = undefined;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** Re-exported so callers need only one import to search and read results. */
export type { IndexerResult };

export class JackettError extends Error {}

async function torznab(
  params: Record<string, string | undefined>,
): Promise<string> {
  const config = getJackettConfig();
  if (!config) {
    throw new JackettError(
      "Jackett is not set up. Add its URL and API key on the Settings page.",
    );
  }

  const url = new URL(
    `${config.url}/api/v2.0/indexers/${ALL_INDEXERS}/results/torznab/api`,
  );
  url.searchParams.set("apikey", config.apiKey);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, value);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/rss+xml, application/xml, text/xml" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // The usual failure is that Jackett is not running, and its own message
    // ("fetch failed") does not say that, so the address is repeated back.
    const reason = err instanceof Error ? err.message : String(err);
    throw new JackettError(
      reason.includes("timed out") || reason.includes("abort")
        ? `Jackett did not answer within ${TIMEOUT_MS / 1000}s — a slow indexer, or it is still starting up.`
        : `Could not reach Jackett at ${config.url} — ${reason}`,
    );
  }

  const body = await response.text();

  // Jackett answers 200 with an <error> element as often as it uses a status
  // code, so the body is checked either way.
  const error = feedError(body);
  if (error) throw new JackettError(error);

  if (!response.ok) {
    throw new JackettError(`Jackett returned ${response.status}.`);
  }

  return body;
}

/**
 * Confirms the URL and key work, and counts what Jackett has configured.
 *
 * Worth its own call: an empty result list means "no indexers set up" and "no
 * releases found" equally, and only this can tell the two apart.
 */
export async function testJackett(): Promise<{ categories: number }> {
  const caps = await fetchCaps();
  if (caps.categories.length === 0) {
    throw new JackettError(
      "Jackett answered but reported no categories — check that at least one indexer is added in Jackett.",
    );
  }
  if (!caps.search.available && !caps.movie.available && !caps.tv.available) {
    throw new JackettError(
      "Jackett answered but none of its indexers offer a search mode this can use.",
    );
  }
  // The aggregate feed reports the union of its indexers' categories, so this
  // proves the pipe works; how many trackers sit behind it is Jackett's own UI.
  return { categories: caps.categories.length };
}

/**
 * Capabilities, cached per configuration.
 *
 * Asked once rather than before every search: the answer only changes when an
 * indexer is added or removed in Jackett, and a search that costs two round
 * trips instead of one is a search that feels twice as slow. The cache is
 * dropped whenever the configuration changes, and expires on its own so adding
 * an indexer is picked up without a restart.
 */
const CAPS_TTL_MS = 5 * 60_000;
let capsCache: { key: string; at: number; caps: Caps } | undefined;

async function fetchCaps(): Promise<Caps> {
  const config = getJackettConfig();
  const key = config ? `${config.url}|${config.apiKey}` : "";

  if (
    capsCache &&
    capsCache.key === key &&
    Date.now() - capsCache.at < CAPS_TTL_MS
  ) {
    return capsCache.caps;
  }

  const caps = parseCaps(await torznab({ t: "caps" }));
  capsCache = { key, at: Date.now(), caps };
  return caps;
}

// ---------------------------------------------------------------------------
// Magnets
// ---------------------------------------------------------------------------

/** Enough at once to hide the latency, few enough not to hammer one tracker. */
const RESOLVE_CONCURRENCY = 8;

/** Shorter than a search: this is one redirect, and it holds up the results. */
const RESOLVE_TIMEOUT_MS = 15_000;

/**
 * Larger than any torrent file a film or a season needs — even a long pack
 * with small pieces is a few megabytes — so anything past it is not one.
 */
const MAX_TORRENT_BYTES = 16 * 1024 * 1024;

/**
 * The magnet Jackett will only hand over in private.
 *
 * Asking `/dl/` for a release answers 302 with the magnet in the `Location`
 * header — the whole thing, trackers included — or, where the indexer only had
 * a torrent file, 200 with the file. The request cannot be made from
 * the page, because the URL carries the API key; made from here it is one
 * redirect that never gets followed, so the key stays on this side and the
 * magnet is all that comes back.
 */
async function resolveMagnet(
  config: JackettConfig,
  downloadUrl: string,
  title: string,
): Promise<string | undefined> {
  /*
   * Jackett writes these URLs from the `Host` of whichever request asked, so
   * the address they name is not always one this machine can reach — behind a
   * proxy, or from a container that knows Jackett by another name, it is the
   * outside world's address rather than ours. The path and query are the parts
   * that matter, and they are moved onto the address the app was actually
   * configured with. That this also makes the configured host the only place
   * the key can ever be sent is the other half of the reason.
   */
  let url: URL;
  try {
    const link = new URL(downloadUrl);
    url = new URL(`${link.pathname}${link.search}`, config.url);
  } catch {
    return undefined;
  }

  let response: Response;
  try {
    response = await fetch(url, {
      // A magnet answer is the header itself, and a redirect elsewhere is
      // read for the hash it names rather than followed.
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
    });
  } catch {
    // A tracker that is slow or gone is not a reason for the search to fail;
    // the release keeps the nothing it already had. See `resolveMagnets`.
    return undefined;
  }

  const location = response.headers.get("location");
  if (location) return magnetFromLocation(location, title);

  /*
   * No redirect means Jackett fetched a .torrent and is answering with the
   * file — what LimeTorrents does whenever a page has no magnet and its
   * download falls back to iTorrents. The file names its own hash, so it is
   * read rather than thrown away. Anything else — an error, or a body too big
   * to be a torrent — is cancelled unread, since one left open holds the
   * connection.
   */
  const length = Number(response.headers.get("content-length") ?? 0);
  if (!response.ok || length > MAX_TORRENT_BYTES) {
    await response.body?.cancel();
    return undefined;
  }

  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_TORRENT_BYTES) return undefined;
    return magnetFromTorrent(bytes, title);
  } catch {
    return undefined;
  }
}

/**
 * Every result that arrived without a magnet, given one where Jackett can.
 *
 * Called on what a search decided to keep, never on everything it found. That
 * distinction is the whole cost model: a sweep asks about one film after
 * another and stores a single release from each, so resolving every result of
 * every search meant about forty magnets fetched per film to keep one — and a
 * public tracker answers a burst of a thousand-odd of those by refusing them,
 * 404 by 404, until the sweep is storing releases it could no longer fetch. See
 * `bestUpgrade`, which resolves exactly the release it returns.
 *
 * A few at a time. Forty results resolve in about three seconds this way, and
 * Jackett caches its own answers, so asking the same search again costs almost
 * nothing; one at a time would be half a minute, and all at once would be
 * forty simultaneous requests to a single tracker.
 *
 * Best-effort by design — whatever cannot be resolved is returned exactly as
 * it was parsed, which is what the whole app did with these releases before
 * this existed. A row rendering bare is the old failure, not a new one.
 *
 * This is also where `downloadUrl` stops: what comes back is plain
 * `IndexerResult`s, so the URL carrying the API key has no way to reach a
 * caller, and callers cannot forget to drop it. See `ParsedResult`.
 */
export async function resolveMagnets<
  T extends IndexerResult & { downloadUrl?: string },
>(results: T[]): Promise<T[]> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const out: T[] = results.map(({ downloadUrl, ...rest }) => rest as T);

  const pending = results
    .map((result, index) => ({ result, index }))
    .filter(({ result }) => result.downloadUrl && !result.magnet);

  // Read once rather than per link, and the only reason it could be missing is
  // that the configuration was cleared between the search and this — the
  // search itself does not run without it.
  const config = getJackettConfig();
  if (!config || pending.length === 0) return out;

  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const { result, index } = pending[next++];
      const magnet = await resolveMagnet(
        config,
        result.downloadUrl!,
        result.title,
      );
      if (!magnet) continue;

      // The hash comes back with it, which is what `shareTrackers` pools on
      // and what the download log is checked against — so a release resolved
      // here is worth as much to the rest of the app as one that arrived whole.
      out[index] = { ...out[index], magnet, infoHash: infoHashOf(magnet) };
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(RESOLVE_CONCURRENCY, pending.length) }, worker),
  );

  return out;
}

export type SearchQuery = {
  /** Free text. Always sent — it is the one thing every indexer understands. */
  term?: string;
  /** tt-prefixed. Indexers that support it return far better matches. */
  imdbId?: string;
  season?: number;
  episode?: number;
  /** "any" is a plain keyword search: no category, no film, whatever comes back. */
  kind: "movie" | "tv" | "any";
};

/** "Show Name" + S02E05, for indexers with no season and episode parameters. */
function withEpisodeInTerm(query: SearchQuery): string | undefined {
  if (query.season === undefined) return query.term;

  const season = `S${String(query.season).padStart(2, "0")}`;
  const episode =
    query.episode !== undefined
      ? `E${String(query.episode).padStart(2, "0")}`
      : "";

  return [query.term, `${season}${episode}`].filter(Boolean).join(" ");
}

/**
 * One search across every indexer Jackett knows.
 *
 * The mode is chosen from what caps actually advertises. `movie` and `tvsearch`
 * are preferred where available, because they let an indexer match on the IMDb
 * id or on real season and episode numbers rather than on a string — but if no
 * configured tracker offers them, asking anyway earns a flat refusal from the
 * aggregate rather than a fallback. So basic search is used instead, with the
 * episode numbers folded into the term where that is all there is.
 */
export async function searchIndexers(
  query: SearchQuery,
): Promise<ParsedResult[]> {
  const caps = await fetchCaps();

  /*
   * A free search asks for nothing in particular, so it uses the basic mode and
   * sends no category: narrowing to films would hide exactly the things this is
   * for — a boxed set, a soundtrack, a documentary nobody has catalogued.
   */
  if (query.kind === "any") {
    if (!caps.search.available) {
      throw new JackettError(
        "None of the indexers configured in Jackett offer a keyword search.",
      );
    }
    return parseTorznab(await torznab({ t: "search", q: query.term }));
  }

  const wanted = query.kind === "tv" ? caps.tv : caps.movie;

  const params: Record<string, string | undefined> = {
    cat: String(query.kind === "tv" ? CATEGORY.tv : CATEGORY.movies),
  };

  if (wanted.available) {
    params.t = query.kind === "tv" ? "tvsearch" : "movie";
    params.q = query.term;

    // Each of these is sent only where the mode claims to accept it: an
    // unsupported parameter is refused just as firmly as an unsupported mode.
    if (query.imdbId && wanted.params.includes("imdbid")) {
      params.imdbid = query.imdbId;
    }
    if (query.season !== undefined && wanted.params.includes("season")) {
      params.season = String(query.season);
    }
    if (query.episode !== undefined && wanted.params.includes("ep")) {
      params.ep = String(query.episode);
    }

    // A tv-search that cannot take a season number is no better than basic
    // search, and worse if it drops the numbers on the floor.
    if (query.kind === "tv" && !wanted.params.includes("season")) {
      params.q = withEpisodeInTerm(query);
    }
  } else if (caps.search.available) {
    params.t = "search";
    params.q = withEpisodeInTerm(query);
  } else {
    throw new JackettError(
      "None of the indexers configured in Jackett offer a usable search mode.",
    );
  }

  return parseTorznab(await torznab(params));
}
