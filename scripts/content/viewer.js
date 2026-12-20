'use strict';

/**
 * The signed-in person.
 *
 * The app opens on his own profile first, so that profile cannot be a stub: it
 * needs a photograph, a bio in his own voice, posts that read like a person who
 * has been using the product, and follower and following counts that are the
 * rows behind them. Everything here is written as rows, nothing is a number
 * painted on a card.
 *
 * The account is username "ahmed". Its password is the same demo password every
 * content account uses, so the app can sign in and see a real profile.
 */

const fs = require('fs');
const path = require('path');
const config = require('../../src/config');

const VIEWER_USERNAME = 'ahmed';
const VIEWER_DISPLAY_NAME = 'أحمد';
const VIEWER_BIO = 'بكتب لما ألاقي حاجة تستاهل. بحب القهوة، الكورة، والمشي على الكورنيش بالليل.';

// Posts of his own: ordinary things a person posts over a few months, written in
// the same register as the rest of the timeline rather than as a demo fixture.
const VIEWER_POSTS = [
  'أول مرة أعمل قهوة سادة صح من غير ما أحرقها. خطوة صغيرة بس أنا مبسوط',
  'الكورنيش بالليل حاجة تانية خالص، الهوا بس هو اللي ناقص',
  'الماتش النهاردة كان يستاهل القعدة، بس الحكم كان مزاج',
  'قعدت أرتب المكتب ساعتين وطلع في الآخر زي ما كان',
  'جربت أطبخ كشري من الصفر. النتيجة: المطعم اللي تحت البيت أرخص وأسرع',
  'سؤال للناس اللي بتشتغل من البيت: بتفصلوا إزاي بين الشغل والراحة؟',
  'كل مرة أقول هنام بدري، وكل مرة ألاقي نفسي بصحى الساعة تلاتة',
  'النهاردة رجعت أقرا كتاب سيبته من سنة، وطلع أحلى مما كنت فاكر',
  'الدنيا لسه فيها ناس بتحاول تساعد من غير مقابل، وده بيطمن',
  'قعدت مع صاحبي اللي مشوفتوش من سنتين، كأن مفيش وقت عدى',
];

