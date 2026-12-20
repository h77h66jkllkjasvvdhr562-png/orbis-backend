# Supply, measured

The desk's cadence is not its supply. These are the numbers behind that
sentence, taken on 20 December 2026 from a live scheduler on a fresh database.

## Live run, three windows of about 112 seconds each

| window | posts after | new | what they were |
| --- | --- | --- | --- |
| 1 | 17 | 17 | news 13, sport 3, food 1 |
| 2 | 35 | 18 | news +12, sport +6 |
| 3 | 53 | 18 | news +12, sport +6 |

About 18 items per two minutes sustained over five and a half minutes, and the
mix is news and club news. That is text and links. It is not video.

## Video supply, counted at the source

- 21 kind channels: 20 answer, 1 is dead (كوميديا مصرية, channel
  `UCWC0cc9aYirfdDv_viwCuLg`, feed 404).
- Uploads across those 20 in the last hour: 9. In the last 24 hours: 69.
- Three an hour. The promise is thirty.

So the video side is short by about ten times, and no amount of cadence fixes
it. The fix is more channels that publish video, found from the content rather
than from a list.

## Next: mine the names out of what is already ingested

1. Every ingested item names subjects: clubs, players, presenters, shows,
   series, places. Collect those names as candidates.
2. Resolve them to channels at a bounded rate - a few dozen an hour, not a
   burst - and run the title test on each. A rejection costs one request and is
   remembered in `kind_sources` / `channel_tries`.
3. Print the yield each cycle: channels attempted, accepted, and uploads per
   hour added, so the climb from 3 to 30 is a line and not a hope.

## What a zero means

- `social`: no source. See `SOCIAL_REFUSALS` in `src/worker/kindsources.js`.
- art, culture, mystery, two long-film channels: alive and quiet today (nothing
  in 24 hours). They will look empty for stretches; that is the source.

## First harvest, 20 Dec 02:16

Ran against the 53 published items from the measurement windows above: 355
distinct words considered, 49 kept because each appeared in more than one item.
The top of the list is real subject matter - الأهلي, بيراميدز, ريال مدريد,
الهلال, الزمالك, الترجي, الرجاء - mixed with news furniture that still needs a
verb filter (لمواجهة, يسعى, فوز). The names are in `channel_candidates`, state
`pending`; nothing is resolved to a channel yet.

Next: resolve candidates to channels at a bounded rate, title-test each, and
print attempted / accepted / uploads per hour added.

## First resolution pass, 20 Dec 02:19

The 49 harvested names were all put through the resolver - search, title test,
feed check - in three bounded batches, about 17 names a minute.

- Attempted: 49. Accepted: 15-16 channels. Rejected: 33.
- Uploads those accepted channels added in the last 24 hours: 15. In the last
  hour: 1.
- Video supply went from 69 uploads a day across the hand-written list to about
  84. That is 3.5 an hour where 30 is the promise.

The rejected half is the useful half of this number: single words are furniture
and homonyms. مدريد resolved to "أميرة ريال مدريد 👑💙", أمل to "حكايات أمل",
أمام to "حماد المحمد إمام البندقية". The title test kept them because their
titles do carry the word. A word is not a subject: the next harvest takes full
names - two and three word phrases, the way a news item writes a person, a show
or a place - and the resolver stays the filter, as it was.

Also worth saying plainly: several accepted channels are fan channels. They
answer and they upload, so they pass the tests the desk has. Whether a fan
channel belongs in a feed is a taste decision the tests do not make.

## Phrase test, and the yield after it

The title test was a contains-check, so أميرة ريال مدريد passed for مدريد. It is
now a phrase test with two standings:

- `official` - the title is the name, or the name behind a generic channel word
  (نادي الهلال السعودي). This is the subject's own voice.
- `creator` - the title leads with the name and carries more (الترجي الرياضي
  التونسي في القلب). Football content, never the club's voice.
- anything else is refused: أميرة ريال مدريد for مدريد, حكايات أمل for أمل,
  صوت الزمالك for الزمالك.

Re-running the 16 that had been accepted under the loose test: 2 survive -
الهلال as official, السوبر as creator. So single-word candidates yield 2 channels
of 49, and the earlier 15 was mostly homonyms. The number was worth getting
wrong once: it says the harvest needs full names, and it says the loose test
would have put fan pages in the feed wearing a club's name.

Mining is now in the kinds cycle at one candidate per cycle - about thirty an
hour, a scan rather than a burst - and each cycle prints harvested, attempted,
accepted and uploads per hour added.

## Served rate against the archive, 20 Dec 02:21

New supply and served rate are two different numbers and this file used to
confuse them.

- New supply: about 84 videos a day, 3.5 an hour. It does not move much.
- Served rate: one video every two minutes is 30 an hour, and it is served from
  what the desk holds, not from the hour's uploads.

Measured now: 23 channels in hand, 22 answering, 308 distinct videos available
from their feeds. At 30 an hour that is 10.3 hours of serving to one reader with
no repeat before the archive runs dry.

The arithmetic that follows: a day of serving at 30 an hour consumes 720 videos
and the sources add 84. So the desk can run a 2-minute video cadence for about
ten hours today, and each further day of supply buys under three hours of
serving. Closing that gap needs roughly eight times the channels, or a longer
archive horizon from the same channels (older uploads, not just the latest
fifteen).

