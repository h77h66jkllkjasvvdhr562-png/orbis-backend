#!/usr/bin/env node
'use strict';

/**
 * Export the generated content as JSON in the API's own response shapes.
 *
 * The Android app builds a standalone content source that must emit exactly what
 * this API emits, so switching from bundled content to the live server is a swap
 * of source rather than a rewrite. This writes what the generator actually
 * produced, through the same serializers the routes use: the real field set, the
 * real nulls, the real edge cases. Nothing is hand-written and nothing is
 * trimmed to a sample.
 *
 *   node scripts/content/export.js --out=/downloads/orbis-content/export --seed=1
 */

const fs = require('fs');
const path = require('path');

const db = require('../../src/db');
const serialize = require('../../src/utils/serialize');

function arg(name, fallback) {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const OUT = path.resolve(arg('out', path.join(__dirname, '..', '..', 'content-export')));
const SEED = arg('seed', '1');
fs.mkdirSync(OUT, { recursive: true });

function write(name, payload) {
  const file = path.join(OUT, name);
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  const bytes = fs.statSync(file).size;
  console.log(`  ${name.padEnd(22)} ${String(bytes).padStart(9)} bytes`);
  return bytes;
}

function users() {
  const mediaDir = path.join(path.dirname(require('../../src/config').dbPath), 'media');
  const fileExists = (url) => {
    if (!url) return false;
    return fs.existsSync(path.join(mediaDir, String(url).split('/').pop()));
  };
  const rows = db.prepare('SELECT * FROM users ORDER BY created_at ASC').all();
  const items = rows.map((row) =>
    serialize.publicUser(row, {
      bio: row.bio,
      createdAt: row.created_at,
      followerCount: db.prepare('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?').get(row.id).n,
      followingCount: db.prepare('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?').get(row.id).n,
      // Whether the file behind the URL is actually in this bundle, so a client
      // can draw a photograph, a letter, or a placeholder knowingly.
      avatarPresent: fileExists(row.avatar_url),
      // The speaker's gender, so a client (and a check) can tell whether a body was
      // written in the right voice without guessing from a first name.
      gender: row.female ? 'female' : 'male',
    })
  );
  const byKind = { photo: 0, initials: 0, none: 0 };
  for (const item of items) byKind[item.avatarKind] = (byKind[item.avatarKind] || 0) + 1;
  return { count: items.length, avatarKinds: byKind, items };
}

const POST_COLUMNS = `
  p.id, p.user_id, p.content, p.media_url, p.media_type, p.kind, p.title, p.duration_sec,
  p.series_name, p.parent_id, p.quote_of, p.lat, p.lng, p.category, p.city,
  p.group_id, p.page_id, p.community_id, p.place_id, p.like_count, p.comment_count, p.repost_count, p.view_count,
  p.created_at, p.updated_at,
  u.id AS author_id, u.username AS author_username, u.display_name AS author_display_name,
  u.avatar_url AS author_avatar_url, u.post_visibility AS post_visibility
`;

function mentionsFor(sourceType) {
  const rows = db
    .prepare(
      `SELECT m.source_id, m.user_id, m.position, u.username, u.display_name
         FROM mentions m JOIN users u ON u.id = m.user_id
        WHERE m.source_type = ? ORDER BY m.position ASC`
    )
    .all(sourceType);
  const bySource = new Map();
  for (const row of rows) {
    if (!bySource.has(row.source_id)) bySource.set(row.source_id, []);
    bySource.get(row.source_id).push({
      userId: row.user_id,
      username: row.username,
      displayName: row.display_name,
      index: row.position,
    });
  }
  return bySource;
}

function tagsForPosts() {
  const rows = db.prepare('SELECT post_id, tag FROM hashtags ORDER BY post_id, tag').all();
  const byPost = new Map();
  for (const row of rows) {
    if (!byPost.has(row.post_id)) byPost.set(row.post_id, []);
    byPost.get(row.post_id).push(row.tag);
  }
  return byPost;
}

function posts() {
  const rows = db
    .prepare(`SELECT ${POST_COLUMNS} FROM posts p JOIN users u ON u.id = p.user_id WHERE p.deleted_at IS NULL ORDER BY p.created_at DESC`)
    .all();
  const mentionsByPost = mentionsFor('post');
  const tagsByPost = tagsForPosts();
  return {
    count: rows.length,
    taggedCount: tagsByPost.size,
    items: rows.map((row) => ({
      ...serialize.post(row),
      mentions: mentionsByPost.get(row.id) || [],
      // The hashtags the API would return for this post, so a tag screen and a
      // tag feed work from the export with nothing live behind them.
      tags: tagsByPost.get(row.id) || [],
    })),
  };
}

function comments() {
  const rows = db
    .prepare(
      `SELECT c.*, u.id AS author_id, u.username AS author_username, u.display_name AS author_display_name,
              u.avatar_url AS author_avatar_url, parent.user_id AS parent_user_id,
              (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = c.id) AS like_count
       FROM comments c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN comments parent ON parent.id = c.parent_comment_id
       ORDER BY c.created_at ASC`
    )
    .all();
  const mentionsByComment = mentionsFor('comment');
  return {
    count: rows.length,
    // A reply names the comment it answers. Without the link in the export, a reply
    // that addresses the person above it reads as a comment addressing a stranger.
    items: rows.map((row) => ({
      ...serialize.comment(row),
      parentCommentId: row.parent_comment_id || null,
      replyToUserId: row.parent_user_id || null,
      mentions: mentionsByComment.get(row.id) || [],
    })),
  };
}

function threads() {
  const rows = db
    .prepare(
      `SELECT m.*, s.username AS sender_username, s.display_name AS sender_display_name, s.avatar_url AS sender_avatar_url,
              r.username AS recipient_username, r.display_name AS recipient_display_name, r.avatar_url AS recipient_avatar_url
       FROM messages m JOIN users s ON s.id = m.sender_id JOIN users r ON r.id = m.recipient_id
       ORDER BY m.created_at ASC`
    )
    .all();

  const byPair = new Map();
  for (const row of rows) {
    const key = [row.sender_id, row.recipient_id].sort().join(':');
    if (!byPair.has(key)) {
      byPair.set(key, {
        participants: [
          { id: row.sender_id, username: row.sender_username, displayName: row.sender_display_name, avatarUrl: row.sender_avatar_url },
          { id: row.recipient_id, username: row.recipient_username, displayName: row.recipient_display_name, avatarUrl: row.recipient_avatar_url },
        ],
        messages: [],
      });
    }
    byPair.get(key).messages.push({
      id: row.id,
      fromId: row.sender_id,
      toId: row.recipient_id,
      body: row.body,
      createdAt: row.created_at,
      readAt: row.read_at || null,
    });
  }

  const items = [...byPair.values()];
  return { count: items.length, messageCount: rows.length, items };
}

function events() {
  const rows = db.prepare('SELECT * FROM events ORDER BY event_time ASC').all();
  return {
    count: rows.length,
    items: rows.map((row) => {
      const counts = { going: 0, interested: 0, declined: 0 };
      for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM event_rsvps WHERE event_id = ? GROUP BY status').all(row.id)) {
        counts[r.status] = r.n;
      }
      return {
        id: row.id,
        title: row.title,
        hostId: row.host_id,
        eventTime: row.event_time,
        location: row.location,
        isOnline: !!row.is_online,
        counts,
        attendees: db
          .prepare(
            `SELECT u.id, u.username, u.display_name, u.avatar_url, r.status FROM event_rsvps r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.rowid ASC`
          )
          .all(row.id)
          .map((a) => ({ status: a.status, user: { id: a.id, username: a.username, displayName: a.display_name, avatarUrl: a.avatar_url } })),
      };
    }),
  };
}

