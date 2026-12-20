# Orbis — endpoint contract from `social_suite.py`

Source: `social_suite.py` (34,146 bytes, 895 lines), written by Ahmed as a Flask + SQLite prototype of the whole platform. It is treated as the **feature map** for the Android app, not as the stack. The server that ships is the Node/Express + SQLite one in this repository; nothing is ported from Flask and the database is not being swapped.

What the file contains:

| | |
| --- | --- |
| Routes with a body | 33 |
| Tables declared | 42 |
| Cut point | inside `POST /messages/<username>`, at the `notify(...)` call. Everything after messaging (groups, communities, spaces, lives, channels, events, marketplace, pages, dating, cart, orders, guides, places, notifications) has tables but **no route bodies** |
| Auth model in the file | Flask session cookie, integer user ids |
| Auth model here | Bearer JWT (access + refresh), UUID ids |

## How to read the status column

| Status | Meaning |
| --- | --- |
| **SERVED** | Same purpose, same request and response shape |
| **DIFFERENT** | The capability exists but the path, the parameters, the response shape or the auth mechanism differ. The app already consumes our shape, so ours stays and the divergence is listed below |
| **MISSING** | Not implemented yet. Listed in the order the file declares them |
| **TABLE ONLY** | A table exists in the spec with no route body in the part we have. Nothing is implemented until the rest of the file arrives |

## The 33 routes, in the file's order

