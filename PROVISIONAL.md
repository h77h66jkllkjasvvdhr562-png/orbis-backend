# Orbis backend - provisional routes for the twelve table-only features

Status: **PROVISIONAL**. The Flask file `social_suite.py` was cut inside
`POST /messages/<username>`, so it shows the tables for these features but no
route bodies. This document designs them from two sources:

1. **The tables in the file are the data contract.** Column names, defaults and
   status vocabularies are taken from `CREATE TABLE` statements as written
   (including `group_members.status IN ('active','pending','banned')`,
   `space_participants.role`, `live_comments`, `channel_updates`,
   `event_rsvps.status`, `listings.sold`, `pages.action_button`,
   `page_views.day`, `dating_likes(from_id,to_id)`, `cart(user_id,product_id,qty)`,
   `orders.total`, `guide_items`, `places(lat,lng)`).
2. **`feature_priorities.md` is the behaviour spec of record.** One prose line per
   feature, in the user's own words, in Egyptian Arabic.

Every route below is marked PROVISIONAL in `CONTRACT.md` with the one line that
would most likely change if the rest of the file arrives.

## Rules that apply to all twelve

| Rule | Decision |
| --- | --- |
| Auth | Same model as the rest of the API: `Authorization: Bearer <accessToken>` via `requireAuth` on writes and on anything private; `optionalAuth` on public reads so `isFollowing` / `myRsvp` can be filled. |
| IDs | **TEXT UUIDs**, like every existing table, not the file's `INTEGER AUTOINCREMENT`. The file's column *names* and *semantics* are kept. Divergence, deliberate: one id convention across the API. |
| Blocks | Every read and write applies the existing block rules: a blocked user cannot see, join, follow, like, message or order from the blocker, and the reverse. |
| Visibility | Public entities are readable signed-out. Private groups, pages' insights, channels' posting and cart/orders are owner or member only. |
| Posts in a container | `posts` in the file already carries `group_id`, `community_id`, `page_id`, `place_id`, `lat`, `lng`, so no new tables are invented: a group/page/community feed is `posts` filtered by that column, with the same shape as `GET /feed`. |
| Money | No route in this build moves money. `listings` and `products` are prices on a record; payment happens off-platform. `price`/`total` stay `REAL` as the file has them, but totals are computed in integer cents in JS and rounded once, never by float accumulation. |
| Notifications | Where a person needs to know (join approved, page follower, event invite, match, order placed, channel update), the existing notification service writes a row and the existing `GET /notifications` returns it. No new notification transport. |
| Deletes | Soft delete where the app may still hold a reference (posts), hard delete for join rows and cart lines. |
| Media | Live media reuses `POST /media` and `media_url` columns. No streaming transport in this build. |

---

## 1. Groups - PROVISIONAL

Tables: `groups_(name, description, admin_id, is_private, created_at)`, `group_members(group_id, user_id, status)`.

