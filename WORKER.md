# The trends desk

The worker that puts trends from Egypt and the Arab world into the app's reels.
It is a service inside this backend (`src/worker/`), it writes into this
database, and it publishes as one named account, `orbis.trends`.

It is not a downloader with a timer. It decides, it writes down why, and it
remembers. Everything below is what it actually does, not what it is meant to do.

## The four judgements

**1. Is this Egyptian or Arab, or is it from somewhere else?**
`src/worker/regions.js` reads the title, the description, the creator and the
tags, and looks for three kinds of evidence in falling order of strength: a place
(city, governorate, country), a thing people here recognise (a club, a dish, a
festival, an institution), and the way the sentence is written (أوي، بجد، مش،
عشان). Places score 3, entities 2, dialect 1. Two points is a verdict. Arabic
with no place named is regional on language alone and scores lowest.

Matching is whole-word over normalised Arabic, because "ده" sits inside "جده" and
"اللي" inside "الليل": the first version called a Jeddah festival Egyptian on two
contractions it had not actually seen, and that is now a test case.

A clip whose evidence is a foreign subject and whose language is not Arabic is
refused as `no_meaning_here`, whatever its view count. Two million views of an
NBA final is still an NBA final.

**2. Is it worth having?** Nine hard refusals first — no creator to credit, no
link to the original, unsafe content, a giveaway, a live stream, under 4 seconds,
over 3 minutes, older than a week, no reach at all. Then a score out of 100:

| Part | Max | What it measures |
| --- | --- | --- |
| local relevance | 40 | Egypt 40, other Arab 34, Arabic with no place named 24 |
| freshness | 20 | 24h 20, 72h 14, 7 days 7 |
| velocity | 20 | views per hour since publication |
| creator | 10 | named and linked 10, named only 5 |
| format | 10 | 6–90 seconds 10, otherwise 5 |

The bar is 60. The score, its five parts and the words that produced the region
verdict are written into the log with every decision, so a refusal can be argued
with rather than taken on faith.

**3. Is a complaint a defect, a joke, or not ours?** `src/worker/reports.js`.
Five verdicts: `defect`, `joke`, `not_ours`, `feature_request`, `praise`, plus
`unclear` for a person to read. A joke that names a concrete failure is filed as
a defect — people report bugs laughing, and a triage that files those as jokes
loses the bug. A complaint about wifi that also says the app is slow is not ours
until the network is ruled out, and the reason says so. This half only decides and
logs; fixing belongs to the manager half that comes next.

**4. What did it refuse?** Every refusal about the clip itself is written to
`worker_refusals` keyed by source and source id, and checked before anything else
on the next sighting. A clip refused for having no creator is refused again next
week with the date and the count of how many times it has been offered.
Scheduling refusals — already published, over a cap — are deliberately **not**
remembered: those are facts about the past and about this hour, and writing them
into the memory would make the desk refuse a clip it had published.

Every decision, accepted or refused, is a row in `worker_decisions` with a
sentence. `GET /trends/log` reads it back.

## One cycle

```
retire what fell out of the window
  -> ask the adapter for a country chart
  -> judge every item (memory first)
  -> publish what passed, within the caps
  -> write the run down
```

A cycle that publishes nothing is normal and says why: `nothing_new` (the source
returned nothing), `source_switched_off`, `daily_budget_reached`, `adapter_blocked`,
`source_not_configured`, `run_failed`. "Why is there nothing new" has an answer
that is not "it must have broken".

Caps, all configurable, all in the log when they bite: 2 per cycle, 8 per hour,
and the desk's clips may not exceed 35% of the last day's reels once there are ten
of them. The feed belongs to the people in it.

## The rolling window

A clip older than `WORKER_RETENTION_HOURS` (72 by default) **retires**. Retire is
not delete: the row stays, the creator and the original link stay, the feed stops
serving it, and the stored bytes are dropped. `services/visibility.js` filters
retired and switched-off clips out of every read path in one predicate, so a
retired clip cannot leak back through a route nobody remembered to change.

