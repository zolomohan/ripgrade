import assert from "node:assert/strict";
import { test } from "node:test";

import { isOurNfo, nfoPathFor, renderNfo } from "../lib/infuse-nfo";

/*
 * The sidecar Infuse reads instead of guessing from the filename. What matters
 * is that it lands where Infuse looks, says which film this is in the tags
 * Infuse reads, and is still a document Infuse will parse whatever TMDb's
 * text has in it.
 */

const inception = {
  id: 27205,
  title: "Inception",
  original_title: "Inception",
  release_date: "2010-07-15",
  runtime: 148,
  imdb_id: "tt1375666",
  overview: "Cobb steals secrets from deep within the subconscious.",
  genres: [{ name: "Action" }, { name: "Science Fiction" }],
  belongs_to_collection: null,
};

test("the sidecar is named after the video, beside it", () => {
  assert.equal(
    nfoPathFor("/lib/Inception (2010)/Inception.2010.2160p.mkv"),
    "/lib/Inception (2010)/Inception.2010.2160p.nfo",
  );
  assert.equal(nfoPathFor("/lib/Alien/Alien.m2ts"), "/lib/Alien/Alien.nfo");
});

test("a film is identified by the ids Infuse and Kodi read", () => {
  const nfo = renderNfo(inception);
  assert.match(nfo, /^<\?xml version="1.0" encoding="UTF-8"/);
  assert.match(nfo, /<movie>[\s\S]*<\/movie>\n$/);
  assert.match(nfo, /<title>Inception<\/title>/);
  assert.match(nfo, /<tmdbid>27205<\/tmdbid>/);
  assert.match(nfo, /<imdbid>tt1375666<\/imdbid>/);
  assert.match(nfo, /<uniqueid type="tmdb" default="true">27205<\/uniqueid>/);
  assert.match(nfo, /<uniqueid type="imdb">tt1375666<\/uniqueid>/);
  assert.match(nfo, /<premiered>2010-07-15<\/premiered>/);
  assert.match(nfo, /<runtime>148<\/runtime>/);
  assert.match(nfo, /<genre>Action<\/genre>\s*<genre>Science Fiction<\/genre>/);
});

test("the same record renders the same bytes", () => {
  assert.equal(renderNfo(inception), renderNfo({ ...inception }));
});

test("what TMDb does not know is left out rather than written empty", () => {
  const nfo = renderNfo({
    id: 1,
    title: "Untitled",
    release_date: "",
    runtime: 0,
    imdb_id: null,
    overview: "",
  });
  for (const absent of [
    "premiered",
    "runtime",
    "imdbid",
    "plot",
    "genre",
    "set",
    "originaltitle",
  ]) {
    assert.doesNotMatch(nfo, new RegExp(`<${absent}>`), absent);
  }
  assert.doesNotMatch(nfo, /type="imdb"/);
});

test("an original title is written only when it differs", () => {
  assert.doesNotMatch(renderNfo(inception), /<originaltitle>/);
  assert.match(
    renderNfo({
      ...inception,
      id: 129,
      title: "Spirited Away",
      original_title: "千と千尋の神隠し",
    }),
    /<originaltitle>千と千尋の神隠し<\/originaltitle>/,
  );
});

test("a collection is written as a Kodi set", () => {
  assert.match(
    renderNfo({
      ...inception,
      belongs_to_collection: { name: "Alien Collection" },
    }),
    /<set>\s*<name>Alien Collection<\/name>\s*<\/set>/,
  );
});

test("TMDb's text cannot break the document", () => {
  const nfo = renderNfo({
    ...inception,
    title: "Fast & Furious",
    overview: `Dom's "family" <returns>\u0007 again.`,
  });
  assert.match(nfo, /<title>Fast &amp; Furious<\/title>/);
  assert.match(
    nfo,
    /<plot>Dom&apos;s &quot;family&quot; &lt;returns&gt; again.<\/plot>/,
  );
});

test("only a sidecar carrying the mark is ours to rewrite", () => {
  assert.equal(isOurNfo(renderNfo(inception)), true);
  assert.equal(
    isOurNfo(
      '<?xml version="1.0"?>\n<!--created on 2024-01-01 - tinyMediaManager-->\n<movie><title>Mine</title></movie>',
    ),
    false,
  );
});