Behaviour (priority list): people join groups to find others with the same hobby, work or area; groups are called one of the strongest features.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/groups` | bearer | `{group}` - creator becomes `admin_id` and an `active` member |
| GET | `/groups?q=&mine=1&cursor=` | optional | `{items[], nextCursor}` - public groups plus any private group the caller belongs to; each item carries `memberCount`, `myStatus`, `myRole` |
| GET | `/groups/:id` | optional | `{group}` or 404 when private and the caller is not a member |
| PATCH | `/groups/:id` | admin | `{group}` - `name`, `description`, `isPrivate` |
| DELETE | `/groups/:id` | admin | `{deleted:true}` |
| POST | `/groups/:id/join` | bearer | `{status:'active'}` on a public group, `{status:'pending'}` on a private one |
| POST | `/groups/:id/leave` | bearer | `{status:'left'}`; the admin cannot leave, they must transfer or delete |
| GET | `/groups/:id/members?status=&cursor=` | member | `{items[], nextCursor}` |
| POST | `/groups/:id/members/:userId/approve` | admin | `{status:'active'}` - a `pending` row becomes `active` |
| POST | `/groups/:id/members/:userId/ban` | admin | `{status:'banned'}`; a banned row is refused on re-join |
| DELETE | `/groups/:id/members/:userId/ban` | admin | `{status:'active'}` |
| GET | `/groups/:id/posts?cursor=` | member if private | `{items[], nextCursor}` - feed shape |
| POST | `/groups/:id/posts` | active member | `{post}` with `groupId` set |

Decisions:
- `banned` is terminal until an admin unbans; a banned user's `join` returns 403, not a silent pending row. The file's status vocabulary implies this; it does not say it.
- Admin is a single `admin_id` (as the file has it), not a roles table. Moderators are out of scope until the file says otherwise.
- Private group content is invisible to non-members at the query level, not filtered after fetch.
- What the missing file might have said differently: group posts may have had their own table and their own pagination/ordering rules; membership approval may have been automatic for public groups only (ours is), or the admin may have been a `role` on `group_members` rather than a column on `groups_`.

## 2. Pages - PROVISIONAL

Tables: `pages(owner_id, name, category, action_button, is_verified)`, `page_follows(page_id, user_id)`, `page_views(page_id, day, count)`.

Behaviour: pages are for businesses, shops, celebrities and institutions.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/pages` | bearer | `{page}` - owner set to the caller |
| GET | `/pages?q=&category=&cursor=` | optional | `{items[], nextCursor}` with `followerCount`, `isFollowing` |
| GET | `/pages/:id` | optional | `{page}` with `followerCount`, `isFollowing`; increments today's `page_views` row when the viewer is not the owner |
| PATCH | `/pages/:id` | owner | `{page}` - `name`, `category`, `actionButton` |
| DELETE | `/pages/:id` | owner | `{deleted:true}` |
| POST | `/pages/:id/follow` | bearer | `{following:true, followerCount}` + notification to the owner |
| DELETE | `/pages/:id/follow` | bearer | `{following:false, followerCount}` |
| GET | `/pages/:id/posts?cursor=` | optional | `{items[], nextCursor}` - `posts.page_id` |
| POST | `/pages/:id/posts` | owner | `{post}` with `pageId` set - only the page can post as itself |
| GET | `/pages/:id/insights?days=30` | owner | `{followers, views:[{day,count}], posts}` |

Decisions:
- `page_views` is an **aggregate counter per day**, never a per-user record: the endpoint cannot tell an owner who viewed, because the table cannot and should not. Repeat views by the same person on the same day count once per request; no fingerprinting.
- `is_verified` is read-only in the API: nothing in the build can set it, so no route exposes it for writing. It is returned so the app can draw a badge.
- `action_button` is a label the app renders ("Contact", "Shop", "Book"); the API stores and returns it and does not wire behaviour to it.
- What the missing file might have said differently: views may have been counted per user with dedupe, and `action_button` may have driven a deep link or a message thread.

## 3. Marketplace - PROVISIONAL

Tables: `listings(seller_id, title, price, city, condition, sold)`.

Behaviour: selling and buying used goods, with ads shown by your area.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/listings` | bearer | `{listing}` |
| GET | `/listings?q=&city=&minPrice=&maxPrice=&condition=&sold=&cursor=` | optional | `{items[], nextCursor}` newest first, default `sold=0` |
| GET | `/listings/:id` | optional | `{listing}` with seller summary |
| PATCH | `/listings/:id` | seller | `{listing}` - `title`, `price`, `city`, `condition` |
| POST | `/listings/:id/sold` | seller | `{listing}` with `sold:1` |
| DELETE | `/listings/:id` | seller | `{deleted:true}` |

Decisions:
- `city` is the area filter the priority line asks for ("بيعرض الإعلانات حسب مكانك"). No radius search: the file has no lat/lng on `listings`, so a coordinate search would be invented. Free-text `q` covers the rest.
- Contact is the existing DM route: the listing response carries the seller's id and username and nothing else. No phone numbers in the API.
- `condition` accepts the file's default `used` plus `new`, `like_new`, `refurbished`; unknown values are rejected rather than stored.
- Marking sold is idempotent and notifies nobody; a sold listing stays readable.
- What the missing file might have said differently: listings may have had images (a `media` join), a category, a lat/lng for radius search, and a reserved/pending state.

## 4. Events - PROVISIONAL

Tables: `events(title, host_id, event_time, location, is_online)`, `event_rsvps(event_id, user_id, status)`.

Behaviour: organise occasions, invite people, see who is coming.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/events` | bearer | `{event}` |
| GET | `/events?upcoming=1&mine=1&cursor=` | optional | `{items[], nextCursor}` with `goingCount`, `myRsvp` |
| GET | `/events/:id` | optional | `{event}` with counts per status and `myRsvp` |
| PATCH | `/events/:id` | host | `{event}` |
| DELETE | `/events/:id` | host | `{deleted:true}` |
| POST | `/events/:id/rsvp` | bearer | `{myRsvp:'going'|'interested'|'declined', counts}` |
| DELETE | `/events/:id/rsvp` | bearer | `{myRsvp:null, counts}` |
| GET | `/events/:id/attendees?status=` | optional | `{items[], nextCursor}` |

