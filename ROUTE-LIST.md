# Orbis API route list

Generated from the route files themselves on 2026-12-19, not from API.md.
190 routes, across 30 route files, all mounted in `src/app.js`.

`auth` column: `token` = requires a Bearer access token, `optional` = works signed out but returns more signed in, `public` = no auth.

## Every route

| Method | Path | auth | Source |
| --- | --- | --- | --- |
| GET | `/` | public | health.js |
| POST | `/ai/chat` | token | ai.js |
| GET | `/ai/status` | public | ai.js |
| POST | `/auth/login` | public | auth.js |
| POST | `/auth/logout` | token | auth.js |
| GET | `/auth/me` | token | auth.js |
| PATCH | `/auth/password` | token | auth.js |
| POST | `/auth/refresh` | public | auth.js |
| POST | `/auth/register` | public | auth.js |
| GET | `/blocks` | token | blocks.js |
| GET | `/cart` | token | shop.js |
| POST | `/cart/items` | token | shop.js |
| DELETE | `/cart/items/:productId` | token | shop.js |
| PATCH | `/cart/items/:productId` | token | shop.js |
| GET | `/channels` | optional | channels.js |
| POST | `/channels` | token | channels.js |
| DELETE | `/channels/:id` | token | channels.js |
| GET | `/channels/:id` | optional | channels.js |
| PATCH | `/channels/:id` | token | channels.js |
| POST | `/channels/:id/subscribe` | token | channels.js |
| POST | `/channels/:id/unsubscribe` | token | channels.js |
| GET | `/channels/:id/updates` | optional | channels.js |
| POST | `/channels/:id/updates` | token | channels.js |
| POST | `/close-friends/:username` | token | discovery.js |
| DELETE | `/comments/:id` | token | posts.js |
| DELETE | `/comments/:id/like` | token | posts.js |
| POST | `/comments/:id/like` | token | posts.js |
| GET | `/communities` | optional | communities.js |
| POST | `/communities` | token | communities.js |
| DELETE | `/communities/:id` | token | communities.js |
| GET | `/communities/:id` | optional | communities.js |
| PATCH | `/communities/:id` | token | communities.js |
| GET | `/communities/:id/delete-impact` | token | communities.js |
| POST | `/communities/:id/join` | token | communities.js |
| POST | `/communities/:id/leave` | token | communities.js |
| PATCH | `/communities/:id/members/:userId` | token | communities.js |
| GET | `/communities/:id/posts` | optional | communities.js |
| GET | `/dating/candidates` | token | dating.js |
| GET | `/dating/likes` | token | dating.js |
| DELETE | `/dating/likes/:userId` | token | dating.js |
| POST | `/dating/likes/:userId` | token | dating.js |
| GET | `/dating/matches` | token | dating.js |
| GET | `/dating/profile` | token | dating.js |
| PATCH | `/dating/profile` | token | dating.js |
| GET | `/events` | optional | events.js |
| POST | `/events` | token | events.js |
| DELETE | `/events/:id` | token | events.js |
| GET | `/events/:id` | optional | events.js |
| PATCH | `/events/:id` | token | events.js |
| GET | `/events/:id/attendees` | optional | events.js |
| DELETE | `/events/:id/rsvp` | token | events.js |
| POST | `/events/:id/rsvp` | token | events.js |
| GET | `/explore` | token | feeds.js |
| GET | `/feed` | token | posts.js |
| GET | `/feed/following` | token | feeds.js |
| GET | `/feed/for-you` | token | feeds.js |
| GET | `/friends` | token | friends.js |
| DELETE | `/friends/:userId` | token | friends.js |
| GET | `/friends/requests` | token | friends.js |
| POST | `/friends/requests` | token | friends.js |
| DELETE | `/friends/requests/:id` | token | friends.js |
| POST | `/friends/requests/:id/accept` | token | friends.js |
| POST | `/friends/requests/:id/decline` | token | friends.js |
| GET | `/groups` | optional | groups.js |
| POST | `/groups` | token | groups.js |
| DELETE | `/groups/:id` | token | groups.js |
| GET | `/groups/:id` | optional | groups.js |
| PATCH | `/groups/:id` | token | groups.js |
| GET | `/groups/:id/delete-impact` | token | groups.js |
| POST | `/groups/:id/join` | token | groups.js |
| POST | `/groups/:id/leave` | token | groups.js |
| GET | `/groups/:id/members` | token | groups.js |
| POST | `/groups/:id/members/:userId/approve` | token | groups.js |
| DELETE | `/groups/:id/members/:userId/ban` | token | groups.js |
| POST | `/groups/:id/members/:userId/ban` | token | groups.js |
| GET | `/groups/:id/posts` | optional | groups.js |
| POST | `/groups/:id/posts` | token | groups.js |
| GET | `/guides` | optional | guides.js |
| POST | `/guides` | token | guides.js |
| DELETE | `/guides/:id` | token | guides.js |
| GET | `/guides/:id` | optional | guides.js |
| PATCH | `/guides/:id` | token | guides.js |
| POST | `/guides/:id/items` | token | guides.js |
| DELETE | `/guides/:id/items/:postId` | token | guides.js |
| GET | `/health` | public | health.js |
| GET | `/listings` | optional | marketplace.js |
| POST | `/listings` | token | marketplace.js |
| DELETE | `/listings/:id` | token | marketplace.js |
| GET | `/listings/:id` | optional | marketplace.js |
| PATCH | `/listings/:id` | token | marketplace.js |
| POST | `/listings/:id/sold` | token | marketplace.js |
| POST | `/lists` | token | lists.js |
| GET | `/lists/:id/feed` | token | lists.js |
| POST | `/lists/:id/members/:username` | token | lists.js |
| GET | `/lives` | optional | live.js |
| POST | `/lives` | token | live.js |
| GET | `/lives/:id` | optional | live.js |
| GET | `/lives/:id/comments` | optional | live.js |
| POST | `/lives/:id/comments` | token | live.js |
| POST | `/lives/:id/end` | token | live.js |
| DELETE | `/lives/:id/guests/:userId` | token | live.js |
| POST | `/lives/:id/guests/:userId` | token | live.js |
| DELETE | `/me` | token | account.js |
| GET | `/me/bookmarks` | token | posts.js |
| GET | `/me/impact` | token | account.js |
| GET | `/media` | token | media.js |
| POST | `/media` | token | media.js |
| DELETE | `/media/:id` | token | media.js |
| GET | `/media/faces` | public | media.js |
| POST | `/messages` | token | messages.js |
| GET | `/messages/:userId` | token | messages.js |
| GET | `/notes` | token | notes.js |
| POST | `/notes` | token | notes.js |
| GET | `/notifications` | token | notifications.js |
| POST | `/notifications/:id/read` | token | notifications.js |
| POST | `/notifications/read-all` | token | notifications.js |
| GET | `/orders` | token | shop.js |
| POST | `/orders` | token | shop.js |
| GET | `/orders/:id` | token | shop.js |
| GET | `/pages` | optional | pages.js |
| POST | `/pages` | token | pages.js |
| DELETE | `/pages/:id` | token | pages.js |
| GET | `/pages/:id` | optional | pages.js |
| PATCH | `/pages/:id` | token | pages.js |
| GET | `/pages/:id/delete-impact` | token | pages.js |
| DELETE | `/pages/:id/follow` | token | pages.js |
| POST | `/pages/:id/follow` | token | pages.js |
| GET | `/pages/:id/insights` | token | pages.js |
| GET | `/pages/:id/posts` | optional | pages.js |
| POST | `/pages/:id/posts` | token | pages.js |
| GET | `/people/suggestions` | token | discovery.js |
| GET | `/places` | optional | places.js |
| POST | `/places` | token | places.js |
| DELETE | `/places/:id` | token | places.js |
| GET | `/places/:id` | public | places.js |
| PATCH | `/places/:id` | token | places.js |
| POST | `/posts` | token | posts.js |
| DELETE | `/posts/:id` | token | posts.js |
| GET | `/posts/:id` | token | posts.js |
| POST | `/posts/:id/bookmark` | token | posts.js |
| POST | `/posts/:id/coauthor-response` | token | posts.js |
| GET | `/posts/:id/comments` | token | posts.js |
| POST | `/posts/:id/comments` | token | posts.js |
| DELETE | `/posts/:id/like` | token | posts.js |
| POST | `/posts/:id/like` | token | posts.js |
| GET | `/posts/:id/likes` | token | posts.js |
| POST | `/posts/:id/repost` | token | posts.js |
| GET | `/posts/audience` | token | posts.js |
| GET | `/products` | optional | shop.js |
| POST | `/products` | token | shop.js |
| DELETE | `/products/:id` | token | shop.js |
| GET | `/products/:id` | optional | shop.js |
| PATCH | `/products/:id` | token | shop.js |
| GET | `/reels` | token | posts.js |
| GET | `/search` | token | search.js |
| GET | `/spaces` | optional | spaces.js |
| POST | `/spaces` | token | spaces.js |
| GET | `/spaces/:id` | optional | spaces.js |
| POST | `/spaces/:id/end` | token | spaces.js |
| POST | `/spaces/:id/join` | token | spaces.js |
| POST | `/spaces/:id/leave` | token | spaces.js |
| PATCH | `/spaces/:id/participants/:userId` | token | spaces.js |
| GET | `/stories` | token | stories.js |
| POST | `/stories` | token | stories.js |
| POST | `/stories/:id/view` | token | stories.js |
| GET | `/stories/:id/viewers` | token | stories.js |
| GET | `/trending` | optional | feeds.js |
| POST | `/trends/kill` | public | trends.js |
| GET | `/trends/log` | public | trends.js |
| GET | `/trends/refusals` | public | trends.js |
| POST | `/trends/reports` | public | trends.js |
| POST | `/trends/run` | public | trends.js |
| GET | `/trends/status` | public | trends.js |
| GET | `/users/:id` | token | users.js |
| PATCH | `/users/:id` | token | users.js |
| DELETE | `/users/:id/block` | token | users.js |
| POST | `/users/:id/block` | token | users.js |
| DELETE | `/users/:id/follow` | token | users.js |
| POST | `/users/:id/follow` | token | users.js |
| GET | `/users/:id/followers` | token | users.js |
| GET | `/users/:id/following` | token | users.js |
| GET | `/users/:id/posts` | token | users.js |
| GET | `/users/:username/mentions` | token | users.js |
| GET | `/users/by-username/:username` | token | users.js |
| GET | `/users/me/mentions` | token | users.js |
| GET | `/users/me/settings` | token | users.js |
| PATCH | `/users/me/settings` | token | users.js |
| PATCH | `/users/me/settings/notifications` | token | users.js |
| GET | `/users/search` | token | users.js |
| GET | `/watch` | optional | live.js |

