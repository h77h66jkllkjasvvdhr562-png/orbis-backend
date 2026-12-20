'use strict';

/**
 * Demo data: three users with real avatars, posts, one reel, likes, comments,
 * follows, one friendship, and believable Egyptian-Arabic message threads.
 *
 * Safe to run more than once. On a re-run it does not duplicate anything, and it
 * re-applies the documented demo password and avatar to the demo accounts, so a
 * database seeded by an older build cannot leave a demo login broken while this
 * script still prints the password.
 *
 *   npm run seed
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const db = require('../src/db');
const config = require('../src/config');
const search = require('../src/services/search');

const DEMO_PASSWORD = 'OrbisDemo123!';

// Avatars are real photographs bundled with the server and served from /static.
// layla and nour are women, omar is a man; nobody shares a photo.
const DEMO_USERS = [
  {
    username: 'layla',
    email: 'layla@orbis.demo',
    phone: '+201000000001',
    displayName: 'Layla Hassan',
    bio: 'Photographer. Cairo sunsets and strong coffee.',
    avatar: 'facew1.jpg', // woman
  },
  {
    username: 'omar',
    email: 'omar@orbis.demo',
    phone: '+201000000002',
    displayName: 'Omar Khaled',
    bio: 'Android dev. Building small things that work.',
    avatar: 'face1.jpg', // man
  },
  {
    username: 'nour',
    email: 'nour@orbis.demo',
    phone: '+201000000003',
    displayName: 'Nour Adel',
    bio: 'Food, film, and long walks along the Nile.',
    avatar: 'facew2.jpg', // woman
  },
];

const DEMO_POSTS = [
  { author: 'layla', content: 'Golden hour over the Nile. No filter needed.', kind: 'post' },
  { author: 'omar', content: 'Shipped the first Orbis build today. Small wins count.', kind: 'post' },
  { author: 'nour', content: 'Koshari for lunch, again. Zero regrets.', kind: 'post' },
  { author: 'layla', content: 'A 12 second clip from the rooftop tonight.', kind: 'reel', mediaUrl: '/uploads/demo-reel.mp4', mediaType: 'video' },
];

// minutesAgo keeps every timestamp in the past no matter when the seed runs,
// and spreads the threads over three days so relative labels differ in the app.
const DEMO_MESSAGES = [
  // Layla <-> Omar
  { from: 'layla', to: 'omar', minutesAgo: 4300, body: 'عامل إيه يا عمر؟ إيه أخبار الأبلكيشن؟', read: true },
  { from: 'omar', to: 'layla', minutesAgo: 4250, body: 'شغال الحمد لله، لسه بظبط صفحة البروفايل', read: true },
  { from: 'layla', to: 'omar', minutesAgo: 2900, body: 'لو عايز صور للتصميم عندي شوية من الرووف', read: true },
  { from: 'omar', to: 'layla', minutesAgo: 2870, body: 'يا سلام، ابعتيلي أحسن تلاتة وأنا أحطهم في الديمو', read: true },
  { from: 'layla', to: 'omar', minutesAgo: 1450, body: 'بعتهم على الجروب، بص عليهم وقولي رأيك', read: true },
  { from: 'omar', to: 'layla', minutesAgo: 210, body: 'شفتهم، التالتة جامدة جدًا. هحطها في الشاشة الرئيسية', read: false },

  // Nour <-> Layla
  { from: 'nour', to: 'layla', minutesAgo: 2880, body: 'فطارك إيه النهاردة؟', read: true },
  { from: 'layla', to: 'nour', minutesAgo: 2840, body: 'كشري زي كل يوم 😄', read: true },
  { from: 'nour', to: 'layla', minutesAgo: 1440, body: 'لازم نخرج الأسبوع ده، في مطعم جديد في الزمالك', read: true },
  { from: 'layla', to: 'nour', minutesAgo: 240, body: 'أنا موافقة، حددي اليوم وأنا أظبط الدنيا', read: false },

  // Nour <-> Omar
  { from: 'nour', to: 'omar', minutesAgo: 2880, body: 'عمر، الأبلكيشن بيشتغل على أندرويد قديم؟', read: true },
  { from: 'omar', to: 'nour', minutesAgo: 2830, body: 'بيشتغل من 8 وطالع، أقل من كده هيحتاج نسخة مخففة', read: true },
  { from: 'nour', to: 'omar', minutesAgo: 120, body: 'تمام، شكرًا يا عمر 🙏', read: false },
];

function publicUrl(relative) {
  return config.publicBaseUrl ? `${config.publicBaseUrl}${relative}` : relative;
}

function avatarUrlFor(filename) {
  return publicUrl(`/static/avatars/${filename}`);
}

function main() {
  // A real (tiny) video so the demo reel actually plays.
  const demoVideo = path.join(config.uploadDir, 'demo-reel.mp4');
  const demoVideoSource = path.join(__dirname, '..', 'assets', 'demo-reel.mp4');
  if (!fs.existsSync(demoVideo) && fs.existsSync(demoVideoSource)) {
    fs.copyFileSync(demoVideoSource, demoVideo);
  }

  // Fail loudly rather than print a password that does not work.
  const avatarDir = path.join(__dirname, '..', 'assets', 'avatars');
  for (const spec of DEMO_USERS) {
    const avatarPath = path.join(avatarDir, spec.avatar);
    if (!fs.existsSync(avatarPath)) {
      throw new Error(`Missing avatar file ${avatarPath}`);
    }
  }

  const insertUser = db.prepare(`
    INSERT INTO users (id, username, email, phone, password_hash, display_name, bio, avatar_url, created_at, updated_at)
    VALUES (@id, @username, @email, @phone, @password_hash, @display_name, @bio, @avatar_url, @created_at, @updated_at)
  `);
  // Existing demo accounts get the documented password and avatar re-applied, so
  // "the seed printed this password" and "this password works" can never diverge.
  const refreshDemoUser = db.prepare(`
    UPDATE users SET password_hash = @password_hash, avatar_url = @avatar_url, updated_at = @updated_at
    WHERE username = @username
  `);
  const findByUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');
  const insertPost = db.prepare(`
    INSERT INTO posts (id, user_id, content, media_url, media_type, kind, like_count, comment_count, created_at, updated_at)
    VALUES (@id, @user_id, @content, @media_url, @media_type, @kind, 0, 0, @created_at, @updated_at)
  `);
  const insertLike = db.prepare('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)');
  const bumpLikes = db.prepare('UPDATE posts SET like_count = (SELECT COUNT(*) FROM likes WHERE post_id = ?) WHERE id = ?');
  const insertComment = db.prepare(
    'INSERT INTO comments (id, post_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const bumpComments = db.prepare(
    'UPDATE posts SET comment_count = (SELECT COUNT(*) FROM comments WHERE post_id = ? AND deleted_at IS NULL) WHERE id = ?'
  );
  const insertFollow = db.prepare(
    'INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
  );
  const insertMessage = db.prepare(`
    INSERT INTO messages (id, sender_id, recipient_id, body, created_at, read_at)
    VALUES (@id, @sender_id, @recipient_id, @body, @created_at, @read_at)
  `);

  const passwordHash = bcrypt.hashSync(DEMO_PASSWORD, config.bcryptRounds);
  if (!bcrypt.compareSync(DEMO_PASSWORD, passwordHash)) {
    throw new Error('Password hashing check failed; refusing to seed a login that would not work');
  }

  const created = [];
  const refreshed = [];
  const now = Date.now();

  for (const spec of DEMO_USERS) {
    const existing = findByUsername.get(spec.username);
    if (!existing) {
      insertUser.run({
        id: crypto.randomUUID(),
        username: spec.username,
        email: spec.email,
        phone: spec.phone,
        password_hash: passwordHash,
        display_name: spec.displayName,
          account_kind: 'demo',
        bio: spec.bio,
        avatar_url: avatarUrlFor(spec.avatar),
        created_at: new Date(now).toISOString(),
        updated_at: new Date(now).toISOString(),
      });
      created.push(spec.username);
    } else {
      refreshDemoUser.run({
        username: spec.username,
        password_hash: passwordHash,
        avatar_url: avatarUrlFor(spec.avatar),
        updated_at: new Date(now).toISOString(),
      });
      refreshed.push(spec.username);
    }
  }

  const findPost = db.prepare(
    'SELECT id FROM posts WHERE user_id = ? AND content = ? AND deleted_at IS NULL LIMIT 1'
  );
  const findComment = db.prepare(
    'SELECT id FROM comments WHERE post_id = ? AND user_id = ? AND content = ? AND deleted_at IS NULL LIMIT 1'
  );

  const posts = [];
  let postsAdded = 0;
  DEMO_POSTS.forEach((spec, index) => {
    const author = findByUsername.get(spec.author);

    // Re-running must not duplicate the demo posts.
    const existingPost = findPost.get(author.id, spec.content);
    if (existingPost) {
      posts.push({ id: existingPost.id, author: spec.author });
      return;
    }

    const id = crypto.randomUUID();
    const createdAt = new Date(now - (index + 1) * 60 * 1000).toISOString();
    insertPost.run({
      id,
      user_id: author.id,
      content: spec.content,
      media_url: spec.mediaUrl || null,
      media_type: spec.mediaType || null,
      kind: spec.kind,
      created_at: createdAt,
      updated_at: createdAt,
    });
    posts.push({ id, author: spec.author });
    postsAdded += 1;
  });

  // Every demo user likes every post except their own, and comments on one.
  const allUsers = DEMO_USERS.map((u) => findByUsername.get(u.username));
  for (const post of posts) {
    for (const user of allUsers) {
      if (user.username !== post.author) {
        insertLike.run(post.id, user.id, new Date().toISOString());
      }
    }
    bumpLikes.run(post.id, post.id);
  }

  const commenters = allUsers.filter((u) => u.username !== posts[0].author).slice(0, 2);
  commenters.forEach((user, i) => {
    const content = i === 0 ? 'This is beautiful.' : 'Where was this taken?';
    if (findComment.get(posts[0].id, user.id, content)) return;
    insertComment.run(crypto.randomUUID(), posts[0].id, user.id, content, new Date().toISOString());
  });
  bumpComments.run(posts[0].id, posts[0].id);

  // Everyone follows everyone (except themselves).
  for (const a of allUsers) {
    for (const b of allUsers) {
      if (a.id !== b.id) insertFollow.run(a.id, b.id, new Date().toISOString());
    }
  }

  // Layla and Omar are mutual friends, so the friends-only feed has something in it.
  const layla = findByUsername.get('layla');
  const omar = findByUsername.get('omar');
  if (layla && omar) {
    const pairKey = [layla.id, omar.id].sort().join(':');
    const existing = db
      .prepare("SELECT id FROM friend_requests WHERE pair_key = ? AND status IN ('pending','accepted')")
      .get(pairKey);
    if (!existing) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO friend_requests (id, requester_id, addressee_id, pair_key, status, created_at, responded_at)
         VALUES (?, ?, ?, ?, 'accepted', ?, ?)`
      ).run(crypto.randomUUID(), layla.id, omar.id, pairKey, nowIso, nowIso);
    }
  }

  // Message threads. Re-running does not duplicate them: a thread with any
  // message between the same pair is left alone.
  const existingPairs = new Set(
    db
      .prepare('SELECT DISTINCT sender_id, recipient_id FROM messages')
      .all()
      .map((row) => [row.sender_id, row.recipient_id].sort().join(':'))
  );
  let messagesAdded = 0;
  const pairsTouched = new Set();
  for (const message of DEMO_MESSAGES) {
    const from = findByUsername.get(message.from);
    const to = findByUsername.get(message.to);
    if (!from || !to) continue;
    const pair = [from.id, to.id].sort().join(':');
    if (existingPairs.has(pair)) continue;

    const createdAt = new Date(now - message.minutesAgo * 60 * 1000);
    const readAt = message.read ? new Date(createdAt.getTime() + 4 * 60 * 1000).toISOString() : null;
    insertMessage.run({
      id: crypto.randomUUID(),
      sender_id: from.id,
      recipient_id: to.id,
      body: message.body,
      created_at: createdAt.toISOString(),
      read_at: readAt,
    });
    messagesAdded += 1;
    pairsTouched.add(pair);
  }

  const indexed = search.rebuildIndex();

  const unread = db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE read_at IS NULL')
    .get().n;

  // eslint-disable-next-line no-console
  console.log(
    [
      'Seed complete.',
      `  users created: ${created.length ? created.join(', ') : 'none'}`,
      `  demo accounts refreshed (password + avatar): ${refreshed.length ? refreshed.join(', ') : 'none'}`,
      `  avatars: ${DEMO_USERS.map((u) => `${u.username} -> ${avatarUrlFor(u.avatar)}`).join(' | ')}`,
      `  posts: ${posts.length} (${postsAdded} added this run)`,
      `  search index: ${indexed.posts} posts, ${indexed.comments} comments`,
      '  friendship: layla <-> omar (accepted)',
      `  messages added: ${messagesAdded} across ${pairsTouched.size} conversation(s), ${unread} unread`,
      `  demo password for every demo account: ${DEMO_PASSWORD}`,
      '  logins: layla@orbis.demo | omar@orbis.demo | nour@orbis.demo',
    ].join('\n')
  );
}

main();