Decisions:
- Status vocabulary fixed to `going` / `interested` / `declined`; the file leaves `status` free text, so the API validates it instead of accepting anything.
- `event_time` is stored ISO-8601 UTC (the column is TEXT); the response also returns the host's timezone-naive local string it was given, so the app does not re-derive it.
- `is_online` and `location` are both kept: `location` holds "online" or a place name, and `is_online` is the flag the app switches on.
- Inviting is not a separate table in the file, so an invite is a notification to a user id (`POST /events/:id/invite` would need a table). **Not implemented**: inviting people by push is out of scope until the file shows how invites were stored. RSVP is open to anyone who can see the event.
- What the missing file might have said differently: invites, capacity limits, and a private/invite-only flag.

## 5. Watch and Live - PROVISIONAL

Tables: `lives(host_id, title, status, started_at, ended_at)`, `live_guests(live_id, user_id)`, `live_comments(live_id, user_id, text, created_at)`. Watch has **no table** in the file.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| GET | `/watch?cursor=` | optional | `{items[], nextCursor}` - `posts` with `kind='video'` (and `kind='article'` for long reads), newest first, carrying `series` |
| POST | `/lives` | bearer | `{live}` - status `live`, `startedAt` now |
| GET | `/lives?status=live&cursor=` | optional | `{items[], nextCursor}` with `host`, `guestCount`, `commentCount` |
| GET | `/lives/:id` | optional | `{live}` with guests and the newest comments |
| POST | `/lives/:id/end` | host | `{live}` with `status:'ended'`, `endedAt` |
| POST | `/lives/:id/guests/:userId` | host | `{guests[]}` - adds a `live_guests` row + notification |
| DELETE | `/lives/:id/guests/:userId` | host | `{guests[]}` |
| GET | `/lives/:id/comments?after=&cursor=` | optional | `{items[], nextCursor}` - `after` returns comments newer than an id, for polling |
| POST | `/lives/:id/comments` | bearer | `{comment}` - refused once the live has ended |

Decisions:
- **No streaming transport.** The build carries the live's metadata, roster and comments; the video transport (RTMP/WebRTC/HLS) is the app's and the host's infrastructure, not this API. Stated plainly rather than implied.
- Watch is a view over existing `posts` rows with `kind='video'|'article'`; the file has no watch table, so inventing one would be inventing a data contract.
- Comments are polled with `after`; no websocket in this build.
- A live that has ended stays readable (metadata + comments), and its `end` is idempotent.
- What the missing file might have said differently: a `viewers` count, a media URL for the stream, or an RTMP key per live.

## 6. Spaces - PROVISIONAL

Tables: `spaces(title, host_id, status, scheduled_for, created_at)`, `space_participants(space_id, user_id, role)`.