## Gaps the app will hit, and what exists instead

These are places where the obvious route name does not exist. Nothing was renamed: this is what the server serves today, and the app should be written against the right-hand column.

| The app might expect | What exists |
| --- | --- |
| `GET /posts/:id/likes` (who liked this) | **nothing** — only `POST /posts/:id/like` and `DELETE /posts/:id/like`. There is no endpoint that lists a post's likers. |
| `POST /notifications/read` (mark all) | `POST /notifications/read-all`, and `POST /notifications/:id/read` for one |
| `GET /stories/:id` (one story) | `GET /stories` returns the active stories grouped by author |
| `DELETE /stories/:id` | **nothing** — a story expires, it is not deleted through the API |
| `GET /users/:id/posts` | exists, as `GET /users/:id/posts` |

## Shapes for the routes the app needs first

Each block below is API.md's own section for that route, copied verbatim, so the document and the route list cannot disagree about a path without the docs gate failing the build.

### POST /auth/register

auth: public | source: auth.js

No auth. Rate limited.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `email` | string | one of email/phone | valid email, stored lowercase |
| `phone` | string | one of email/phone | international format, e.g. `+201234567890` |
| `password` | string | yes | 8-72 characters |
| `username` | string | no | 3-30 chars, `a-z A-Z 0-9 . _`; generated from email/phone when omitted |
| `displayName` | string | no | 1-60 chars, defaults to the username |