| # | Method | Path | Auth | Returns in the spec | Status here | Ours |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | POST | `/auth/signup` | no | `{id, username}` 201, opens a session cookie | DIFFERENT | `POST /auth/register` → `{user, accessToken, refreshToken, expiresIn}` 201 |
| 2 | POST | `/auth/login` | no | `{message, username}`, sets session cookie | DIFFERENT | `POST /auth/login` → `{user, accessToken, refreshToken}`; identifier is email, phone or username |
| 3 | POST | `/auth/logout` | session | `{message}` | DIFFERENT | `POST /auth/logout` (Bearer) → `{loggedOut, scope, revokedSessions}` |
| 4 | PATCH | `/me` | session | `{message}` | DIFFERENT | `PATCH /users/:id` (self only) → `{user}`; no `city`, `interests`, `gender`, `looking_for`, `birth_year` yet |
| 5 | GET | `/users/<username>` | optional session | profile + last 30 posts inline | DIFFERENT | `GET /users/:id` and `GET /users/by-username/:username` → `{user}`; posts via `GET /users/:id/posts` |
| 6 | POST | `/users/<username>/follow` | session | `{message}` | DIFFERENT | `POST /users/:id/follow` → `{following, created, followerCount}` |
| 7 | DELETE | `/users/<username>/follow` | session | `{message}` | DIFFERENT | `DELETE /users/:id/follow` → `{following, removed, followerCount}` |
| 8 | POST | `/close-friends/<username>` | session | `{message}` | DIFFERENT | `POST /close-friends/:username` → `{closeFriend, created, user}` |
| 9 | GET | `/people/suggestions` | session | `[{username, mutual_connections}]` | DIFFERENT | `GET /people/suggestions` → `{items[{...user, mutualConnections}]}` |
| 10 | POST | `/posts` | session | `{id}` 201; accepts `kind` post/article/reel/video, `title`, `media_url`, `duration_sec`, `series_name`, `parent_id`, `quote_of`, `group_id`, `community_id`, `page_id`, `place_id`, `lat/lng`, `coauthors[]`, `category`, `city` | DIFFERENT | `POST /posts` → `{post}` 201; accepts `content`, `mediaUrl`, `mediaType`, `kind`; no title/duration/series/parent/quote/coauthors/tags yet |
| 11 | POST | `/posts/<int:pid>/coauthor-response` | session | `{message}`; body `{accept}` | DIFFERENT | `POST /posts/:id/coauthor-response` → `{postId, status, coauthors}` |
| 12 | GET | `/posts/<int:pid>` | optional session | `{post, replies[]}`, records a view | MATCHED | `GET /posts/:id` → `{post, replies[]}` and it does record a view (`post_views`, once per viewer) |
| 13 | DELETE | `/posts/<int:pid>` | session | `{message}`; author or group admin | DIFFERENT | `DELETE /posts/:id` → 204, author only, soft delete |
| 14 | POST | `/posts/<int:pid>/like` | session | `{message}` | DIFFERENT | `POST /posts/:id/like` → `{liked, created, likeCount}` |
| 15 | DELETE | `/posts/<int:pid>/like` | session | `{message}` | DIFFERENT | `DELETE /posts/:id/like` → `{liked, removed, likeCount}` |
| 16 | POST | `/posts/<int:pid>/repost` | session | `{message}` | DIFFERENT | `POST /posts/:id/repost` → `{reposted, created, repostCount}` |
| 17 | POST | `/posts/<int:pid>/bookmark` | session | `{message}` | DIFFERENT | `POST /posts/:id/bookmark` → `{bookmarked, created, bookmarkCount}` |
| 18 | GET | `/me/bookmarks` | session | `[post]` | DIFFERENT | `GET /me/bookmarks` → `{items, nextCursor}` |
| 19 | GET | `/feed/following` | session | `[post]` | DIFFERENT | `GET /feed?scope=following` → `{scope, ranking, items, nextCursor}` |
| 20 | GET | `/feed/for-you` | session | `[post]`, ranked | DIFFERENT | `GET /feed/for-you` → `{scope, ranking, total, items[{...post, reason}], nextCursor}` |
| 21 | GET | `/explore` | session | `[post]` by liked hashtags | DIFFERENT | `GET /explore` → `{basis, basisDetail, interestTags, items, nextCursor}` |
| 22 | GET | `/trending` | no | `[{tag, uses}]`, `?category=&city=` | DIFFERENT | `GET /trending` → `{windowHours, items[{rank, tag, uses}]}` (public) |
| 23 | GET | `/search` | no | `[post]`; `#tag` searches hashtags, otherwise content/title LIKE | DIFFERENT | `GET /search?q=` (auth required) → `{query, engine, total, items[{post, matchedField, snippet, highlights}], nextCursor, ranking}`; `#tag` mode added (`engine: "hashtag"`) |
| 24 | POST | `/lists` | session | `{id}` 201; body `{name, private}` | DIFFERENT | `POST /lists` → `{list}` 201 |
| 25 | POST | `/lists/<int:lid>/members/<username>` | session | `{message}`; owner only | DIFFERENT | `POST /lists/:id/members/:username` → `{listId, added, memberCount, user}` |
| 26 | GET | `/lists/<int:lid>/feed` | session | `[post]`; private list is owner-only | DIFFERENT | `GET /lists/:id/feed` → `{list, items, nextCursor}` |
| 27 | POST | `/stories` | session | `{id}` 201; `{content, media_url, close_friends_only}` | DIFFERENT | `POST /stories` → `{story}` 201 |
| 28 | GET | `/stories` | session | `[{id, author, content, close_friends_only, created_at}]`, 24 h, self + followed, close-friends-only filtered | DIFFERENT | `GET /stories` → `{ttlHours, items}` |
| 29 | POST | `/stories/<int:sid>/view` | session | `{message}` | DIFFERENT | `POST /stories/:id/view` → `{storyId, viewed, created, viewCount}` |
| 30 | GET | `/stories/<int:sid>/viewers` | session | `[username]`; author only | DIFFERENT | `GET /stories/:id/viewers` → `{storyId, viewCount, items}` |
| 31 | POST | `/notes` | session | `{message}` 201; `{text}` max 60 chars | DIFFERENT | `POST /notes` → `{note}` 201 |
| 32 | GET | `/notes` | session | `[{text, username, created_at}]`, 24 h, self + followed | DIFFERENT | `GET /notes` → `{ttlHours, items}` |
| 33 | POST | `/messages/<username>` | session | `{message}`; body `{content}` | DIFFERENT | `POST /messages` → `{message}` 201; body `{toUserId | username, body}` |

