# The desk, as of 20 December 2026, 16:05 EET

Numbers taken from the working database and from `/trends/status`. They move as
the backfill runs; the endpoint is the source of truth on the night.

## What a reader gets

- 296 published items on the shelf, from 22 channels, across 9 kinds.
- 243 of them are videos that can go in the two-minute slot: 8.1 hours of
  serving to one reader before a repeat.
- Kinds on the shelf: news 127, long_film 35, celebrity 35, art 30, culture 21,
  short_film 15, mystery 15, comedy 15, live 3.
- The order alternates kinds: news, celebrity, news, art, news, celebrity, news,
  art. One live card in the first three, and only one.
- A reader walking the feed to the end: 90 served, 90 distinct, 0 repeats.

## What is not there, and why

- social: no source. Every public timeline tried answered and was dead or wanted
  an account. Recorded in `SOCIAL_REFUSALS`.
- journalism: no channel list by design; reporters and outlets are found by name
  in every kind's items. Zero until the miner resolves some.
- sport: filled by the clubs' news queries; no club channel resolved yet.
- Video platform: YouTube only, embed-only, by decision. Dailymotion was tested
  and refused for third-party ads in its player (see `SOURCES.md`).

## The switch

`POST /trends/kill {enabled:false}` hid all 282 rows on the shelf at the time of
the test and emptied a reader's feed; restoring brought it back. It covers live
cards and the mined channels, not only the sources it was written for.

## Supply

- New uploads from the 20-odd channels: about 84 a day, three an hour.
- The shelf grows from the backfill as channels publish: 42 videos at 10:00,
  243 in the slot by 16:00.
- Live: three channels broadcasting around the clock, all news.