```json
{ "email": "ahmed@orbis.test", "password": "Str0ngPassw0rd!", "displayName": "Ahmed" }
```

`201`:

```json
{
  "user": { "id": "68987274-409c-4841-a030-3a1d5560e872", "username": "ahmed", "displayName": "Ahmed", "bio": "", "avatarUrl": null, "email": "ahmed@orbis.test", "createdAt": "2026-12-16T16:28:37.858Z" },
  "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refreshToken": "rv7I5-KNlh3pFpGQCZqvqjOzLVZYor1onrvzxj3qP1KHjW7DEt6gCIg_2oIoEFaF",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "refreshExpiresAt": "2027-01-15T16:28:37.858Z"
}
```

Errors: `409 EMAIL_TAKEN` / `PHONE_TAKEN` / `USERNAME_TAKEN`, `400 VALIDATION_ERROR`.

### POST /auth/login

auth: public | source: auth.js

No auth. Rate limited. Send one identifier field: `identifier` (auto-detected email / phone / username), or explicitly `email`, `phone` or `username`.

```json
{ "identifier": "ahmed@orbis.test", "password": "Str0ngPassw0rd!" }
```

`200`: same body as register. Errors: `401 INVALID_CREDENTIALS` (same response whether the account exists or the password is wrong).

### POST /auth/refresh

auth: public | source: auth.js

No auth (the refresh token is the credential). Rate limited. Rotates the pair.

```json
{ "refreshToken": "rv7I5-KNlh3pFpGQCZqvqjOzLVZYor1onrvzxj3qP1KHjW7DEt6gCIg_2oIoEFaF" }
```