**Gap in one line, after this build:** all 33 routes in the file are now served, 0 are identical, 33 are served with a different shape (documented below), and 26 tables still have no route body because the file has none. Counting by feature: 20 covered, 12 table-only awaiting the rest of the spec, and 6 with nothing in the spec at all.

The table below records the state when the inventory was first written and now; the Status column shows where each route stands in this build.

## Divergences the app already depends on (kept, not broken)

| Area | Spec | This server | Why it stays |
| --- | --- | --- | --- |
| Auth | session cookie, `username` + `password` | Bearer JWT access + rotating refresh, login by email, phone or username | The Android client stores tokens; there are no cookies in an app |
| Ids | integer autoincrement | UUID strings | Ids are minted client-safely and never collide across devices; the app's models are typed as strings |
| Envelopes | bare arrays for lists | `{items, nextCursor}` for lists, objects for single resources | Cursor pagination is needed for a scrolling feed; the app's parsers are written to it |
| Errors | `{"error": "نص عربي"}` | `{"error": {"code", "message", "details"?, "meta"?}}` | The app switches on `code`; a bare string cannot be handled programmatically |
| Post object | snake_case (`media_url`, `likes`, `liked_by_me`, `author` as username) | camelCase (`mediaUrl`, `likeCount`, `likedByMe`, `author` as an object with id/username/displayName/avatarUrl) | The app renders author avatars and display names, which the spec's shape does not carry |
| Post limits | 280 chars for `post`, 20 000 for `article` | 2 000 chars for post/reel, 20 000 for article | The app's composer allows longer posts; tightening it now would reject text users can already type |
| Paths | `/<username>` for people, `/posts/<int>` | `/users/:id` (also accepts a username) for people, `/posts/:id` | The app's typed client uses `/users/...`; ids are UUIDs |
| Comments | not in the spec at all | `GET/POST /posts/:id/comments`, `DELETE /comments/:id` | The app already ships a comments sheet. Post replies (`parent_id`) will coexist with it and be documented as the spec's thread model |

## Two defects in the source, and what we do instead

1. **`for_you_feed` filters `kind IN ('post','article')`.** Reels and videos can never appear in the ranked feed. Our feed has no kind filter, and `GET /feed/for-you` will rank `post`, `reel`, `video` and `article` together. This is asserted in the test suite, not just intended.
2. **`score_post` runs four `COUNT` queries per post.** Over the 300-row candidate window that is ~1,200 queries per feed load, and `post_to_dict` adds four more per rendered post. Our ranking computes likes, reposts, replies and views once with grouped aggregates joined to the candidate set, then scores in memory: a fixed number of queries per request, independent of how many posts are ranked. Also asserted by counting statements in the test.


## Feature priorities (`feature_priorities.md`)

Ahmed's list of what people actually use on each platform, mapped onto what the code can support. Priority follows his wording: Facebook is groups, pages and Marketplace; X is fast short posts and live news; Instagram is photos, reels and stories.

