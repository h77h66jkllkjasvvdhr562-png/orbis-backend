# Notifications: what exists, what does not

This document exists so nobody promises Ahmed a banner on his lock screen that
this build cannot deliver.

## What exists today: in-app notifications, from real rows

Notifications are rows in the `notifications` table, written when something real
happens: someone likes your post, comments on it, replies to your comment,
follows you, reposts you, mentions you, or accepts your follow request. The app
reads them with two routes:

| What the app does | Route | Notes |
| --- | --- | --- |
| Load the bell / list | `GET /notifications` | Newest first, cursor paged, `?unreadOnly=true` filters |
| Clear the badge | `POST /notifications/:id/read` | One row |
| Count the badge | `GET /notifications` response | `unreadCount` on every call |

The app has to poll, or refresh when a screen opens. Nothing arrives while the
app is closed. Every count is read from the rows that produce it, and the
counter sweep checks `unreadCount` against the rows on every run.

## What does not exist: push

There is no push notification in this build. No FCM project, no device token, no
send path. A closed app gets nothing. If someone says "he will get a
notification on his phone", the honest version is: he will see it the next time
he opens the app.

## What push would need, in order

1. **A Google project with Firebase Cloud Messaging enabled.** Someone with
   access to Ahmed's Google account has to create it, because it is his
   identity and his app. Nothing here can create that account or accept its
   terms. The deliverable is a service account JSON and the FCM project ID.
   FCM's free tier covers this scale; there is no charge for the first million
   messages a month, so this is not a money decision, it is an account decision.

2. **The app has to register its device token.** On first run, after login, the
   Android client asks FCM for a registration token and sends it to the server.
   That needs one new route and one new table (below). The token rotates: FCM
   can issue a new one at any time, and the app must re-send it. Tokens also
   expire when the app is uninstalled or the device is wiped.

3. **The server has to store tokens per device, not per user.** A person can
   have a phone and a tablet. The table would be:

   ```
   device_tokens(
     id            TEXT PRIMARY KEY,
     user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     token         TEXT NOT NULL UNIQUE,
     platform      TEXT NOT NULL CHECK (platform IN ('android','ios')),
     app_version   TEXT,
     created_at    TEXT NOT NULL,
     last_seen_at  TEXT NOT NULL
   )
   ```

   And two routes: `POST /devices` (register or refresh a token, idempotent on
   the token) and `DELETE /devices/:token` (on logout, so the next person on the
   phone does not get the last person's notifications).

4. **The notification path changes in one place.** Everything today goes through
   one function that inserts a notification row. Push adds a step after the row
   is committed: look up the recipient's live tokens, send to each, and prune
   tokens FCM reports as unregistered. The row stays the source of truth: if the
   push fails, the notification still exists and the app still shows it. Push
   must never be the only record of something that happened.

5. **Secrets and configuration.** The service account JSON goes in an
   environment variable or a mounted file, never in the repo, and never in a
   response. The server needs to sign an OAuth assertion with it (a JWT with the
   FCM scope), cache the resulting access token for about an hour, and use HTTP
   v1 to send. One more `npm` dependency or a small signing module; no SDK is
   installed today.

6. **What push cannot fix.** Delivery is best-effort. Android battery
   optimisation, Doze and OEM task killers all drop messages, so push is an
   addition to the in-app list, never a replacement for it. Nothing in the app
   should behave differently because a push was or was not delivered.

## The boundary, stated once

- **Item 2 is done with in-app notifications**: rows from real activity, a list
  route, a read route, an unread count that matches its rows, and a test that
  proves each one.
- **Push is a separate piece of work** that starts with a Google project and a
  device token route, and it is not part of "notifications work".
- Anything that promises a notification arriving on a closed phone is promising
  work that has not been done.
