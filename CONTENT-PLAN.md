# Content plan for the six new sets

Not built yet, on instruction: the app has no screens for them, so seeding them now
would be content for a screen that does not exist. This is the plan, sized against
the schemas that already exist and the 400-account cast that is already generated.

Every row here would be produced by `scripts/content/generate.js` in the same run
that produces the rest, from the same seed, so ids and timestamps agree with the
accounts and posts that reference them. Nothing here needs a new route.

## Ground rules, the same ones the existing content follows

- Names, handles and avatars come from the existing cast. No new people.
- Bodies are Egyptian Arabic in the same register, and every string goes through
  the same gates: no template tokens (`scripts/check-placeholders.js`), Latin
  digits only, no duplicate display names, no repeated line inside one screen.
- Counters are written from rows, never invented: a `memberCount` equals the
  member rows, a comment count equals the comment rows.
- Engagement is long-tailed and tied to reach, exactly as the posts are: most
  rooms quiet, a few busy, and the busy ones carry a conversation.

## Spaces (`spaces`, `space_participants`)

| What | How many | Shape |
| --- | --- | --- |
| Rooms | 18 | 12 live, 4 scheduled in the next week, 2 ended |
| Hosts | 9 distinct accounts | the nine photographed cast members host, so a room has a face |
| Participants per room | 3 to 24 | long tail: most rooms 3-6, two rooms 18+, one ended room with 30 |
| Roles | 1 host, 0-3 speakers, rest listeners | speakers only in rooms with more than 8 participants |
| Titles | 18 distinct | Egyptian Arabic, topical but plain: "بنتكلم عن الشغل الحر", "قعدة كلام في وسط البلد" |

Depends on: a room screen with a roster and role chips. `transport` is `none`, so
no audio work is implied.

## Communities (`communities`, `community_members`)

| What | How many | Shape |
| --- | --- | --- |
| Communities | 12 | name and owner only, as the table says |
| Owners | 12 distinct | one each, never the same account twice |
| Members | 5 to 90 | long tail; the biggest two carry most of the posts |
| Roles | 1 owner, 1-3 moderators, rest members | moderators only where members > 20 |
| Posts inside | 180 of the 2,000 | `posts.community_id` set, written by members only |

Depends on: a community screen that renders a post feed, and the delete-impact
dialog the API already serves.

## Channels (`channels`, `channel_subs`, `channel_updates`)

| What | How many | Shape |
| --- | --- | --- |
| Channels | 10 | broadcast, one owner each |
| Subscribers | 8 to 240 | long tail; two channels above 150 |
| Updates per channel | 3 to 40 | newest first, 40-200 characters, no media |
| Update text | 10-14 per channel distinct | owner's voice: announcements, short notes, a correction |

Depends on: a channel screen with a subscriber count and an update list.

## Guides (`guides`, `guide_items`)

| What | How many | Shape |
| --- | --- | --- |
| Guides | 15 | 12 owned by people, 3 by pages |
| Items per guide | 4 to 12 | existing post ids only, and only posts the owner can read |
| Titles | 15 distinct | "أحسن ٧ حاجات في المعادي", "خطة يوم في وسط البلد" |

Depends on: a guide screen that renders a list of posts.

## Places (`places`)

| What | How many | Shape |
| --- | --- | --- |
| Places | 60 | spread over the 20 areas already in the name bank, real coordinates inside Cairo and Giza |
| Categories | restaurant, cafe, shop, service, park, other | no category above 40% of the set |
| Posts attached | 120 | `posts.place_id` set, by accounts in the same area as the place |

Depends on: a place screen and a map or list view. The API already answers
`GET /places?near=lat,lng&radiusM=` with a real haversine distance.

## Dating (`dating_likes`, `users.looking_for`)

| What | How many | Shape |
| --- | --- | --- |
| Accounts with a preference set | 120 of 400 | `men`, `women` or `any`, consistent with the cast |
| Likes | 400 to 600 | long tail: most accounts like 1-4 people, a few like 20+ |
| Mutual matches | 60 to 90 | so a match list is never empty and never crowded |

Depends on: a candidates screen, a match list, and the like/unlike controls. The
privacy invariant holds: a like is disclosed only when it is mutual, and
`GET /dating/likes` returns a count of who liked you, never a list.

## Order of work when the screens land