| Feature | Platform | In the spec | Status here | Priority |
| --- | --- | --- | --- | --- |
| Short fast posts | X | `POST/GET/DELETE /posts`, like/unlike | DIFFERENT — served | P0, already shipped |
| Asymmetric follow | X | follow / unfollow | DIFFERENT — served | P0, already shipped |
| Reels | IG, FB | `posts.kind='reel'` only, no route | Served by us (`GET /reels`); the spec has no reels route | P0, already shipped |
| Photos and video posts | IG | `posts.media_url` only, no upload route | Served by us (`POST /media`); the spec has no upload route | P0, already shipped |
| DMs | IG, FB | `messages` table, `POST /messages/<username>` (cut mid-body) | DIFFERENT — served (`POST /messages`, `GET /messages/:userId`) | P0, already shipped |
| Stories | IG, FB | 4 routes shown (create, list, view, viewers) + `stories`, `story_views` | DIFFERENT — built (`/stories`, `/stories/:id/view`, `/stories/:id/viewers`) | P1, done |
| Close Friends | IG | `close_friends` table + `POST /close-friends/<username>` + `close_friends_only` on stories | DIFFERENT — built, and it gates close-friends stories | P1, done |
| Explore | IG | `GET /explore` by liked hashtags | DIFFERENT — built, with a popular fallback when you have no likes | P1, done |
| Trending | X | `GET /trending`, `hashtags` table | DIFFERENT — built, public, filterable by category and city | P1, done |
| Reply / quote / repost | X | `parent_id`, `quote_of`, `POST /repost` | DIFFERENT — built: `parentId` and `quoteOf` on create, replies returned by `GET /posts/:id`, `POST /posts/:id/repost` | P1, done |
| Bookmark | X | bookmark route + `GET /me/bookmarks` | DIFFERENT — built | P2, done |
| Lists | X | 3 routes shown | DIFFERENT — built (create, add member, list feed) | P2, done |
| Notes (24 h) | IG | 2 routes shown | DIFFERENT — built | P2, done |
| People suggestions | FB | `GET /people/suggestions` | DIFFERENT — built, one aggregate query | P2, done |
| Groups | FB | tables `groups_`, `group_members`, `posts.group_id` | **BUILT PROVISIONAL** — 13 routes | P1, done |
| Pages | FB | tables `pages`, `page_follows`, `page_views` | **BUILT PROVISIONAL** — 10 routes | P1, done |
| Marketplace | FB | table `listings` | **BUILT PROVISIONAL** — 6 routes | P1, done |
| Events | FB | tables `events`, `event_rsvps` | **BUILT PROVISIONAL** — 8 routes, no invites (no table in the spec) | P2, done |
| Watch and live video | FB | tables `lives`, `live_guests`, `live_comments` | **BUILT PROVISIONAL** — 9 routes, metadata only, no transport | P2, done |
| Shopping from pages | IG, FB | tables `products`, `cart`, `orders`, `order_items` | **BUILT PROVISIONAL** — 13 routes, no payment | P2, done |
| Spaces (audio rooms) | X | tables `spaces`, `space_participants`; **no routes** | TABLE ONLY, awaiting spec | P3, blocked on spec |
| Communities | X | tables `communities`, `community_members`; **no routes** | TABLE ONLY, awaiting spec | P3, blocked on spec |
| Guides, Places | IG | tables `guides`, `guide_items`, `places`; **no routes** | TABLE ONLY, awaiting spec | P3, blocked on spec |
| Dating | FB | table `dating_likes`; `GET/PATCH /dating/profile`, `GET /dating/candidates`, `POST/DELETE /dating/likes/:userId`, `GET /dating/likes`, `GET /dating/matches` | BUILT (PROVISIONAL) | P3, done |
| Broadcast channels | IG | tables `channels`, `channel_subs`, `channel_updates`; **no routes** | TABLE ONLY, awaiting spec | P3, blocked on spec |

### Named gaps: features with no table and no route in the spec

These are real features in Ahmed's list that the code has nothing for. Recorded so they are decided deliberately, not discovered later.

| Feature | In the spec | Status here | Note |
| --- | --- | --- | --- |
| **AI assistant (Grok)** | **nothing at all** | **Served by us**: `POST /ai/chat` proxies to a model with `AI_API_KEY` and returns a clear 503 when no key is set | The only one of these gaps that is already closed, and closed on our side rather than the spec's |
| Messenger voice and video calls | nothing | Not built | Needs signalling and TURN, not a REST route |
| Group chat | `messages` has only sender/receiver | Not built | Needs a conversation table |
| Media inside DMs | no column for media | Not built | Text only today |
| Realtime news and push | nothing | Not built | No websocket, no push; notifications are polled |
| Story stickers, polls, questions | nothing | Not built | Stories are text plus media only |
| Media upload route | `posts.media_url` with no upload endpoint | Served by us: `POST /media` | Same shape of gap as the assistant |

