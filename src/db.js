'use strict';

/**
 * SQLite access layer. One file, no external database server.
 * WAL mode keeps reads fast while writes are in flight.
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email         TEXT UNIQUE COLLATE NOCASE,
  phone         TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  bio           TEXT NOT NULL DEFAULT '',
  avatar_url    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  family_id   TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT,
  replaced_by TEXT,
  created_at  TEXT NOT NULL,
  user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);

CREATE TABLE IF NOT EXISTS posts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content       TEXT NOT NULL DEFAULT '',
  media_url     TEXT,
  media_type    TEXT,
  kind          TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'reel')),
  like_count    INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_kind ON posts(kind, created_at DESC);

CREATE TABLE IF NOT EXISTS likes (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_likes_user ON likes(user_id);
CREATE TABLE IF NOT EXISTS comment_likes (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_comment_likes_user ON comment_likes(user_id);

CREATE TABLE IF NOT EXISTS comments (
  id                TEXT PRIMARY KEY,
  post_id           TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_comment_id TEXT REFERENCES comments(id) ON DELETE SET NULL,
  content           TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  deleted_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at DESC);

CREATE TABLE IF NOT EXISTS follows (
  follower_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id <> following_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  type       TEXT NOT NULL,
  post_id    TEXT REFERENCES posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  friend_request_id TEXT REFERENCES friend_requests(id) ON DELETE CASCADE,
  read_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);

-- Mentions: written when a post or comment is created, never parsed at read
-- time. Parsing on read would let a renamed handle rewrite history and would
-- bring a blocked person back the moment the block was lifted.
CREATE TABLE IF NOT EXISTS mentions (
  id          TEXT PRIMARY KEY,
  source_type TEXT NOT NULL CHECK (source_type IN ('post', 'comment')),
  source_id   TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  UNIQUE (source_type, source_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON mentions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mentions_source ON mentions(source_type, source_id);

CREATE TABLE IF NOT EXISTS media (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename      TEXT NOT NULL,
  original_name TEXT,
  mime_type     TEXT NOT NULL,
  size          INTEGER NOT NULL,
  url           TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Friendship. A friendship is DERIVED: it exists exactly while there is a row
-- with status = 'accepted' for the pair. No separate friends table to drift
-- out of sync.
-- pair_key is the two user ids sorted and joined, so a request in either
-- direction produces the same key. The two partial unique indexes are what
-- make duplicate and crossed requests impossible at the database level:
--   * only one pending request may exist per pair (either direction)
--   * only one accepted friendship may exist per pair
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS friend_requests (
  id            TEXT PRIMARY KEY,
  requester_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pair_key      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at    TEXT NOT NULL,
  responded_at  TEXT,
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_friend_requests_pending_pair
  ON friend_requests(pair_key) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS idx_friend_requests_accepted_pair
  ON friend_requests(pair_key) WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS idx_friend_requests_addressee
  ON friend_requests(addressee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_friend_requests_requester
  ON friend_requests(requester_id, created_at DESC);

-- Blocking. One row per direction; the API treats the relation as mutual for
-- visibility and interaction, so either row hides both people from each other.
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);

-- Direct messages. Minimal on purpose: the point here is that messagePolicy has
-- something real to enforce.
CREATE TABLE IF NOT EXISTS messages (
  id           TEXT PRIMARY KEY,
  sender_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  read_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, recipient_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Features from the platform spec (CONTRACT.md): close friends, reposts,
-- bookmarks, views, hashtags, lists, stories, notes, post coauthors.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS close_friends (
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, friend_id),
  CHECK (owner_id <> friend_id)
);

CREATE TABLE IF NOT EXISTS reposts (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_reposts_user ON reposts(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bookmarks (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS post_views (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  viewer_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS hashtags (
  post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag      TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  city     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (post_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_hashtags_tag ON hashtags(tag);
CREATE INDEX IF NOT EXISTS idx_hashtags_post ON hashtags(post_id);

CREATE TABLE IF NOT EXISTS lists (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lists_owner ON lists(owner_id);

CREATE TABLE IF NOT EXISTS list_members (
  list_id    TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (list_id, user_id)
);

CREATE TABLE IF NOT EXISTS stories (
  id                 TEXT PRIMARY KEY,
  author_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content            TEXT NOT NULL DEFAULT '',
  media_url          TEXT,
  media_type         TEXT,
  close_friends_only INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stories_created ON stories(created_at DESC);

CREATE TABLE IF NOT EXISTS story_views (
  story_id   TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  viewer_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (story_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS notes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_created ON notes(created_at DESC);

CREATE TABLE IF NOT EXISTS post_coauthors (
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS groups_ (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  admin_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_private  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_groups_created ON groups_(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS group_members (
  group_id   TEXT NOT NULL REFERENCES groups_(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'banned')),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id, status);

CREATE TABLE IF NOT EXISTS pages (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT '',
  action_button TEXT NOT NULL DEFAULT 'Contact',
  is_verified   INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pages_created ON pages(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS page_follows (
  page_id    TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (page_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_page_follows_user ON page_follows(user_id);

CREATE TABLE IF NOT EXISTS page_views (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  day     TEXT NOT NULL,
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, day)
);

CREATE TABLE IF NOT EXISTS listings (
  id         TEXT PRIMARY KEY,
  seller_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  price      REAL NOT NULL,
  city       TEXT NOT NULL DEFAULT '',
  condition  TEXT NOT NULL DEFAULT 'used',
  sold       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_listings_created ON listings(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_listings_city ON listings(city, created_at DESC);

CREATE TABLE IF NOT EXISTS events (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  host_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_time TEXT NOT NULL,
  location   TEXT NOT NULL DEFAULT 'online',
  is_online  INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_events_time ON events(event_time);

CREATE TABLE IF NOT EXISTS event_rsvps (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status   TEXT NOT NULL CHECK (status IN ('going', 'interested', 'declined')),
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_event_rsvps_user ON event_rsvps(user_id, status);

CREATE TABLE IF NOT EXISTS lives (
  id         TEXT PRIMARY KEY,
  host_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'ended')),
  started_at TEXT NOT NULL,
  ended_at   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_lives_status ON lives(status, started_at DESC);

CREATE TABLE IF NOT EXISTS live_guests (
  live_id TEXT NOT NULL REFERENCES lives(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (live_id, user_id)
);

CREATE TABLE IF NOT EXISTS live_comments (
  id         TEXT PRIMARY KEY,
  live_id    TEXT NOT NULL REFERENCES lives(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_comments ON live_comments(live_id, created_at, id);

CREATE TABLE IF NOT EXISTS products (
  id         TEXT PRIMARY KEY,
  seller_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  price      REAL NOT NULL,
  stock      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_created ON products(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS cart (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty        INTEGER NOT NULL DEFAULT 1,
  added_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  total      REAL NOT NULL,
  currency   TEXT NOT NULL DEFAULT 'EGP',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);

-- Added by this design, not in the spec: orders stores only a total, so an
-- order could not say what was bought or at what price. Additive only.
CREATE TABLE IF NOT EXISTS order_items (
  order_id   TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  name       TEXT NOT NULL,
  qty        INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS channels (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channels_created ON channels(created_at DESC);

CREATE TABLE IF NOT EXISTS channel_subs (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS channel_updates (
  id         TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_updates_channel ON channel_updates(channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS guides (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guides_owner ON guides(owner_id);

CREATE TABLE IF NOT EXISTS guide_items (
  guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guide_id, post_id)
);

CREATE TABLE IF NOT EXISTS places (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL DEFAULT 'restaurant',
  lat        REAL NOT NULL,
  lng        REAL NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_places_category ON places(category);

CREATE TABLE IF NOT EXISTS dating_likes (
  from_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id)
);

CREATE TABLE IF NOT EXISTS spaces (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  host_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'scheduled', 'ended')),
  scheduled_for  TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spaces_status ON spaces(status, created_at DESC);

CREATE TABLE IF NOT EXISTS space_participants (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role     TEXT NOT NULL DEFAULT 'listener' CHECK (role IN ('host', 'speaker', 'listener')),
  PRIMARY KEY (space_id, user_id)
);

CREATE TABLE IF NOT EXISTS communities (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_communities_created ON communities(created_at DESC);

CREATE TABLE IF NOT EXISTS community_members (
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'moderator', 'member')),
  PRIMARY KEY (community_id, user_id)
);

-- ---------------------------------------------------------------------------
-- The trends desk (src/worker). Its memory lives in the same database as
-- everything else, on purpose: the one thing a restart must not lose is what it
-- already published, what it refused and why. A second database beside this one
-- would be a second thing to back up and a second thing to forget.
--
-- worker_clips.hidden is the per-clip half of the source switch: /trends/kill
-- sets it for every clip at once, and services/visibility.js drops those rows
-- from every read path, so the source goes offline without the app going down.
CREATE TABLE IF NOT EXISTS worker_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS worker_clips (
  id            TEXT PRIMARY KEY,
  source        TEXT NOT NULL,
  source_id     TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  creator_name  TEXT NOT NULL DEFAULT '',
  creator_url   TEXT NOT NULL DEFAULT '',
  original_url  TEXT NOT NULL DEFAULT '',
  embed_url     TEXT NOT NULL DEFAULT '',
  thumbnail_url TEXT NOT NULL DEFAULT '',
  duration_sec  INTEGER NOT NULL DEFAULT 0,
  published_at  TEXT,
  region        TEXT NOT NULL DEFAULT '',
  region_score  INTEGER NOT NULL DEFAULT 0,
  quality_score INTEGER NOT NULL DEFAULT 0,
  decision      TEXT NOT NULL,
  reason_code   TEXT NOT NULL,
  reason_text   TEXT NOT NULL DEFAULT '',
  post_id       TEXT REFERENCES posts(id) ON DELETE SET NULL,
  media_url     TEXT NOT NULL DEFAULT '',
  storage_key   TEXT NOT NULL DEFAULT '',
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  hidden        INTEGER NOT NULL DEFAULT 0,
  -- The rolling window. retired_at set means the clip has stepped aside: the row
  -- and the attribution stay, the feed stops serving it, the bytes are dropped.
  retired_at       TEXT,
  media_purged_at  TEXT,
  first_seen_at TEXT NOT NULL,
  decided_at    TEXT NOT NULL,
  UNIQUE (source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_worker_clips_post ON worker_clips(post_id);
CREATE INDEX IF NOT EXISTS idx_worker_clips_hidden ON worker_clips(hidden, decision);

CREATE TABLE IF NOT EXISTS worker_refusals (
  source      TEXT NOT NULL,
  source_id   TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  reason_code TEXT NOT NULL,
  reason_text TEXT NOT NULL DEFAULT '',
  refused_at  TEXT NOT NULL,
  times_seen  INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (source, source_id)
);

CREATE TABLE IF NOT EXISTS worker_decisions (
  id            TEXT PRIMARY KEY,
  at            TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('clip', 'report', 'run')),
  subject_id    TEXT NOT NULL DEFAULT '',
  subject_title TEXT NOT NULL DEFAULT '',
  decision      TEXT NOT NULL,
  reason_code   TEXT NOT NULL DEFAULT '',
  reason_text   TEXT NOT NULL DEFAULT '',
  score         INTEGER,
  engine        TEXT NOT NULL DEFAULT 'rules',
  evidence      TEXT NOT NULL DEFAULT '{}',
  post_id       TEXT
);
CREATE INDEX IF NOT EXISTS idx_worker_decisions_at ON worker_decisions(at DESC);
CREATE INDEX IF NOT EXISTS idx_worker_decisions_kind ON worker_decisions(kind, at DESC);

CREATE TABLE IF NOT EXISTS worker_runs (
  id          TEXT PRIMARY KEY,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  source      TEXT NOT NULL,
  regions     TEXT NOT NULL DEFAULT '',
  fetched     INTEGER NOT NULL DEFAULT 0,
  accepted    INTEGER NOT NULL DEFAULT 0,
  refused     INTEGER NOT NULL DEFAULT 0,
  published   INTEGER NOT NULL DEFAULT 0,
  units_spent INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'running',
  error       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_worker_runs_started ON worker_runs(started_at DESC);

-- What the desk's clips actually did, one row per clip per day, and the priors
-- it reads back. The first week of real traffic is the only chance to learn what
-- works in this feed; without these two tables that signal is thrown away.
CREATE TABLE IF NOT EXISTS worker_clip_stats (
  clip_id     TEXT NOT NULL,
  day         TEXT NOT NULL,
  views       INTEGER NOT NULL DEFAULT 0,
  likes       INTEGER NOT NULL DEFAULT 0,
  comments    INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (clip_id, day)
);

CREATE TABLE IF NOT EXISTS worker_priors (
  key        TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  mean_rate  REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Clubs. A club is a name, two colours and two or three letters, and no crest:
-- a badge is a trademark we do not have. The catalogue lives in
-- src/worker/clubs.js and is copied here so a club page can be joined and
-- counted in SQL.
CREATE TABLE IF NOT EXISTS clubs (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  name_latin      TEXT NOT NULL DEFAULT '',
  initials        TEXT NOT NULL,
  color_primary   TEXT NOT NULL,
  color_secondary TEXT NOT NULL,
  -- A club is discovered, not declared. 'candidate' means it has been seen but
  -- not often enough to be a page; 'page' means it earned one; 'retired' means
  -- it stopped appearing and stopped being a page. Nothing here is permanent.
  status          TEXT NOT NULL DEFAULT 'candidate',
  source          TEXT NOT NULL DEFAULT 'discovered',
  item_count      INTEGER NOT NULL DEFAULT 0,
  first_item_at   TEXT,
  last_item_at    TEXT,
  outlets         TEXT NOT NULL DEFAULT '[]',
  -- The competition the club plays in, used to top up a thin page with the rest
  -- of its league. A discovered club inherits it from the seed club it appears
  -- next to; '' when nothing says, and then the page does not pretend.
  league          TEXT NOT NULL DEFAULT '',
  -- The names a user post has to contain to belong on this club's page.
  aliases         TEXT NOT NULL DEFAULT '[]',
  -- Players and coaches the desk has learned from the club's own items: names
  -- that keep appearing next to the club, so an item about one of them belongs
  -- on the page even when it never names the club. Derived, never a roster.
  people          TEXT NOT NULL DEFAULT '[]',
  promoted_at     TEXT,
  retired_at      TEXT,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS club_follows (
  club_id    TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_club_follows_user ON club_follows(user_id);

-- Every club an ingested item names, not only the one it is tagged with. This is
-- what lets a page suggest the clubs that actually appear beside it, and what
-- finds the rest of a league for a thin page.
CREATE TABLE IF NOT EXISTS club_mentions (
  club_id    TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  post_id    TEXT NOT NULL,
  at         TEXT NOT NULL,
  PRIMARY KEY (club_id, post_id)
);
CREATE INDEX IF NOT EXISTS idx_club_mentions_post ON club_mentions(post_id);

-- Subjects: anything the app shows as a page. A club is a subject of kind
-- 'club' whose id is its clubs.id, so the club contract keeps working; a news
-- section, art, comedy, a celebrity or a social wave is a subject of another
-- kind. The pipeline reads the subject, not the noun.
CREATE TABLE IF NOT EXISTS subjects (
  id            TEXT PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL,
  name          TEXT NOT NULL,
  name_latin    TEXT NOT NULL DEFAULT '',
  aliases       TEXT NOT NULL DEFAULT '[]',
  news_query    TEXT NOT NULL DEFAULT '',
  channel_id    TEXT NOT NULL DEFAULT '',
  channel_title TEXT NOT NULL DEFAULT '',
  channel_state TEXT NOT NULL DEFAULT 'unresolved',
  status        TEXT NOT NULL DEFAULT 'active',
  item_count    INTEGER NOT NULL DEFAULT 0,
  last_item_at  TEXT,
  last_news_at  TEXT,
  last_channel_at TEXT,
  source_counts TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subjects_kind ON subjects(kind, status);

CREATE TABLE IF NOT EXISTS subject_items (
  subject_id TEXT NOT NULL,
  post_id    TEXT NOT NULL,
  role       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  at         TEXT NOT NULL,
  PRIMARY KEY (subject_id, post_id)
);
CREATE INDEX IF NOT EXISTS idx_subject_items ON subject_items(subject_id, at DESC);

-- Names the desk has seen once and not yet trusts. A name from a single
-- headline is usually a person, a place or a word, so a discovered club is only
-- created after the name has turned up twice; until then it waits here.
CREATE TABLE IF NOT EXISTS club_pending (
  name    TEXT NOT NULL,
  outlet  TEXT NOT NULL DEFAULT '',
  at      TEXT NOT NULL,
  PRIMARY KEY (name, outlet, at)
);
CREATE INDEX IF NOT EXISTS idx_club_pending_name ON club_pending(name);

-- Every handle the desk tried for a subject, and what came back. A wrong guess
-- is remembered so it is not retried every cycle, and a right one is kept.
CREATE TABLE IF NOT EXISTS channel_tries (
  kind       TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  handle     TEXT NOT NULL,
  result     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  at         TEXT NOT NULL,
  PRIMARY KEY (kind, subject_id, handle)
);

-- Kinds, as data: the taxonomy is rows, not a switch in the code.
CREATE TABLE IF NOT EXISTS kinds (
  id             TEXT PRIMARY KEY,
  label_ar       TEXT NOT NULL,
  form           TEXT NOT NULL DEFAULT 'video',
  slots_per_hour INTEGER NOT NULL DEFAULT 6,
  created_at     TEXT NOT NULL
);

-- Sources that feed a kind rather than a subject: a comedy channel is not a
-- club anyone follows, it is a source that feeds comedy.
CREATE TABLE IF NOT EXISTS kind_sources (
  kind          TEXT NOT NULL,
  ref           TEXT NOT NULL,
  label         TEXT NOT NULL,
  channel_id    TEXT NOT NULL DEFAULT '',
  channel_title TEXT NOT NULL DEFAULT '',
  state         TEXT NOT NULL DEFAULT 'candidate',
  detail        TEXT NOT NULL DEFAULT '',
  last_at       TEXT,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (kind, ref)
);

-- What was served, to whom and when. An item served to this reader should not
-- come back to them for a while: a repeat is worse than something old they have
-- not seen.
CREATE TABLE IF NOT EXISTS feed_serves (
  request_id TEXT NOT NULL,
  user_id    TEXT,
  post_id    TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT '',
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feed_serves_user ON feed_serves(user_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_serves_request ON feed_serves(request_id);

-- What one reader is into: every signal with the subject it points at, decaying
-- on its own half-life. A follow lives for months, an open for days.
CREATE TABLE IF NOT EXISTS profile_signals (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal       TEXT NOT NULL,
  subject_id   TEXT,
  subject_kind TEXT,
  post_id      TEXT,
  progress     REAL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profile_signals_user ON profile_signals(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subject_follows (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id   TEXT NOT NULL,
  subject_kind TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, subject_id)
);

-- Quota, per day and per source. YouTube is a budget, not a tap: clubs poll their
-- own channels, and the ledger is what lets the desk say what is left before it
-- spends it. The day is a Pacific day, because that is when YouTube resets.
CREATE TABLE IF NOT EXISTS quota_usage (
  day        TEXT NOT NULL,
  source     TEXT NOT NULL,
  units      INTEGER NOT NULL DEFAULT 0,
  calls      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, source)
);
`;

/**
 * Add a column to an existing table when an older database predates it.
 * SQLite has no "ADD COLUMN IF NOT EXISTS", so check PRAGMA table_info first.
 */
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