`200`:

```json
{ "user": { "id": "...", "username": "ahmed", "displayName": "Ahmed", "bio": "", "avatarUrl": null, "email": "ahmed@orbis.test", "createdAt": "..." },
  "accessToken": "eyJ...", "refreshToken": "NEW-TOKEN", "tokenType": "Bearer", "expiresIn": 900 }
```

The old refresh token stops working immediately. Replaying it returns `401 REFRESH_TOKEN_REUSED` **and revokes every session in that login family** (a stolen token being replayed looks exactly like this).

### POST /auth/logout

auth: token | source: auth.js

Auth required.

```json
{ "refreshToken": "rv7I5-...", "allDevices": false }
```

- With `refreshToken`: revokes that one session → `{ "loggedOut": true, "scope": "this_device", "revokedSessions": 1 }`
- Without `refreshToken`, or `allDevices: true`: revokes every session of the user → `{ "loggedOut": true, "scope": "all_devices", "revokedSessions": 3 }`

The access token itself stays valid until it expires (15 min); the client should delete it.

### GET /auth/me

auth: token | source: auth.js

Auth required. Returns the account plus its settings, so the settings screen can render from one call.

```json
{
  "user": { "id": "68987274-...", "username": "ahmed", "displayName": "Ahmed", "bio": "Testing Orbis with curl.", "avatarUrl": null, "email": "ahmed@orbis.test", "createdAt": "2026-12-16T16:28:37.858Z", "postCount": 0, "followerCount": 0, "followingCount": 1, "friendCount": 0, "isMe": true },
  "settings": { "postVisibility": "public", "friendRequestPolicy": "everyone", "messagePolicy": "everyone" },
  "notificationPreferences": { "friendRequest": true, "like": true, "comment": true, "muteAll": false }
}
```

### GET /feed/following

auth: token | source: feeds.js

Alias of `GET /feed?scope=following`, same envelope, for clients written against the platform spec's path.

### GET /feed/for-you

auth: token | source: feeds.js

Auth required. The ranked feed. Unlike the Flask prototype this contract came from, **there is no kind filter**: posts, reels, videos and articles are ranked together.

Scoring, exactly as implemented:

```
engagement = likes + 2*reposts + 1.5*replies + 0.05*views
freshness  = exp(-ageHours / 48)
relation   = 2.0 close friend | 1.5 followed | 0.5 own post | 1.0 otherwise
score      = (1 + engagement) * freshness * relation
```

Candidates are the newest 300 top-level posts; the page is taken from the ranked list. Counts are grouped aggregates joined once to the candidate query, so a feed load costs a fixed handful of statements, never one query per post.

| Query | Default | Notes |
| --- | --- | --- |
| `limit` | 20 | max 50 |
| `cursor` | - | opaque `nextCursor` (offset based, because the order is by score) |

```json
{
  "scope": "for-you",
  "ranking": {
    "order": "score_desc",
    "scoring": "score = (1 + engagement) * freshness * relation, where engagement = likes + 2*reposts + 1.5*replies + 0.05*views, freshness = exp(-ageHours/48), relation = 2.0 close friend, 1.5 followed, 0.5 own, 1.0 otherwise",
    "candidateWindow": "newest 300 top-level posts",
    "kinds": ["post", "reel", "video", "article"],
    "counts": "likes, reposts, replies and views are computed with grouped aggregates joined once to the candidate set, not with a query per post",
    "reasonCodes": ["own_post", "close_friend_post", "followed_author", "popular", "recent"]
  },
  "total": 240,
  "items": [
    {
      "id": "...",
      "kind": "reel",
      "...": "...",
      "reason": {
        "code": "close_friend_post",
        "label": "From Kate Spec, a close friend",
        "detail": "score 6 = (1 + 2 engagement) × 1 freshness × 2 relation"
      }
    }
  ],
  "nextCursor": null
}
```

`reason.detail` always shows the real arithmetic, so the label can never be prettier than the score.

### GET /explore

auth: token | source: feeds.js

Auth required. Interest based: the tags on posts you liked, then recent posts carrying them. With no likes yet it falls back to the most liked posts, so a new account is never shown an empty screen.

```json
{
  "basis": "interests",
  "basisDetail": "Tags taken from posts you liked: #cairo, #city",
  "interestTags": ["cairo", "city"],
  "items": [ { "...": "post", "reason": { "code": "interest_tag", "label": "Matches your interests", "detail": "Carries #cairo, #city" } } ],
  "nextCursor": null
}
```

When there are no likes, `basis` is `popular` and every item is explained as `popular`.