## Tables with no route body in this file (now designed as PROVISIONAL)

The rest of `social_suite.py` never arrived. These features are no longer waiting
for it: their routes are designed from the tables in the file (the data contract)
plus the prose line in `feature_priorities.md` (the behaviour), and every route
built this way is marked **PROVISIONAL** with a one-line note on what the missing
file might have said differently. The full design is `PROVISIONAL.md`.

If the rest of the file arrives, we reconcile against it: a provisional route
that matches is promoted, and one that does not is corrected and noted here.

### Status of the provisional batch

| Feature | Routes | State |
| --- | --- | --- |
| Groups | 13 | built and tested (`test/features.mjs`) |
| Pages | 10 | built and tested |
| Marketplace | 6 | built and tested |
| Events | 8 | built and tested |
| Watch and live | 9 | built and tested, metadata only |
| Spaces, communities, channels, guides, places, dating | - | built and mounted, PROVISIONAL, documented in `API.md` and `PROVISIONAL.md` |

### Divergences inside the provisional batch, stated here rather than discovered later

- **Ids are TEXT UUIDs**, not the file's `INTEGER AUTOINCREMENT`. One id
  convention across the whole API; every existing route already returns UUID
  strings, and mixing two id types in one client would be worse than the
  difference.
- **`pages.created_at` and `listings.created_at` are added columns.** The file
  has no ordering key on either table, and a list endpoint without a stable
  order cannot paginate. Nothing else on those tables changed.
- **`posts.group_id` and `posts.page_id` are the file's own columns**, added to
  our posts table with `ON DELETE CASCADE`, so deleting a group or a page deletes
  the posts written inside it rather than orphaning them into the public feed.
- **`group_members` keeps the file's three-value `status`** and nothing else: the
  admin is `groups_.admin_id`, not a role on the membership row.
- **`order_items` is still the one table this design adds**, and it belongs to
  shopping, which is not built yet.

