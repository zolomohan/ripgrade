/**
 * The Torznab feed format, parsed.
 *
 * Torznab is RSS 2.0 with one extra namespace: the facts that matter — seeders,
 * size, magnet, info hash — arrive as `<torznab:attr name value>` children
 * rather than as elements. The response is small and rigidly structured, so it
 * is read with regexes rather than by adding an XML dependency, the same trade
 * `bluray.ts` makes against Blu-ray.com's HTML.
 *
 * Kept apart from `jackett.ts`, which is the part that knows an address and a
 * key, because this half is pure and is where the parsing mistakes would live.
 */

import { createHash } from "node:crypto";

export type IndexerResult = {
  /** The release name — the only description of quality an indexer gives. */
  title: string;
  /** Which tracker it came from, as Jackett labels it. */
  indexer?: string;
  sizeBytes?: number;
  seeders?: number;
  leechers?: number;
  publishedAt?: number;
  magnet?: string;
  infoHash?: string;
  /** The indexer's own page for the release, for anything this cannot show. */
  detailsUrl?: string;
  categories: number[];
};

/**
 * The same, plus the one thing that must not leave this machine.
 *
 * Jackett's `link` embeds the API key, and results are rendered in a browser,
 * so it is deliberately absent from `IndexerResult` and present only here — on
 * the shape the parser hands back, before anything has had a chance to send it
 * anywhere. `resolveMagnets` in `jackett.ts` is the only thing that reads it,
 * and returns plain `IndexerResult`s with it dropped.
 */
export type ParsedResult = IndexerResult & { downloadUrl?: string };

export const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    // Ampersand last, so "&amp;lt;" decodes to "&lt;" and not to a tag.
    .replace(/&amp;/g, "&");

function tagValue(xml: string, name: string): string | undefined {
  const match = xml.match(
    new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"),
  );
  return match ? decode(match[1]).trim() : undefined;
}