Behaviour: voice rooms for discussion, X-style.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/spaces` | bearer | `{space}` - `status:'live'` now, or `'scheduled'` with `scheduledFor` |
| GET | `/spaces?status=&cursor=` | optional | `{items[], nextCursor}` with `host`, `listenerCount`, `speakerCount` |
| GET | `/spaces/:id` | optional | `{space}` with participants grouped by role |
| POST | `/spaces/:id/join` | bearer | `{role:'listener'}` - open to anyone who can see the space |
| POST | `/spaces/:id/leave` | bearer | `{left:true}` |
| PATCH | `/spaces/:id/participants/:userId` | host | `{role}` - promote to `speaker` or demote to `listener` |
| POST | `/spaces/:id/end` | host | `{space}` with `status:'ended'` |

Decisions:
- Role change is the host's alone; nobody self-promotes to speaker. The file's `role` column implies host control, it does not say who.
- No audio transport, same as Live: roster and roles only.
- A scheduled space that reaches its time is not flipped to `live` by a background job (there is no scheduler in this build); the host posts `/spaces/:id/start`... **not implemented**: starting is `PATCH` of status by the host in the missing file's shape, so for now a scheduled space is ended or left scheduled. Flagged rather than silently faked.
- What the missing file might have said differently: a start/stop pair, a recording URL, raise-hand requests.

## 7. Communities - PROVISIONAL

Tables: `communities(name, owner_id)`, `community_members(community_id, user_id, role)`.

Behaviour: groups around specific topics, X-style, open membership.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/communities` | bearer | `{community}` - owner + `role:'moderator'` |
| GET | `/communities?q=&cursor=` | optional | `{items[], nextCursor}` with `memberCount`, `myRole` |
| GET | `/communities/:id` | optional | `{community}` |
| POST | `/communities/:id/join` | bearer | `{role:'member'}` - open, no approval |
| DELETE | `/communities/:id/join` | bearer | `{left:true}` |
| GET | `/communities/:id/members?cursor=` | optional | `{items[], nextCursor}` |
| PATCH | `/communities/:id/members/:userId` | moderator | `{role}` - `moderator` / `member` |
| GET | `/communities/:id/posts?cursor=` | optional | `{items[], nextCursor}` - `posts.community_id` |
| POST | `/communities/:id/posts` | member | `{post}` with `communityId` set |

Decisions:
- Communities differ from groups in exactly two ways: membership is open (no `pending`, no `banned` — the file has no status column on `community_members`, only `role`), and moderation is a role, not a single admin. Both share `posts`.
- No ban in communities because the file has nowhere to store one; a blocked user is excluded by the global block rule instead. Saying this rather than adding a column.
- What the missing file might have said differently: a description/banner, a join request queue, per-community rules.

## 8. Channels - PROVISIONAL

Tables: `channels(owner_id, name)`, `channel_subs(channel_id, user_id)`, `channel_updates(channel_id, text, created_at)`.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/channels` | bearer | `{channel}` |
| GET | `/channels?mine=1&cursor=` | optional | `{items[], nextCursor}` with `subscriberCount`, `isSubscribed` |
| GET | `/channels/:id` | optional | `{channel}` |
| PATCH | `/channels/:id` | owner | `{channel}` - `name` |
| DELETE | `/channels/:id` | owner | `{deleted:true}` |
| POST | `/channels/:id/subscribe` | bearer | `{subscribed:true, subscriberCount}` |
| DELETE | `/channels/:id/subscribe` | bearer | `{subscribed:false, subscriberCount}` |
| GET | `/channels/:id/updates?cursor=` | subscriber or public channel | `{items[], nextCursor}` newest first |
| POST | `/channels/:id/updates` | owner | `{update}` - notifies subscribers |

Decisions:
- One-way broadcast: only the owner writes updates, subscribers read. That is what the three tables describe and nothing more.
- Updates are plain text (the column is `text`); no media on an update because there is no column for it.
- Subscribers get one notification per update, honouring the existing `notif_mute_all` setting.
- What the missing file might have said differently: media on updates, a pinned update, an approval-to-post model with several authors.

## 9. Guides - PROVISIONAL

Tables: `guides(owner_id, title)`, `guide_items(guide_id, post_id)`.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/guides` | bearer | `{guide}` |
| GET | `/guides?mine=1&cursor=` | optional | `{items[], nextCursor}` with `itemCount`, owner |
| GET | `/guides/:id` | optional | `{guide, items:[post...]}` - items are posts, in the order they were added |
| PATCH | `/guides/:id` | owner | `{guide}` - `title` |
| POST | `/guides/:id/items` | owner | `{items[]}` - body `{postId}`, idempotent |
| DELETE | `/guides/:id/items/:postId` | owner | `{items[]}` |
| DELETE | `/guides/:id` | owner | `{deleted:true}` |

Decisions:
- Order is insertion order (`rowid`), because the file has no position column. Reordering is not offered rather than faked.
- A guide can only include posts the owner can see; adding someone else's private post is refused.
- What the missing file might have said differently: an explicit `position`, a description, a cover image.

## 10. Places - PROVISIONAL

