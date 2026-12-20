# Mentions: what exists, what a mention would need

Item 7 of the list is "hashtags and mentions". Half of it exists. This document
says which half, so nobody builds a screen for the missing half expecting a
server that answers.

## Hashtags: already there

- `#القاهرة` and `#cairo` are both extracted at write time by
  `src/services/hashtags.js`, stored one row per post and tag with the post's
  category and city.
- `GET /posts/:id` returns `tags` for a post, `GET /explore` and `GET /trending`
  use the tags table, and the content export carries them.
- Arabic tags work because the extractor is Unicode-aware, not ASCII.

Nothing is missing for a hashtag screen. What the app still has to do is make the
tag text tappable and open a tag feed, which the routes already support.

## Mentions: nothing exists

There is no parsing, no table, no notification type, no route and no field. A
post that says `@mai_elkholy` is a string with an at-sign in it, and nothing
happens. That is the honest state.

## What a mention needs, end to end

1. **Usernames have to be mentionable without ambiguity.** They already are:
   `usernameFor` produces `[a-z0-9._]` only, no spaces and no Arabic letters, so
   `@` followed by those characters is unambiguous in Arabic text. A handle is
   matched case-insensitively.

2. **Parse at write time, in one place.** A `mentions.js` service next to
   `hashtags.js`, called from the same place hashtags are called on post create,
   comment create and comment reply. Rules: at most ten mentions per item,
   duplicates collapse, the author mentioning themselves is dropped, an unknown
   handle is left as plain text and never fails the write, and a mention of
   someone who cannot see the post (private account not followed, blocked either
   way) produces no row and no notification.

3. **A table, written in the same transaction as the item.**

   ```
   mentions(
     id          TEXT PRIMARY KEY,
     source_type TEXT NOT NULL CHECK (source_type IN ('post','comment')),
     source_id   TEXT NOT NULL,
     user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     actor_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at  TEXT NOT NULL,
     UNIQUE (source_type, source_id, user_id)
   )
   ```

   Derived-on-read parsing would be cheaper to build and wrong in two ways: a
   renamed handle would rewrite history, and a mention of a blocked person would
   reappear the moment the block was lifted.

4. **A notification type.** `src/utils/notify.js` needs `mention` added to
   `PREF_BY_TYPE`, backed by a new preference column `notif_mention` defaulting
   on, and one call from the parse step. It inherits the existing rules: no
   self-notification, no notification across a block, no notification when the
   recipient muted that type. The in-app list needs no change: it already renders
   whatever type it is given, and `PUSH-NOTIFICATIONS.md` already says what push
   would add on top.

5. **Fields on the item, so the app does not re-parse.** Additive only:
   `mentions: [{ username, userId, index }]` on a post and on a comment, where
   `index` is the character offset in the text so the client can style the exact
   span without a second parser. Existing clients ignore unknown fields, so this
   breaks nothing.

6. **One read route.** `GET /users/:username/mentions` (cursor paged, same shape
   as `GET /posts/:id/likes`) for a "mentions of me" screen, and
   `GET /me/mentions` as an alias. Visibility and blocks apply exactly as they do
   everywhere else: the same `blocks.userExclusion` predicate at row selection.

7. **The export.** `posts.json` and `comments.json` gain the same `mentions`
   array so the offline screens and the live server agree, which is the rule the
   export already lives by.

8. **Tests, and each one proved to bite.**
   - a post mentioning `@mai_elkholy` creates one row and one notification;
   - the same handle twice creates one;
   - mentioning yourself creates none;
   - a blocked pair creates none, in both directions;
   - a private author's post mentioning a stranger creates none;
   - an unknown handle is left as text and the write still succeeds;
   - eleven mentions is rejected or truncated (pick one and document it);
   - `mentions` on the item match the rows, and the unread count matches them;
   - the docs gate stays at its exact route count.

9. **Content.** The seeded timeline needs mentions that point at real accounts,
   in comments and posts, or the screen is empty on first open. That is a
   generator change and a re-export, the same shape as the notifications work.

## Size

A day, if nothing surprises: parse, table, notification type, additive fields,
one route, export, tests. The app's side is separate work: making the span
tappable, opening a profile, and a "mentions" screen that reads the route.

## Why the block rule appears twice

The block rule is enforced twice on the mention path: once explicitly
(`blocks.isBlockedEither` in `mentions.record`) and once through the visibility
predicate (`canSee`, which refuses a viewer blocked from the author). That is not
dead code and it must not be removed as duplication. Each one covers a case the
other does not: the explicit check covers a mention on a public post, where
visibility would happily allow the read, and the visibility check covers a
mention on a private post by a stranger, where no block exists at all. The test
proves it: removing only the explicit check changes nothing, because visibility
already refuses a blocked viewer, and removing both fails three checks including
the private-post leak. A future reader deleting either one as redundant will
reopen one of those two holes.

## The boundary, stated once

- Hashtags: server side done, export done. The app can build that screen today.
- Mentions: nothing on the server. A screen built now would show plain text with
  an at-sign in it, and tapping it would do nothing.