function seedViewer({ db, rng, people, text, idFor, iso, DAY, initialsAvatar, mediaDir, pool, viewerFace }) {
  const now = Date.now();
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(VIEWER_USERNAME);
  const id = existing ? existing.id : idFor('viewer', 0);
  const passwordHash = db.prepare('SELECT password_hash FROM users LIMIT 1').get().password_hash;
  const createdAt = iso(400 * DAY);

  // A photograph, not a letter, and his own: taken from the face pool that was
  // made for exactly this, so no account in the product loses its face to him.
  let avatar = null;
  let faceEntry = null;
  const fromPool = viewerFace || (pool && pool.left && pool.left.find((entry) => entry.sex === 'male'));
  if (fromPool) {
    if (pool && pool.left && pool.left.includes(fromPool)) pool.left.splice(pool.left.indexOf(fromPool), 1);
    const filename = `avatar-${VIEWER_USERNAME}${path.extname(fromPool.file).toLowerCase()}`;
    const target = path.join(mediaDir || config.uploadDir, filename);
    // Always copied: a leftover file from an earlier run must not decide what his
    // face is.
    fs.copyFileSync(fromPool.path, target);
    const size = require('./cast').pixelSize(target);
    avatar = `/uploads/${filename}`;
    faceEntry = {
      file: fromPool.file,
      placed: filename,
      width: size.width,
      height: size.height,
      sharpAtPx: Math.min(size.width, size.height),
    };
  }

  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, username, display_name, password_hash, bio, avatar_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, `${VIEWER_USERNAME}@orbis.eg`, VIEWER_USERNAME, VIEWER_DISPLAY_NAME, passwordHash, VIEWER_BIO, avatar, createdAt, createdAt);

  // His own posts, spaced over the last few months, with a category and city like
  // everyone else's, so the grid is not a special case in any query.
  const insertPost = db.prepare(`
    INSERT OR IGNORE INTO posts (id, user_id, content, media_url, media_type, kind, title, duration_sec, series_name,
      parent_id, quote_of, lat, lng, category, city, group_id, page_id, community_id, place_id,
      like_count, comment_count, repost_count, view_count, created_at, updated_at)
    VALUES (@id, @user_id, @content, @media_url, @media_type, @kind, @title, @duration_sec, '', NULL, NULL, NULL, NULL,
      @category, @city, NULL, NULL, NULL, NULL, 0, 0, 0, 0, @created_at, @created_at)
  `);
  const viewerPosts = [];
  for (const [index, content] of VIEWER_POSTS.entries()) {
    const row = {
      id: idFor('viewerpost', index),
      user_id: id,
      content,
      // The owner's profile is the screen most likely to be screenshotted, and it
      // carried no media at all: five of his ten posts get an illustration.
      media_url: index < 5 ? `/uploads/viewer-post-${index}.jpg` : null,
      media_type: index < 5 ? 'image' : null,
      kind: 'post',
      title: '',
      duration_sec: 0,
      // No complaint-heavy label here: the feed order is scheduled before his posts are
      // added, and one "الشغل" from him lands in the middle of a scheduled run.
      category: rng.pick(['فضفضة', 'الأكل', 'الكورة', 'السفر']),
      city: rng.pick(['القاهرة', 'الجيزة', 'الإسكندرية']),
      created_at: iso((12 + index * 9) * DAY + rng.int(0, 20) * 3600000),
    };
    insertPost.run(row);
    viewerPosts.push(row);
  }

  // Follows in both directions, as rows. The counts the API returns are counts of
  // these rows, so they agree by construction rather than by assertion.
  const others = people.filter((person) => person.id !== id);
  const following = rng.sample(others, 64);
  const followers = rng.sample(others, 48);
  const insertFollow = db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)');
  for (const person of following) insertFollow.run(id, person.id, iso(rng.int(1, 300) * DAY));
  for (const person of followers) insertFollow.run(person.id, id, iso(rng.int(1, 300) * DAY));

  // Engagement on his posts, so his grid is not ten posts with zeros under them.
  const insertLike = db.prepare('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)');
  const insertComment = db.prepare('INSERT OR IGNORE INTO comments (id, post_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)');
  const setCounts = db.prepare('UPDATE posts SET like_count = ?, comment_count = ?, repost_count = ?, view_count = ? WHERE id = ?');
  const commentBank = Object.values(text.COMMENTS).flat();
  const created = { posts: viewerPosts.length, likes: 0, comments: 0, following: following.length, followers: followers.length };

  for (const [index, post] of viewerPosts.entries()) {
    const base = new Date(post.created_at).getTime();
    const likers = rng.sample(others, rng.int(6, 38));
    for (const [i, liker] of likers.entries()) {
      insertLike.run(post.id, liker.id, new Date(base + (i + 1) * 600000).toISOString());
      created.likes += 1;
    }
    const commenters = rng.sample(likers.length ? likers : others, rng.int(0, 6));
    const sheet = rng.sample(commentBank, commentBank.length);
    for (const [i, commenter] of commenters.entries()) {
      insertComment.run(
        idFor('viewercomment', `${index}:${i}`),
        post.id,
        commenter.id,
        sheet.pop() || commentBank[0],
        new Date(base + (i + 2) * 1800000).toISOString()
      );
      created.comments += 1;
    }
    setCounts.run(likers.length, commenters.length, 0, rng.int(120, 2400), post.id);
  }

  return {
    id,
    username: VIEWER_USERNAME,
    displayName: VIEWER_DISPLAY_NAME,
    avatar,
    // His face in the pool, so the caller can add it to the manifest.
    faceEntry,
    ...created,
  };
}

module.exports = { seedViewer, VIEWER_USERNAME, VIEWER_DISPLAY_NAME };