| Table | Feature it belongs to |
| --- | --- |
| `groups_`, `group_members` | Groups - **built PROVISIONAL**, 13 routes, 106 checks |
| `communities`, `community_members` | Communities |
| `spaces`, `space_participants` | Audio spaces |
| `lives`, `live_guests`, `live_comments` | Live video - **built PROVISIONAL**, metadata only, 9 routes with Watch |
| `channels`, `channel_subs`, `channel_updates` | Broadcast channels |
| `events`, `event_rsvps` | Events - **built PROVISIONAL**, 8 routes |
| `listings` | Marketplace - **built PROVISIONAL**, 6 routes |
| `pages`, `page_follows`, `page_views` | Pages - **built PROVISIONAL**, 10 routes |
| `dating_likes` | Dating |
| `products`, `cart`, `orders` | Shop |
| `guides`, `guide_items` | Guides |
| `places` | Places |
| `notifications` | Notifications (this server already has a notifications API of its own; the spec's table is a single `message` string) |

## API.md is part of the definition of done

`npm run test:docs` fails if any mounted route is absent from `API.md`. The app is
written against that document, so a route that exists and is undocumented is a
route the app cannot use. A route is not finished until the reference lists it.

## `GET /trending` is viewer-scoped

Hashtag counts include only posts the caller can see, so a tag that exists only
inside a private group is not published. Two callers can therefore see different
counts for the same tag. The response says so: `scope: "viewer"` when signed in,
`"public"` when signed out, with a note. This is a deliberate change from a
public aggregate, made because publishing a private group's tag is a leak.

## Gaps inside the spec itself

Routes the app needs that the file does not declare. None of these are implemented; they are recorded so the decision is explicit rather than accidental.

- No `GET /lists` — a list id comes back from `POST /lists` and is never discoverable again.
- No un-repost and no un-bookmark (`POST` only for both; likes have both verbs).
- No `GET /feed` default route; the client must know which of the two feeds it wants.
- No message read, thread list or unread count; `POST /messages/<username>` is the only message route shown, and the file is cut inside it.
- No route for the `places`, `guides`, `products`, `cart`, `orders`, `events`, `pages`, `dating_likes`, `channels`, `lives`, `spaces`, `communities` or `groups_` tables.
- `PATCH /me` accepts `city`, `interests`, `gender`, `looking_for`, `birth_year` with no validation at all.

## Implementation order (all done in this build)

The order the file declares them, minus the parts that need the missing spec:

1. `close-friends`, `people/suggestions`
2. `posts`: coauthor response, repost, bookmark, `me/bookmarks`
3. feeds: `feed/following` (alias), `feed/for-you`, `explore`, `trending`
4. `lists`: create, add member, list feed
5. `stories`: create, list, view, viewers
6. `notes`: create, list
7. `search`: `#tag` mode
8. `messages`: already served, keep the shape

Every implemented route gets: the same validation discipline as the rest of the server, a line in `API.md`, and at least one assertion in `test/e2e.mjs` proving it works, including the negative case (auth, ownership, blocked pair, private list).


## Invariants that do not change

These were decided deliberately and stay correct even if a later request asks for
the opposite. They are not defaults to be tuned; changing one is a product
decision with a privacy cost, and it should be argued for out loud.

1. **An incoming dating like is invisible unless it is mutual.** `dating_likes`
   alone would let anyone read who liked them. This build does not expose that:
   `GET /dating/likes` returns the people **you** liked plus a bare count of how
   many people liked you, and `GET /dating/matches` returns mutual likes only.
   A route that listed the rest would turn a like into a broadcast. (An earlier
   draft of this file named `GET /dating/likes/received`; that route does not
   exist, and `API.md` documents what does.)
2. **Page insights cannot identify a viewer.** `page_views` stores a per-day
   counter, never a per-user row, so `GET /pages/:id/insights` can report how
   many views a page got on a day and cannot report who viewed it. There is no
   hidden column that could be joined to a person, and adding one would change
   what a page owner can learn about visitors.
3. **The assistant only sees what the caller can see.** Its context is assembled
   server-side from `req.user.id`, through the same queries the feed uses. No
   request field can name a different user, and a post the caller cannot open in
   the app never reaches the model. See "The assistant" below.
4. **A container decides its own visibility.** A post on a personal profile follows
   the author's post-visibility setting. A post inside a group follows the group
   (public, or active member only), and a post published by a page follows the
   page, which is public. The author's personal setting does **not** reach into a
   group or a page: otherwise an owner switching their personal account to
   friends-only would black out their page and their public group posts. One
   predicate in `services/visibility.js` states this, and every post read goes
   through it.
5. **A destructive cascade is confirmed with numbers, not a yes/no.** Deleting a
   group deletes the posts written inside it; deleting a page deletes the posts it
   published. That is other people's content, so the client must call
   `GET /groups/:id/delete-impact` or `GET /pages/:id/delete-impact` first and put
   the counts in front of the person before calling `DELETE`. The delete response
   also reports what went, but a count after the fact is not consent. This is a
   requirement on the client as much as on the API.
6. **An irreversible action is only reported as done after the server confirms it.**
   `DELETE /me` deletes the rows inside a transaction, re-reads the user inside
   that transaction, and fails the whole thing if the row is still there. A
   client that says "your account is deleted" must be repeating something the
   server actually did, not something it intends to do. The same rule applies to
   any future action that cannot be undone.
7. **No route moves money.** Marketplace, shop and events record prices and
   orders; nothing charges a card, and `POST /orders` is an order record, not a
   payment.


## Account deletion: what it removes, in plain words

**Before** the destructive call, the client reads `GET /me/impact`, which counts
the content that is not the person's own: posts other members wrote inside their
groups, their comments, posts published by their pages, other people's RSVPs to
their events, and other people's comments in their live rooms. `DELETE /me`
reports the same numbers afterwards, so the two can be compared. Invariant 5 is
the reason both exist.

`DELETE /me` is a **hard delete**. The rows are removed, not flagged. There is no
`deleted_at` on a user and no tombstone, and the response says so.

What it requires: the current password in the body, not just a bearer token. A
token proves a session; this proves the person. A wrong password returns `401
WRONG_PASSWORD` and changes nothing.

What it removes, reported back as counts so the client can tell the truth:

| Removed | Why |
| --- | --- |
| every refresh token for the user | no device stays signed in, including this one |
| the user's posts, and their comments with them | a deleted account's comment sitting under someone else's post is not deletion; this is the decision, not an accident |
| the user's likes, reposts, bookmarks, follows, blocks | they are the user's rows |
| the user's messages, both sent and received | they are the user's conversations |
| the user's stories, notes, group and community memberships, page follows, live guests, cart lines | the user's rows |
| the user's media rows and the files on disk | the bytes go too, not just the record |
| the user row itself, last | everything above cascades from it |

What it does not remove: other people's content that merely mentioned the user,
and notifications the user caused in other people's inboxes (they keep their own
history; the actor reference is set to null). Orders the user placed stay as
records for the seller, with the buyer reference removed by cascade.