db.exec(SCHEMA);
ensureColumn('notifications', 'friend_request_id', 'TEXT REFERENCES friend_requests(id) ON DELETE CASCADE');
// A reply names the comment it answers. Without the link a reply that addresses the
// person above it reads as a comment addressing a stranger.
ensureColumn('comments', 'parent_comment_id', 'TEXT REFERENCES comments(id) ON DELETE SET NULL');

// Account settings and notification preferences, added after the first release.
ensureColumn('users', 'post_visibility', "TEXT NOT NULL DEFAULT 'public'");
ensureColumn('users', 'friend_request_policy', "TEXT NOT NULL DEFAULT 'everyone'");
ensureColumn('users', 'message_policy', "TEXT NOT NULL DEFAULT 'everyone'");
ensureColumn('users', 'notif_friend_request', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'notif_like', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'notif_mention', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('mentions', 'position', 'INTEGER NOT NULL DEFAULT 0');
// A notification has to be renderable as a sentence. "حضر حدث" needs to know
// which event, so the target travels with the row instead of being guessed from
// the actor.
ensureColumn('notifications', 'event_id', 'TEXT');
ensureColumn('notifications', 'group_id', 'TEXT');
ensureColumn('notifications', 'channel_id', 'TEXT');
ensureColumn('users', 'notif_comment', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'notif_mute_all', 'INTEGER NOT NULL DEFAULT 0');

// Post fields the platform spec carries (CONTRACT.md route 10).
ensureColumn('posts', 'title', "TEXT NOT NULL DEFAULT ''");
ensureColumn('posts', 'duration_sec', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('posts', 'series_name', "TEXT NOT NULL DEFAULT ''");
ensureColumn('posts', 'parent_id', 'TEXT REFERENCES posts(id) ON DELETE CASCADE');
ensureColumn('posts', 'quote_of', 'TEXT REFERENCES posts(id) ON DELETE SET NULL');
ensureColumn('posts', 'lat', 'REAL');
ensureColumn('posts', 'lng', 'REAL');
ensureColumn('posts', 'category', "TEXT NOT NULL DEFAULT 'general'");
ensureColumn('posts', 'city', "TEXT NOT NULL DEFAULT ''");
ensureColumn('posts', 'group_id', 'TEXT REFERENCES groups_(id) ON DELETE CASCADE');
ensureColumn('posts', 'page_id', 'TEXT REFERENCES pages(id) ON DELETE CASCADE');
ensureColumn('posts', 'community_id', 'TEXT REFERENCES communities(id) ON DELETE CASCADE');
ensureColumn('posts', 'place_id', 'TEXT REFERENCES places(id) ON DELETE SET NULL');
ensureColumn('posts', 'repost_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('posts', 'view_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'looking_for', "TEXT NOT NULL DEFAULT ''");
// Who an account is: a real person, the desk itself, or a seeded demo account.
// Nothing a demo account posted may reach the feed: the app carries what outside
// sources said, and a fake person is not a source.
ensureColumn('users', 'account_kind', "TEXT NOT NULL DEFAULT 'real'");
// Which club an ingested item is about, if any. One club per item, and null when
// nothing matched: general sport belongs to no club.
ensureColumn('worker_clips', 'club_id', 'TEXT');
// How fast a thing is being talked about, which is not the same as how recently
// it was published: something from 2019 can be trending now.
ensureColumn('worker_clips', 'velocity', 'REAL NOT NULL DEFAULT 0');
// A club page is filled from more than its own news, and it says which is which.
ensureColumn('clubs', 'league', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clubs', 'aliases', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('clubs', 'people', "TEXT NOT NULL DEFAULT '[]'");
// A club fills its own page from its own sources, on its own clock.
ensureColumn('clubs', 'news_query', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clubs', 'channel_id', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clubs', 'channel_title', "TEXT NOT NULL DEFAULT ''");
ensureColumn('clubs', 'channel_state', "TEXT NOT NULL DEFAULT 'unresolved'");
ensureColumn('clubs', 'last_news_at', 'TEXT');
ensureColumn('clubs', 'last_channel_at', 'TEXT');
ensureColumn('clubs', 'source_counts', "TEXT NOT NULL DEFAULT '{}'");

/**
 * The first release constrained posts.kind to ('post','reel'). The platform spec
 * adds 'video' and 'article', and SQLite cannot alter a CHECK constraint, so the
 * table is rebuilt once. Foreign keys are off for the swap; other tables keep
 * referencing "posts" by name, which exists again after the rename.
 */
function migratePostsKindConstraint() {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'posts'")
    .get();
  if (!row || !row.sql) return false;
  if (!/CHECK\s*\(\s*kind IN/i.test(row.sql)) return false;
  if (row.sql.includes("'video'")) return false;

  const newSql = row.sql
    .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?posts/i, 'CREATE TABLE posts_new')
    .replace(/CHECK\s*\(\s*kind IN\s*\([^)]*\)\s*\)/i, "CHECK (kind IN ('post', 'reel', 'video', 'article'))");

  db.pragma('foreign_keys = OFF');
  try {
    db.exec('DROP TABLE IF EXISTS posts_new');
    db.exec(newSql);
    const oldCols = db.prepare('PRAGMA table_info(posts)').all().map((c) => c.name);
    const newCols = db.prepare('PRAGMA table_info(posts_new)').all().map((c) => c.name);
    const shared = oldCols.filter((c) => newCols.includes(c));
    db.exec(`INSERT INTO posts_new (${shared.join(', ')}) SELECT ${shared.join(', ')} FROM posts`);
    db.exec('DROP TABLE posts');
    db.exec('ALTER TABLE posts_new RENAME TO posts');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_kind ON posts(kind, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_parent ON posts(parent_id);
    `);
  } finally {
    db.pragma('foreign_keys = ON');
  }
  return true;
}

migratePostsKindConstraint();

/** Quick health probe used by GET /health. */
function ping() {
  const row = db.prepare('SELECT 1 AS ok').get();
  return row && row.ok === 1;
}

module.exports = db;
module.exports.ping = ping;