### GET /trending

auth: optional | source: feeds.js

**Public**, no token needed. Most used hashtags in a window.

| Query | Default | Notes |
| --- | --- | --- |
| `hours` | 24 | 1-720 |
| `category` | - | matches the post's `category` |
| `city` | - | matches the post's `city` |
| `limit` | 10 | max 50 |

```json
{ "windowHours": 24, "category": null, "city": null, "items": [ { "rank": 1, "tag": "cairo", "uses": 4 }, { "rank": 2, "tag": "food", "uses": 1 } ] }
```

### GET /reels

auth: token | source: posts.js

Auth required. Every post with `kind = "reel"`, newest first, cursor paginated. Same item shape as `/feed` including `reason`, and the same `ranking` object with `scope: "reels"`. Because reels are ordered by recency only, every item is `recent` or `own_post`.

```json
{ "items": [ { "id": "...", "kind": "reel", "content": "Reel caption", "mediaUrl": "/uploads/demo-reel.mp4", "mediaType": "video", "likeCount": 0, "commentCount": 0, "createdAt": "...", "author": { ... }, "likedByMe": false } ], "nextCursor": null }
```

### GET /posts/audience

auth: token | source: posts.js

Auth required. The composer asks this **before publishing** and shows the warning when the container is wider than the author's own setting.

```json
{ "audience": { "audience": "public_group", "visibleTo": "everyone",
  "container": { "type": "group", "id": "…", "name": "سكان المعادي", "private": false },
  "warning": "Your account shares with friends only, but this post goes into a public group: it will be visible to everyone." } }
```

`audience` is one of `public`, `friends`, `public_group`, `private_group`, `page`. `warning` is `null` when there is nothing to warn about. The same object is returned on `POST /posts`, `POST /groups/:id/posts` and `POST /pages/:id/posts` as `audience`, so a client that skipped the preflight still receives it.

---

### POST /posts

auth: token | source: posts.js

Auth required. Needs `content` or `mediaUrl` (or both).

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `content` | string | one of content/mediaUrl | max 2000 |
| `mediaUrl` | string | one of content/mediaUrl | `/uploads/...` path or `http(s)` URL |
| `mediaType` | string | no | `image` or `video`; inferred as `image` when a mediaUrl is given |
| `kind` | string | no | `post` (default), `reel`, `video` or `article`; reel and video require `mediaUrl`, article requires text |
| `title` | string | no | max 200, for articles and videos |
| `durationSec` | integer | no | 0-86400, for reels and videos |
| `seriesName` | string | no | groups episodes of a series |
| `parentId` | string | no | the post this is a reply to (`404 PARENT_POST_NOT_FOUND` if unknown) |
| `quoteOf` | string | no | the post being quoted (`404 QUOTED_POST_NOT_FOUND`) |
| `lat`, `lng` | number | no | location attached to the post |
| `category` | string | no | max 40, used by `/trending?category=` |
| `city` | string | no | max 60, used by `/trending?city=` |
| `communityId` | string | no | post inside a community; the caller must be a member (`403 NOT_COMMUNITY_MEMBER`), `404 COMMUNITY_NOT_FOUND`, `404 BLOCKED` against a blocked owner |
| `placeId` | string | no | attach the post to a place; `404 PLACE_NOT_FOUND` |
| `coauthors` | string[] | no | up to 5 usernames, invited as `pending` (`404 COAUTHOR_NOT_FOUND`) |

Hashtags in `content` and `title` are extracted automatically (`#cairo`, `#القاهرة`) and power `/explore`, `/trending` and `#tag` search.

```json
{ "content": "First post from curl", "mediaUrl": "/uploads/1797438518403-7e40ce26.png", "mediaType": "image", "kind": "post" }
```

`201`:

```json
{ "post": { "id": "4c090757-c60d-4b69-bebd-01e5e445de13", "kind": "post", "content": "First post from curl", "mediaUrl": "/uploads/1797438518403-7e40ce26.png", "mediaType": "image", "likeCount": 0, "commentCount": 0, "createdAt": "2026-12-16T16:28:38.328Z", "author": { "id": "68987274-...", "username": "curl.1797438517", "displayName": "Curl User", "avatarUrl": null }, "likedByMe": false } }
```

Errors: `400 VALIDATION_ERROR` (empty content, bad mediaUrl, reel without media).

### GET /posts/:id

auth: token | source: posts.js

Auth required. Records a view (one row per viewer) and returns the post with its replies.