Verified by `test/security.mjs`: wrong password refused with the account still
working, missing password refused, correct password returns counts, the access
token stops working, the refresh family is revoked, login is refused, and the
user's post 404s for another account.


## Money in the shop: the four questions that cost someone money

Answered by tests in `test/features.mjs` ("SHOP PRICING, STOCK AND TOTALS"),
not by reading the code and hoping.

1. **Can a total be wrong after a price changes mid-cart?** No. The cart is
   computed from current product prices on every read, so it can never show a
   stale total; a cart of 100 EGP becomes 80 EGP the moment the seller edits the
   price. The order is created from the same live prices, so what is charged is
   what the cart last showed.
2. **Can stock go negative under concurrent orders?** No. Every line is
   decremented with `UPDATE products SET stock = stock - ? WHERE id = ? AND
   stock >= ?` inside one transaction; if the guard fails the whole order rolls
   back. This process is single-writer (SQLite, one Node process), so two orders
   cannot interleave inside one transaction at all; with several processes the
   same conditional update still holds because SQLite serialises writers. Tested
   sequentially with two buyers and one unit: the first succeeds, the second gets
   `409 OUT_OF_STOCK`, stock lands at 0 and never below.
3. **Does an order's stored total always equal the sum of its lines at the prices
   they were bought at?** Yes. Each line stores its own name and unit price at
   order time, and the total is the sum of those lines computed in integer cents.
   The test edits the product price after the order and asserts the order's line
   price and total are unchanged.
4. **Can a seller edit or delete a product that has already been ordered?** Edit:
   yes, and it cannot rewrite history because the order line holds the snapshot.
   Delete: **no** — `DELETE /products/:id` returns `409 PRODUCT_HAS_ORDERS` with
   the number of order lines, and says to set stock to 0 instead. Removing the
   thing a buyer can point at is not a decision the seller gets to make silently.

## A block answers 404, never 403

Every blocked interaction answers `404 NOT_FOUND` with a neutral message, on every
route: a `403 BLOCKED` tells the blocked person they were blocked, which is
information the rule exists to withhold. The test asserts `404` exactly, not "403
or 404", on every route in the sweep.

## Page-level blocking does not exist yet

A personal block does not reach a page's content, so a person cannot escape a
business they want to avoid by blocking its owner. That is the gap this decision
leaves, and it is named here so nobody assumes the opposite: blocking a page is a
separate feature (a `page_blocks` table and a route), not built.

## A wider container warns before publishing

The container governs visibility: a post in a group follows the group, a post on a
page follows the page. That means a friends-only account can post into a public
group and be published to everyone, while the only signal that person ever gave
was the opposite. So the composer must warn.

`GET /posts/audience?groupId=|pageId=` returns the audience and, when the
container is wider than the author's setting, a sentence the app must show before
publishing. The same object comes back on every create-post route as `audience`,
so a client that skipped the preflight still receives it. The rule: the container
wins, and the author is told before it does.