/** `<torznab:attr name="seeders" value="12" />` — where most of the facts live. */
function attrs(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const pattern = /<torznab:attr\s+name="([^"]+)"\s+value="([^"]*)"\s*\/?>/gi;
  for (const m of xml.matchAll(pattern)) {
    out.set(m[1].toLowerCase(), decode(m[2]));
  }
  return out;
}

const digits = (value?: string): number | undefined => {
  if (value === undefined || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

/** A magnet built from an info hash, for indexers that publish only the hash. */
const magnetFor = (infoHash: string, name: string) =>
  `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(name)}`;

/**
 * The info hash an indexer published only inside its own URLs.
 *
 * Some trackers — TorrentDownload and LimeTorrents among them — send neither
 * `magneturl` nor `infohash`, and offer the download solely as Jackett's `link`.
 * That link cannot be used: it carries the API key, and these results are drawn
 * in a browser. So those releases arrive with nothing to fetch them by and the
 * row renders bare, which reads as "no download exists" rather than "the feed
 * described it differently".
 *
 * But the hash is right there in the details URL, because that is how those
 * sites address a torrent — /520F5BB2…/Inception-2010. Forty hex characters is
 * a v1 info hash and is not plausibly anything else in a path, so reading it
 * back costs nothing and asks no more of the indexer than it already said.
 *
 * Bounded on both sides so a longer hex run — a 64-character v2 hash, which is
 * not a btih and would make a magnet nothing can resolve — cannot match part of
 * itself and be mistaken for one.
 */
const HASH_IN_URL = /(?:^|[^0-9a-f])([0-9a-f]{40})(?:[^0-9a-f]|$)/i;

const hashFromUrls = (urls: (string | undefined)[]): string | undefined => {
  for (const url of urls) {
    const found = url?.match(HASH_IN_URL);
    if (found) return found[1].toLowerCase();
  }
  return undefined;
};

/**
 * The info hash a magnet is about.
 *
 * Forty hex characters only, for the same reason `HASH_IN_URL` is bounded that
 * way: this value is used as an identity — what `shareTrackers` pools on and
 * what the download log is checked against — and the base32 form of `btih`,
 * left undecoded, would be a second name for a torrent already known under its
 * hex one rather than a match for it.
 */
export function infoHashOf(magnet: string): string | undefined {
  const hash = magnet.match(/\bxt=urn:btih:([0-9a-f]{40})\b/i)?.[1];
  return hash?.toLowerCase();
}

/**
 * A magnet made from wherever Jackett's download URL landed.
 *
 * Where the tracker publishes magnets, Jackett redirects straight to one and
 * there is nothing to do but take it — trackers and all, which is more than a
 * magnet built from a bare hash would have carried. A redirect to an http URL
 * is rarer — Jackett fetches torrent files itself and answers with the bytes,
 * which is `magnetFromTorrent`'s half — but where one does name a cache that
 * addresses torrents by hash, itorrents.org/torrent/<HASH>.torrent, those are
 * the same forty characters a magnet would have named.
 *
 * Anything else — a relative path, an error page, a URL with no hash in it —
 * is not an answer, and the release keeps the nothing it already had.
 */
export function magnetFromLocation(
  location: string,
  title: string,
): string | undefined {
  if (/^magnet:/i.test(location)) return location;
  if (!/^https?:\/\//i.test(location)) return undefined;

  const hash = hashFromUrls([location]);
  return hash ? magnetFor(hash, title) : undefined;
}

/**
 * A magnet made from the torrent file Jackett answered with instead.
 *
 * Jackett only redirects when the indexer gave it a magnet. Where it got a
 * link to a .torrent — LimeTorrents whenever its page has no magnet and its
 * download falls back to iTorrents — Jackett fetches the file itself and
 * answers 200 with the bytes, so there is no `Location` to read and the
 * release used to come back bare. The file says everything a magnet would:
 * the info hash is the SHA-1 of its bencoded `info` dictionary, exactly as
 * written, and its announce URLs are the trackers.
 *
 * Anything that is not a well-formed torrent yields nothing, as a redirect
 * with no hash in it does.
 */
export function magnetFromTorrent(
  bytes: Uint8Array,
  title: string,
): string | undefined {
  let torrent: TorrentFacts;
  try {
    torrent = readTorrent(bytes);
  } catch {
    return undefined;
  }
  if (!torrent.info) return undefined;

  const hash = createHash("sha1")
    .update(bytes.subarray(torrent.info.start, torrent.info.end))
    .digest("hex");

  return withTrackers(magnetFor(hash, title), torrent.trackers);
}

type TorrentFacts = {
  info?: { start: number; end: number };
  trackers: string[];
};

const ascii = (byte: number) => String.fromCharCode(byte);

/**
 * Just enough bencode to find a torrent's `info` dictionary and its trackers.
 *
 * Walked rather than decoded, because the hash is of the dictionary's original
 * bytes: re-encoding a decoded copy only reproduces them when the file was
 * written canonically, and the point is not to depend on that.
 */
function readTorrent(bytes: Uint8Array): TorrentFacts {
  const utf8 = new TextDecoder();

  /** Where a byte string at `pos` starts and ends. */
  const string = (pos: number) => {
    let colon = pos;
    while (colon < bytes.length && bytes[colon] !== 0x3a) {
      if (bytes[colon] < 0x30 || bytes[colon] > 0x39) {
        throw new Error("bad string length");
      }
      colon++;
    }
    const start = colon + 1;
    const end = start + Number(utf8.decode(bytes.subarray(pos, colon)));
    if (colon === pos || colon >= bytes.length || end > bytes.length) {
      throw new Error("truncated string");
    }
    return { start, end };
  };

  /** The position just past whatever value starts at `pos`. */
  const skip = (pos: number): number => {
    const kind = ascii(bytes[pos]);
    if (kind === "i") {
      const end = bytes.indexOf(0x65, pos);
      if (end < 0) throw new Error("truncated integer");
      return end + 1;
    }
    if (kind === "l" || kind === "d") {
      pos++;
      while (pos < bytes.length && bytes[pos] !== 0x65) pos = skip(pos);
      if (pos >= bytes.length) throw new Error("truncated container");
      return pos + 1;
    }
    return string(pos).end;
  };

  const text = (pos: number) => {
    const { start, end } = string(pos);
    return utf8.decode(bytes.subarray(start, end));
  };

  /** Every string in a list of lists — the shape of `announce-list`. */
  const tiers = (pos: number): string[] => {
    const out: string[] = [];
    if (ascii(bytes[pos]) !== "l") return out;
    pos++;
    while (pos < bytes.length && bytes[pos] !== 0x65) {
      if (ascii(bytes[pos]) === "l") {
        let inner = pos + 1;
        while (inner < bytes.length && bytes[inner] !== 0x65) {
          if (ascii(bytes[inner]) !== "i" && ascii(bytes[inner]) !== "l" &&
              ascii(bytes[inner]) !== "d") {
            out.push(text(inner));
          }
          inner = skip(inner);
        }
      }
      pos = skip(pos);
    }
    return out;
  };

  if (ascii(bytes[0]) !== "d") throw new Error("not a dictionary");

  const facts: TorrentFacts = { trackers: [] };
  let pos = 1;
  while (pos < bytes.length && bytes[pos] !== 0x65) {
    const key = text(pos);
    const valueAt = string(pos).end;
    const valueEnd = skip(valueAt);

    if (key === "info" && ascii(bytes[valueAt]) === "d") {
      facts.info = { start: valueAt, end: valueEnd };
    } else if (key === "announce" && /\d/.test(ascii(bytes[valueAt]))) {
      facts.trackers.unshift(text(valueAt));
    } else if (key === "announce-list") {
      facts.trackers.push(...tiers(valueAt));
    }
    pos = valueEnd;
  }
  if (pos >= bytes.length) throw new Error("truncated torrent");

  facts.trackers = [
    ...new Set(
      facts.trackers.filter((url) => /^(udp|https?|wss?):\/\//i.test(url)),
    ),
  ];
  return facts;
}

/** The `<error>` element Jackett returns, often alongside a 200. */
export function feedError(xml: string): string | undefined {
  const match = xml.match(/<error\b[^>]*\bdescription="([^"]*)"/i);
  return match ? decode(match[1]) : undefined;
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

/** One search mode, and which parameters it will actually accept. */
export type SearchMode = { available: boolean; params: string[] };

export type Caps = {
  categories: number[];
  /** Plain `t=search`, which every indexer supports. */
  search: SearchMode;
  /** `t=movie`, which adds imdbid matching where an indexer offers it. */
  movie: SearchMode;
  /** `t=tvsearch`, which adds season and episode numbers. */
  tv: SearchMode;
};

/**
 * What the aggregate feed will accept.
 *
 * This has to be asked rather than assumed. Jackett's `all` indexer refuses a
 * query outright — "all does not support the requested query" — when no
 * configured tracker advertises the mode being asked for, and a great many
 * public indexers advertise nothing beyond basic search. Reading caps first is
 * the difference between a working search and that error.
 */
export function parseCaps(xml: string): Caps {
  const mode = (name: string): SearchMode => {
    // `<search` cannot match inside `<movie-search`: the character before
    // "search" there is a dash, not the angle bracket this anchors on.
    const match = xml.match(new RegExp(`<${name}\\b([^>]*)/?>`, "i"));
    if (!match) return { available: false, params: [] };

    const attributes = match[1];
    const available = /\bavailable="(yes|true)"/i.test(attributes);
    const params =
      attributes
        .match(/\bsupportedParams="([^"]*)"/i)?.[1]
        .split(",")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean) ?? [];

    return { available, params };
  };

  return {
    // Subcategories are category ids in their own right — 2045 (Movies/UHD) is
    // what a 4K release is actually tagged with — so both are collected.
    categories: [...xml.matchAll(/<(?:category|subcat)\s+id="(\d+)"/gi)]
      .map((m) => Number(m[1]))
      .filter((id) => Number.isFinite(id)),
    search: mode("search"),
    movie: mode("movie-search"),
    tv: mode("tv-search"),
  };
}

export function parseTorznab(xml: string): ParsedResult[] {
  const out: ParsedResult[] = [];

  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = match[1];
    const title = tagValue(item, "title");
    if (!title) continue;

    const a = attrs(item);

    // Size is a plain element on most indexers and a torznab attribute on the
    // rest; the enclosure's length is the last resort.
    const enclosure = item.match(/<enclosure[^>]*\blength="(\d+)"/i);
    const enclosureUrl = item.match(/<enclosure[^>]*\burl="([^"]*)"/i)?.[1];
    const sizeBytes =
      digits(tagValue(item, "size")) ??
      digits(a.get("size")) ??
      digits(enclosure?.[1]);

    // Both of these describe the release's own page, and both are read twice:
    // once for the link the UI offers, once for a hash the feed omitted.
    const pageUrls = [tagValue(item, "comments"), tagValue(item, "guid")];

    const infoHash = a.get("infohash")?.toLowerCase() ?? hashFromUrls(pageUrls);
    const magnet =
      a.get("magneturl") ?? (infoHash ? magnetFor(infoHash, title) : undefined);

    /*
     * Jackett's own download URL, kept only where the feed offered no magnet
     * and no hash — following it costs a request, and there is nothing to gain
     * where the answer is already here. `link` and the enclosure are the same
     * URL on every indexer that sends both, and either one alone on the rest.
     *
     * This is the field that carries the API key. See `ParsedResult`.
     */
    const downloadUrl = magnet
      ? undefined
      : [
          tagValue(item, "link"),
          enclosureUrl === undefined ? undefined : decode(enclosureUrl),
        ].find((url) => url && /^https?:\/\//i.test(url));

    const seeders = digits(a.get("seeders"));
    const peers = digits(a.get("peers"));

    const published = tagValue(item, "pubDate");
    const publishedAt = published ? Date.parse(published) : undefined;

    out.push({
      title,
      indexer: tagValue(item, "jackettindexer"),
      sizeBytes,
      seeders,
      // Torznab reports total peers, of which seeders are a subset.
      leechers:
        digits(a.get("leechers")) ??
        (peers !== undefined && seeders !== undefined
          ? Math.max(0, peers - seeders)
          : undefined),
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
      magnet,
      infoHash,
      downloadUrl,
      // `guid` is a URL on most indexers and an opaque id on some, so it is
      // only worth offering as a link when it actually looks like one.
      detailsUrl: pageUrls.find(
        (value) => value && /^https?:\/\//i.test(value),
      ),
      categories: (a.get("category")?.split(",") ?? [])
        .map((c) => Number(c.trim()))
        .filter((c) => Number.isFinite(c)),
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Trackers
// ---------------------------------------------------------------------------

/** The tracker URLs a magnet announces to, in the order it lists them. */
export function trackersOf(magnet: string | undefined): string[] {
  if (!magnet) return [];
  try {
    return new URL(magnet).searchParams.getAll("tr");
  } catch {
    return [];
  }
}

/**
 * The same magnet, announcing to its own trackers and to these as well.
 *
 * Appended as text rather than rebuilt through `URL`, whose serialiser would
 * re-encode the parameters already present — `xt=urn:btih:…` comes back as
 * `xt=urn%3Abtih%3A…`, which most clients decode and some do not. What an
 * indexer published is left exactly as it published it.
 */
export function withTrackers(
  magnet: string,
  trackers: Iterable<string>,
): string {
  const already = new Set(trackersOf(magnet));
  const extra = [...trackers].filter((tracker) => !already.has(tracker));
  if (extra.length === 0) return magnet;

  // Every real magnet carries at least `xt`, so the separator is all but
  // always `&`; the other branch is for one that somehow arrived with no query.
  const separator = magnet.includes("?") ? "&" : "?";

  return (
    magnet +
    extra
      .map(
        (tracker, i) =>
          `${i === 0 ? separator : "&"}tr=${encodeURIComponent(tracker)}`,
      )
      .join("")
  );
}

/**
 * Every copy of a release announcing to every tracker its other copies knew.
 *
 * One torrent listed on six indexers is one swarm, and each listing carries
 * only whichever announce URLs its own site chose to publish. Pooling them
 * costs nothing — a tracker that has never heard of the hash just answers with
 * no peers — and it is the difference between finding the swarm and not for
 * the indexers that publish an info hash and nothing else, whose magnet
 * `parseTorznab` has to build from scratch with no trackers on it at all.
 *
 * Grouped on the info hash and never on the name: the hash is the thing a
 * tracker is asked about, so trackers pooled across a re-upload sharing a
 * title would be announcing about a swarm they were never told of.
 */
export function shareTrackers<T extends IndexerResult>(results: T[]): T[] {
  const byHash = new Map<string, Set<string>>();

  for (const result of results) {
    if (!result.infoHash) continue;
    const known = byHash.get(result.infoHash) ?? new Set<string>();
    for (const tracker of trackersOf(result.magnet)) known.add(tracker);
    byHash.set(result.infoHash, known);
  }

  return results.map((result) => {
    const trackers = result.infoHash ? byHash.get(result.infoHash) : undefined;
    if (!result.magnet || !trackers?.size) return result;
    return { ...result, magnet: withTrackers(result.magnet, trackers) };
  });
}
