import path from "node:path";

/**
 * The sidecar Infuse reads for a film: a Kodi-style `<movie>` document named
 * after the video it describes, `Inception (2010).mkv` beside
 * `Inception (2010).nfo`.
 *
 * Infuse matches a film by its filename, and a filename is a guess: an
 * `Alien.1979.Directors.Cut` folder is any of three films to a search box. This
 * app has already settled the question — by evidence, or by somebody fixing it
 * on the film's page — and the sidecar is how that answer reaches the player
 * instead of the player guessing again and landing somewhere else.
 *
 * The tags are the ones in Firecore's own sample (`sample-movie.nfo`, linked
 * from "Overriding Artwork and Metadata"), plus the Kodi `uniqueid` and `set`
 * that Kodi and the *arr tools reading the same drive look for.
 *
 * Nothing here touches the disk; lib/infuse.ts does the reading and writing.
 */

/**
 * How a sidecar this app wrote is told from one it did not.
 *
 * Radarr, tinyMediaManager and Kodi all write the same file under the same
 * name, and somebody's hand-tuned plot is not this app's to replace. A file
 * carrying the mark is ours and is rewritten to match TMDb; one without it is
 * left exactly as it is. Deleting the line is therefore how a sidecar is taken
 * back — which the line itself says, since it is the only place anybody
 * opening the file will look.
 */
export const NFO_MARK = "<!-- Written by ripgrade";

const HEADER = `${NFO_MARK} from TMDb and kept in step with it on every scan. Delete this line to keep your own edits. -->`;

/** The parts of a TMDb record a sidecar says anything about. */
export type NfoFilm = {
  id: number;
  title: string;
  original_title?: string;
  release_date?: string;
  runtime?: number | null;
  imdb_id?: string | null;
  overview?: string;
  genres?: { name: string }[];
  belongs_to_collection?: { name: string } | null;
};

/** Same folder, same name, `.nfo` — the one place Infuse looks. */
export function nfoPathFor(videoPath: string): string {
  return (
    videoPath.slice(0, videoPath.length - path.extname(videoPath).length) +
    ".nfo"
  );
}

/** Whether the file on the drive is one this app may rewrite. */
export const isOurNfo = (text: string) => text.includes(NFO_MARK);

/**
 * Characters XML 1.0 cannot carry at all, escaped or not. TMDb overviews are
 * typed in by people, and a stray control character pasted into one would
 * leave Infuse with a document it refuses whole.
 */
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

const escapeXml = (value: string) =>
  value
    .replace(INVALID_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const tag = (name: string, value: string | number, attrs = "") =>
  `<${name}${attrs}>${escapeXml(String(value))}</${name}>`;

/**
 * The document, byte for byte the same for the same record.
 *
 * No timestamp and no app version: the writer compares what is on the drive
 * with this and leaves the file alone when they match, so a scan that learnt
 * nothing new does not touch a thousand files — and does not hand Infuse a
 * thousand changed sidecars to re-read.
 */
export function renderNfo(film: NfoFilm): string {
  const title = film.title.trim();
  const original = film.original_title?.trim();
  const imdb = film.imdb_id?.trim();
  const plot = film.overview?.trim();
  // TMDb sends "" rather than leaving the field out when it has no date.
  const premiered = /^\d{4}-\d{2}-\d{2}$/.test(film.release_date ?? "")
    ? film.release_date
    : undefined;
  const collection = film.belongs_to_collection?.name.trim();

  const body = [
    tag("title", title),
    original && original !== title ? tag("originaltitle", original) : undefined,
    premiered ? tag("premiered", premiered) : undefined,
    plot ? tag("plot", plot) : undefined,
    film.runtime ? tag("runtime", film.runtime) : undefined,
    ...(film.genres ?? []).map((genre) => tag("genre", genre.name)),
    collection
      ? `<set>\n        ${tag("name", collection)}\n    </set>`
      : undefined,
    tag("tmdbid", film.id),
    imdb ? tag("imdbid", imdb) : undefined,
    tag("uniqueid", film.id, ' type="tmdb" default="true"'),
    imdb ? tag("uniqueid", imdb, ' type="imdb"') : undefined,
  ].filter((line): line is string => Boolean(line));

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>',
    HEADER,
    "<movie>",
    ...body.map((line) => `    ${line}`),
    "</movie>",
    "",
  ].join("\n");
}
