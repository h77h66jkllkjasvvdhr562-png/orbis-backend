# How the content media reaches a build

The generated content is 363 MB: 149 post images, 79 clips, 9 face photographs
and 166 initials tiles, plus a 15 MB database. None of that belongs in the app
package, and none of it fits through a chat attachment. This page records how the
bytes get from this repository to a build, and what exists today versus what is
still a seam.

## What exists today

- `scripts/content/generate.js` writes media into `--media-dir` and the database
  into `DB_PATH`. Both are inputs, not build artifacts: they are reproducible from
  `--seed` and the bank files in `scripts/content/`.
- The API stores a relative media URL on every row (`/uploads/<file>`). The app
  never holds a media file itself; it holds a URL.
- `src/services/storage.js` is the single storage seam. It is the only place that
  knows where a media file physically lives. Nothing else in the server builds a
  path or a URL.
- `content-export/` holds the JSON the app can be built against without the API
  running (11 files, 5 MB).

## The path for the full set

1. **Object storage, not the API host.** Media is served from object storage with
   no egress charge (R2 is the candidate; Fly egress is $0.02-$0.12/GB depending
   on region, which is the reason this is not served from the API host). The API
   keeps serving JSON only. `storage.js` is the seam this swaps behind; no route
   changes.
2. **One upload step, run once per content build.** A build job uploads
   `media/` to the bucket under a content version prefix
   (`/v1/<content-version>/...`), writes a `media-manifest.json` listing every
   file with its byte size and hash, and only then flips the content version the
   API reports. Old versions stay readable until the app has migrated.
3. **The app reads a base URL, not a bundle.** The app gets the media base URL
   from configuration. Every `media_url` the API returns is relative, so pointing
   the app at a different base is a config change, not a rebuild.
4. **First paint does not wait for 363 MB.** The app fetches media per screen,
   with the bundle below covering the first screen. A 363 MB preload is a
   non-starter on an Egyptian mobile plan.
5. **Rebuild the database with the same seed** when the content changes, so the
   rows and the files agree. `generate.js` reuses existing files and only renders
   what is missing; after a text change, the affected media must be deleted so it
   is rendered again (the caption is baked into the pixels).

## The bridge bundle

`orbis-media-bundle.zip` (9.4 MB) carries 9 face photographs, 40 post images and
5 clips. It is what the app team can receive through a chat channel today, and it
is enough for every screen to show real content of its own. It is a bridge, not
the delivery path: the clips in it are re-encoded to 8 s at crf 31 to fit under
19 MB, so they are a preview of the motion rather than the shipping bitrate.

## Not built yet

- The bucket does not exist. No upload job, no presigned URLs, no client-side
  upload path has been written, on instruction: those wait for the bucket.
- `storage.js` currently resolves to local disk. The swap is one file.