```json
{
  "post": { "...": "...", "coauthors": [ { "id": "...", "username": "kate", "display_name": "Kate Spec", "status": "accepted" } ], "tags": ["cairo", "city"], "quotedPost": null },
  "replies": [ { "...": "full post objects whose parentId is this post" } ]
}
```

`404 POST_NOT_FOUND` also covers deleted posts, blocked pairs and friends-only posts you cannot see.

### DELETE /posts/:id

auth: token | source: posts.js

Auth required, **author only** (`403 NOT_POST_AUTHOR`). Soft delete: the row is kept with `deleted_at` set, so likes, comments and notifications keep their referential integrity while the post disappears from every read. Returns `204` with no body.

### GET /users/:id/posts

auth: token | source: users.js

Auth required. Cursor paginated posts by that user, newest first.

```json
{ "items": [ { "id": "...", "kind": "post", "content": "...", "mediaUrl": null, "mediaType": null, "likeCount": 0, "commentCount": 0, "createdAt": "...", "author": { ... }, "likedByMe": false } ], "nextCursor": null }
```

### POST /media

auth: token | source: media.js

Auth required. `multipart/form-data`, file in the field **`file`**.

```bash
curl -X POST http://localhost:4000/media \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@photo.png;type=image/png"
```

| Rule | Value |
| --- | --- |
| Allowed types | `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `video/mp4`, `video/quicktime`, `video/webm` |
| Max size | `MAX_UPLOAD_MB` (default 10 MB) |
| Storage | `UPLOAD_DIR` on disk, random filename, served at `/uploads/<filename>` |

`201`:

```json
{ "media": { "id": "aa629da6-e384-4ae4-81a0-562deec71104", "url": "/uploads/1797438518403-7e40ce26-996e-4838-b167-6e0681bbfd07.png", "filename": "1797438518403-7e40ce26-996e-4838-b167-6e0681bbfd07.png", "mimeType": "image/png", "size": 70, "createdAt": "2026-12-16T16:28:38.412Z" } }
```

Errors: `400 NO_FILE`, `400 UNEXPECTED_FILE_FIELD`, `413 FILE_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`.

Use the returned `url` as `mediaUrl` / `avatarUrl` in the next request.

### GET /media/faces

auth: public | source: media.js

No auth. The cast's photographs with their native pixel size, so the client can ask "can this face carry the size I am about to draw" before rendering it.

```json
{ "requestedSize": 96, "count": 9,
  "items": [ { "file": "face1.jpg", "url": "/uploads/face1.jpg", "width": 128, "height": 128,
               "sharpAtPx": 128, "canCarry": true, "person": { "username": "ahmed65", "displayName": "أحمد رزق" } } ],
  "note": "canCarry is false when the source is smaller than the requested size: it will render soft, not broken." }