Phrase harvest, 20 Dec 02:21: taking two and three word names out of the same 53
items found 62 candidates, and they read like subjects rather than words -
ريال مدريد، الاتحاد السكندرى، الهلال السوداني، دوري أبطال إفريقيا. First eight
resolved: 3 accepted (الاتحاد السكندرى official, دوري أبطال إفريقيا official,
Real Madrid creator for a basketball channel), 5 rejected.

## Repeat walk, and a correction to the ten hours, 20 Dec 02:25

One reader, walking pages with the cursor:

- `/feed?scope=global`: 53 served, 53 distinct, 0 repeats, 2 pages.
- `/reels`: 16 served, 16 distinct, 0 repeats, 2 pages.

So "never the same item twice for this reader" holds across the whole archive
today, not just the first page.

The correction: 308 distinct videos is what the 23 channels offer right now, not
what the desk holds. The desk's own archive is the 16 videos it has published,
which is 32 minutes of serving at 30 an hour - it started tonight. The ten hours
is reachable by ingesting what the channels already offer; it is not the state
of the shelf. Both numbers are honest, and they answer different questions:

- on the shelf now: 16 videos, about half an hour at 30 an hour.
- available to be taken: 308 videos, about ten hours.
- new each day: about 84, under three hours of serving.

## A deeper pass fills the shelf, 20 Dec 02:25

At the default two uploads per channel per fill, a full pass left 16 videos on
the shelf. At six, the same feeds gave 52 - and the pass after that published
nothing, with 106 refusals, because everything the feeds offered had been taken
or refused. So the shelf can be three times deeper from the channels we already
hold, and the ceiling after that is the fifteen entries a keyless feed carries.

Default raised from 2 to 6 on that evidence. 52 videos is 1.7 hours of serving at
30 an hour; the rest of the way needs more channels or the key.

## Resolver, first full pass, 20 Dec 09:40

49 candidates through the resolver on the working database: 23 rejected on the
title test or a dead feed, 26 deferred, 1 accepted - AlJazeera, at 13 uploads in
the last hour.

The deferrals are the story. YouTube answered 503 for most of the pass: one feed
returned 200 while the next returned 503 seconds later. My first version marked
a 503 as a rejection, which would have burned a good channel for a temporary
throttle; it now leaves the candidate pending and backs off four times as long.
So the honest yield tonight is 1 accepted of 12 attempted with the rest deferred,
and the resolver at one name per cycle (thirty an hour) is gentler than the
bursts I ran to measure it.

## Served rate to one reader, 20 Dec 09:40

Walking /feed?scope=global with a page of 30 until the archive runs out:

- 2 pages, 51 items served, 51 distinct, 0 repeats.
- 42 of them are videos, so at one video every two minutes the shelf holds about
  84 minutes - 1.4 hours - before the first repeat would be needed.
- 51 items at one item every two minutes is 102 minutes if every item were a
  video, which is the ceiling the mixer can reach with the shelf it has.

## The throttle lifted, and the walk filled the shelf, 20 Dec 10:08

Fifteen minutes after the 503s, the same script with the same pacing answered
every channel: 15 answered, 0 throttled, 42 published in one pass. Two more
passes took it to 227 videos and then ran dry - 3 passes, 645 entries already
seen, 0 new.

Shelf: 42 videos before, 227 after, 7.6 hours at one video every two minutes.
By kind: news 69, long_film 35, celebrity 30, art 30, culture 21, short_film 15,
mystery 15, comedy 15, live 3. News is 30% of the shelf, down from 54%.

So the throttle was temporary and the walk was the fix; the earlier 42 was the
walk stopping after a few per channel, exactly as diagnosed.

A metric was wrong and is fixed: /trends/status counted `p.kind = 'reel'` as
video, and the desk publishes channel uploads as posts with media, so the page
said 42 videos while the shelf held 176. It now counts what came from a video
platform.

Mixer, on the bigger shelf: one live card in the first three, and a genre change
every card where the pool allows - first sixteen read news, celebrity, news, art,
news, art, news, art, news, art, news, art, news, art, comedy, mystery. Longest
same-kind run over 90 served items is 7, and it is the last seven, where only
long_film was left in the pool. 90 served, 90 distinct, 0 repeats.

## Discovery by video results, and the flood it caused, 20 Dec 17:06

Names out of headlines found outlets: 2 channels in 30 attempts. Videos out of a
search found creators: 41 channels in eight passes, all surviving four guards -
not already held, at least two videos in the results, not channel furniture, not
dormant in fourteen days. The two-video rule did the work: 27 channels down to 9
in comedy.

After adding them and backfilling each kind: 550 published, 63 channels, 13
kinds, 497 in the two-minute slot, 16.6 hours.

The flood the parent warned about happened, and not where expected: at a 90-row
window the mixer only saw the newest backfill batch, so the first twenty cards
were art, culture, cartoon and gaming and nothing else. Three fixes: the window
covers the shelf (400 rows), no kind more than twice in any ten cards, and ties
(the norm, since channel uploads carry no quality score) are broken by how often
a kind has already been placed. Worst ten-card share: 20%.

The window change broke pagination for a minute - the cursor carried every
remaining pick and the second page came back 431. It now carries forty picks and
an offset; 70 items over two pages with a 2.3 KB cursor.

Cards were blank: 508 of 550 published clips had no thumbnail and no embed.
YouTube serves both at predictable URLs from the video id, so both are filled at
publish time and were backfilled on the existing 499.