## Blocking a page owner does not hide the page

A page is a public entity: a business, a shop, an institution. Blocking the person
who owns it hides that person's personal posts and their profile, and does not
hide the page they run. Hiding a business because of a personal dispute is a
bigger harm than the one blocking is meant to prevent. This is a decision, not an
oversight: if it should change, the argument has to be about businesses, not
about the block rule.

## Open question: the transport for Live and Spaces

Live and Spaces ship metadata-only: the API carries the room, the roster, the
comments and the start/end state. It carries **no** audio or video. That is a
deliberate refusal to fake a transport, and it leaves a real gap that the app
must not paper over: **if these screens ship as they are, the app must not show a
player that cannot play.** Either the screen says the stream is not available in
this build, or the feature stays hidden until the transport is chosen.

The options, with what each actually costs:

| Option | What it needs | Cost shape | What it means for this API |
| --- | --- | --- | --- |
| Third-party live video (Agora, LiveKit Cloud, Daily, Mux) | an account and a per-minute or per-participant price; SDK keys in the app | recurring, scales with minutes watched and speakers | the API issues a room token per live and stores the room id; the media never touches this server |
| Self-hosted media server (LiveKit or mediasoup on a VPS) | a second server with more CPU, a TURN service for restrictive networks, and someone to run it | fixed monthly server cost plus bandwidth, no per-minute fee | the API still only issues tokens; the media server is a second deployment |
| HLS via object storage (near-live, seconds of delay) | an encoder per host, a bucket, a CDN | storage plus egress; cheapest per viewer, worst interactivity | the API stores a stream URL and the app plays HLS; comments stay on this server |
| Ship metadata-only for now | nothing | none | today's build: room, roster, comments, no player |

Each of these is a money decision and a vendor decision, so it belongs to the
user, not to this build. Nothing above is implemented, and nothing above is
priced here beyond its shape, because a price quoted from memory would be stale.

## The assistant

`POST /ai/chat` and `GET /ai/status`.

- **One interface.** `services/aiProvider.js` exposes `complete({ messages })`.
  The route calls that and nothing else; it knows no vendor URL, header or
  response shape. Adding a model means adding a driver and setting
  `AI_PROVIDER`; the route, its validation and its error mapping do not change.
  The one driver in this build is `openai-compatible`, which covers OpenAI,
  Groq, Together, Ollama and any compatible gateway.
- **Context is server-built and caller-scoped.** `context: "none" | "feed" |
  "profile"`. `feed` sends the caller's own profile block plus the posts already
  visible in their following feed; `profile` sends only their own profile;
  `none` sends only their own words. The subject is always `req.user.id`:
  `services/aiContext.js` takes a `subjectId` the route fills from the
  authenticated user, and no body or query field can name a user. The feed
  context applies the same three conditions as `GET /feed/following`: deleted
  posts excluded, blocks applied in both directions, and the author's
  post-visibility setting honoured, so a friends-only post is absent for a
  non-friend.
- **Bounded.** At most 12 posts by default (25 maximum) and 6000 characters,
  each post clipped to 280, so a large feed does not become a large bill.
- **Failures are reported, never faked.** No key: 503 `AI_NOT_CONFIGURED`. Bad
  gateway: 502 `AI_UPSTREAM_UNREACHABLE`. Rejected: 502 `AI_UPSTREAM_ERROR`.
  Timeout: 502 `AI_UPSTREAM_TIMEOUT`. Empty completion: 502 `AI_EMPTY_RESPONSE`.
  A failed call never returns an invented answer.
- **Proof.** `test/ai.mjs` runs its own server and a stub provider, then reads
  what was actually sent to the model: it asserts the caller's visible post is
  present, a friends-only post from a followed account is absent, a request that
  names another user id does not change whose context is built, a block removes
  the post, and an unreachable provider produces 502 with no reply.