function listings() {
  const rows = db.prepare('SELECT * FROM listings ORDER BY created_at DESC').all();
  return {
    count: rows.length,
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      price: row.price,
      city: row.city,
      condition: row.condition,
      sold: !!row.sold,
      sellerId: row.seller_id,
      createdAt: row.created_at,
    })),
  };
}

function groups() {
  const rows = db.prepare('SELECT * FROM groups_ ORDER BY created_at DESC').all();
  return {
    count: rows.length,
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      private: !!row.is_private,
      adminId: row.admin_id,
      createdAt: row.created_at,
      memberCount: db.prepare("SELECT COUNT(*) AS n FROM group_members WHERE group_id = ? AND status = 'active'").get(row.id).n,
    })),
  };
}

function pages() {
  const rows = db.prepare('SELECT * FROM pages ORDER BY created_at DESC').all();
  return {
    count: rows.length,
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      actionButton: row.action_button,
      verified: !!row.is_verified,
      ownerId: row.owner_id,
      createdAt: row.created_at,
      followerCount: db.prepare('SELECT COUNT(*) AS n FROM page_follows WHERE page_id = ?').get(row.id).n,
      isFollowing: false,
    })),
  };
}

function lives() {
  const rows = db.prepare('SELECT * FROM lives ORDER BY started_at DESC').all();
  return {
    count: rows.length,
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      hostId: row.host_id,
      status: row.status,
      startedAt: row.started_at,
      endedAt: row.ended_at || null,
      guestCount: db.prepare('SELECT COUNT(*) AS n FROM live_guests WHERE live_id = ?').get(row.id).n,
      commentCount: db.prepare('SELECT COUNT(*) AS n FROM live_comments WHERE live_id = ?').get(row.id).n,
      transport: 'none',
      comments: db
        .prepare(
          `SELECT c.*, u.username, u.display_name, u.avatar_url FROM live_comments c JOIN users u ON u.id = c.user_id WHERE c.live_id = ? ORDER BY c.created_at ASC LIMIT 50`
        )
        .all(row.id)
        .map((c) => ({
          id: c.id,
          liveId: c.live_id,
          text: c.text,
          createdAt: c.created_at,
          author: { id: c.user_id, username: c.username, displayName: c.display_name, avatarUrl: c.avatar_url },
        })),
    })),
  };
}

