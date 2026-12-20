# Orbis API

Base URL: `http://<host>:<port>` (local default `http://localhost:4000`).

Every request and response body is JSON, except `POST /media` which is `multipart/form-data`.

---

## 1. Conventions

### Auth

All endpoints except `GET /`, `GET /health`, `GET /uploads/*`, `POST /auth/register`, `POST /auth/login` and `POST /auth/refresh` require an access token:

```
Authorization: Bearer <accessToken>
```

The access token is a JWT (HS256) that lives 15 minutes by default (`ACCESS_TOKEN_TTL_SECONDS`). The refresh token is an opaque string that lives 30 days (`REFRESH_TOKEN_TTL_DAYS`) and is rotated on every `POST /auth/refresh`.

**Recommended Android flow**

1. `POST /auth/login` → store `accessToken` + `refreshToken` (EncryptedSharedPreferences / DataStore).
2. Send `Authorization: Bearer <accessToken>` on every call.
3. On `401` with `error.code` = `TOKEN_EXPIRED`, call `POST /auth/refresh` with the stored refresh token, replace both tokens, and retry the original request once.
4. On `401` with `REFRESH_TOKEN_REUSED`, `REFRESH_TOKEN_EXPIRED` or `INVALID_REFRESH_TOKEN`, drop the tokens and show the login screen.

### Error shape

Every error uses the same object:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": [{ "path": "password", "message": "must be at least 8 character(s)" }],
    "requestId": "0f0b6a52-6a3f-4a0c-9d4f-6a1f7e2b9c11"
  }
}
```

`details` is present only for validation errors, and is always an array of `{ path, message }`.
`meta` is present only when an error carries structured extras the client can act on, such as `{ "requestId": "..." }` for a pending friend request or `{ "limit": 20, "retryAfterSeconds": 900 }` for a per-user limit.
`requestId` is always present and also returned in the `X-Request-Id` response header; include it when reporting a bug.

| HTTP | `error.code` | Meaning |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | Malformed request (bad cursor, nothing to update) |
| 400 | `VALIDATION_ERROR` | Body/query failed validation; see `details` |
| 400 | `INVALID_JSON` | Body is not valid JSON |
| 401 | `MISSING_TOKEN` | No `Authorization` header |
| 401 | `INVALID_TOKEN` | Malformed or wrong-signature access token |
| 401 | `TOKEN_EXPIRED` | Access token expired → refresh |
| 401 | `INVALID_CREDENTIALS` | Wrong login identifier or password |
| 401 | `INVALID_CURRENT_PASSWORD` | `currentPassword` wrong on a sensitive profile change |
| 401 | `INVALID_REFRESH_TOKEN` | Refresh token unknown |
| 401 | `REFRESH_TOKEN_REUSED` | Rotated token replayed; whole family revoked |
| 401 | `REFRESH_TOKEN_EXPIRED` | Refresh token past its 30-day life |
| 403 | `FORBIDDEN` / `NOT_POST_AUTHOR` / `NOT_PROFILE_OWNER` / `NOT_ALLOWED` / `NOT_MEDIA_OWNER` / `NOT_NOTIFICATION_OWNER` / `NOT_ADDRESSEE` / `NOT_REQUESTER` | Authenticated but not allowed |
| 403 | `BLOCKED` | A block exists between you and that user |
| 403 | `POSTS_FRIENDS_ONLY` | That account shares posts with friends only |
| 403 | `FRIEND_REQUESTS_DISABLED` / `FRIEND_REQUESTS_FRIENDS_OF_FRIENDS` | The target's `friendRequestPolicy` refuses you |
| 403 | `MESSAGES_DISABLED` / `MESSAGES_FRIENDS_ONLY` | The recipient's `messagePolicy` refuses you |
| 404 | `NOT_FOUND` | No such route |
| 404 | `USER_NOT_FOUND` / `POST_NOT_FOUND` / `COMMENT_NOT_FOUND` / `MEDIA_NOT_FOUND` / `NOTIFICATION_NOT_FOUND` / `FRIEND_REQUEST_NOT_FOUND` / `NOT_FRIENDS` | No such resource |
| 409 | `EMAIL_TAKEN` / `PHONE_TAKEN` / `USERNAME_TAKEN` / `CONFLICT` | Duplicate |
| 409 | `ALREADY_FRIENDS` | A friendship already exists with that user |
| 409 | `REQUEST_ALREADY_PENDING` | You already have a pending request with that user (`meta.requestId`) |
| 409 | `CROSSED_REQUEST` | That user already sent you a request; accept it instead (`meta.requestId`) |
| 409 | `REQUEST_NOT_PENDING` | That request was already accepted, declined or cancelled |
| 413 | `PAYLOAD_TOO_LARGE` / `FILE_TOO_LARGE` | Body or upload too big |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Upload type not allowed |
| 429 | `RATE_LIMITED` | Too many requests (per IP) |
| 429 | `FRIEND_REQUEST_RATE_LIMITED` | This user sent too many friend requests this hour (`meta.limit`, `meta.retryAfterSeconds`) |
| 500 | `INTERNAL_ERROR` | Server bug; check `requestId` in logs |
| 502 | `AI_UPSTREAM_ERROR` / `AI_UPSTREAM_UNREACHABLE` / `AI_UPSTREAM_TIMEOUT` / `AI_EMPTY_RESPONSE` | AI provider failed |
| 503 | `AI_NOT_CONFIGURED` | `AI_API_KEY` not set on the server |

### Pagination

Every list endpoint is cursor based, newest first:

```
GET /feed?limit=20&cursor=<nextCursor>
```

```json
{ "items": [ ... ], "nextCursor": "eyJjIjoiMjAyNi0xMi0xNlQxNjozMDowMC4wMDBaIiwiaSI6Ii4uLiJ9" }
```

`nextCursor` is `null` when there are no more rows. `limit` defaults to 20, max 50. An invalid cursor returns `400 BAD_REQUEST`.

### Rate limits

| Scope | Default | Env |
| --- | --- | --- |
| `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/password` | 20 **failed** attempts / 15 min / IP (successful calls are not counted) | `AUTH_RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_WINDOW_MINUTES` |
| Everything else | 600 requests / 15 min / IP | `API_RATE_LIMIT_MAX`, `API_RATE_LIMIT_WINDOW_MINUTES` |
| Outgoing friend requests | 20 / rolling hour / **user** (not IP) | `FRIEND_REQUESTS_PER_HOUR` |

The friend-request limit is per account, so it still applies behind a shared NAT or proxy. Exceeding it returns `429 FRIEND_REQUEST_RATE_LIMITED` with `meta.limit` and `meta.retryAfterSeconds`.

Responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. `GET /health` and static media are not rate limited.

### Objects

```jsonc
// User (own profile - includes email/phone)
{
  "id": "68987274-409c-4841-a030-3a1d5560e872",
  "username": "ahmed_dev",
  "displayName": "Ahmed",
  "bio": "Building Orbis",
  "avatarUrl": null,
  "email": "ahmed@orbis.test",
  "phone": null,
  "createdAt": "2026-12-16T16:28:37.858Z",
  "followerCount": 0,
  "followingCount": 1,
  "postCount": 3,
  "friendCount": 1,
  "isFollowing": false,
  "isMe": true,
  "relationship": "self",
  "isFriend": false
}

// Public profile (someone else - no email/phone)
{ "id": "...", "username": "layla", "displayName": "Layla Hassan", "bio": "...", "avatarUrl": null, "createdAt": "...", "followerCount": 4, "followingCount": 4, "postCount": 1, "friendCount": 2, "isFollowing": true, "isMe": false, "relationship": "friends", "isFriend": true }

// Post
{
  "id": "4c090757-c60d-4b69-bebd-01e5e445de13",
  "kind": "post",                       // "post" | "reel"
  "content": "First post",
  "mediaUrl": "/uploads/1797438518403-7e40ce26.png",
  "mediaType": "image",                 // "image" | "video" | null
  "likeCount": 1,
  "commentCount": 1,
  "createdAt": "2026-12-16T16:28:38.328Z",
  "author": { "id": "...", "username": "curl.1797438517", "displayName": "Curl User", "avatarUrl": null },
  "likedByMe": false,
  "visibility": "public",              // "public" | "friends", from the author's settings
  "title": "",                         // articles and videos
  "durationSec": 0,                    // reels and videos
  "series": "",
  "parentId": null,                    // set on replies
  "quoteOf": null,
  "location": null,                    // {lat, lng} when the author shared one
  "category": "general",               // drives trending filters
  "city": "",
  "repostCount": 0,
  "replyCount": 0,
  "viewCount": 0,
  "bookmarkedByMe": false,
  "repostedByMe": false
}

// Comment
{
  "id": "476299b1-0128-4f74-8b58-3695508a109d",
  "postId": "4c090757-c60d-4b69-bebd-01e5e445de13",
  "content": "Nice one!",
  "createdAt": "2026-12-16T16:28:38.363Z",
  "author": { "id": "...", "username": "curl2.1797438517", "displayName": "Curl User Two", "avatarUrl": null }
}