Tables: `places(name, category, lat, lng)`.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/places` | bearer | `{place}` |
| GET | `/places?q=&category=&near=lat,lng&radiusKm=&cursor=` | optional | `{items[], nextCursor}`, each with `distanceKm` when `near` is given |
| GET | `/places/:id` | optional | `{place}` with the newest posts that carry `place_id` |

Decisions:
- Distance is computed in SQL with the haversine formula over `lat`/`lng`, ordered nearest first when `near` is supplied. No geocoding service, no reverse lookup: the app sends coordinates.
- `posts.place_id` already exists in the file, so a place page is a join, not a new table.
- `category` default is the file's `restaurant`; accepted values are validated against a short list and stored lowercased.
- What the missing file might have said differently: address lines, opening hours, an external place id from Google.

## 11. Dating - PROVISIONAL

Tables: `dating_likes(from_id, to_id)`.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/dating/likes/:userId` | bearer | `{liked:true, match:bool}` - `match:true` when the like is mutual |
| DELETE | `/dating/likes/:userId` | bearer | `{liked:false}` |
| GET | `/dating/likes/received?cursor=` | bearer | `{items[]}` - only people who liked you **and** you liked back |
| GET | `/dating/matches?cursor=` | bearer | `{items[]}` - mutual likes, newest first |

Decisions:
- Privacy first: an incoming like is invisible unless it is mutual. The table alone would allow showing who liked you; this build does not, and says so.
- No profile, bio, photo or preference fields: the file has none, and inventing them would be inventing a data contract. Matching is a like ledger.
- Blocking and the existing privacy settings apply: you cannot like someone who blocked you, and a block removes the match from both lists.
- What the missing file might have said differently: a dating profile table, swiping with a pass/skip record, distance and age filters.

## 12. Shopping - PROVISIONAL

Tables: `products(seller_id, name, price, stock)`, `cart(user_id, product_id, qty)`, `orders(user_id, total, created_at)`.

| Method | Path | Auth | Returns |
| --- | --- | --- | --- |
| POST | `/products` | bearer | `{product}` |
| GET | `/products?q=&seller=&cursor=` | optional | `{items[], nextCursor}` with `inStock` |
| GET | `/products/:id` | optional | `{product}` with seller summary |
| PATCH | `/products/:id` | seller | `{product}` - `name`, `price`, `stock` |
| DELETE | `/products/:id` | seller | `{deleted:true}` |
| GET | `/cart` | bearer | `{items:[{productId, qty, unitPrice, lineTotal}], total, currency:'EGP'}` |
| POST | `/cart/items` | bearer | `{cart}` - body `{productId, qty}`, adds or increments |
| PATCH | `/cart/items/:productId` | bearer | `{cart}` - body `{qty}`, `0` removes |
| DELETE | `/cart/items/:productId` | bearer | `{cart}` |
| POST | `/orders` | bearer | `{order}` - turns the cart into an order, in one transaction |
| GET | `/orders` | bearer | `{items[], nextCursor}` |
| GET | `/orders/:id` | buyer | `{order}` with lines |

Decisions:
- **`order_items` is added** (`order_id, product_id, qty, unit_price`). The file stores only `orders.total`, so an order with no lines could not say what was bought or what price was charged. This is the one table this design adds, and it is additive: the file's `orders` columns are unchanged.
- **No payment.** `POST /orders` records the order, decrements stock and clears the cart; it charges nothing. Stock is decremented with a conditional `UPDATE ... WHERE stock >= qty` inside a transaction, so a concurrent order cannot oversell. If any line fails, the whole order rolls back.
- Price is read from `products` at order time and snapshotted on the line, so a later price change does not rewrite history.
- `orders` has no status column, so there is no status route. An order is placed; fulfilment is out of scope and flagged.
- What the missing file might have said differently: order status, shipping address, a payment intent, per-seller orders (ours is one order per buyer across sellers).

---

## Build order

1. **Groups, Pages, Marketplace** (P1 in the priority list: the user ranked groups and pages and Marketplace as Facebook's strongest features).
2. Events, Watch and Live, Shopping.
3. Spaces, Communities, Channels.
4. Guides, Places, Dating.

Each lands with e2e checks in the same file as the rest of the suite, and `CONTRACT.md` gets its route line marked PROVISIONAL with the note above.