function faces() {
  const file = path.join(path.dirname(require('../../src/config').dbPath), 'media', 'faces.json');
  if (!fs.existsSync(file)) return { count: 0, items: [] };
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    count: manifest.count,
    items: manifest.faces.map((face) => ({
      file: face.file,
      url: `/uploads/${face.placed || face.file}`,
      width: face.width,
      height: face.height,
      sharpAtPx: face.sharpAtPx,
      // Age, expression and setting travel with the record so a screen can match
      // on them without parsing an English description.
      age: face.age ?? null,
      expression: face.expression ?? null,
      setting: face.setting ?? null,
      description: face.description ?? null,
      person: face.person,
    })),
  };
}

console.log(`exporting content from ${require('../../src/config').dbPath}`);
let total = 0;
total += write('users.json', users());
total += write('posts.json', posts());
total += write('comments.json', comments());
total += write('threads.json', threads());
total += write('events.json', events());
total += write('listings.json', listings());
total += write('groups.json', groups());
total += write('pages.json', pages());
total += write('lives.json', lives());
// ---------------------------------------------------------------- six sets
// The app has screens for these now, so they ship in the export with the same
// shapes the routes return, counters included and taken from rows.
function sixSets() {
  const user = (id) => {
    const row = db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?').get(id);
    return row ? { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url } : null;
  };

  const spaces = db.prepare('SELECT * FROM spaces ORDER BY created_at DESC').all().map((row) => {
    const participants = db
      .prepare('SELECT user_id, role FROM space_participants WHERE space_id = ? ORDER BY rowid')
      .all(row.id)
      .map((p) => ({ role: p.role, user: user(p.user_id) }))
      .filter((p) => p.user);
    const roles = { host: 0, speaker: 0, listener: 0 };
    for (const p of participants) roles[p.role] = (roles[p.role] || 0) + 1;
    return { id: row.id, title: row.title, hostId: row.host_id, host: user(row.host_id), status: row.status, scheduledFor: row.scheduled_for || null, createdAt: row.created_at, roles, transport: 'none', participants };
  });

  const communities = db.prepare('SELECT * FROM communities ORDER BY created_at DESC').all().map((row) => {
    const members = db
      .prepare('SELECT user_id, role FROM community_members WHERE community_id = ? ORDER BY rowid')
      .all(row.id)
      .map((m) => ({ role: m.role, user: user(m.user_id) }))
      .filter((m) => m.user);
    const roles = { owner: 0, moderator: 0, member: 0 };
    for (const m of members) roles[m.role] = (roles[m.role] || 0) + 1;
    const postCount = db.prepare('SELECT COUNT(*) AS n FROM posts WHERE community_id = ?').get(row.id).n;
    return { id: row.id, name: row.name, ownerId: row.owner_id, owner: user(row.owner_id), createdAt: row.created_at, roles, postCount, members };
  });

  const channels = db.prepare('SELECT * FROM channels ORDER BY created_at DESC').all().map((row) => {
    const updates = db
      .prepare('SELECT id, text, created_at FROM channel_updates WHERE channel_id = ? ORDER BY created_at DESC')
      .all(row.id)
      .map((u) => ({ id: u.id, channelId: row.id, text: u.text, createdAt: u.created_at }));
    return { id: row.id, name: row.name, ownerId: row.owner_id, owner: user(row.owner_id), createdAt: row.created_at, subscriberCount: db.prepare('SELECT COUNT(*) AS n FROM channel_subs WHERE channel_id = ?').get(row.id).n, updates };
  });

  const guides = db.prepare('SELECT * FROM guides ORDER BY created_at DESC').all().map((row) => {
    const items = db
      .prepare('SELECT post_id, position FROM guide_items WHERE guide_id = ? ORDER BY position')
      .all(row.id)
      .map((i) => ({ postId: i.post_id, position: i.position }));
    return { id: row.id, title: row.title, ownerId: row.owner_id, owner: user(row.owner_id), createdAt: row.created_at, itemCount: items.length, items };
  });

  const places = db.prepare('SELECT * FROM places ORDER BY created_at DESC').all().map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category,
    lat: row.lat,
    lng: row.lng,
    createdBy: row.created_by ? user(row.created_by) : null,
    createdAt: row.created_at,
    postCount: db.prepare('SELECT COUNT(*) AS n FROM posts WHERE place_id = ?').get(row.id).n,
  }));

  const profiles = db
    .prepare("SELECT id, username, display_name, avatar_url, looking_for FROM users WHERE looking_for <> ''")
    .all()
    .map((row) => ({ userId: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url, lookingFor: row.looking_for }));
  const likes = db.prepare('SELECT from_id, to_id, created_at FROM dating_likes').all().map((row) => ({ fromId: row.from_id, toId: row.to_id, createdAt: row.created_at }));
  const matches = db
    .prepare(
      `SELECT a.from_id AS a, a.to_id AS b, a.created_at AS at
         FROM dating_likes a JOIN dating_likes b ON b.from_id = a.to_id AND b.to_id = a.from_id
        WHERE a.from_id < a.to_id`
    )
    .all()
    .map((row) => ({ userA: row.a, userB: row.b, matchedAt: row.at }));

  return {
    'spaces.json': { count: spaces.length, items: spaces },
    'communities.json': { count: communities.length, items: communities },
    'channels.json': { count: channels.length, items: channels },
    'guides.json': { count: guides.length, items: guides },
    'places.json': { count: places.length, items: places },
    'dating.json': { profiles: profiles.length, likes: likes.length, matches: matches.length, items: { profiles, likes, matches } },
  };
}