// Notification
{
  "id": "9d9a5a62-2609-4df9-bb54-519037843477",
  "type": "comment",                    // follow | like | comment | friend_request | friend_accepted
  "postId": "4c090757-c60d-4b69-bebd-01e5e445de13",
  "commentId": "476299b1-0128-4f74-8b58-3695508a109d",
  "friendRequestId": null,
  "readAt": null,
  "createdAt": "2026-12-16T16:28:38.363Z",
  "actor": { "id": "...", "username": "curl2.1797438517", "displayName": "Curl User Two", "avatarUrl": null }
}
```

// Friend request
{
  "id": "869c9233-c831-417b-9926-6441bf188de1",
  "status": "pending",                  // pending | accepted | declined | cancelled
  "direction": "outgoing",              // outgoing (I sent it) | incoming (I received it)
  "createdAt": "2026-12-16T16:52:53.116Z",
  "respondedAt": null,
  "requester": { "id": "...", "username": "ahmed", "displayName": "Ahmed", "avatarUrl": null },
  "addressee": { "id": "...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null },
  "user": { "id": "...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null }  // the other person
}

Media URLs are relative (`/uploads/<file>`) unless `PUBLIC_BASE_URL` is set, in which case they are absolute. Build absolute URLs on the client with your API base URL when they are relative.

---

## 2. Service

### GET /

No auth. Small index so a bare deploy URL is not a 404.

```json
{ "service": "orbis-backend", "version": "1.0.0", "docs": "See API.md in the repository for every endpoint.", "health": "/health" }
```

### GET /health

No auth, no rate limit. Returns `200` when the database answers, `503` otherwise.

```json
{
  "status": "ok",
  "service": "orbis-backend",
  "version": "1.0.0",
  "env": "development",
  "uptimeSeconds": 12,
  "time": "2026-12-16T16:28:37.670Z",
  "database": "ok",
  "ai": { "configured": false, "model": null }
}
```

### GET /uploads/:filename

No auth. Serves uploaded media with its real content type (`image/png`, `video/mp4`, ...) and a 7-day cache header. `404` for unknown files. Honours `Range`, so video seeking works: a ranged request returns `206` with `Content-Range`.

The path is the same whether the bytes are on the server's volume or in an object store. The server streams them either way, so this URL never changes to a bucket hostname or a signed link, and a client does not need to know which is in use. See `MEDIA-STORAGE.md` for the two drivers and their environment variables.

### GET /static/:path

No auth. Serves assets bundled with the server, currently the demo avatars (`/static/avatars/facew1.jpg`, `facew2.jpg`, `face1.jpg`, ...) and the demo reel. These do not depend on `UPLOAD_DIR`, so they survive a database or uploads wipe. Seeded `avatarUrl` values point here.

---

## 3. Auth

### POST /auth/register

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

No auth. Rate limited. Send one identifier field: `identifier` (auto-detected email / phone / username), or explicitly `email`, `phone` or `username`.

```json
{ "identifier": "ahmed@orbis.test", "password": "Str0ngPassw0rd!" }
```

`200`: same body as register. Errors: `401 INVALID_CREDENTIALS` (same response whether the account exists or the password is wrong).

### POST /auth/refresh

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

Auth required.

```json
{ "refreshToken": "rv7I5-...", "allDevices": false }
```

- With `refreshToken`: revokes that one session → `{ "loggedOut": true, "scope": "this_device", "revokedSessions": 1 }`
- Without `refreshToken`, or `allDevices: true`: revokes every session of the user → `{ "loggedOut": true, "scope": "all_devices", "revokedSessions": 3 }`

The access token itself stays valid until it expires (15 min); the client should delete it.

### GET /auth/me

Auth required. Returns the account plus its settings, so the settings screen can render from one call.

```json
{
  "user": { "id": "68987274-...", "username": "ahmed", "displayName": "Ahmed", "bio": "Testing Orbis with curl.", "avatarUrl": null, "email": "ahmed@orbis.test", "createdAt": "2026-12-16T16:28:37.858Z", "postCount": 0, "followerCount": 0, "followingCount": 1, "friendCount": 0, "isMe": true },
  "settings": { "postVisibility": "public", "friendRequestPolicy": "everyone", "messagePolicy": "everyone" },
  "notificationPreferences": { "friendRequest": true, "like": true, "comment": true, "muteAll": false }
}
```

### PATCH /auth/password

Auth required. Verifies the current password, rehashes the new one with bcrypt (cost 12), revokes **every** existing session, and returns a fresh pair so the caller stays signed in while every other device is logged out.

```json
{ "currentPassword": "FirstPass123!", "newPassword": "SecondPass123!" }
```

`200`:

```json
{ "changed": true, "revokedSessions": 2, "accessToken": "eyJ...", "refreshToken": "NEW-TOKEN", "tokenType": "Bearer", "expiresIn": 900, "refreshExpiresAt": "2027-01-15T..." }
```

Errors: `400 VALIDATION_ERROR` (missing field, new password under 8 characters, or the same as the current one), `401 INVALID_CURRENT_PASSWORD`. The client must store the returned tokens; the old refresh token stops working immediately.

---

## 4. Users

### GET /users/search

Auth required. Finds people to add: matches username or display name, case-insensitive, and **excludes yourself and everyone you are already friends with**. Each hit carries `relationship` so the button can say "Add friend" or "Request sent".

| Query | Default | Notes |
| --- | --- | --- |
| `q` | required | 1-60 characters; `%` and `_` are treated literally |
| `limit` | 20 | max 50 |

```
GET /users/search?q=hana
```

```json
{
  "query": "hana",
  "items": [
    { "id": "447cef5d-...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null, "bio": "", "relationship": "none" }
  ]
}
```

`relationship` here is `none` or `request_sent` or `request_received` (friends never appear). Missing `q` returns `400 VALIDATION_ERROR`.

### GET /users/:id

Auth required. `:id` is a user id (UUID). Returns the public profile; `isMe` is `true` when you ask about yourself, and then `email`/`phone` are included.

```json
{ "user": { "id": "af30a62c-5e34-46e4-afca-1e99a4051d8b", "username": "mona", "displayName": "Mona Test", "bio": "", "avatarUrl": null, "createdAt": "...", "followerCount": 1, "followingCount": 0, "postCount": 0, "isFollowing": false, "isMe": false } }
```

`404 USER_NOT_FOUND`.

### GET /users/by-username/:username

Auth required. Same body as `GET /users/:id`. Useful for search-by-handle.

### PATCH /users/:id

Auth required, **own account only** (`403 NOT_PROFILE_OWNER` otherwise). All fields optional; unknown fields are dropped.

| Field | Type | Notes |
| --- | --- | --- |
| `displayName` | string | 1-60 |
| `bio` | string | max 300 |
| `avatarUrl` | string | max 500, typically the `url` from `POST /media` |
| `username` | string | 3-30, unique |
| `email` | string | requires `currentPassword` |
| `phone` | string | requires `currentPassword` |
| `currentPassword` | string | required when changing email, phone or password |
| `newPassword` | string | 8-72; revokes all other sessions |

```json
{ "displayName": "Ahmed Updated", "bio": "Testing Orbis from the e2e script." }
```

`200`: `{ "user": { ...profile... } }`. Errors: `400 VALIDATION_ERROR`, `400 BAD_REQUEST` (no fields), `401 INVALID_CURRENT_PASSWORD`, `403 NOT_PROFILE_OWNER`, `409 USERNAME_TAKEN` / `EMAIL_TAKEN` / `PHONE_TAKEN`.

### POST /users/:id/follow

Auth required. Idempotent: following twice returns `200` with `created: false`.

```json
{ "following": true, "created": true, "targetId": "af30a62c-...", "followerCount": 1 }
```

Errors: `400` (your own account), `404 USER_NOT_FOUND`. Creates a `follow` notification for the target.

### DELETE /users/:id/follow

Auth required. Idempotent.

```json
{ "following": false, "removed": true, "targetId": "af30a62c-...", "followerCount": 0 }
```

### GET /users/:id/followers

Auth required. Cursor paginated list of public profiles.

```json
{ "items": [ { "id": "...", "username": "ahmed", "displayName": "Ahmed", "avatarUrl": null, "createdAt": "..." } ], "nextCursor": null }
```

### GET /users/:id/following

Auth required. Same shape as followers.

### POST /close-friends/:username

Auth required. Adds someone to *your* close friends list. Close friends see the stories you mark `closeFriendsOnly`. Idempotent.

```json
{ "closeFriend": true, "created": true, "user": { "id": "...", "username": "kate", "displayName": "Kate Spec", "avatarUrl": null, "createdAt": "..." } }
```

Errors: `400` (yourself), `404 USER_NOT_FOUND`, `403 BLOCKED`.

### GET /people/suggestions

Auth required. People you may know: accounts followed by the people you follow, that you do not already follow, blocked accounts excluded. One aggregate query.

```json
{
  "items": [ { "id": "...", "username": "leo", "displayName": "Leo Spec", "avatarUrl": null, "createdAt": "...", "mutualConnections": 1 } ],
  "reason": "followed by people you follow"
}
```

### GET /users/:id/posts

Auth required. Cursor paginated posts by that user, newest first.

```json
{ "items": [ { "id": "...", "kind": "post", "content": "...", "mediaUrl": null, "mediaType": null, "likeCount": 0, "commentCount": 0, "createdAt": "...", "author": { ... }, "likedByMe": false } ], "nextCursor": null }
```

### GET /users/me/mentions

Auth required. Every post and comment that mentioned the signed-in person, newest first, cursor paginated with the same shape as the other lists.

```json
{ "items": [ { "id": "...", "sourceType": "comment", "sourceId": "...", "createdAt": "...", "actor": { "id": "...", "username": "mai_elkholy", "displayName": "مي الخولي", "avatarUrl": "/uploads/avatar-mai_elkholy.jpg" } } ], "nextCursor": null }
```

### GET /users/:username/mentions

Auth required. The same list for that username. Only the account itself may read it: a `403 NOT_YOUR_MENTIONS` otherwise, because the list says who addressed whom.

Mentions are written when the post or comment is created, in the same transaction, never parsed out of the text on read. A handle is `@` followed by the characters a username can contain, matched case-insensitively. At most ten per item, duplicates collapse, mentioning yourself creates nothing, a mention across a block creates nothing in either direction, and a mention of someone who cannot read the item creates nothing. An unknown handle stays plain text and never fails the write.

Posts and comments carry the result additively:

```json
{ "mentions": [ { "userId": "...", "username": "mai_elkholy", "displayName": "مي الخولي", "index": 12 } ] }
```

`index` is the character offset of the `@` in the item's text, so a client styles the exact span without running its own parser over Arabic.

---

## 5. Posts, feed and reels

### POST /posts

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

Auth required. Records a view (one row per viewer) and returns the post with its replies.

```json
{
  "post": { "...": "...", "coauthors": [ { "id": "...", "username": "kate", "display_name": "Kate Spec", "status": "accepted" } ], "tags": ["cairo", "city"], "quotedPost": null },
  "replies": [ { "...": "full post objects whose parentId is this post" } ]
}
```

`404 POST_NOT_FOUND` also covers deleted posts, blocked pairs and friends-only posts you cannot see.

### POST /posts/:id/repost

Auth required. Idempotent. The spec defines no un-repost.

```json
{ "reposted": true, "created": true, "postId": "4c090757-...", "repostCount": 1 }
```

### POST /posts/:id/bookmark

Auth required. Idempotent.

```json
{ "bookmarked": true, "created": true, "postId": "4c090757-...", "bookmarkCount": 1 }
```

### GET /me/bookmarks

Auth required. Cursor paginated, newest saved first.

```json
{ "items": [ { "...": "post", "bookmarkedAt": "2026-12-17T03:32:35.000Z" } ], "nextCursor": null }
```

### POST /posts/:id/coauthor-response

Auth required, invited coauthor only. Body `{ "accept": true }`.

```json
{ "postId": "303c3242-...", "status": "accepted", "coauthors": [ { "username": "kate", "status": "accepted" } ] }
```

Errors: `404 NOT_A_COAUTHOR`, `409 COAUTHOR_ALREADY_ANSWERED`.

### DELETE /posts/:id

Auth required, **author only** (`403 NOT_POST_AUTHOR`). Soft delete: the row is kept with `deleted_at` set, so likes, comments and notifications keep their referential integrity while the post disappears from every read. Returns `204` with no body.

### GET /feed

Auth. `scope` is `following` (default), `friends` or `global`. The **global** scroll goes through the mixer: relevance minus sameness, with no subject more than twice in a row, and the response carries `mix: { window, returned, forced, kinds, rules }`. Following and friends keep their own order. `?mix=1` forces the mixed order on any scope.

Paging stays stable while the order does not: the cursor pins the newest row of the window it was built from and the offset inside the ordered window, so a post published between two requests lands on the next window rather than shifting the page under the reader.

### GET /feed

Auth required. Cursor paginated.

| Query | Default | Notes |
| --- | --- | --- |
| `scope` | `following` | `friends` = your posts + the posts of your mutual friends; `following` = your posts + the posts of people you follow; `global` = everyone. Anything else falls back to `following` |
| `limit` | 20 | max 50 |
| `cursor` | - | `nextCursor` from the previous page |

```json
{
  "scope": "following",
  "ranking": {
    "order": "newest_first",
    "scoring": "none",
    "scope": "following",
    "scopeRule": "Your posts plus posts written by people you follow. Nothing else is included and nothing is re-ranked by engagement.",
    "note": "Ordered by creation time, newest first. There is no engagement, popularity or interest scoring in this build; the reason on each item names the filter that included it.",
    "reasonCodes": ["own_post", "friend_post", "followed_author", "recent"]
  },
  "items": [
    {
      "id": "4c090757-...",
      "kind": "post",
      "content": "First post from curl",
      "mediaUrl": null,
      "mediaType": null,
      "likeCount": 1,
      "commentCount": 1,
      "createdAt": "...",
      "author": { "id": "...", "username": "curl.1797438517", "displayName": "Curl User", "avatarUrl": null },
      "likedByMe": false,
      "reason": {
        "code": "followed_author",
        "label": "From Curl User, who you follow",
        "detail": "You follow this author"
      }
    }
  ],
  "nextCursor": null
}
```

**Why is this item here?** Every item carries `reason`, derived from the filter that actually let it through, not from a label added afterwards:

| `reason.code` | When | `label` looks like |
| --- | --- | --- |
| `own_post` | you wrote the post | "Your post" |
| `friend_post` | `scope=friends` and the author is a mutual friend | "From Hana, a friend" |
| `followed_author` | `scope=following` and you follow the author | "From Omar, who you follow" |
| `recent` | everyone else in the current scope | "Recent from Nour" |

The order is always creation time, newest first. There is no engagement, popularity or interest scoring, and the response says so in `ranking.scoring: "none"`. If a future build adds scoring, `ranking` and the reason codes are the place to describe it.

### GET /feed/following

Alias of `GET /feed?scope=following`, same envelope, for clients written against the platform spec's path.

### GET /feed/for-you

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

Auth required. Every post with `kind = "reel"`, newest first, cursor paginated. Same item shape as `/feed` including `reason`, and the same `ranking` object with `scope: "reels"`. Because reels are ordered by recency only, every item is `recent` or `own_post`.

```json
{ "items": [ { "id": "...", "kind": "reel", "content": "Reel caption", "mediaUrl": "/uploads/demo-reel.mp4", "mediaType": "video", "likeCount": 0, "commentCount": 0, "createdAt": "...", "author": { ... }, "likedByMe": false } ], "nextCursor": null }
```

### POST /posts/:id/like

Auth required. Idempotent.

```json
{ "liked": true, "created": true, "postId": "4c090757-...", "likeCount": 1 }
```

Creates a `like` notification for the post author (never for yourself).

### GET /posts/:id/likes

Auth required. Who liked the post, newest first, with the same cursor shape as every other list here. A post the viewer may not read answers `404 POST_NOT_FOUND` rather than listing its likers, and anyone in a blocked relationship with the viewer is filtered out of the list. `likeCount` is the post's real count, which is not the same as the number of rows on one page.

```json
{ "postId": "…", "likeCount": 47, "items": [ { "id": "…", "username": "…", "displayName": "…", "avatarUrl": "/uploads/…", "likedAt": "…" } ], "nextCursor": null }
```

### DELETE /posts/:id/like

Auth required. Idempotent.

```json
{ "liked": false, "removed": true, "postId": "4c090757-...", "likeCount": 0 }
```

### GET /posts/:id/comments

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

Auth required. Body: `{ "content": "Nice one!", "parentCommentId": "476299b1-..." }` (1-1000 chars, blank rejected). `parentCommentId` is optional: it answers a comment on the same post and is returned on the comment shape as `parentCommentId`, with `replyToUserId` naming the person answered. Errors: `404 PARENT_COMMENT_NOT_FOUND` when the comment is gone or never existed, `400` when it belongs to another post.

`201`:

```json
{ "comment": { "id": "476299b1-...", "postId": "4c090757-...", "parentCommentId": null, "replyToUserId": null, "content": "Nice one!", "createdAt": "...", "likeCount": 0, "likedByMe": false, "author": { ... } } }
```

Creates a `comment` notification for the post author.

### POST /comments/:id/like

Auth required. Idempotent: liking twice is not an error and does not raise the count twice.

```json
{ "liked": true, "created": true, "commentId": "476299b1-...", "likeCount": 3 }
```

Creates a `like` notification for the comment's author, on the same rules as every other notification: never for your own action, never across a block. A comment you cannot read answers `404 COMMENT_NOT_FOUND` rather than accepting the like, and that is the same visibility and block predicate the read path uses.

### DELETE /comments/:id/like

Auth required. Idempotent.

```json
{ "liked": false, "removed": true, "commentId": "476299b1-...", "likeCount": 2 }
```

### DELETE /comments/:id

Auth required. Allowed for the comment author **or** the post author. Soft delete, decrements `commentCount`, returns `204`. Errors: `404 COMMENT_NOT_FOUND`, `403 NOT_ALLOWED`.

---

## 6. Media

### POST /media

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

### GET /media

Auth required. The caller's last 100 uploads.

```json
{ "items": [ { "id": "aa629da6-...", "url": "/uploads/...png", "filename": "...png", "originalName": "orbis-test.png", "mimeType": "image/png", "size": 70, "createdAt": "..." } ] }
```

### DELETE /media/:id

Auth required, owner only. Deletes the row and the file on disk. `204`. Errors: `404 MEDIA_NOT_FOUND`, `403 NOT_MEDIA_OWNER`.

---

## 7. Notifications

### GET /notifications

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

Auth required, own notifications only. Idempotent.

```json
{ "id": "9d9a5a62-...", "readAt": "2026-12-16T16:29:02.101Z", "unreadCount": 1 }
```

Errors: `404 NOTIFICATION_NOT_FOUND`, `403 NOT_NOTIFICATION_OWNER`.

### POST /notifications/read-all

Auth required.

```json
{ "markedRead": 2 }
```

---

## 8. Friendship

Friendship is mutual and separate from follow. Follow stays as it is (one-way); friendship is the primary relation in the app. A friendship exists exactly while an accepted friend request exists for the pair, so there is no second table that can drift.

Rules the server enforces:
- You cannot send a request to yourself (`400`).
- One pending request per pair, in either direction. Sending twice returns `409 REQUEST_ALREADY_PENDING`; sending to someone who already asked you returns `409 CROSSED_REQUEST` with `meta.requestId` so the app can offer "Accept" instead. Both are also enforced by a partial unique index in SQLite, so a race between two simultaneous sends cannot create two requests.
- One accepted friendship per pair, also enforced by a unique index.
- Declining, cancelling or unfriending keeps the row as history (`declined` / `cancelled`) and frees the pair, so a new request can be sent later.
- Outgoing requests are capped per user per hour (`FRIEND_REQUESTS_PER_HOUR`, default 20) and answer `429 FRIEND_REQUEST_RATE_LIMITED` with `meta.retryAfterSeconds`.
- A request notifies the addressee (`friend_request`); accepting notifies the requester (`friend_accepted`). Both notifications carry `friendRequestId`.

### POST /friends/requests

Auth required. Send a request by `userId` or `username` (one of them).

```json
{ "username": "hana" }
```

`201`:

```json
{
  "request": {
    "id": "869c9233-c831-417b-9926-6441bf188de1",
    "status": "pending",
    "direction": "outgoing",
    "createdAt": "2026-12-16T16:52:53.116Z",
    "respondedAt": null,
    "requester": { "id": "01ea2cb4-...", "username": "ahmed", "displayName": "Ahmed", "avatarUrl": null },
    "addressee": { "id": "447cef5d-...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null },
    "user": { "id": "447cef5d-...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null }
  }
}
```

Errors: `400 VALIDATION_ERROR` (no target, self), `404 USER_NOT_FOUND`, `409 ALREADY_FRIENDS` / `REQUEST_ALREADY_PENDING` / `CROSSED_REQUEST`, `429 FRIEND_REQUEST_RATE_LIMITED`.

### GET /friends/requests

Auth required. Both directions, each paginated with its own cursor, newest first.

| Query | Default | Notes |
| --- | --- | --- |
| `status` | `pending` | `pending`, `accepted`, `declined`, `cancelled` or `all` |
| `limit` | 20 | max 50, applies to each direction |
| `incomingCursor` | - | `incoming.nextCursor` from the previous page |
| `outgoingCursor` | - | `outgoing.nextCursor` from the previous page |

```json
{
  "incoming": {
    "items": [ { "id": "869c...", "status": "pending", "direction": "incoming", "createdAt": "...", "respondedAt": null, "requester": { ... }, "addressee": { ... }, "user": { ... } } ],
    "nextCursor": null
  },
  "outgoing": { "items": [], "nextCursor": null },
  "pendingIncomingCount": 1
}
```

Use `pendingIncomingCount` for the badge on the friends tab.

### POST /friends/requests/:id/accept

Auth required, **addressee only** (`403 NOT_ADDRESSEE`). The request must still be pending (`409 REQUEST_NOT_PENDING`).

```json
{
  "request": { "id": "869c...", "status": "accepted", "respondedAt": "2026-12-16T16:53:02.401Z", "direction": "incoming", "...": "..." },
  "friend": { "id": "01ea2cb4-...", "username": "ahmed", "displayName": "Ahmed", "avatarUrl": null, "createdAt": "..." }
}
```

### POST /friends/requests/:id/decline

Auth required, **addressee only**. `200` with the request in status `declined`. No notification is sent to the requester.

### DELETE /friends/requests/:id

Auth required, **requester only** (`403 NOT_REQUESTER`). Cancels your own pending request.

```json
{ "cancelled": true, "request": { "id": "869c...", "status": "cancelled", "respondedAt": "2026-12-16T16:53:03.001Z", "...": "..." } }
```

### GET /friends

Auth required. Your accepted friends, newest friendship first, cursor paginated.

```json
{
  "items": [
    { "id": "447cef5d-...", "username": "hana", "displayName": "Hana Friend", "bio": "", "avatarUrl": null, "createdAt": "...", "friendsSince": "2026-12-16T16:53:02.401Z" }
  ],
  "total": 1,
  "nextCursor": null
}
```

### DELETE /friends/:userId

Auth required. Unfriends (marks the accepted request `cancelled`). `200`:

```json
{ "friends": false, "userId": "447cef5d-...", "unfriended": true }
```

`404 NOT_FRIENDS` when you were not friends, `404 USER_NOT_FOUND` for an unknown user.

---

## 9. Search

### GET /search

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

## 10. Blocking

Blocking is stored one way (blocker -> blocked) but every read treats it as mutual: if either side blocked, neither sees the other. Blocking **takes effect**, it is not a flag:

- the friendship is removed and pending requests are cancelled in both directions,
- follows are removed in both directions,
- the blocked person cannot send a friend request, follow, like, comment, or message,
- their posts disappear from the other's feed and search results, and the other's posts disappear from theirs,
- `GET /users/:id` answers `404 USER_NOT_FOUND` in both directions, so a block is indistinguishable from a missing account,
- notifications between the two are dropped at creation time.

Unblocking restores visibility and interactions but **does not** restore the friendship or the follow: the cancelled request rows stay cancelled, so a new request has to be sent.

### POST /users/:id/block

Auth required.

```json
{ "blocked": true, "userId": "06700ae1-...", "removedFriendshipAndRequests": 1, "removedFollows": 2 }
```

`removedFriendshipAndRequests` counts the friend-request rows that were pending or accepted. Blocking yourself returns `400`.

### DELETE /users/:id/block

Auth required. Idempotent.

```json
{ "blocked": false, "userId": "06700ae1-...", "removed": true }
```

`removed` is `false` when there was no block row.

### GET /blocks

Auth required. Cursor paginated list of accounts you blocked. This is the only place their profile is still reachable, which is what the "unblock" button needs.

```json
{
  "items": [ { "id": "06700ae1-...", "username": "blocked", "displayName": "Blocked Tester", "bio": "", "avatarUrl": null, "createdAt": "...", "blockedAt": "2026-12-16T20:03:00.000Z", "isBlocked": true } ],
  "total": 1,
  "nextCursor": null
}
```

---

## 11. Account settings

Three policies, each enforced on the path it governs.

| Setting | Values | Default | Enforced in |
| --- | --- | --- | --- |
| `postVisibility` | `public` \| `friends` | `public` | `GET /feed?scope=global`, `GET /reels`, `GET /posts/:id`, `GET /users/:id/posts` (403 for non-friends), `GET /search` |
| `friendRequestPolicy` | `everyone` \| `friends_of_friends` \| `nobody` | `everyone` | `POST /friends/requests` (403) |
| `messagePolicy` | `everyone` \| `friends` \| `nobody` | `everyone` | `POST /messages` (403) |

`friends_of_friends` means the two accounts share at least one mutual friend.

### GET /users/me/settings

Auth required.

```json
{
  "settings": { "postVisibility": "public", "friendRequestPolicy": "everyone", "messagePolicy": "everyone" },
  "notifications": { "friendRequest": true, "like": true, "comment": true, "muteAll": false }
}
```

### PATCH /users/me/settings

Auth required. Send only the settings you are changing.

```json
{ "postVisibility": "friends", "friendRequestPolicy": "friends_of_friends" }
```

`200`: `{ "settings": { ...full settings... } }`. Errors: `400 VALIDATION_ERROR` (unknown value), `400 BAD_REQUEST` (empty body).

### PATCH /users/me/settings/notifications

Auth required. Booleans, partial updates.

```json
{ "like": false, "comment": false, "friendRequest": true, "muteAll": false }
```

`200`: `{ "notifications": { "friendRequest": true, "like": false, "comment": false, "muteAll": false } }`.

Respected when a notification is created, not when it is read: a muted type writes no row at all. `muteAll` wins over everything. `friendRequest` governs both `friend_request` and `friend_accepted`. `follow` notifications have no switch and are only stopped by `muteAll`.

---

## 12. Messages

A small direct-message surface. It exists so `messagePolicy` has something real to enforce; there is no realtime delivery, no group threads, and read receipts are a stored `readAt` only.

### POST /messages

Auth required. Target by `toUserId` or `username`, body 1-2000 characters.

```json
{ "toUserId": "447cef5d-...", "body": "we are friends, so this works" }
```

`201`:

```json
{ "message": { "id": "...", "senderId": "...", "recipientId": "...", "body": "we are friends, so this works", "createdAt": "2026-12-16T20:03:00.000Z", "readAt": null, "sender": { "id": "...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null } } }
```

Errors: `400` (no target, empty body, yourself), `403 BLOCKED`, `403 MESSAGES_DISABLED` / `403 MESSAGES_FRIENDS_ONLY`, `404 USER_NOT_FOUND`.

### GET /messages/:userId

Auth required. The thread with one person, newest first, cursor paginated.

```json
{
  "with": { "id": "447cef5d-...", "username": "hana", "displayName": "Hana Friend", "avatarUrl": null },
  "items": [ { "id": "...", "senderId": "...", "recipientId": "...", "body": "we are friends, so this works", "createdAt": "...", "readAt": null, "sender": { ... } } ],
  "nextCursor": null
}
```

`403 BLOCKED` when a block exists between the two accounts.

---

## 13. Lists, stories and notes

### POST /lists

Auth required. A named set of people whose posts you can read as one feed.

```json
{ "name": "Cairo people", "private": false }
```

`201`: `{ "list": { "id": "...", "name": "Cairo people", "private": false, "ownerId": "...", "createdAt": "..." } }`

### POST /lists/:id/members/:username

Auth required, **owner only** (`403 NOT_LIST_OWNER`). Idempotent.

```json
{ "listId": "...", "added": true, "memberCount": 1, "user": { "id": "...", "username": "kate", "displayName": "Kate Spec", "avatarUrl": null, "createdAt": "..." } }
```

Errors: `404 LIST_NOT_FOUND`, `404 USER_NOT_FOUND`, `403 BLOCKED`.

### GET /lists/:id/feed

Auth required. Posts from the list's members, newest first. A private list is owner-only (`403 LIST_PRIVATE`).

```json
{
  "list": { "id": "...", "name": "Cairo people", "private": false },
  "items": [ { "...": "post", "reason": { "code": "list_member", "label": "From someone on this list", "detail": "List: Cairo people" } } ],
  "nextCursor": null
}
```

### POST /stories

Auth required. A 24 hour story.

| Field | Type | Notes |
| --- | --- | --- |
| `content` | string | max 500, optional if `mediaUrl` is given |
| `mediaUrl` | string | `/uploads/...` or an http(s) URL |
| `mediaType` | string | `image` or `video` |
| `closeFriendsOnly` | boolean | only the author's close friends list sees it |

`201`: `{ "story": { "id": "...", "author": { "id", "username", "displayName", "avatarUrl" }, "content": "Morning walk", "mediaUrl": "...", "mediaType": "image", "closeFriendsOnly": false, "createdAt": "...", "expiresAt": "..." } }`

### GET /stories

Auth required. The last 24 hours from you and the people you follow. A `closeFriendsOnly` story is returned only to its author and to accounts on **the author's** close friends list.

```json
{ "ttlHours": 24, "items": [ { "id": "...", "author": { "username": "kate" }, "content": "Morning walk", "closeFriendsOnly": false, "createdAt": "...", "expiresAt": "...", "viewCount": 1 } ] }
```

### POST /stories/:id/view

Auth required. Idempotent.

```json
{ "storyId": "...", "viewed": true, "created": true, "viewCount": 1 }
```

### GET /stories/:id/viewers

Auth required, **author only** (`403 NOT_STORY_AUTHOR`).

```json
{ "storyId": "...", "viewCount": 1, "items": [ { "id": "...", "username": "ahmed", "displayName": "Ahmed", "viewedAt": "..." } ] }
```

### POST /notes

Auth required. A short status that lives 24 hours.

```json
{ "text": "shipping the spec routes today" }
```

`201`: `{ "note": { "id": "...", "text": "...", "createdAt": "...", "expiresAt": "..." } }`. Text is 1-60 characters (`400 VALIDATION_ERROR` otherwise).

### GET /notes

Auth required. You and the people you follow, last 24 hours.

```json
{ "ttlHours": 24, "items": [ { "id": "...", "text": "shipping the spec routes today", "createdAt": "...", "author": { "id": "...", "username": "kate", "displayName": "Kate Spec", "avatarUrl": null } } ] }
```

---

## 14. AI

### GET /ai/status

No auth. Reports whether the assistant is usable and what it supports.

```json
{ "configured": true, "driver": "openai-compatible", "drivers": ["openai-compatible"], "contextKinds": ["none", "feed", "profile"] }
```

### POST /ai/chat

Auth required. The model sits behind one interface (`services/aiProvider.js`); the route calls `complete({ messages })` and knows no vendor URL or response shape. Swapping the model means adding a driver and setting `AI_PROVIDER`, not editing the route.

**Context is server-built and caller-scoped.** `context: "feed"` prepends a system message built from the authenticated caller's own profile plus the posts already visible in their following feed: the same conditions as `GET /feed/following` (deleted posts excluded, blocks in both directions, the author's post-visibility setting honoured). `context: "profile"` sends only their own profile. `context: "none"` (the default) sends only the caller's words. **No request field can name a different user**: the subject is always the authenticated caller.

It never invents an answer: with no key it returns `503`, and when the provider fails it returns `502` with the provider's own message.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `message` | string | one of message/messages | single user turn, max 8000 chars |
| `messages` | array | one of message/messages | `[{ "role": "system"\|"user"\|"assistant", "content": "..." }]`, max 40 |
| `model` | string | no | overrides `AI_MODEL` for this call |
| `temperature` | number | no | 0-2 |
| `maxTokens` | integer | no | 1-4096 |
| `context` | string | no | `none` (default) \| `feed` \| `profile` - server-built, caller-scoped |
| `contextPosts` | integer | no | how many feed posts to include, 1-25, default 12 |

```json
{ "message": "Suggest a caption for a sunset photo" }
```

```json
{ "message": "Summarise what my feed is talking about", "context": "feed", "contextPosts": 15 }
```

`200`:

```json
{ "reply": "...", "model": "gpt-4o-mini", "finishReason": "stop", "usage": { "prompt_tokens": 12, "completion_tokens": 40, "total_tokens": 52 }, "provider": "https://api.openai.com/v1" }
```

`503` when `AI_API_KEY` is not set (this is the observed response):

```json
{ "error": { "code": "AI_NOT_CONFIGURED", "message": "AI is not configured on this server. Set the AI_API_KEY environment variable to enable POST /ai/chat. No answer was generated.", "requestId": "1878bd38-077e-4e34-9913-c36baeacf11e" } }
```

`502` when the provider rejects the call (observed with a deliberately invalid key):

```json
{ "error": { "code": "AI_UPSTREAM_ERROR", "message": "The AI provider rejected the request (HTTP 401): Incorrect API key provided: sk-bogus****************-123. ...", "requestId": "1b39c8cd-ed5e-48dd-9322-3380ed0bb44e" } }
```

Other codes: `AI_UPSTREAM_UNREACHABLE`, `AI_UPSTREAM_TIMEOUT` (after `AI_TIMEOUT_MS`, default 30 s), `AI_EMPTY_RESPONSE`, `400 VALIDATION_ERROR`.

---

## 16. Groups - PROVISIONAL

Designed from the spec's `groups_` and `group_members` tables plus the priority line for groups. Marked PROVISIONAL in `CONTRACT.md`: the rest of the Flask file never arrived, so these routes are the design of record until it does.

A **public** group is readable by anyone. A **private** group is readable only by an active member: a non-member gets `403 GROUP_PRIVATE`, a pending member gets `403` on content but sees the group card. A banned user cannot re-join until an admin unbans them (`403 GROUP_BANNED`). The admin is a single `admin_id` and cannot leave their own group.

### POST /groups

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | yes | 1-80 chars |
| `description` | string | no | max 500 |
| `private` | boolean | no | default `false` |

```json
{ "name": "Cairo Runners", "description": "Weekend runs", "private": false }
```

`201`:

```json
{ "group": { "id": "…", "name": "Cairo Runners", "description": "Weekend runs", "private": false, "adminId": "…", "createdAt": "2026-12-17T…", "memberCount": 1, "myStatus": "active" } }
```

### GET /groups

Query: `q` (name or description), `mine=1` (only groups you are an active member of), `cursor`, `limit`. `optionalAuth`: signed out, only public groups are listed.

```json
{ "items": [ { "id": "…", "name": "…", "private": false, "adminId": "…", "memberCount": 3, "myStatus": "active" } ], "nextCursor": null }
```

### GET /groups/:id

Same group object. `404 GROUP_NOT_FOUND`, `403 GROUP_PRIVATE`.

### PATCH /groups/:id

Admin only (`403 NOT_GROUP_ADMIN`). Any of `name`, `description`, `private`. Returns `{ "group": … }`.

### DELETE /groups/:id

Admin only. The group's posts are deleted with it.

```json
{ "deleted": true, "groupId": "…", "postsDeleted": 4 }
```

### GET /groups/:id/delete-impact

Admin only. **The client must call this before `DELETE /groups/:id`** and show the
numbers in a confirmation dialog. Deleting a group deletes posts other people
wrote, and a yes/no on the group's name is not informed consent.

```json
{ "groupId": "…", "posts": 12, "comments": 40, "members": 5,
  "warning": "Deleting this group deletes 12 post(s) and 40 comment(s) written by its members. This cannot be undone." }
```

### POST /groups/:id/join

Public group: `{ "status": "active", "alreadyMember": false, "groupId": "…" }`. Private group: `"status": "pending"` and the admin is notified. Repeat calls return `alreadyMember: true` with the current status. `403 GROUP_BANNED` if banned.

### POST /groups/:id/leave

`{ "left": true, "status": null, "groupId": "…" }`. `403 ADMIN_CANNOT_LEAVE` for the admin.

### GET /groups/:id/members

Members only (`403 NOT_A_GROUP_MEMBER`). Query: `status` = `active` (default) | `pending` | `banned`, `cursor`, `limit`.

```json
{ "items": [ { "status": "active", "user": { "id": "…", "username": "amal", "displayName": "Amal Tester", "avatarUrl": null } } ], "nextCursor": null }
```

### POST /groups/:id/members/:userId/approve

Admin only; `:userId` accepts an id or a username. `pending` becomes `active` and the user is notified. `404 NO_JOIN_REQUEST` if they never asked, `403 GROUP_BANNED` if they are banned.

### POST /groups/:id/members/:userId/ban

Admin only. `{ "status": "banned", "groupId": "…", "userId": "…" }`. Banning yourself is `400`.

### DELETE /groups/:id/members/:userId/ban

Admin only; `banned` becomes `active`. `404 NOT_BANNED` if they are not banned.

### GET /groups/:id/posts

Same envelope as the feeds: `{ "groupId": "…", "items": [post…], "nextCursor": null }`. Each post carries `groupId`. Private group content requires active membership.

### POST /groups/:id/posts

Active members only (`403 NOT_A_GROUP_MEMBER`). Body: `content`, or `mediaUrl`, or both, plus optional `kind` (`post|reel|video|article`), `title`, `mediaType`. Returns `201 { "post": … }` with `groupId` set.

---

## 17. Pages - PROVISIONAL

Designed from `pages`, `page_follows`, `page_views`. Two invariants: `page_views` is a per-day counter with no per-user row, so insights cannot identify a viewer; and only the owner can post as the page.

### POST /pages

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | yes | 1-80 |
| `category` | string | no | max 40, free text |
| `actionButton` | string | no | max 30, default `Contact` |

`201 { "page": { "id", "name", "category", "actionButton", "verified": false, "ownerId", "createdAt", "followerCount": 0, "isFollowing": false } }`

`verified` is read-only: nothing in this build can set it.

### GET /pages

Query: `q`, `category`, `cursor`, `limit`. Each item as above.

### GET /pages/:id

Adds `viewsToday` and `postCount`. A read by anyone other than the owner increments today's counter by one; the owner's own reads never count.

### PATCH /pages/:id

Owner only (`403 NOT_PAGE_OWNER`): `name`, `category`, `actionButton`.

### DELETE /pages/:id

Owner only. `{ "deleted": true, "pageId": "…", "postsDeleted": 2 }`.

### GET /pages/:id/delete-impact

Owner only, same rule as the group route: call it, show the numbers, then ask.

```json
{ "pageId": "…", "posts": 8, "comments": 15, "followers": 40,
  "warning": "Deleting this page deletes 8 post(s) and 15 comment(s) published by the page. This cannot be undone." }
```

### POST /pages/:id/follow · DELETE /pages/:id/follow

`{ "following": true, "created": true, "pageId": "…", "followerCount": 4 }`; the unfollow returns `removed` instead of `created`. Both idempotent; a new follower notifies the owner.

### GET /pages/:id/posts · POST /pages/:id/posts

The feed is public, same envelope as the group feed, each post carrying `pageId`. Posting is owner-only.

### GET /pages/:id/insights

Owner only. Query `days` (1-90, default 30).

```json
{ "pageId": "…", "days": 30, "followers": 4, "posts": 2, "views": [ { "day": "2026-12-17", "count": 2 } ], "totalViews": 2, "note": "Views are counted per day, not per person. This endpoint cannot identify who viewed the page." }
```

---

## 18. Marketplace - PROVISIONAL

Designed from `listings`. A listing is a classified ad: **no money moves through this API**, and contact happens in the existing messages. No phone number or email is ever returned.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `title` | string | yes | 1-120 |
| `price` | number | yes | 0 to 100000000, rounded to 2 decimals |
| `city` | string | no | max 60, the area filter |
| `condition` | string | no | `used` (default) \| `new` \| `like_new` \| `refurbished` |

### POST /listings

`201 { "listing": { "id", "title", "price", "city", "condition", "sold": false, "sellerId", "createdAt" } }`

### GET /listings

Query: `q` (title), `city`, `minPrice`, `maxPrice`, `condition`, `sold` (`1` to see sold items; the default hides them), `cursor`, `limit`. Blocked sellers' listings are excluded for a signed-in caller.

### GET /listings/:id

Adds `seller: { id, username, displayName, avatarUrl }` and nothing else.

### PATCH /listings/:id · POST /listings/:id/sold · DELETE /listings/:id

Seller only (`403 NOT_LISTING_SELLER`). `sold` is idempotent and returns `changed: false` when it was already sold.

## 19. Events - PROVISIONAL

Designed from `events` and `event_rsvps` plus the priority line: organise occasions, invite people, see who is coming. There is **no invite route**: the spec has no invites table, and one was not invented. RSVP is open to anyone who can see the event.

`eventTime` is accepted as ISO-8601 (or anything `Date` parses) and stored and returned as UTC ISO-8601. `status` is one of `going`, `interested`, `declined`.

### POST /events

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `title` | string | yes | 1-120 |
| `eventTime` | string | yes | ISO-8601; stored as UTC |
| `location` | string | no | max 120, defaults to `online` |
| `isOnline` | boolean | no | defaults to true when there is no location |

`201 {"event":{"id","title","hostId","eventTime","location","isOnline","counts":{"going","interested","declined"},"myRsvp":null}}`

### GET /events

Query: `upcoming=1` (only events in the future), `mine=1` (hosted by me or answered by me), `cursor`, `limit`. Ordered by `eventTime` ascending, so the soonest event is first. Blocked hosts are excluded.

### GET /events/:id · PATCH /events/:id · DELETE /events/:id

The same event object. `PATCH` and `DELETE` are host-only (`403 NOT_EVENT_HOST`). The delete returns `{"deleted":true,"eventId","rsvpsDeleted":n}`.

### POST /events/:id/rsvp · DELETE /events/:id/rsvp

Body for the POST: `{"status":"going"}`. Response: `{"myRsvp":"going","counts":{"going":1,"interested":0,"declined":0},"eventId"}`. Changing your answer is the same call. The DELETE clears it and is idempotent (`removed: false` the second time). The host is notified the first time someone answers.

### GET /events/:id/attendees

Query: `status` (default `going`), `cursor`, `limit`.
`{"eventId","status":"going","items":[{"status","user":{"id","username","displayName","avatarUrl"}}],"nextCursor":null}`

---

## 20. Watch and Live - PROVISIONAL, metadata only

Designed from `lives`, `live_guests`, `live_comments`. Watch has no table in the spec, so `GET /watch` is a view over posts with `kind` `video` or `article`, not an invented table.

**There is no streaming transport in this build.** The API carries the room, the roster, the comments and the start/end state; it carries no audio and no video. Every live response includes `"transport": "none"` so the client cannot mistake it for a player. **The app must not present a live player that cannot play**: either the screen says the stream is not available, or the feature stays hidden until the transport is chosen (see `CONTRACT.md`, "Open question: the transport for Live and Spaces").

### GET /watch

`optionalAuth`. Query `cursor`, `limit`. Returns posts with `kind` `video` or `article`, newest first, each with its `mediaUrl` (the app plays it directly) and `series`.

```json
{ "items": [post…], "nextCursor": null, "transport": "none", "note": "Video posts carry a mediaUrl the app plays directly. There is no live stream transport in this build." }
```

### POST /lives

`{"title": "Cooking with Amal"}` → `201 {"live": {"id","title","hostId","host":{…},"status":"live","startedAt","endedAt":null,"guestCount":0,"commentCount":0,"transport":"none"}}`

### GET /lives

Query `status` = `live` (default) | `ended`, `cursor`, `limit`. Blocked hosts excluded. Same live object per item.

### GET /lives/:id

Adds `guests: [user…]` and `comments: [comment…]` (the newest 20).

### POST /lives/:id/end

Host only (`403 NOT_LIVE_HOST`). Sets `status: "ended"` and `endedAt`; idempotent.

### POST /lives/:id/guests/:userId · DELETE /lives/:id/guests/:userId

Host only; `:userId` accepts an id or a username. Both return the current roster: `{"guests":[user…],"guestCount":n,"liveId"}` (the DELETE adds `removed`). Adding a guest notifies them.

### GET /lives/:id/comments

Query `after=<commentId>` (only comments newer than that one, for polling), `cursor`, `limit`. Oldest first.

```json
{ "liveId": "…", "items": [ { "id", "liveId", "text", "createdAt", "author": { "id", "username", "displayName", "avatarUrl" } } ], "nextCursor": null }
```

### POST /lives/:id/comments

`{"text": "First!"}` → `201 {"comment": …}`. `400` once the room has ended: comments are closed, not silently dropped.

---

## 21. Shopping - PROVISIONAL, no payment

Designed from `products`, `cart`, `orders`, plus one additive table, `order_items`. **No money moves through this API**: `POST /orders` records an order, decrements stock and clears the cart, and charges nothing. Prices are stored as REAL exactly as the spec has them, but every total is computed in integer cents and rounded once.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `name` | string | yes | 1-120 |
| `price` | number | yes | 0 to 100000000, rounded to 2 decimals |
| `stock` | integer | no | 0-1000000, default 0 |

### POST /products · GET /products · GET /products/:id · PATCH /products/:id · DELETE /products/:id

`201 {"product": {"id","name","price","stock","inStock","sellerId","createdAt"}}`. `GET /products` takes `q`, `seller` (id or username), `cursor`, `limit`. The detail adds `seller`. Only the seller can edit (`403 NOT_PRODUCT_SELLER`).

**`DELETE /products/:id` refuses when the product has been ordered**: `409 PRODUCT_HAS_ORDERS` with the number of order lines, and the message says to set stock to 0 instead. Removing the thing a buyer can point at is not a silent seller decision.

### GET /cart · POST /cart/items · PATCH /cart/items/:productId · DELETE /cart/items/:productId

`POST /cart/items {"productId","qty"}` adds or increments; `PATCH {"qty":0}` removes the line. Every response is the whole cart:

```json
{ "cart": { "items": [ { "productId", "name", "qty", "unitPrice", "lineTotal", "available", "sellerId" } ], "itemCount": 3, "total": 400.48, "currency": "EGP" } }
```

The cart is priced from the current product rows on every read, so it cannot show a stale total after a seller edits a price.

### POST /orders · GET /orders · GET /orders/:id

`POST /orders` takes no body: it turns the cart into an order in one transaction.

```json
{ "order": { "id", "total": 400.48, "currency": "EGP", "createdAt", "itemCount": 3, "status": "placed",
  "items": [ { "productId", "name", "qty", "unitPrice", "lineTotal" } ],
  "note": "No payment was taken. This build records orders and does not charge a card." } }
```

Stock is decremented with a conditional update inside the transaction; if any line cannot be satisfied the whole order rolls back and returns `409 OUT_OF_STOCK` naming the product. Order lines store their own name and unit price at purchase time, so a later price edit cannot rewrite history. `GET /orders` is the buyer's own list; `GET /orders/:id` is `403 NOT_ORDER_OWNER` for anyone else.

---

## 22. Account deletion - irreversible

### GET /me/impact

Auth required. What `DELETE /me` would destroy, including content that is **not** the person's own. Read this and show it before deleting: invariant 5 in `CONTRACT.md`.

```json
{ "impact": { "groupsDeleted": 1, "groupPostsDeleted": 3, "groupCommentsDeleted": 5, "pagesDeleted": 1,
              "pagePostsDeleted": 2, "eventsDeleted": 1, "rsvpsDeleted": 7, "livesDeleted": 0,
              "liveCommentsDeleted": 0, "listingsDeleted": 2, "productsDeleted": 0 },
  "yourPosts": 12,
  "warning": "Deleting your account removes 3 post(s) written by other members in your groups, 5 of their comments, ...",
  "note": "Deleting your account also deletes content other people wrote inside it. This cannot be undone.",
  "totalAffectedRows": 21 }
```

### DELETE /me

Auth required, and it requires the **current password**, not just a token: this is the one irreversible action in the product.

```json
{ "password": "..." }
```

`200`:

```json
{ "deleted": true, "username": "dalia",
  "removed": { "groupsDeleted": 1, "groupPostsDeleted": 3, "posts": 12, "comments": 8, "messages": 30,
               "likes": 40, "bookmarks": 3, "follows": 9, "notifications": 15, "stories": 2, "notes": 1,
               "media": 4, "sessions": 2 },
  "note": "The account and its content are deleted. Every session was revoked. This cannot be undone." }
```

It is a **hard delete**: rows are removed, not flagged. Every refresh token is revoked, the media files are deleted, and the handler re-reads the user inside the transaction so a success can only be returned after the rows are gone. The person's comments are deleted too, so a deleted account's words do not sit under someone else's post.

Errors: `401 WRONG_PASSWORD` (nothing deleted, the session still works), `400 VALIDATION_ERROR` when the password is missing.

---

## 23. Faces and the composer preflight

### GET /media/faces?size=<px>

No auth. The cast's photographs with their native pixel size, so the client can ask "can this face carry the size I am about to draw" before rendering it.

```json
{ "requestedSize": 96, "count": 9,
  "items": [ { "file": "face1.jpg", "url": "/uploads/face1.jpg", "width": 128, "height": 128,
               "sharpAtPx": 128, "canCarry": true, "person": { "username": "ahmed65", "displayName": "أحمد رزق" } } ],
  "note": "canCarry is false when the source is smaller than the requested size: it will render soft, not broken." }
```

Every source here is 128x128, so `size=96` returns `canCarry: true` and `size=400` returns `false`. When larger photographs arrive the same call starts returning true with no client change.

### GET /posts/audience?groupId=&pageId=

Auth required. The composer asks this **before publishing** and shows the warning when the container is wider than the author's own setting.

```json
{ "audience": { "audience": "public_group", "visibleTo": "everyone",
  "container": { "type": "group", "id": "…", "name": "سكان المعادي", "private": false },
  "warning": "Your account shares with friends only, but this post goes into a public group: it will be visible to everyone." } }
```

`audience` is one of `public`, `friends`, `public_group`, `private_group`, `page`. `warning` is `null` when there is nothing to warn about. The same object is returned on `POST /posts`, `POST /groups/:id/posts` and `POST /pages/:id/posts` as `audience`, so a client that skipped the preflight still receives it.

---

## 15. Quick reference

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/` | no | service index |
| GET | `/health` | no | liveness + DB + AI status |
| GET | `/uploads/:filename` | no | serve uploaded media |
| POST | `/auth/register` | no | create account |
| POST | `/auth/login` | no | sign in |
| POST | `/auth/refresh` | refresh token | rotate tokens |
| POST | `/auth/logout` | yes | revoke session(s) |
| GET | `/auth/me` | yes | current user + counts |
| GET | `/search?q=` | yes | search posts, comments and author names |
| GET | `/users/search?q=` | yes | find people (excludes you and your friends) |
| GET | `/users/:id` | yes | profile |
| GET | `/users/by-username/:username` | yes | profile by handle |
| PATCH | `/users/:id` | yes (self) | edit profile |
| POST | `/users/:id/follow` | yes | follow |
| DELETE | `/users/:id/follow` | yes | unfollow |
| GET | `/users/:id/followers` | yes | followers list |
| GET | `/users/:id/following` | yes | following list |
| GET | `/users/:id/posts` | yes | a user's posts |
| POST | `/posts` | yes | create post/reel |
| GET | `/posts/:id` | yes | single post |
| DELETE | `/posts/:id` | yes (author) | delete post |
| GET | `/feed` | yes | friends/following/global feed |
| GET | `/reels` | yes | reels only |
| POST | `/posts/:id/like` | yes | like |
| DELETE | `/posts/:id/like` | yes | unlike |
| GET | `/posts/:id/comments` | yes | comments |
| POST | `/posts/:id/comments` | yes | add comment |
| DELETE | `/comments/:id` | yes (comment/post author) | delete comment |
| POST | `/media` | yes | upload file |
| GET | `/media` | yes | my uploads |
| DELETE | `/media/:id` | yes (owner) | delete upload |
| GET | `/notifications` | yes | list + unread count |
| POST | `/notifications/:id/read` | yes | mark one read |
| POST | `/notifications/read-all` | yes | mark all read |
| POST | `/friends/requests` | yes | send a friend request |
| GET | `/friends/requests` | yes | incoming + outgoing requests |
| POST | `/friends/requests/:id/accept` | yes (addressee) | accept |
| POST | `/friends/requests/:id/decline` | yes (addressee) | decline |
| DELETE | `/friends/requests/:id` | yes (requester) | cancel my request |
| GET | `/friends` | yes | my friends |
| DELETE | `/friends/:userId` | yes | unfriend |
| POST | `/users/:id/block` | yes | block a user |
| DELETE | `/users/:id/block` | yes | unblock |
| GET | `/blocks` | yes | my block list |
| GET | `/users/me/settings` | yes | account settings |
| PATCH | `/users/me/settings` | yes | change visibility / policies |
| PATCH | `/users/me/settings/notifications` | yes | notification preferences |
| PATCH | `/auth/password` | yes | change password |
| POST | `/messages` | yes | send a direct message |
| GET | `/messages/:userId` | yes | read a thread |
| POST | `/close-friends/:username` | yes | add a close friend |
| GET | `/people/suggestions` | yes | people you may know |
| POST | `/posts/:id/repost` | yes | repost |
| POST | `/posts/:id/bookmark` | yes | bookmark |
| GET | `/me/bookmarks` | yes | my bookmarks |
| POST | `/posts/:id/coauthor-response` | yes (invited) | accept or decline a collab |
| GET | `/feed/following` | yes | alias of /feed?scope=following |
| GET | `/feed/for-you` | yes | ranked feed |
| GET | `/explore` | yes | interest-based feed |
| GET | `/trending` | no | trending hashtags |
| POST | `/lists` | yes | create a list |
| POST | `/lists/:id/members/:username` | yes (owner) | add to a list |
| GET | `/lists/:id/feed` | yes | list feed |
| POST | `/stories` | yes | create a story |
| GET | `/stories` | yes | stories from people you follow |
| POST | `/stories/:id/view` | yes | mark a story viewed |
| GET | `/stories/:id/viewers` | yes (author) | who viewed it |
| POST | `/notes` | yes | post a 24 h note |
| GET | `/notes` | yes | notes from people you follow |
| GET | `/ai/status` | no | assistant configuration |
| POST | `/ai/chat` | yes | assistant (optional server-built context) |
| POST | `/groups` | yes | create a group (PROVISIONAL) |
| GET | `/groups` | optional | list groups (PROVISIONAL) |
| GET | `/groups/:id` | optional | one group (PROVISIONAL) |
| PATCH | `/groups/:id` | yes (admin) | edit a group |
| DELETE | `/groups/:id` | yes (admin) | delete a group and its posts |
| POST | `/groups/:id/join` | yes | join (active or pending) |
| POST | `/groups/:id/leave` | yes | leave |
| GET | `/groups/:id/members` | yes (member) | member list |
| POST | `/groups/:id/members/:userId/approve` | yes (admin) | approve a request |
| POST | `/groups/:id/members/:userId/ban` | yes (admin) | ban |
| DELETE | `/groups/:id/members/:userId/ban` | yes (admin) | unban |
| GET | `/groups/:id/posts` | optional | group feed |
| POST | `/groups/:id/posts` | yes (member) | post in a group |
| POST | `/pages` | yes | create a page (PROVISIONAL) |
| GET | `/pages` | optional | list pages |
| GET | `/pages/:id` | optional | one page, counts a view |
| PATCH | `/pages/:id` | yes (owner) | edit a page |
| DELETE | `/pages/:id` | yes (owner) | delete a page and its posts |
| POST | `/pages/:id/follow` | yes | follow |
| DELETE | `/pages/:id/follow` | yes | unfollow |
| GET | `/pages/:id/posts` | optional | page feed |
| POST | `/pages/:id/posts` | yes (owner) | post as the page |
| GET | `/pages/:id/insights` | yes (owner) | followers, posts, daily views |
| GET | `/groups/:id/delete-impact` | yes (admin) | what deleting the group would destroy |
| GET | `/pages/:id/delete-impact` | yes (owner) | what deleting the page would destroy |
| POST | `/events` | yes | create an event (PROVISIONAL) |
| GET | `/events` | optional | list events, soonest first |
| GET | `/events/:id` | optional | one event with counts |
| PATCH | `/events/:id` | yes (host) | edit an event |
| DELETE | `/events/:id` | yes (host) | delete an event and its RSVPs |
| POST | `/events/:id/rsvp` | yes | going / interested / declined |
| DELETE | `/events/:id/rsvp` | yes | clear my RSVP |
| GET | `/events/:id/attendees` | optional | who answered, by status |
| GET | `/watch` | optional | long video and articles (PROVISIONAL) |
| POST | `/lives` | yes | start a live room, metadata only |
| GET | `/lives` | optional | live rooms by status |
| GET | `/lives/:id` | optional | room, roster, newest comments |
| POST | `/lives/:id/end` | yes (host) | end the room |
| POST | `/lives/:id/guests/:userId` | yes (host) | add a guest |
| DELETE | `/lives/:id/guests/:userId` | yes (host) | remove a guest |
| GET | `/lives/:id/comments` | optional | comments, pollable with `after` |
| POST | `/lives/:id/comments` | yes | comment while the room is open |
| GET | `/me/impact` | yes | what DELETE /me would destroy |
| DELETE | `/me` | yes + password | delete the account, its content and its sessions |
| GET | `/media/faces` | no | cast photographs with native sizes |
| GET | `/posts/audience` | yes | who will see a post, and a warning when wider |
| POST | `/products` | yes | create a product (PROVISIONAL, no payment) |
| GET | `/products` | optional | search products |
| GET | `/products/:id` | optional | one product + seller |
| PATCH | `/products/:id` | yes (seller) | edit name, price or stock |
| DELETE | `/products/:id` | yes (seller) | delete, refused once ordered |
| GET | `/cart` | yes | my cart, priced live |
| POST | `/cart/items` | yes | add or increment |
| PATCH | `/cart/items/:productId` | yes | set quantity, 0 removes |
| DELETE | `/cart/items/:productId` | yes | remove a line |
| POST | `/orders` | yes | place the cart as an order, no payment |
| GET | `/orders` | yes | my orders |
| GET | `/orders/:id` | yes (buyer) | one order with its lines |
| POST | `/listings` | yes | create a listing (PROVISIONAL) |
| GET | `/listings` | optional | search listings |
| GET | `/listings/:id` | optional | one listing + seller |
| PATCH | `/listings/:id` | yes (seller) | edit a listing |
| POST | `/listings/:id/sold` | yes (seller) | mark sold |
| DELETE | `/listings/:id` | yes (seller) | delete a listing |

Idempotency notes for the client: `POST /users/:id/follow`, `DELETE /users/:id/follow`, `POST /posts/:id/like`, `DELETE /posts/:id/like` and `POST /notifications/:id/read` can be retried safely; a repeated call returns `200` with `created: false` / `removed: false`.

### POST /spaces

PROVISIONAL: designed from the `spaces` and `space_participants` tables. Metadata only, `"transport": "none"` in every response; this carries the room and the roster, not audio.

Auth required. Body: `title` (1-120), optional `scheduledFor` (ISO-8601). A future time makes the status `scheduled`, otherwise `live`. The host is added as a participant with role `host`.

```json
{ "space": { "id": "…", "title": "…", "hostId": "…", "host": { "id": "…", "username": "…", "displayName": "…", "avatarUrl": "…" }, "status": "live", "scheduledFor": null, "createdAt": "…", "roles": { "host": 1, "speaker": 0, "listener": 0 }, "transport": "none" } }
```

`400 VALIDATION_FAILED` on a bad body or an unparseable `scheduledFor`.

### GET /spaces

`optionalAuth`. Query: `status` (`live` default, or `scheduled`, `ended`), `cursor`, `limit`. Signed in, spaces hosted by anyone you have blocked, or who has blocked you, are left out.

```json
{ "status": "live", "items": [ { "id": "…", "title": "…", "roles": { "host": 1, "speaker": 0, "listener": 2 }, "transport": "none" } ], "nextCursor": null }
```

### GET /spaces/:id

`optionalAuth`. The room plus its roster grouped by role, oldest participant first. `404 SPACE_NOT_FOUND`; a blocked relationship answers `404 BLOCKED` rather than confirming the room exists.

```json
{ "space": { "id": "…", "roles": { "host": 1, "speaker": 1, "listener": 3 }, "transport": "none", "participants": [ { "role": "host", "user": { "id": "…", "username": "…" } } ] } }
```

### POST /spaces/:id/join

Auth required. Joining always makes you a `listener`; only the host promotes a speaker. Idempotent. `400 SPACE_ENDED` when the room has ended, `404 BLOCKED` against the host.

```json
{ "spaceId": "…", "role": "listener", "roles": { "host": 1, "speaker": 0, "listener": 1 } }
```

### POST /spaces/:id/leave

Auth required. The host cannot leave their own room (`403 HOST_CANNOT_LEAVE`); they end it instead.

```json
{ "left": true, "spaceId": "…", "roles": { "host": 1, "speaker": 0, "listener": 0 } }
```

### PATCH /spaces/:id/participants/:userId

Auth required, host only (`403 NOT_SPACE_HOST`). Body: `role`, one of `speaker` or `listener`. `404 NOT_IN_SPACE` if that user is not in the room, `400 VALIDATION_FAILED` if the target is the host. Promoting to `speaker` sends a `space_speaker` notification.

```json
{ "spaceId": "…", "userId": "…", "role": "speaker", "roles": { "host": 1, "speaker": 1, "listener": 0 } }
```

### POST /spaces/:id/end

Auth required, host only (`403 NOT_SPACE_HOST`). Idempotent: ending an ended room answers `200` with the same object.

```json
{ "space": { "id": "…", "status": "ended", "transport": "none" } }
```

### POST /communities

PROVISIONAL: designed from the `communities` and `community_members` tables, whose behaviour the spec file does not reach. Auth required. Body: `name` (1-120). The creator becomes `owner` and a member.

```json
{ "community": { "id": "…", "name": "…", "ownerId": "…", "owner": { "id": "…", "username": "…" }, "createdAt": "…", "roles": { "owner": 1, "moderator": 0, "member": 0 } } }
```

### GET /communities

`optionalAuth`. Query: `q` (name), `mine=1` (only communities you belong to; `401 AUTH_REQUIRED` when signed out), `cursor`, `limit`. Communities owned by someone you blocked, or who blocked you, are left out. Each item carries `myRole` (`owner` / `moderator` / `member` / `null`).

```json
{ "items": [ { "id": "…", "name": "…", "roles": { "owner": 1, "moderator": 0, "member": 3 }, "myRole": "member" } ], "nextCursor": null }
```

### GET /communities/:id

`optionalAuth`. The community, its `myRole`, and up to 100 members with roles. `404 COMMUNITY_NOT_FOUND`; a blocked relationship answers `404 BLOCKED`.

### PATCH /communities/:id

Owner or moderator (`403 NOT_COMMUNITY_MODERATOR`). Body: `name`. Returns `{ "community": … }`.

### GET /communities/:id/delete-impact

Owner only (`403 NOT_COMMUNITY_OWNER`). Deleting a community deletes every post written inside it, which is other people's content, so the client shows this before the user confirms.

```json
{ "communityId": "…", "posts": 12, "members": 5, "irreversible": true }
```

### DELETE /communities/:id

Owner only. The community's posts and memberships are deleted with it. The counts are returned so the caller can report what actually went.

```json
{ "deleted": true, "communityId": "…", "postsDeleted": 12, "membersDeleted": 5 }
```

### POST /communities/:id/join

Auth required. Joining makes you a `member`; idempotent. `404 BLOCKED` against the owner.

```json
{ "communityId": "…", "role": "member", "roles": { "owner": 1, "moderator": 0, "member": 1 } }
```

### POST /communities/:id/leave

Auth required. The owner cannot leave (`403 OWNER_CANNOT_LEAVE`); they delete it instead.

```json
{ "left": true, "communityId": "…", "roles": { "owner": 1, "moderator": 0, "member": 0 } }
```

### PATCH /communities/:id/members/:userId

Owner only. Body: `role`, `moderator` or `member`. `404 NOT_IN_COMMUNITY`, `400 VALIDATION_FAILED` when the target is the owner.

```json
{ "communityId": "…", "userId": "…", "role": "moderator", "roles": { "owner": 1, "moderator": 1, "member": 0 } }
```

### GET /communities/:id/posts

`optionalAuth`. The community's posts, filtered through the same visibility predicate as every other feed (author's settings, blocks, post visibility). `404 BLOCKED` for a blocked pair.

```json
{ "communityId": "…", "items": [ { "id": "…", "content": "…" } ], "nextCursor": null }
```

### POST /channels

PROVISIONAL: designed from `channels`, `channel_subs` and `channel_updates`. Auth required. Body: `name` (1-120).

```json
{ "channel": { "id": "…", "name": "…", "ownerId": "…", "owner": { "id": "…", "username": "…" }, "createdAt": "…", "subscriberCount": 0, "subscribed": false } }
```

### GET /channels

`optionalAuth`. Query: `q`, `mine=1` (`401 AUTH_REQUIRED` when signed out), `cursor`, `limit`. Channels owned by a blocked pair are left out. Each item carries `subscribed`.

```json
{ "items": [ { "id": "…", "name": "…", "subscriberCount": 4, "subscribed": true } ], "nextCursor": null }
```

### GET /channels/:id

`optionalAuth`. `404 CHANNEL_NOT_FOUND`, `404 BLOCKED` for a blocked pair.

### PATCH /channels/:id

Owner only (`403 NOT_CHANNEL_OWNER`). Body: `name`. Returns `{ "channel": … }`.

### DELETE /channels/:id

Owner only. Updates and subscriptions go with it. `{ "deleted": true, "channelId": "…", "updatesDeleted": 3, "subscribersRemoved": 4 }`.

### POST /channels/:id/subscribe

Auth required, idempotent. `{ "channelId": "…", "subscribed": true, "subscriberCount": 5 }`. `404 BLOCKED` against the owner.

### POST /channels/:id/unsubscribe

Auth required. `{ "channelId": "…", "subscribed": false, "unsubscribed": true, "subscriberCount": 4 }`.

### GET /channels/:id/updates

`optionalAuth`. Newest first. `{ "channelId": "…", "items": [ { "id": "…", "channelId": "…", "text": "…", "createdAt": "…" } ], "nextCursor": null }`.

### POST /channels/:id/updates

Owner only (`403 NOT_CHANNEL_OWNER`). Body: `text` (1-4000). Subscribers get a `channel_update` notification. `201 { "update": { "id": "…", "channelId": "…", "text": "…", "createdAt": "…" } }`.

### POST /guides

PROVISIONAL: designed from `guides` and `guide_items`. Auth required. Body: `title` (1-120).

```json
{ "guide": { "id": "…", "title": "…", "ownerId": "…", "createdAt": "…", "itemCount": 0 } }
```

### GET /guides

`optionalAuth`. Query: `q`, `mine=1`, `cursor`, `limit`. Blocked pairs are left out.

### GET /guides/:id

`optionalAuth`. The guide plus the posts in it the viewer may see, filtered through the same visibility predicate as every feed. `itemCount` is the owner's real count, `items` is what this viewer can see. `404 GUIDE_NOT_FOUND`, `404 BLOCKED`.

### PATCH /guides/:id

Owner only (`403 NOT_GUIDE_OWNER`). Body: `title`.

### DELETE /guides/:id

Owner only. The posts themselves are not touched. `{ "deleted": true, "guideId": "…", "itemsRemoved": 3, "postsDeleted": 0 }`.

### POST /guides/:id/items

Owner only. Body: `postId`. Adding the same post twice is idempotent. `404 POST_NOT_FOUND`. `201 { "guideId": "…", "postId": "…", "itemCount": 3 }`.

### DELETE /guides/:id/items/:postId

Owner only. `404 NOT_IN_GUIDE` when that post is not in the guide.

### POST /places

PROVISIONAL: designed from the `places` table. Auth required. Body: `name`, optional `category` (`restaurant`, `cafe`, `shop`, `service`, `park`, `other`), `lat` (-90..90), `lng` (-180..180).

```json
{ "place": { "id": "…", "name": "…", "category": "cafe", "lat": 30.0444, "lng": 31.2357, "createdBy": { "id": "…", "username": "…" }, "createdAt": "…" } }
```

### GET /places

`optionalAuth`. Query: `q` (name), `category`, `near=lat,lng` with `radiusM` (default 2000, max 50000), `cursor`, `limit`. With `near`, each item carries `distanceM`, computed with haversine after a SQL bounding box, and results are nearest first.

```json
{ "items": [ { "id": "…", "name": "…", "category": "cafe", "lat": 30.0444, "lng": 31.2357, "distanceM": 240 } ], "nextCursor": null }
```

### GET /places/:id

`404 PLACE_NOT_FOUND`.

### PATCH /places/:id

Creator only (`403 NOT_PLACE_CREATOR`). Any of `name`, `category`, `lat`, `lng`.

### DELETE /places/:id

Creator only. Posts that referenced the place keep their text. `{ "deleted": true, "placeId": "…", "postsDetached": 2 }`.

### GET /dating/profile

PROVISIONAL: designed from `dating_likes` and the `looking_for` column on users. Auth required. `{ "profile": { "lookingFor": "", "options": ["men","women","any"] } }`.

### PATCH /dating/profile

Auth required. Body: `lookingFor`, one of `men`, `women`, `any`, or `""` (not looking). Nothing else is editable here.

### GET /dating/candidates

Auth required. People who are looking for someone like you, whom you have not liked, excluding blocks in both directions and anyone with no preference set. `{ "items": [ { "id": "…", "username": "…", "displayName": "…", "avatarUrl": "…", "lookingFor": "any" } ], "limit": 20 }`.

### POST /dating/likes/:userId

Auth required. A like that is returned is a match: `200 { "liked": true, "matched": true, "userId": "…" }`, otherwise `201` with `matched: false`. `400 VALIDATION_FAILED` for yourself, `404 USER_NOT_FOUND` for an unknown user or a blocked pair. A match sends the other person a `dating_match` notification.

### DELETE /dating/likes/:userId

Auth required. Withdraws the like; a match stops being a match. `{ "liked": false, "removed": true, "userId": "…" }`.

### GET /dating/likes

Auth required. `{ "liked": [ { "id": "…", "username": "…" } ], "likedYou": 3 }`. The second is a count, never a list: a like is not disclosed to the person who did not give one.

### GET /dating/matches

Auth required. The mutual likes, newest first, each with `matchedAt`.

## Trends desk (operator)

Six routes, mounted from `src/routes/trends.js`, for the worker that fills the reels feed from outside sources. They are operator routes, not client routes: the app never calls them. Every one of them requires the operator token in `X-Worker-Token` (or `Authorization: Bearer <WORKER_ADMIN_TOKEN>`). Without `WORKER_ADMIN_TOKEN` set they answer outside production and refuse in production with `403 WORKER_TOKEN_NOT_CONFIGURED`.

### GET /trends/mix

Operator token. `{ mix, supply, next, note }`. `mix` is the scroll measured rather than described: `{ mixed, sample, byKind: {clip, news, post}, share, taggedShare, longestSubjectRun, longestSubject, topSubjects: [{subject, items}], rules }` over the last `?sample=` published items. The top-level `longestSubjectRun` measures the pool in the order the desk published it; `mixed` is the same measure after the mixer has ordered it, with `forced` for the picks nothing else could fill. Both are there because a pool that clusters is not the same thing as a scroll that clusters. `next` is the first twenty picks in mixer order, each with `forced` — true where nothing else could fill that slot, which is the number that says the pool is too narrow rather than the order being wrong.

The mixer's rules: no subject more than 2 in a row, no kind more than 3, a 45-point penalty for repeating the subject and 18 for repeating the kind. The subject cap never gives way: when nothing else can be placed, the item is placed and marked `forced`, so a narrow pool shows up as a number.

`supply` is the rates against what the desk actually has: `{ slotsPerHour: {video, post}, publishedLast24h: {bySource, videos, posts, perHour}, ceilingPerHour, gap, honest }`. At the rates he set that is 30 video slots and 60 post slots an hour. The post rate is reachable from the outside sources alone; the video rate is not without a YouTube key, and the entry says so rather than inventing a figure.

### GET /trends/status

What the desk is doing right now: whether the source switch is on, whether the scheduler is running, the source adapter in use and how it plays back, the interval, the rolling window, the publishing caps, today's quota spend against the budget, the share of the last day's reels that came from the desk, the storage it is responsible for, counts of decisions, the last run, and every adapter with its status (`ready`, `needs_key`, `blocked`) and the reason it is blocked.

### GET /trends/log?limit=&kind=&decision=&since=

The decision log, newest first. `limit` 1–500 (default 100), `kind` one of `clip`, `report`, `run`. Each row: `id`, `at`, `kind`, `subjectId`, `subjectTitle`, `decision` (`published`, `refused`, `held`, `retired`, `failed`, `skipped`), `reasonCode`, `reasonText`, `score`, `engine`, `evidence`, `postId`. This is the record of every call the desk made and why it made it.

### GET /trends/refusals?limit=

The refusal memory: one row per clip the desk refused for a reason about the clip itself (no creator, no link, unsafe, clickbait, not a clip, too short, too long, no local meaning, stale, not worth it). `source`, `sourceId`, `title`, `reasonCode`, `reasonText`, `refusedAt`, `timesSeen`. A clip in this table is refused on sight the next time it is offered.

### POST /trends/run

Body: `{ "job": "video" | "news", "cycle": 1 }`, both optional. `job` defaults to `video`; `cycle` advances the region rotation and is ignored by the news job. Runs one cycle immediately: fetch, judge, publish within the caps, retire what fell out of the window, write the run down. Returns the run summary (`fetched`, `accepted`, `refused`, `published`, `held`, `retired`, `unitsSpent`, `status`, `skipped`, `error`) and the decisions it made. The scheduler is unaffected. While the source switch is off the cycle is skipped with `skipped: "source_switched_off"`.

### POST /trends/kill

Body: `{ "enabled": false }` to take the source offline, `{ "enabled": true }` to bring it back. Off stops the loop and hides every clip the desk published from every read path — feeds, reels, profiles, search, direct links — in one statement, while the rest of the app keeps serving. Returns `{ enabled, hidden, schedulerRunning }`.

### POST /trends/reports

Body: `{ "text": "التطبيق بيهنج كل مرة أفتح الريلز", "reporterId": "optional" }`. Reads one complaint and returns `verdict` (`defect`, `joke`, `not_ours`, `feature_request`, `praise`, `unclear`), `severity`, `component`, `confidence`, `reason` and the `signals` that decided it. The decision is written to the same log with `kind: "report"`. Nothing is filed or fixed from this route.

## Clubs

A club is a name, two colours and two or three Arabic letters. There is no crest and no image URL in any of these responses: a club badge is a trademark we do not have, so the page is built to be complete without one.

Every item that belongs to a club carries it, in `/feed`, `/reels` and the club feed itself:

```json
"club": { "id": "ahly", "slug": "ahly", "name": "الأهلي", "initials": "أهل", "colorPrimary": "#C8102E" }
```

An item with no club has no `club` field. One club per item; a headline naming two clubs is tagged with the first one it names.

### GET /subjects?kind=

Optional auth. Every subject the app can show as a page. A club is a subject of kind `club`; the other kinds are `news_section`, `art`, `comedy`, `celebrity` and `social`. `{ items: [{ id, slug, kind, name, nameLatin, itemCount, lastItemAt, bar }], types: { <kind>: bar }, nextCursor: null }`.

Each type carries its own bar, because a comedy page and a club page do not go quiet on the same clock:

| kind | items | outlets | earns a page within | stops being one after |
| --- | --- | --- | --- | --- |
| club | 3 | 2 | 21 days | 14 quiet days |
| news_section | 2 | 2 | 7 days | 3 quiet days |
| art | 2 | 2 | 30 days | 21 quiet days |
| comedy | 2 | 2 | 14 days | 7 quiet days |
| celebrity | 2 | 2 | 14 days | 10 quiet days |
| social | 2 | 1 | 3 days | 2 quiet days |

### GET /subjects/:slug

Optional auth. `{ subject, items, page, filled }`.

`subject` is `{ id, slug, kind, name, nameLatin, bar, sources: { news: { query, url, lastFetchedAt }, channel: { state, channelId, title } } }`. `items` are the same shape `/feed` returns, each with `subjectContext: { role, fresh, note }` where `role` is `own`, `user` or `suggested`. `page` is `{ own, user, related, suggested, total, wanted, shortfall }`.

A subject page fills itself from its own Google News query on the first visit and on later visits when it is short, capped per request: `WORKER_SUBJECT_FILL_PER_REQUEST` (2 by default) items are pulled at most, so a screen showing a dozen subjects does not wait on a dozen fetches. `?fill=0` turns the pull off for that request.

### POST /subjects/:slug/follow · DELETE /subjects/:slug/follow

Auth. Following a subject is the strongest, longest-lived signal in the profile: `{ following, subject, halfLifeDays }`.

### POST /profile/signals

Auth. `{ signal, subjectId?, subjectKind?, postId?, progress? }` where `signal` is one of `follow`, `like`, `comment`, `share`, `open`, `watch`. `progress` is 0 to 1 for `watch`. Answers `201 { id, profile: { signals, subjects, kinds }, halfLives }`.

### GET /profile

Auth. `{ signals, hasSignals, subjects: [{subject, weight}], kinds: [{kind, weight}], follows, halfLives, weights }`. The weights are decayed to now, so the numbers are what the desk is ranking with right now.

Signals and their half-lives in days: follow 90, share 45, comment 30, like 21, watch 14, open 3. A signal lifts its subject hard and its kind by a quarter of that, so following برشلونة raises برشلونة and football a little, and a comedy like reaches the next comedy without drowning the clubs. The profile is the relevance term in the mixer; with no signals it adds nothing and the scroll is the unpersonalised one.

### POST /subjects

Operator token and auth. `{ kind, name, slug?, nameLatin?, aliases?, newsQuery? }` registers a subject; the answer is `201 { subject }` with the type's bar. This is the whole of "add a new kind of page": a row with a type, a name and a query.

### GET /clubs

Optional auth. `{ "items": [ …club… ], "nextCursor": null, "bar": { … } }`, ordered by live items, then followers, then name.

A club is:

```
{ id, slug, name, nameLatin, initials, colorPrimary, colorSecondary,
  itemCount,          // live items the page can show right now
  observedItems,      // published items that have mentioned the club, ever
  lastItemAt, followerCount, followedByMe,
  imageUrl: null,     // there is no crest, ever
  status,             // page | candidate | retired
  reason,             // "6 item(s) over 2 day(s) from اليوم السابع (3), صدى البلد (3)"
  evidence: { items, firstItemAt, lastItemAt, outlets: [{outlet, n}], bar },
  league: { code, name } | null,
  people: [ { name, n } ],          // players and coaches learned from its own items
  relatedClubs: [ { id, slug, name, initials, colorPrimary, reason } ],
  sources: {
    news:    { query, url, lastFetchedAt, published },
    channel: { state, channelId, title, lastFetchedAt, published },
    desk:    { published },
    users:   { published }
  } }
```

Clubs are discovered, not declared. A club becomes a page at 3 published items from 2 different outlets within 21 days; it stops being a page after 14 quiet days or when no live item is left. `?include=candidates` also returns the candidates and the retired ones.

### GET /clubs/:id

Optional auth. `:id` is the slug or the id, which is the same string. A candidate or a retired club answers `404 CLUB_NOT_FOUND`: it has no page.

`{ club, items, page, filled, nextCursor }`

`items` are the same shape `/feed` returns, each with two additions:

```
club:        { id, slug, name, initials, colorPrimary }   // the tag
clubContext: { role, fresh, note }
```

`clubContext.role` is one of `own` (the club's own news or clips), `user` (a post by a person in the app), `related` (about the club's players or coach without naming the club), `suggested` (the rest of its competition, then sport in general). `note` is the sentence the app can show as the label, and `fresh` is whether it is inside the 7-day window. The app never has to infer which is which.

`page` counts what the page is made of:

```
{ own, ownFresh, user, related, suggested, total, wanted, shortfall, ownTotal }
```

`shortfall: true` means the page could not be filled to `wanted` and says so rather than padding itself with noise.

`filled` is present only when this request pulled the club's own sources, and reports what that pull did: `{ club, news: {ok, fetched, published}, channel: {ok, fetched, published, resolved}, refused, published, unitsSpent }`.

The page fills itself. Its own Google News query and its own YouTube channel are pulled on their own clocks, so a club page is not empty for a club nobody has written about today, and it does not depend on there being any users in the app.

### GET /clubs/:id/feed

Optional auth. The first page is the whole page (its own items, then the top-ups, each labelled); with `?cursor=` it is the club's own items alone, cursor paginated. The items alone, newest first, cursor paginated: `{ "club": {…}, "items": [ … ], "nextCursor": "…" }`. Same item shape as `/feed`, including `source` and `club`, so the app reuses one card.

### POST /clubs/:id/follow

Auth required. `{ "following": true, "followerCount": 12 }`. Idempotent.

### DELETE /clubs/:id/follow

Auth required. `{ "following": false, "followerCount": 11 }`. Idempotent.
