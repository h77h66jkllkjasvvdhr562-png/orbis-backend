# Finding a source, and proving it before it goes in

This is the method, written down so it is followed every time and not invented
again. Every source in the desk passed these steps, and every source that failed
failed one of them and is recorded as failed.

## Finding

1. **Look for a published feed before you look at a page.** RSS, Atom, JSON, a
   sitemap. A feed exists because someone wants it read; a page exists to be
   looked at by a person. Everything that works tonight is a feed — the outlets'
   RSS, Google News by query, the YouTube uploads Atom feed, podcast RSS.
   Everything that failed was a page or an API that wanted an account.

2. **Prefer, in this order:** free, no account, has a feed, Arabic, attributable
   with a link back. If a source needs a key or a login, look for an equivalent
   that does not before asking for the key. That order is why the club channels
   are read from `youtube.com/feeds/videos.xml` (no key, no quota) and the API is
   only a fallback.

3. **When a guess is needed, guess mechanically and let the source disconfirm
   it.** Handles are generated from the name, the Latin name, the slug and the
   suffix families, then tested. A guess never becomes a fact because it looked
   right: 65 of tonight's guesses 404'd and 14 resolved to a different club.

## Rules, read before use

4. **Read robots.txt and the terms for the two things that bind us:** may we
   store it, and may we show it. Not "can we fetch it".

5. **Where the terms say no copies, we do not copy.** YouTube is embed and link
   only, no bytes stored. Where they say attribution, the item carries the outlet
   and a link back. Where they say no, we stop: the closed platforms have no
   adapter for exactly this reason, and that is a decision rather than a gap.

6. **Never scrape a page that refuses, never work around a 403, never present a
   scraped page as a feed.** Al Arabiya, يلا كورة and Egypt Today all answer 403;
   none is scraped and none is worked around.

## Verification

7. **Make a real request and check the content against the label.** The title
   test kept the Canadian CBC off an Egyptian club's page and refused 14 channels
   that resolved to a different club. A source that returns 200 and the wrong
   thing is worse than one that 404s.

8. **Check volume and freshness, not just that it answered.** Fifteen entries and
   none from last month is a dead source wearing a green tick. Two Arabic podcast
   feeds answered with 364 and 29 episodes and their newest were 259 and 83 days
   old: they are real, they parse, and they are dormant, which is a different
   thing from working.

## Recording

9. **Every attempt is recorded with its result and why.** `channel_tries` and
   `kind_sources` hold accepted and refused alike, so a refused guess costs one
   request ever, not one per cycle.

10. **A kind with no source is printed as zero.** Never fill a kind with a source
    that does not fit it, and never call a Google News query "social".

## What this looked like on the night of 20 December 2026

| Source | Result | Step that decided it |
| --- | --- | --- |
| Outlets' own RSS (7 feeds) | 7 accepted | 1, 4 |
| Google News by club or subject | accepted, 100+ items a query | 1, 2 |
| YouTube uploads Atom feed | accepted, 15 entries a channel, no key | 1, 2 |
| YouTube API (search/channels) | fallback only, 100 units a resolve | 2 |
| Reddit `r/Egypt/new.json` | **403** without credentials | 6 |
| Bluesky public appview search | **403** without credentials | 6 |
| iTunes podcast search + podcast RSS | search 200, feeds 200, episodes parse with audio and duration — but newest 259 and 83 days old | 8 |
| Al Arabiya, يلا كورة, Egypt Today | 403 | 6 |
| في الجول, Masrawy, Alhurra | 200 with no items | 8 |
| روتانا سينما handle | 404 | 3, 7 |
| CBC handle | 200, wrong country | 7 |
| Al Ittihad UAE channel | 200, different club | 7 |

A source is reported with the steps it passed and the step it failed. "It
answered" is not one of the steps.

## Social: tried, measured, refused

Social is the one kind with no source. That is a result, not a gap in the work.

Measured on 20 December 2026 by asking each instance for 40 posts and counting
those both under 48 hours old and carrying the poster's own media:

- `mas.to`, `mastodon.world`, `universeodon.com`, `masto.es`: tag timelines for
  مصر، غزة، السودان، سوريا، فن، ميمز، ضحك، عربي answered 200 with 0–5 posts
  fresher than 48 hours. The `#مصر` stream on `mas.to` is roughly half one bot
  posting gulfchannels.com links. Fails step 7 and step 8.
- `mastodon.social`, `mstdn.social`, `mastodon.online`, `masto.ai`,
  `mstdn.party`, `arabi.gay`: 422 "This method requires an authenticated user".
  Fails step 2, and no account is created to reach a feed described as public.
- `spyke.social`: 403. Fails step 6, and is not worked around.
- `mastodon.world` local timeline: 40 fresh posts, none in Arabic. A local
  timeline is not an Arabic feed and fails step 2's Arabic preference.

What would pass: an Arabic-speaking instance whose tag timeline carries more
than a handful of posts a day, or a social feed published as a feed. Until one
does, `coverage()` prints `social: 0` with that reason attached, and
`SOCIAL_REFUSALS` in `src/worker/kindsources.js` holds the record.

## Dailymotion: tested, refused

Tested 20 December 2026. `api.dailymotion.com` answers without a key, search
returns Arabic content, and sorted by recent it is fresh - eight results, all
about three hours old, from Egyptian accounts.

The embed was checked in a real browser, not with curl:

- the video page plays (a Masrawy upload, running normally);
- the embed URL navigated directly answers Forbidden;
- the same embed URL inside a 900x500 iframe plays.

So embedding works. It is still refused, for what the viewer sees in the first
four seconds: an ad for unsold Boston jewellery, then an overlay telling the
viewer to install a browser extension. That is a third party's advert in front
of an Arabic news clip, inside an app whose promise is that it looks as good as
the networks. The test that matters is not "does it embed" but "what does the
viewer see", and what they see is somebody else's ad.

Revisit the day Dailymotion offers an ad-free embed for partners. Until then the
video platforms are: YouTube, embed only, no ads the desk did not choose - one
platform, as a decision rather than a gap.