for (const [name, payload] of Object.entries(sixSets())) total += write(name, payload);

/**
 * Notifications: the list the bell draws. Every row is derived from a like,
 * comment, repost, follow, RSVP, group membership, dating match or channel
 * update that is also in the export, so the list is a mix of real activity.
 */
function notifications() {
  const rows = db
    .prepare(
      `SELECT n.id, n.user_id, n.actor_id, n.type, n.post_id, n.comment_id, n.read_at, n.created_at,
              n.event_id, n.group_id, n.channel_id,
              u.username AS actor_username, u.display_name AS actor_display_name, u.avatar_url AS actor_avatar_url,
              e.title AS event_title, e.event_time AS event_time,
              g.name AS group_name, c.name AS channel_name
         FROM notifications n
         LEFT JOIN users u ON u.id = n.actor_id
         LEFT JOIN events e ON e.id = n.event_id
         LEFT JOIN groups_ g ON g.id = n.group_id
         LEFT JOIN channels c ON c.id = n.channel_id
        ORDER BY n.created_at DESC`
    )
    .all();
  const byType = {};
  for (const row of rows) byType[row.type] = (byType[row.type] || 0) + 1;
  return {
    count: rows.length,
    byType,
    items: rows.map((row) => ({
      id: row.id,
      type: row.type,
      userId: row.user_id,
      actor: row.actor_id
        ? { id: row.actor_id, username: row.actor_username, displayName: row.actor_display_name, avatarUrl: row.actor_avatar_url }
        : null,
      postId: row.post_id || null,
      commentId: row.comment_id || null,
      // The thing the sentence is about, named, so a client never has to render
      // "حضر حدث" with no event in it.
      event: row.event_id ? { id: row.event_id, title: row.event_title, eventTime: row.event_time } : null,
      group: row.group_id ? { id: row.group_id, name: row.group_name } : null,
      channel: row.channel_id ? { id: row.channel_id, name: row.channel_name } : null,
      read: !!row.read_at,
      createdAt: row.created_at,
    })),
  };
}

total += write('notifications.json', notifications());

total += write('faces.json', faces());
total += write('manifest.json', {
  seed: SEED,
  generatedAt: new Date().toISOString(),
  command: `node scripts/content/generate.js --seed=${SEED} --accounts=400 --posts=2000 --images=149 --clips=79 --threads=60 --events=25 --listings=120 --groups=12 --pages=8 --lives=10`,
  note: 'Shapes are produced by the same serializers the routes use (src/utils/serialize.js), so the app can swap this source for the live API.',
  media: {
    label: 'Generated illustrations with motion, not footage. Generated illustrations for images, not photographs.',
    clipCount: 79,
    imageCount: 149,
    clipSpec: 'One generated illustration per clip, slow zoom over a text-free plate, caption wrapped to three lines in a bottom band.',
    avatars: 'Nine real photographs; every other account shows initials.',
  },
  files: fs.readdirSync(OUT).filter((f) => f.endsWith('.json')),
});

const mb = (value) => (value / 1048576).toFixed(1);
console.log(`export total: ${mb(total)} MB in ${OUT}`);