```

Every source here is 128x128, so `size=96` returns `canCarry: true` and `size=400` returns `false`. When larger photographs arrive the same call starts returning true with no client change.

### GET /notifications

auth: token | source: notifications.js

Auth required. Cursor paginated, newest first.

| Query | Default | Notes |
| --- | --- | --- |
| `limit` | 20 | max 50 |
| `cursor` | - | from `nextCursor` |
| `unreadOnly` | `false` | `true` returns only unread rows |

```json
{
  "items": [
    { "id": "9d9a5a62-2609-4df9-bb54-519037843477", "type": "comment", "postId": "4c090757-...", "commentId": "476299b1-...", "readAt": null, "createdAt": "2026-12-16T16:28:38.363Z", "actor": { "id": "af30a62c-...", "username": "curl2.1797438517", "displayName": "Curl User Two", "avatarUrl": null } },
    { "id": "d8422345-2053-49d2-89ed-1cff40d6173e", "type": "like", "postId": "4c090757-...", "commentId": null, "readAt": null, "createdAt": "2026-12-16T16:28:38.356Z", "actor": { ... } }
  ],
  "unreadCount": 2,
  "nextCursor": null
}
```

`type` is `follow`, `like` or `comment`. Notifications are never created for your own actions.

### POST /notifications/:id/read

auth: token | source: notifications.js

Auth required, own notifications only. Idempotent.

```json
{ "id": "9d9a5a62-...", "readAt": "2026-12-16T16:29:02.101Z", "unreadCount": 1 }
```

Errors: `404 NOTIFICATION_NOT_FOUND`, `403 NOT_NOTIFICATION_OWNER`.

### POST /notifications/read-all

auth: token | source: notifications.js

Auth required.

```json
{ "markedRead": 2 }
```

---

### GET /posts/:id/comments

auth: token | source: posts.js

Auth required. Cursor paginated, newest first.

```json
{ "items": [ { "id": "476299b1-0128-4f74-8b58-3695508a109d", "postId": "4c090757-...", "parentCommentId": null, "replyToUserId": null, "content": "Nice one!", "createdAt": "...", "author": { "id": "af30a62c-...", "username": "curl2.1797438517", "displayName": "Curl User Two", "avatarUrl": null } } ], "nextCursor": null }
```

**The comment shape** (`GET /posts/:id/comments`, `POST /posts/:id/comments`, `GET /search`):

| Field | Meaning |
| --- | --- |
| `id`, `postId`, `content`, `createdAt`, `author` | the comment itself |
| `parentCommentId` | `null` on a top-level comment, otherwise the comment this one answers |
| `replyToUserId` | the author of the comment being answered, `null` when there is none |
| `likeCount` | how many people liked this comment |
| `likedByMe` | whether the signed-in viewer liked it |
| `mentions` | `[{ userId, username, displayName, index }]`, additive |

`parentCommentId` is JSON `null`, not the string `"null"`: a client that reads it with a call that stringifies null will see a reply to a comment called null.

### POST /posts/:id/comments

auth: token | source: posts.js

Auth required. Body: `{ "content": "Nice one!", "parentCommentId": "476299b1-..." }` (1-1000 chars, blank rejected). `parentCommentId` is optional: it answers a comment on the same post and is returned on the comment shape as `parentCommentId`, with `replyToUserId` naming the person answered. Errors: `404 PARENT_COMMENT_NOT_FOUND` when the comment is gone or never existed, `400` when it belongs to another post.

`201`:

```json
{ "comment": { "id": "476299b1-...", "postId": "4c090757-...", "parentCommentId": null, "replyToUserId": null, "content": "Nice one!", "createdAt": "...", "likeCount": 0, "likedByMe": false, "author": { ... } } }
```

Creates a `comment` notification for the post author.

### DELETE /comments/:id

auth: token | source: posts.js

Auth required. Allowed for the comment author **or** the post author. Soft delete, decrements `commentCount`, returns `204`. Errors: `404 COMMENT_NOT_FOUND`, `403 NOT_ALLOWED`.

---

### POST /posts/:id/like

auth: token | source: posts.js

Auth required. Idempotent.

```json
{ "liked": true, "created": true, "postId": "4c090757-...", "likeCount": 1 }
```

Creates a `like` notification for the post author (never for yourself).

### DELETE /posts/:id/like

auth: token | source: posts.js

Auth required. Idempotent.

```json
{ "liked": false, "removed": true, "postId": "4c090757-...", "likeCount": 0 }
```

### POST /posts/:id/repost

auth: token | source: posts.js

Auth required. Idempotent. The spec defines no un-repost.

```json
{ "reposted": true, "created": true, "postId": "4c090757-...", "repostCount": 1 }
```

### POST /users/:id/follow

auth: token | source: users.js

Auth required. Idempotent: following twice returns `200` with `created: false`.

```json
{ "following": true, "created": true, "targetId": "af30a62c-...", "followerCount": 1 }
```

Errors: `400` (your own account), `404 USER_NOT_FOUND`. Creates a `follow` notification for the target.

### DELETE /users/:id/follow

auth: token | source: users.js

Auth required. Idempotent.

```json
{ "following": false, "removed": true, "targetId": "af30a62c-...", "followerCount": 0 }
```

### GET /users/:id/followers

auth: token | source: users.js

Auth required. Cursor paginated list of public profiles.

```json
{ "items": [ { "id": "...", "username": "ahmed", "displayName": "Ahmed", "avatarUrl": null, "createdAt": "..." } ], "nextCursor": null }
```

### GET /users/:id/following

auth: token | source: users.js

Auth required. Same shape as followers.

### GET /search

auth: token | source: search.js

Auth required. Searches post text, comment text and author names in one ranked list.

| Query | Default | Notes |
| --- | --- | --- |
| `q` | required | 1-100 characters |
| `limit` | 20 | max 50 |
| `cursor` | - | opaque `nextCursor` from the previous page (offset based, because results are ranked) |

```
GET /search?q=%D8%A7%D9%84%D9%82%D8%A7%D9%87%D8%B1%D9%87
```

```json
{
  "query": { "raw": "القاهره", "normalized": "القاهره", "tokens": ["القاهره"] },
  "engine": "fts5",
  "total": 1,
  "items": [
    {
      "kind": "post",
      "post": { "id": "84be5646-...", "content": "ذهبت إلى القاهرة اليوم", "author": { "username": "curl.1797441188", "displayName": "Curl User" }, "...": "..." },
      "comment": null,
      "matchedField": "post_text",
      "matchedFields": ["post_text"],
      "snippet": "ذهبت إلى ⟦القاهرة⟧ اليوم",
      "highlights": ["القاهرة"],
      "authorName": "curl.1797441188 Curl User",
      "createdAt": "2026-12-16T17:13:09.144Z",
      "score": 0.51
    }
  ],
  "nextCursor": null,
  "ranking": {
    "order": "bm25_desc",
    "scoring": "SQLite FTS5 bm25, body weight 1.0, author name weight 2.0; more matched query terms and rarer terms rank higher",
    "normalization": "Arabic: أ إ آ ٱ -> ا, ى -> ي, ة -> ه, ؤ -> و, ئ -> ي, harakat and tatweel removed, digits unified, lowercased",
    "snippetMarkers": { "open": "⟦", "close": "⟧" }
  }
}
```

**Hashtag mode.** A query starting with `#` searches hashtags instead of text: `GET /search?q=%23cairo`. The response has `engine: "hashtag"`, `query.tag`, and every item has `matchedField: "hashtag"`, ordered newest first.