## The switch

`POST /trends/kill {"enabled": false}` stops the loop and hides every clip the
desk published, in one statement, while the app keeps serving everything else.
`{"enabled": true}` brings it back. The state is a row in `worker_state`, not a
variable in memory, so a restart does not quietly switch the source back on.

## Cadence and quota

Ahmed's number is every three minutes; that is the ceiling. What decides whether
it is sustainable is the source's quota, and the adapter is built around it.

YouTube's chart endpoint is `videos.list?chart=mostPopular&regionCode=EG`, which
costs **1 unit per call**. The default quota is **10,000 units a day**, and
`search.list` is separately capped at **100 calls a day**
([quota calculator](https://developers.google.com/youtube/v3/determine_quota_cost)).
At three minutes there are 480 cycles a day; two regions a cycle is 960 units,
under a tenth of the day. A desk built on `search.list` could not keep that pace
— 100 calls is one every fourteen minutes — which is why the adapter asks for the
chart and not for a search.

The runner also keeps its own budget (`WORKER_DAILY_UNIT_BUDGET`, 2,000) and stops
when it is spent, rather than retrying into a quota wall.

## Storage, and what it costs

A 40-second 720×1280 clip at about 1.5 Mbps is roughly **7 MB**. The arithmetic
that matters is `clips per hour × 7 MB × retention hours`.

| Publishing | Window | Live clips | Stored | Backblaze B2 |
| --- | --- | --- | --- | --- |
| 1 per cycle (20/h) | 24 h | 480 | 3.4 GB | inside the 10 GB free tier |
| 1 per cycle (20/h) | 48 h | 960 | 6.7 GB | inside the 10 GB free tier |
| 2 per cycle (40/h) | 48 h | 1,920 | 13 GB | ~$0.09/month |
| 2 per cycle (40/h) | 72 h | 2,880 | 20 GB | ~$0.14/month |
| 2 per cycle (40/h) | 7 days | 6,720 | 47 GB | ~$0.33/month |

B2 is $6.95/TB/month with the first 10 GB free, free egress up to 3× stored, and
free API calls ([pricing](https://www.backblaze.com/cloud-storage/pricing)).

So: **the free tier holds at about one clip per three minutes with a two-day
window.** At the cap of two per cycle with a three-day window it is 20 GB, which
is cheap but no longer free. The number that can bite is not storage but egress:
at 20 GB stored, 60 GB of viewing a month is free, and 1,000 people watching ten
clips a day is roughly 180 GB. That is about $1.20 a month, not a crisis, but it
is a number to watch rather than assume.

Retirement is what keeps this flat: bytes leave, rows stay, so the bill tracks
the window rather than the lifetime of the app.

**This arithmetic only applies to a source whose terms allow hosting.** YouTube's
does not (next section), so with YouTube alone the stored bytes are thumbnails,
about 100 KB each, and the figures above are what a licensed or creator-permitted
source would cost.

## Sources: what is reachable, and what is not

| Adapter | Status | What it can do | What stands in the way |
| --- | --- | --- | --- |
| `youtube` | needs key | Country chart, 1 unit a call, metadata, embed player | `YOUTUBE_API_KEY` |
| `mock` | ready | A fixed catalogue, ours, for proving the pipeline | nothing |
| `tiktok` | blocked | Display API: a creator's own videos, with that creator's authorisation. Content Posting API: posting, not discovery. | No public trending endpoint. Research API is limited to approved academic and non-profit researchers. |
| `instagram` | blocked | Graph API for professional accounts: publish, read accounts you manage, Business Discovery by username | No trending endpoint; needs a Meta app with advanced access (app review) and a professional account |
| `facebook` | blocked | Graph API for Pages | App review plus business verification; no public trending-video endpoint |
| `x` | blocked | Trends exist as an endpoint | Paid API tiers; not part of the free tier |
| `dailymotion` | blocked | API v2: content management, players, reporting | Every call needs a token; no public discovery surface |
| `vimeo` | blocked | Your own library and accounts that authorise you | No country charts |

Each blocked adapter is a real object with `blocked.reason` and
`blocked.requirement`, listed by `GET /trends/status`. Calling one throws
`ADAPTER_BLOCKED` with that text. There is no scraper behind any of them: getting
around a closed API is what puts a developer account at risk, and this app has one
account to lose.

"Tied to every platform" is two different features, and only one of them is this
worker: **bringing content in** (this) and **posting Orbis content out** (a
publishing integration, per platform, each with its own review). The second is
not built and is not blocked by code; it is blocked by the same approvals.

## What we may host, and what we may not

The YouTube API Services Developer Policies say an API client must not "download,
import, backup, cache, or store copies of YouTube audiovisual content without
YouTube's prior written approval", and must not make content available for offline
playback
([policies, III.1](https://developers.google.com/youtube/terms/developer-policies)).
They also require YouTube to be identifiable as the source wherever its data is
shown.

So a YouTube clip travels as metadata, a thumbnail URL and the official embed
link. The app plays it with the YouTube player **inside the app** — the viewer
never leaves Orbis, but the bytes stay at YouTube. The creator's name and a link
to the video are in the caption and in the `source` block on every reel.

That is a real constraint on Ahmed's "watch it inside the app, the file comes to
us": for YouTube the watching is in-app and the file does not come to us. Keeping
a copy needs either YouTube's written approval or a source whose terms allow it.
`WORKER_MEDIA_POLICY` (`auto` by default) decides per adapter: host when the
adapter says it may, otherwise publish the platform's player link.

## What changes when the YouTube key arrives

One environment variable, `YOUTUBE_API_KEY`, and `WORKER_SOURCE=youtube`. No code
change: the adapter is already written, already mapped to the same item shape, and
already covered by the same judgement, caps, window, switch and log.

What has **not** been exercised against the real API: the HTTP call, the error
mapping (quota, 403, unreachable), and the real item shapes for `contentDetails`
and `liveBroadcastContent`. The mapping is written from the documented schema and
tested only on hand-built fixtures. The first real cycle is the test, and the log
will say what happened either way.

## What was not tested

- The real YouTube API, for want of a key (above).
- A real object store: the storage path goes through `services/storage.js`, which
  the backend's own suite covers for both drivers, but this worker has only been
  run against the local driver.
- A long run. The window and the caps are proven with a zero-hour window and
  repeated cycles, not by leaving it running for three days.
- The model-assisted review (`judge.reviewBorderline`). It only runs when
  `AI_API_KEY` is set, it only touches borderline refusals, it cannot overturn a
  hard refusal, and without a key the log says `engine: "rules"`, which is the
  truth.

## Running it

```
npm install
npm start                     # the desk starts with the server, mock source
WORKER_SOURCE=youtube YOUTUBE_API_KEY=... npm start

curl -H 'x-worker-token: …' localhost:4000/trends/status
curl -X POST -H 'x-worker-token: …' -H 'Content-Type: application/json' \
     -d '{"cycle":1}' localhost:4000/trends/run
curl -X POST -H 'x-worker-token: …' -H 'Content-Type: application/json' \
     -d '{"enabled":false}' localhost:4000/trends/kill
```

Tests: `node test/worker.mjs` (19 checks, end to end against a throwaway
database) and `node test/worker-judge.mjs` (35 checks on the judgement alone).

## The model, the pixels, and what the desk learns

**The model is the primary judge of region and meaning.** When `AI_API_KEY` is
set, every clip that survives the rules floor is sent to the model in one batch
of up to 10, and the model's answer decides: it can refuse a clip the rules
liked, and it can pass a clip the rules refused for meaning, in which case the
clip is scored again on its own merits with the model's region verdict. What it
cannot touch is the floor: the hard refusals (no creator, no link, unsafe,
giveaway, not a clip, wrong length, stale, already refused or published, a still
frame, a rejected thumbnail) never reach it, so no answer and no prompt can bring
one of those back. Without a key, or with the daily call budget spent, or with
the provider down, the rules decision stands and the run records which of those
it was.

**What it costs.** Measured on a real cycle against a stub provider: 11 clips
reviewed in 2 calls, 620 tokens each, about 113 tokens per clip. At
`gpt-6-luna` rates ($0.10 per million in, $0.50 per million out) that is
$0.00011 a call, so about **$0.0002 a cycle** and **$0.10 a day** at 480 cycles,
which is **about $3 a month**, or **$0.00002 per clip**. The daily call budget
(1,000 by default) caps the worst case at about $0.36 a day. A cheaper or
free-tier OpenAI-compatible provider works unchanged: set `AI_BASE_URL` and
`AI_MODEL`.

**Pixels.** Text cannot tell a clip from a logo card, so a clip we host is read
directly: five frames a second apart, scaled to 32×57, and the mean change
between them. A card measures 0 on motion, a real clip measures about 2.7, and
anything under 0.75 is refused as `static_frame` with the numbers in the log.
This needs `ffmpeg` on the machine; when it is missing the check is skipped and
the log says `ffmpeg_missing` instead of pretending it ran. For a clip we do not
host (YouTube), the thumbnail is sent to the model, which can refuse a logo, a
colour card or a wall of text; without a key that check is skipped and says so.

**What the desk learns.** `worker_clip_stats` gets one row per live clip per day
(views, likes, comments, read from the post), and `worker_priors` summarises them
by region, category, source and creator. The score reads the best-populated
bucket back as a bounded adjustment, at most ±6 points, and only once that bucket
has at least 5 clips. The fields exist now, before real traffic, because the
first week of real clips is the only chance to learn what works in this feed.

## Two cadences, two jobs

| Job | Rate | What it makes | Source |
| --- | --- | --- | --- |
| Video | every 120 s | reels | YouTube chart (or the mock catalogue) |
| News | every 60 s | posts | Arabic RSS, the outlets' own feeds |

The two rates are ceilings and nothing else: the caps decide what actually
lands. Video publishes at most 2 a cycle and 8 an hour; news at most 1 a cycle
and 6 an hour. At 120 s the quota arithmetic is unchanged in shape and still
comfortable: 720 cycles a day, two regions a cycle, 1,440 units of a 10,000-unit
day. `search.list` would still be impossible at either rate.

## News

Same discipline as clips, different object. A story is judged, refused with a
reason, and remembered; a story with no outlet name is refused exactly the way a
clip with no creator is refused (`no_outlet`). The headline is quoted as the
outlet published it, never rewritten, and the caption carries the outlet and the
link. Stories are posts in the feed, not reels, and they appear in `/feed` with
the same `source` block a clip carries.

Feeds are read from the outlets' own RSS. Nothing is scraped, and a site without
a feed is not read at all. What each one gives, as measured on 20 December 2026:

| Outlet | Feed | Items | Notes |
| --- | --- | --- | --- |
| BBC عربي | `feeds.bbci.co.uk/arabic/rss.xml` | 24 | RSS 2.0, RFC 822 dates |
| الجزيرة | `aljazeera.net/aljazeerarss/…` | 25 | RSS 2.0 |
| سكاي نيوز عربية | `skynewsarabia.com/rss` | 61 | RSS 2.0, the largest of the set |
| DW عربية | `rss.dw.com/rdf/rss-ar-all` | 48 | RSS 1.0 / RDF, ISO dates |
| فرانس 24 عربي | `france24.com/ar/rss` | 24 | RSS 2.0 |
| CNN بالعربية | `arabic.cnn.com/api/v1/rss/rss.xml` | 20 | CDATA titles |
| اليوم السابع | `youm7.com/rss/SectionRss?SectionID=65` | 4–20 | Arabic dates ("الأحد، 20 ديسمبر 2026 01:30 ص"), parsed |

Tried and not usable: Al Arabiya (`403`), RT Arabic (`301` to nothing), Masrawy,
Al-Masry Al-Youm and Alhurra (no items in their feed), Egypt Today (`403`). They
are not scraped to make up the difference.

## Interest weighting, and which mode it is in

There are no real users yet, so the desk reads the only interests that exist: the
categories of the posts already in the database, written by the seeded profiles.
That is `seeded_profiles`. When the desk's own clips have collected at least 20
daily snapshots, the mode becomes `posts+behaviour` and the engagement counts are
blended in. Below 20 posts it is `thin`, and with nothing at all it is `none`.

**Every decision records the mode it used** in its evidence
(`evidence.interests.mode`), so the log can never be read as personalisation when
it is not. The adjustment is bounded at ±6 points and its reason is written out:
"food is 40% of recorded interest against 25% average (seeded_profiles)".

It is audience-wide, not per person. One feed is published for everyone, so
publish-time selection can only reflect the audience as a whole; per-person
weighting belongs at read time in the feed ranking, where the viewer is known.
This is the first of those two, and it says so.

## The window, proven on a clock

The retirement is tested twice: with a zero window (everything older than now
leaves) and with a **3.6-second window across two cycles** — a clip is published,
the test waits five real seconds, the next cycle runs, and the clip is gone from
the feed while its row keeps the outlet, the creator and the link. That is the
behaviour a real three-day window has, at a size a test can wait for.

## The machine, with the noun as data

A subject is a name, a type and the sources that name resolves to. Football
clubs are the first type and the only one wired into the club routes; the other
types run through the same pipeline and the same page builder, and are proven
by `test/worker-subjects.mjs`, which prints one page per type.

| kind | items | outlets | earns a page within | stops being one after | why |
| --- | --- | --- | --- | --- | --- |
| club | 3 | 2 | 21 days | 14 quiet days | written about daily, so it earns a page over three weeks and may go quiet for two |
| news_section | 2 | 2 | 7 days | 3 quiet days | a running subject: two outlets in a week, three quiet days means it stopped moving |
| art | 2 | 2 | 30 days | 21 quiet days | an exhibition is news for a month |
| comedy | 2 | 2 | 14 days | 7 quiet days | bursty, and a quiet week is not the end |
| celebrity | 2 | 2 | 14 days | 10 quiet days | newsworthy in bursts; past ten days the page is guessing |
| social | 2 | 1 | 3 days | 2 quiet days | one thing moving now: one outlet is enough, two quiet days means it has passed |

`POST /subjects` is the whole of adding one: `{ kind, name, newsQuery? }`. The
page it gets is built by the same code as a club page: its own items first, then
our users' posts that name it, then what the desk has, with the same label on
every item and the same top-up. What a single request may pull is capped
(`WORKER_SUBJECT_FILL_PER_REQUEST`, 2 by default) so a category screen showing a
dozen subjects does not wait on a dozen fetches; the rest fills on the next visit.

## How a club fills its page

A page is not a filter over the general feed, and it is not allowed to open
empty. The order it fills in, and what each item says it is:

| Order | Where it comes from | `clubContext.role` |
| --- | --- | --- |
| 1 | the club's own news and clips, newest first, never filtered by age | `own` |
| 2 | posts by real people that name the club | `user` |
| 3 | items about its players and coach that do not name it | `related` |
| 4 | the rest of its competition, then sport in general | `suggested` |

Its own content comes from three places, each on its own clock, none of which
needs a user to exist:

- **Google News by club name.** `news.google.com/rss/search?q=<name>&hl=ar&gl=EG&ceid=EG:ar`,
  free, no key. Measured on 20 December 2026: الأهلي returned 106 items, سموحة
  102, each with the outlet in `<source>` and an RFC 822 date.
- **The club's own YouTube channel, with no key and no quota.**
  `https://www.youtube.com/feeds/videos.xml?channel_id=CHANNEL_ID` returns the
  channel's last fifteen uploads with title, id, published time, thumbnail and
  author. Measured on 20 December 2026 from this machine: قناة الجزيرة 15 entries,
  النادي الأهلي 15 entries. So the channel is resolved once (`WORKER_CLUB_CHANNELS="ahly=@Alahly"`
  resolves a handle to a channel id through the page's canonical link, once,
  ever) and its feed is polled on the desk's own cadence. A channel is only
  attached when the feed's own title matches the club: the first CBC handle tried
  resolved to the Canadian CBC, and the name check refused it. The API path
  (`search.list` 100 units once, `playlistItems` 1 unit a poll) is still there
  for a channel with no feed, and only runs when `YOUTUBE_API_KEY` exists.
- **The general feeds and our users**, on top, through the same pipeline.

The bar for these items is the club's own, and the log says so on every row: a
page fill scores against `WORKER_CLUB_MIN_SCORE` (45, not the general feed's 60)
because the club is the reason the item is here, and accepts up to
`WORKER_CLUB_MAX_AGE_HOURS` (72) because a club's own news is still its news
tomorrow. Everything else still applies: an outlet, a link back, the region
rule, the refusal memory, retirement.

The video rate is a scheduling question now, not an accounts one: 30 video slots
an hour against 8 an hour from one club channel at the default cadence, so the
number of clubs with a channel is the lever. The budget below still applies to
anything that uses the API.

The YouTube budget is one number and it is printed before it is spent. At the
defaults: trends 720 cycles × 2 regions = 1,440 units a day; clubs 48 cycles × 4
clubs × 2 units = 384; thirteen channel resolutions cost 1,300 once. `GET
/trends/status` shows `quota.youtube` with `spent`, `left`, `projectedPerDay` and
`leftAfterProjection`, and a club resolution is refused when it would eat the
reserve for trends.

Uploads are published as link-out posts: the thumbnail, the channel name and the
link to YouTube, never a copy of the video. The uploads playlist does not carry
durations, so length is not judged for a channel item; it is a link, not a
hosted clip.

## Clubs, discovered rather than declared

Clubs are not a roster. The desk reads what it ingests and counts the names that
keep appearing; a club earns a page by appearing, and loses it by stopping.

The bar, written down so it can be argued with:

| Rule | Value |
| --- | --- |
| Promote to a page | 3 published items, from 2 different outlets, most recent within 21 days |
| Retire a page | 14 days with no new item, or no live item left |
| Tag per item | one club, the first the text names; none when nothing matches |

The seed names in `src/worker/clubs.js` are a recognition dictionary, not a
roster to fill: they exist so a club is recognised the first time it is written,
and a name nobody has seen is discovered, given a stable slug, initials without
the article and two colours derived from the name. `سموحة` was discovered this
way in testing; `فاركو` was discovered and stayed a candidate because it appeared
once.

Extraction only fires inside a football sentence: a quoted name («زد»), the
subject of a football verb ("سموحة يفوز…"), or its object ("…على المصري"). A
sports page is full of ministries and cities, and a club page invented from one
of them is worse than no page. `الاتحاد الأوروبي` stays general news because the
alias carries an `unless` guard.

Every promotion and retirement is a row in the decision log with the numbers:
`سموحة became a page: 4 items over 1 day(s), from الملعب (3), الكورة (1)`. The
same line is on the club itself as `reason`, with `evidence` beside it.

Tried for a dedicated sports feed and not usable: يلا كورة (403), في الجول (200
with no items), كوورة (404). They are not scraped; sport arrives through the
general outlets, which all carry it.