Spaces first (a room needs the least screen), then communities (they carry posts
that already exist), then channels (self-contained), then guides (a list of
existing posts), then places (needs coordinates to look right), then dating (the
most privacy-sensitive, and the only one where a wrong row is a person's data).

Each set is one generator function, one test file section asserting its counters
equal its rows, and one export shape. The whole plan is roughly 8,000 rows on top
of the current 45,000, and under 2 MB of database growth.

## What the timeline is made of (measured out of the export)

| Kind | Posts | Note |
| --- | --- | --- |
| `post` | 1,801 | the ordinary timeline |
| `article` | 120 | long-form, each with a real title taken from its first line |
| `reel` | 39 | vertical clip, 12-15 seconds |
| `video` | 40 | same clips as reels, the kind a full video post uses |

Articles and video posts were added after a re-run of the end-to-end suite against
the real database found that a two-thousand-post timeline contained neither, so
the article screen and the video post had nothing to show and the for-you feed
could not carry the kinds it is supposed to carry.

Media: 149 post images, 79 clips (39 reels + 40 videos), 9 cast photographs, 391
per-account initials. 363.7 MB in total.

Ranking note, stated so nobody tunes it to look lively: 39 reels out of 2,000
posts means the first reel in for-you lands around item 20 and the rest are
spread further out. That is the honest result of a timeline that is mostly text,
not a bug, and the weights have not been touched.

## The signed-in person

The app opens on his own profile first, so `ahmed` is a real row: a photograph
(taken from the cast, and the account that held it now has an initials plate, so
no face is shared), a bio, ten posts of his own with real engagement, 64 accounts
he follows and 48 that follow him, all written as rows. Sign in with username
`ahmed` and the content password; the profile then shows his face, his bio, his
counts and his grid rather than a letter and a single post.

## Comments

Bodies are composed from the post they sit under: a noun lifted out of the post,
its city, its category in Arabic, the author's first name, and the comment above
in the thread. Registers are mixed (agreement, disagreement, joke, question,
correction, sympathy, tagging a friend, plain reaction) and lengths vary (14% at
four words or fewer, 5% at eighteen or more, median eight). A reply answers the
comment above it and usually names the person.

Measured out of the export: 3,649 distinct bodies of 4,658 (78.3%), worst single
repeat 36 times. The first pass produced 625 of 4,492 (13.9%) with the worst
repeat at 62.

## Notifications

4,900 rows derived from rows that already exist, across the types the server
emits: like 1,800, comment 1,000, follow 650, event_rsvp 412, group_approved 377,
repost 320, dating_match 204, channel_update 137. About half are read, so a badge
has something to count, and the list is newest first.

## Faces

200 accounts carry a photograph: 9 from the original cast and 191 from the batch
made for the accounts that were drawing an initials plate. One face was held back
for the signed-in person before the rest were handed out, and no account lost a
face to give another one. 201 accounts still draw a plate; their ids are in a
separate JSON for the next batch.

The face manifest now carries age, expression and setting as fields, so a screen
can match on them without parsing the English description. Age and setting are
present on all 190 pool photographs. Expression is present on 31: the other 159
descriptions do not state one, and a null is the honest answer rather than a
guess. The cast check fails loudly if a future batch invents a third sex label
instead of silently placing nobody.

## Mentions

Mentions are written when the post or comment is created, in the same
transaction, never parsed at read time. 894 comments and 140 posts carry one, and
1,034 mention notifications exist for them. Every mention row points at an
account that exists and carries the character offset of its `@`, so the client
styles the span without a second parser.

## Hashtags

791 of 2,010 posts carry at least one tag (1,562 tags in all), appended to the
post text and written to the hashtags table the same way the API writes them. The
export carries `tags` on every post, so a tag screen and a tag feed work from the
export with nothing live behind them.

## Notification shape

9 types, 5,999 rows: like 1,800, mention 1,037, comment 1,000, follow 650,
event_rsvp 515, group_approved 348, repost 320, dating_match 218, channel_update
111. Every row names an actor, and the types whose sentence is about something
else name it too: an RSVP carries its event with the event's title and time, a
group approval its group, a channel update its channel. The types are interleaved
through time rather than clustered, and the top of the list is repaired by
swapping timestamps between rows of different types, allowed only where both rows
still sit at or after their own source time. Measured on the shipped export: the
newest twenty rows span 8 types, the longest run of one type in the newest hundred
is 4, and across the whole list it is 16. The whole-list number is the trade: the
old end of the timeline is where the leftover rows end up, and nobody opens the
list at row four hundred.

## Avatars, honestly

Every account says what its avatar is: 200 `photo`, 201 `initials`, 0 `none`, and
`avatarPresent` says whether the file is in the bundle. A client can therefore
draw a face, a letter, or a placeholder knowingly instead of guessing from a URL.

## Opening lines

Every one of the 2,010 posts opens with a different line, and no two posts share a
body. A post whose opening would repeat another gets a context line in front of
it built from that post's own subject, city and hour of day, so the new line says
something true about this post rather than a different word for the same nothing.
Posts built from a template that had already been used get one extra line inside
the body, so a repeated template does not read as the same post with a new header.

Before: 1,345 distinct openings of 2,010 (0.67), worst opening repeated 12 times.
After: 2,010 of 2,010, worst repeat 1.