**Fields the client needs**

| Field | Meaning |
| --- | --- |
| `kind` | `post` when the post text matched, `comment` when a comment matched |
| `post` | the matched post, full post object (also present for comment hits) |
| `comment` | the matched comment, or `null` |
| `matchedField` | `post_text`, `comment_text` or `author_name` |
| `matchedFields` | every field that matched, e.g. `["post_text","author_name"]` |
| `snippet` | short excerpt with each matched word wrapped in `⟦` … `⟧` (markers documented in `ranking.snippetMarkers`) |
| `highlights` | the matched words exactly as the author wrote them, for client-side highlighting without re-implementing normalisation |
| `score` | bm25 score, higher is better (in the LIKE fallback, the JS match score) |

**Arabic normalisation.** Text is normalised identically at index time and query time, so ordinary spellings find each other:

| You search | It finds |
| --- | --- |
| `القاهره` | `القاهرة` (ة and ه are the same letter) |
| `احمد` | `أحمد` (أ إ آ ٱ all fold to ا) |
| `مصطفي` | `مصطفى` (ى folds to ي) |
| `محمد` | `مُحَمَّد` (harakat and tatweel removed) |

The snippet and `highlights` always show the author's original spelling, not the normalised form.

**Engine.** SQLite FTS5 (`engine: "fts5"`) when the bundled SQLite has it, which it does with better-sqlite3 11. Otherwise the same table is created as a plain table and searched with LIKE, ranked in JS (`engine: "like"`, `ranking.order: "match_score_desc"`). Set `SEARCH_ENGINE=like` to force the fallback. Both engines return the same shape and pass the same tests.

**Index upkeep.** Posts and comments are indexed on create and removed on delete; changing your display name or username refreshes the author name on your indexed documents; deleting a post removes its comments from the index too. `npm run reindex` rebuilds everything from scratch, and an older database is backfilled automatically on first start.

Errors: `400 VALIDATION_ERROR` (missing or too long `q`), `400 BAD_REQUEST` (bad cursor).

---

### POST /stories

auth: token | source: stories.js

Auth required. A 24 hour story.

| Field | Type | Notes |
| --- | --- | --- |
| `content` | string | max 500, optional if `mediaUrl` is given |
| `mediaUrl` | string | `/uploads/...` or an http(s) URL |
| `mediaType` | string | `image` or `video` |
| `closeFriendsOnly` | boolean | only the author's close friends list sees it |

`201`: `{ "story": { "id": "...", "author": { "id", "username", "displayName", "avatarUrl" }, "content": "Morning walk", "mediaUrl": "...", "mediaType": "image", "closeFriendsOnly": false, "createdAt": "...", "expiresAt": "..." } }`

### GET /stories

auth: token | source: stories.js

Auth required. The last 24 hours from you and the people you follow. A `closeFriendsOnly` story is returned only to its author and to accounts on **the author's** close friends list.

```json
{ "ttlHours": 24, "items": [ { "id": "...", "author": { "username": "kate" }, "content": "Morning walk", "closeFriendsOnly": false, "createdAt": "...", "expiresAt": "...", "viewCount": 1 } ] }
```

### POST /stories/:id/view

auth: token | source: stories.js

Auth required. Idempotent.

```json
{ "storyId": "...", "viewed": true, "created": true, "viewCount": 1 }
```

### GET /stories/:id/viewers

auth: token | source: stories.js

Auth required, **author only** (`403 NOT_STORY_AUTHOR`).

```json
{ "storyId": "...", "viewCount": 1, "items": [ { "id": "...", "username": "ahmed", "displayName": "Ahmed", "viewedAt": "..." } ] }
```

