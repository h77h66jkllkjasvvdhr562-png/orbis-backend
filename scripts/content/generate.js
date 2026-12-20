#!/usr/bin/env node
'use strict';

/**
 * Content generator: a plausible Egyptian social network, reproducible from a
 * seed.
 *
 *   node scripts/content/generate.js --seed=1 --accounts=400 --posts=2000 \
 *        --images=250 --clips=147 --media-dir=./uploads
 *
 * Same seed and same counts produce the same people, the same posts and the
 * same cast assignments. Media is generated once per file and never regenerated
 * if it already exists, so re-running with a higher clip count only adds the new
 * ones.
 *
 * Every account, post and message is written to the real schema through the
 * real columns, so the API serves this content with no special cases.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');

const config = require('../../src/config');

// A fixture is rebuilt, not accumulated. The generator used INSERT OR IGNORE against
// whatever was already on disk, so every build that changed a draw left the previous
// rows behind: the comment table grew from 3,354 to 5,366 across a few builds, and
// rows from builds ago were still in the file the app seeds from. The ids are
// deterministic, so a clean rebuild reproduces exactly the rows a build should have.
{
  const flag = (name, fallback) => {
    const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  const keep = flag('keep-db', '0') === '1';
  const fresh = flag('fresh', '1') !== '0';
  if (fresh && !keep && fs.existsSync(config.dbPath)) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${config.dbPath}${suffix}`, { force: true });
    console.log(`  rebuilt from scratch: ${config.dbPath}`);
  }
  console.log(`  database: ${config.dbPath}`);
}

const db = require('../../src/db');
const { makeRng } = require('./rng');
const names = require('./names');
const text = require('./text');
const commentary = require('./commentary');
const media = require('./media');
const cast = require('./cast');
const voice = require('./voice');

function arg(name, fallback) {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const SEED = Number(arg('seed', 1));
const ACCOUNTS = Number(arg('accounts', 400));
const POSTS = Number(arg('posts', 2000));
const IMAGES = Number(arg('images', 250));
const CLIPS = Number(arg('clips', 147));
const ARTICLES = Number(arg('articles', 120));
const VIDEOS = Number(arg('videos', 40));
const THREADS = Number(arg('threads', 60));
const EVENTS = Number(arg('events', 25));
const LISTINGS = Number(arg('listings', 120));
const GROUPS = Number(arg('groups', 12));
const PAGES = Number(arg('pages', 8));
const LIVES = Number(arg('lives', 10));
const FACES_DIR = arg('faces-dir', path.join(__dirname, '..', '..', 'assets', 'avatars'));
const MEDIA_DIR = path.resolve(arg('media-dir', config.uploadDir));
const PASSWORD = arg('password', 'Orbis1234!');
// Rendering 147 clips takes about twelve seconds each. Content work does not wait on
// it: the rows are identical either way, and the files are rendered by a separate
// resumable pass.
const NO_MEDIA = String(arg('no-media', '0')) === '1';

fs.mkdirSync(MEDIA_DIR, { recursive: true });

const rng = makeRng(SEED);

/**
 * Deterministic ids: the same seed and index produce the same id, so re-running
 * the generator after raising a count adds the new rows and touches nothing
 * else. Random ids here would duplicate the whole network on the second run.
 */
// A number from a string, so every stream can be named after the row it belongs to.
function seedOf(value) {
  return parseInt(crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 8), 16);
}

function idFor(kind, index) {
  const hash = crypto.createHash('sha1').update(`${SEED}:${kind}:${index}`).digest('hex');
  const hex = hash.slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();
const DAY = 86400000;

const counts = {
  users: 0, posts: 0, comments: 0, messages: 0, events: 0, listings: 0,
  groups: 0, pages: 0, lives: 0, follows: 0, rsvps: 0,
};

const bytes = { video: 0, image: 0, avatar: 0, database: 0 };
let generatedFiles = 0;
let reusedFiles = 0;

// ---------------------------------------------------------------- accounts
const faces = cast.loadFaces(FACES_DIR);
const faceAssignments = {};
const passwordHash = bcrypt.hashSync(PASSWORD, 10);

const people = [];
const usedUsernames = new Set();
const usedNames = new Set();
const usedBios = new Set();
const JOB_KEYS = Object.keys(voice.BIO_JOBS);
for (let i = 0; i < ACCOUNTS; i += 1) {
  const female = rng.chance(0.5);
  const first = female ? rng.pick(names.FEMALE_FIRST) : rng.pick(names.MALE_FIRST);
  // Display names are unique too, not only usernames: two accounts called
  // عصام ماهر in one list look like one person, and with a shared initials tile
  // they are identical pixel for pixel.
  let family = rng.pick(names.FAMILY);
  let displayName = `${first} ${family}`;
  let nameGuard = 0;
  while (usedNames.has(displayName) && nameGuard < 400) {
    family = rng.pick(names.FAMILY);
    displayName = `${first} ${family}`;
    nameGuard += 1;
  }
  if (usedNames.has(displayName)) {
    throw new Error(`cannot find an unused full name for ${first}: the name banks are too small for ${ACCOUNTS} accounts`);
  }
  usedNames.add(displayName);
  // Usernames are UNIQUE in the schema. A collision here would silently drop a
  // user row (INSERT OR IGNORE) and then fail the follow insert on a foreign key,
  // so uniqueness is settled in memory before anything is written.
  let username = names.usernameFor(first, family, rng);
  let suffix = 1;
  while (usedUsernames.has(username)) {
    username = `${names.usernameFor(first, family, rng)}${suffix}`;
    suffix += 1;
  }
  usedUsernames.add(username);
  people.push({
    id: idFor('user', i),
    index: i,
    username,
    displayName,
    female,
    first,
    family,
    jobKey: JOB_KEYS[i % JOB_KEYS.length],
    bio: '',
    area: rng.pick(names.AREAS),
    job: rng.pick(names.JOBS),
    createdAt: iso(rng.int(30, 900) * DAY),
    face: null,
    // One voice per person, kept for every post they write.
    voice: ['plain', 'clipped', 'thoughtful'][i % 3],
    // Accounts with a photograph are the ones whose face is shown large: authors
    // of feed posts and participants in threads. Everyone else is a byline.
    getsFace: i < faces.length,
  });
  people[people.length - 1].bio = voice.bioFor(people[people.length - 1], rng, usedBios);
  usedBios.add(people[people.length - 1].bio);
}

// A face goes only on an account whose first name is the same gender as the
// photograph. The file names carry it: facew* are the women, face* the men, and
// an unreadable name stops the run rather than guessing. Nine photographs with
// three women means exactly three female accounts can carry a photograph; every
// other woman gets initials, which is honest, where a man's face on a woman's
// name is not.
function faceGender(file) {
  const name = path.basename(file).toLowerCase();
  if (/^facew/.test(name)) return 'female';
  if (/^face/.test(name)) return 'male';
  throw new Error(
    `cannot tell the gender of ${name}: name face files face*.jpg (men) and facew*.jpg (women) so nobody wears the wrong photograph`
  );
}

const freeByGender = { male: people.filter((p) => !p.female), female: people.filter((p) => p.female) };
for (const face of faces) {
  const gender = faceGender(face.file);
  const person = freeByGender[gender].shift();
  if (!person) {
    throw new Error(
      `no ${gender} account left to carry ${face.file}: refusing to put a ${gender} photograph on an account of the other gender`
    );
  }
  const slug = person.username.replace(/[^a-z0-9._-]/gi, '').toLowerCase();
  const placed = cast.placeFace(face, MEDIA_DIR, slug);
  faceAssignments[face.file] = { username: person.username, displayName: person.displayName, gender };
  person.face = `/uploads/${placed}`;
  person.faceFile = face.file;
  person.faceGender = gender;
  bytes.avatar += media.sizeOf(path.join(MEDIA_DIR, placed));
}

// ---------------------------------------------------------------- the face pool
// 191 photographs were made for the accounts still carrying an initials tile.
// They are placed here, matched on gender, before the timeline is built, so a
// face is part of the person rather than a patch on the export.
const facePool = require('./facePool');
const POOL_DIRS = String(arg('faces-pool', path.join(path.dirname(config.dbPath), 'faces-pool')))
  .split(',')
  .map((dir) => dir.trim())
  .filter(Boolean)
  .flatMap((dir) => (fs.existsSync(path.join(dir, 'manifest.json')) ? [dir] : [path.join(dir, 'a'), path.join(dir, 'b')]));
const poolEntries = facePool.loadPool(POOL_DIRS);
// A missing or empty pool is a hard failure, not an empty list. It used to build
// happily with no photographs and leave 392 accounts on letter plates, and every
// screenshot taken from that build showed a product that does not exist.
if (!poolEntries.length) {
  throw new Error(
    `face pool: no photographs found under ${POOL_DIRS.join(', ')}. ` +
      'Pass --faces-pool=<dir> (a directory with a manifest.json, or one holding a/ and b/).'
  );
}
// One face is held back for the signed-in person before the rest are handed out:
// he must have his own, and a pool smaller than the queue would otherwise leave
// him with a letter while 191 strangers have faces.
const viewerFace = poolEntries.find((entry) => entry.sex === 'male') || null;
const pool = facePool.assign({
  people,
  mediaDir: MEDIA_DIR,
  pool: viewerFace ? poolEntries.filter((entry) => entry !== viewerFace) : poolEntries,
  rng,
});
for (const item of pool.placed) {
  faceAssignments[item.entry.file] = {
    username: item.person.username,
    displayName: item.person.displayName,
    gender: item.person.female ? 'female' : 'male',
  };
  faces.push({
    file: item.entry.file,
    width: item.width,
    height: item.height,
    sharpAtPx: item.sharpAtPx,
    placed: item.placed,
    age: item.age,
    expression: item.expression,
    setting: item.setting,
    description: item.description,
  });
}
console.log(
  `  face pool: ${poolEntries.length} photographs read, ${pool.placed.length} placed ` +
    `(${pool.bySex.male} men, ${pool.bySex.female} women), ${pool.left.length} left ` +
    `(${pool.leftBySex.male} men, ${pool.leftBySex.female} women)`
);

const photographed = { male: 0, female: 0 };
for (const person of people) if (person.face) photographed[person.female ? 'female' : 'male'] += 1;
console.log(`  photographed accounts: ${photographed.male} men, ${photographed.female} women (${faces.length} photographs)`);

// One tile per account, not per set of initials: a shared tile made two people
// with the same initials identical on screen. The letters are the first two
// letters of the first name plus the family initial, and the palette follows the
// account, so even two accounts with similar letters look different.
let initialsCount = 0;
function initialsAvatar(person, index) {
  const first = person.first || '';
  const family = person.family || '';
  // One glyph: the first letter of the display name, never two or three.
  const letters = (first.slice(0, 1) || family.slice(0, 1) || '؟').trim();
  const slug = person.username.replace(/[^a-z0-9._-]/gi, '').toLowerCase();
  const filename = `initials-${slug}.jpg`;
  const target = path.join(MEDIA_DIR, filename);
  if (!fs.existsSync(target)) {
    media.renderInitialsAvatar({ dir: MEDIA_DIR, filename, initial: letters, seed: index + 3 });
    initialsCount += 1;
    generatedFiles += 1;
  } else {
    reusedFiles += 1;
  }
  bytes.avatar += media.sizeOf(target);
  return `/uploads/${filename}`;
}

// ---------------------------------------------------------------- insert people
const insertUser = db.prepare(`
  INSERT OR IGNORE INTO users (id, email, username, display_name, password_hash, bio, avatar_url, created_at, updated_at)
  VALUES (@id, @email, @username, @display_name, @password_hash, @bio, @avatar_url, @created_at, @updated_at)
`);

const insertFollow = db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)');
const insertPost = db.prepare(`
  INSERT OR IGNORE INTO posts (id, user_id, content, media_url, media_type, kind, title, duration_sec, series_name,
    parent_id, quote_of, lat, lng, category, city, group_id, page_id, like_count, comment_count, created_at, updated_at)
  VALUES (@id, @user_id, @content, @media_url, @media_type, @kind, @title, @duration_sec, @series_name,
    NULL, NULL, NULL, NULL, @category, @city, @group_id, @page_id, 0, 0, @created_at, @updated_at)
`);
const insertComment = db.prepare(
  'INSERT OR IGNORE INTO comments (id, post_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)'
);
const insertLike = db.prepare('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)');

const tx = db.transaction(() => {
  for (const person of people) {
    person.avatar = person.face || initialsAvatar(person, person.index);
    const info = insertUser.run({
      id: person.id,
      email: `${person.username}@orbis.eg`,
      username: person.username,
      display_name: person.displayName,
      password_hash: passwordHash,
      bio: person.bio,
      avatar_url: person.avatar,
      created_at: person.createdAt,
      updated_at: person.createdAt,
    });
    if (info.changes !== 1) {
      // Ignored is only fine when the row is already there from an earlier run
      // with the same seed. Ignored for any other reason means a username or
      // email collision silently dropped a person, which would fail later.
      const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(person.id);
      if (!existing) {
        throw new Error(`user insert was ignored for ${person.username}; a unique constraint would have hidden it`);
      }
    }
    counts.users += 1;
  }

  // Follow graph: everyone follows a handful of others, weighted to the cast so
  // the feed has faces in it.
  for (const person of people) {
    const targets = new Set();
    const castTargets = people.filter((other) => other.getsFace && other.id !== person.id);
    for (const other of rng.sample(castTargets, Math.min(castTargets.length, rng.int(2, 5)))) targets.add(other);
    for (const other of rng.sample(people, rng.int(3, 12))) {
      if (other.id !== person.id) targets.add(other);
    }
    for (const target of targets) {
      insertFollow.run(person.id, target.id, iso(rng.int(1, 200) * DAY));
      counts.follows += 1;
    }
  }
});

tx();

// ---------------------------------------------------------------- posts
const categories = Object.keys(text.POSTS);

// A shuffle bag instead of independent random picks: every template is used once
// before any template is used twice, so the same line cannot appear twice in one
// screenful. With independent picks, 20 draws from ~190 templates already
// produced visible duplicates.
function makeBag(items, rng) {
  let pool = [];
  return () => {
    if (pool.length === 0) pool = rng.sample(items, items.length);
    return pool.pop();
  };
}
// A template is the body of a post, so it has to be a sentence: six words at least.
// A one-word "post" is a frame with nothing under it.
// Every body already written, so a post's body is a sentence nobody else has.
const bodySeen = new Set();
const topicLib = require('./topics');
const topicBodies = [
  ...topicLib.TOPIC_BODIES,
  ...require('./topics2').TOPIC_BODIES_2,
  ...require('./topics3').TOPIC_BODIES_3,
];
const allTemplates = [
  // Every body in the pool is classified for the speaker it was written in, not just
  // the newly written ones: the old pool carries "جوزي" and "أنا ساكن" too.
  ...categories.flatMap((category) =>
    text.POSTS[category].map((body) => ({ category, body, gender: topicLib.genderOf(body) })),
  ),
  // Written bodies for the topic map. They are in the same pool as everything else:
  // a template the feed uses, and a body the duplicate sweep can reach when it needs
  // one that nobody has used yet.
  ...topicBodies.map((entry) => ({ category: 'general', body: entry.body, topic: entry.topic, gender: entry.gender })),
].filter((entry) => String(entry.body).split(/\s+/).filter(Boolean).length >= 6);
// 2 = fine, 1 = allowed but not preferred, 0 = refused. A woman's voice under a
// man's name is nonsense; a man's participle under a woman's name is a typo, so it
// is allowed when nothing better is left in the bag.
const speakerFit = (entry, person) => {
  const gender = entry.gender || 'neutral';
  if (gender === 'neutral') return 2;
  if (gender === 'feminine') return person && person.female ? 2 : 0;
  return person && person.female ? 1 : 2;
};
const fitsSpeaker = (entry, person) => speakerFit(entry, person) > 0;
const nextTemplate = makeBag(allTemplates, rng);
// A body written in a woman's voice must not land on a man's account: "جوزي بيقول"
// under a male name is the same defect as a wrong vocative, and the transform that
// was supposed to fix it after the fact is the thing that broke this morning.
const nextTemplateFor = (person) => {
  let fallback = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const entry = nextTemplate();
    const fit = speakerFit(entry, person);
    if (fit === 2) return entry;
    if (fit === 1 && !fallback) fallback = entry;
  }
  return fallback || { category: 'general', body: nextTemplate().body, gender: 'neutral' };
};
// Ambient posts are their own bag: about nothing, in no category and no city.
const ambientLines = text.AMBIENT.filter((line) => String(line).split(/\s+/).filter(Boolean).length >= 6);
const nextAmbient = makeBag(ambientLines, rng);
const authors = people.filter((person) => person.getsFace);
const postRows = [];
// How often each closing line has been used, so the tail of the timeline varies.
const closerUse = new Map();
const postsWithCloser = new Set();
for (let i = 0; i < POSTS; i += 1) {
  // Every account writes: nine accounts holding half the timeline is a feed that
  // reads like a group chat. The cast authors still appear more often, but they
  // are no longer the only voices.
  const author = i % 5 === 0 && authors.length ? authors[(i / 5) % authors.length] : people[i % people.length];
  const ambient = rng.chance(0.16);
  const picked = ambient ? { category: 'general', body: nextAmbient() } : nextTemplateFor(author);
  // The template bags are named food2 and work3 to keep them apart in the source;
  // the row the app reads carries the subject, never the slug.
  // The label a reader sees on the card. "الكلام العام" was a placeholder that ended
  // up on forty percent of the feed, so a post with no template category is labelled
  // by what it is actually about, and only a post about nothing keeps the neutral one.
  const topicLabel = { transport: 'المواصلات', books: 'الكتب', neighborhood: 'الحي' };
  let category = text.CATEGORY_LABELS[String(picked.category).replace(/\d+$/, '')] || 'الكلام العام';
  if (category === 'الكلام العام') {
    const subject = commentary.topicOf({ content: picked.body.replace(/\{city\}/g, ''), category });
    category = topicLabel[subject] || {
      food: 'الأكل', work: 'الشغل', family: 'العيلة', travel: 'السفر',
      tech: 'التكنولوجيا', prices: 'الأسعار', football: 'الكورة',
    }[subject] || 'فضفضة';
  }

  // The template may name a place. Fill it with this author's own city so the
  // place always agrees with the person posting it. A post that names no place
  // carries no city: stamping every row with a city was what made the feed look
  // like a directory.
  const namesPlace = picked.body.includes('{city}');
  // No place named means no place claimed: an empty city, not a stamped one.
  const city = namesPlace ? author.area : '';
  let content = picked.body.replace(/\{city\}/g, city || '');
  // A body that is already on the timeline takes a clause that says something new,
  // inside the body rather than as another tail line. This is what makes the post a
  // post: the frame was carrying the uniqueness and the body was being recycled.
  const usedBodiesSet = bodySeen;
  // A repeated body is not repaired by stapling a stock clause onto it: that is how
  // the file ended up with "real sentence، والمكان كان زحمة أكتر من العادى", two
  // thoughts joined by a comma. The duplicate sweep below replaces a repeated body
  // whole, and the tail bank is no longer on the body path at all.
  let bodyGuard = 0;
  while (usedBodiesSet.has(content) && bodyGuard < 12) {
    bodyGuard += 1;
    content = `${picked.body.replace(/\{city\}/g, city || '')} ${text.BODY_CLAUSES.length ? '' : ''}`.trim();
    break;
  }
  usedBodiesSet.add(content);

  // No preamble and no sign-off. A post is the thing that happened, not a reflective
  // frame wrapped around it: a bank of openers and a bank of closers assembled the
  // same way the old tails were, and the reader met "الحقيقة إن" 651 times and a
  // second, unrelated prose line 756 times. Both banks are off the assembly path.
  // A second axis of variation: a trailing line that fits almost any post,
  // applied sometimes so it does not become the new sameness.
  if (!ambient && rng.chance(0.2)) content = `${content}\n${rng.pick(text.TAGS)}`;
  // The writer's own grammatical voice, applied to the finished text: "أنا مش
  // عارف" under a woman's name is a sentence that tells the reader nobody wrote it.
  content = voice.inVoice(author, content);
  postRows.push({
    id: idFor('post', i),
    user_id: author.id,
    content,
    category,
    city,
    created_at: iso(rng.int(1, 120) * DAY + rng.int(0, 23) * 3600000),
    kind: 'post',
  });
}

// Opening lines: the part of a post most readers ever see. A colliding opening
// gets a context line built from that post's own subject, city and hour.
const { diversify, varyRepeats } = require('./openers');
const variedRepeats = varyRepeats(postRows, rng, postsWithCloser);
// The frame pass is off. It fixed a colliding opening by putting a frame line in
// front of the post — "في المعادي، الصبح." then the body — which is how 1,021 posts
// ended up carrying two prose lines that share no content word, and how 1,056 got a
// place-first opening. A post is one thought; a colliding opening is now solved by
// the body draw, not by an envelope.
const openings = { changed: 0, openingDistinct: new Set(postRows.map((post) => String(post.content).split('\n')[0])).size, total: postRows.length };
// The context lines and the extra body line are written after the writer's voice
// was applied, so a woman's post could open with "وأنا قاعد لوحدي". One more pass
// over the finished text keeps the whole post in her voice.
for (const post of postRows) {
  const writer = people.find((person) => person.id === post.user_id);
  if (writer && writer.female) post.content = voice.inVoice(writer, post.content);
}
console.log(`  repeated templates: ${variedRepeats} posts given an extra line inside the body`);
console.log(
  `  openings: ${openings.changed} posts given a context line; ` +
    `${openings.openingDistinct} of ${openings.total} opening lines are distinct`
);

console.error('  [stage] images');
// Images: the first IMAGES posts get one. Clips: the next CLIPS become reels.
const imageTargets = postRows.slice(0, Math.min(IMAGES, postRows.length));
const clipTargets = postRows.slice(imageTargets.length, imageTargets.length + Math.min(CLIPS, postRows.length));

for (const [index, post] of imageTargets.entries()) {
  const filename = `post-${String(index).padStart(4, '0')}.jpg`;
  const target = path.join(MEDIA_DIR, filename);
  if (NO_MEDIA) {
    // nothing rendered
  } else if (!fs.existsSync(target)) {
    media.renderPostImage({ dir: MEDIA_DIR, filename, caption: post.content, seed: SEED + index });
    generatedFiles += 1;
  } else {
    reusedFiles += 1;
  }
  post.media_url = `/uploads/${filename}`;
  post.media_type = 'image';
  bytes.image += media.sizeOf(target);
}

console.error('  [stage] clips');
for (const [index, post] of clipTargets.entries()) {
  const filename = `reel-${String(index).padStart(3, '0')}.mp4`;
  const target = path.join(MEDIA_DIR, filename);
  if (NO_MEDIA) {
    // nothing rendered
  } else if (!fs.existsSync(target)) {
    media.renderClip({
      dir: MEDIA_DIR,
      filename,
      caption: post.content,
      seed: SEED + index,
      seconds: 12 + (index % 4),
    });
    generatedFiles += 1;
  } else {
    reusedFiles += 1;
  }
  post.media_url = `/uploads/${filename}`;
  post.media_type = 'video';
  // The last VIDEOS clips are full videos rather than reels: the app has both a
  // reels screen and a video post, and a timeline that only ever holds reels
  // cannot show the difference. Same files, real durations.
  post.kind = index < clipTargets.length - VIDEOS ? 'reel' : 'video';
  post.duration_sec = 12 + (index % 4);
  bytes.video += media.sizeOf(target);
}

console.error('  [stage] articles');
// Articles: the rest of the timeline carries the long-form pieces. The app has
// an article screen and the for-you feed is supposed to carry articles, so the
// content has to contain some. A title is the first line, which reads as a
// headline in this register.
const articleTargets = postRows.slice(
  imageTargets.length + clipTargets.length,
  imageTargets.length + clipTargets.length + Math.min(ARTICLES, Math.max(0, postRows.length - imageTargets.length - clipTargets.length))
);
for (const post of articleTargets) {
  post.kind = 'article';
  const firstLine = String(post.content).split('\n')[0].trim();
  post.title = firstLine.length > 78 ? `${firstLine.slice(0, 75).trim()}…` : firstLine;
}

console.error('  [stage] tailcap');
// The body floor and the duplicate sweep, in one pass: a post is a sentence before
// it is a frame, and that sentence is one nobody else wrote.
{
  const cleanLines = (content) =>
    String(content)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('@'));
  const bodyOf = (post) => {
    const lines = cleanLines(post.content);
    return lines.length > 1 ? lines.slice(1) : lines;
  };
  const seenBodies = new Set();
  const bodyUses = new Map();
  const bodyOwner = new Map();
  const bodiesByAuthor = new Map();
  let strangers = 0;
  let repeatsLeft = 0;
  const spareEntries = allTemplates;
  const spareBodies = allTemplates.map((entry) => entry.body);
  let spareIndex = 0;
  const nextSpare = () => {
    const body = spareBodies[spareIndex % spareBodies.length];
    spareIndex += 1;
    return body;
  };
  for (const post of postRows) {
    const lines = String(post.content).split('\n').map((line) => line.trim());
    let body = bodyOf(post).join(' ');
    // Two prose lines in one post that share no content word are two thoughts, and a
    // post is one. The second line is dropped rather than joined: a seam inside a
    // sentence was this morning's defect, and a seam between two lines is the same.
    // The body is assembled from lines, so the seam has to be looked for in the body
    // as it was written: a template that carries its own line break.
    const proseLines = String(post.content)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('@'));
    if (proseLines.length > 1) {
      const contentWords = (line) => new Set(String(line).split(/\s+/).filter((word) => word.length > 3));
      const first = contentWords(proseLines[0]);
      const related = proseLines.slice(1).some((line) => [...contentWords(line)].some((word) => first.has(word)));
      if (!related) body = proseLines[0];
    }
    // A body that is only a question is not a post: "مين جرب يسافر لوحده أول مرة؟"
    // has words and no content. It is treated as short and given a real body.
    // Leading discourse particles are not content: "خلاص، كفاية كده. وبعد تفكير."
    // is four words once "خلاص" is off it, and the floor counts what is left.
    const DISCOURSE = /^(بصراحة|الحقيقة إن|صدقني|على فكرة|بعد كل ده|خلاص|طيب|ماشي)[،\s]+/;
    while (DISCOURSE.test(body)) body = body.replace(DISCOURSE, '');
    const questionOnly = /؟\s*$/.test(body.trim()) && body.split(/\s+/).filter(Boolean).length <= 12;
    const short = body.split(/\s+/).filter(Boolean).length < 5 || questionOnly;
    if (short) {
      body = nextSpare().replace(/\{city\}/g, post.city || 'القاهرة');
    }
    // A body may be reused, but only by the same author. Two strangers writing the
    // same sentence character for character is the one duplication a reader reads as
    // fake: it makes both accounts suspect, and then every other post from either one.
    // People repeat themselves and nobody notices; two people never do.
    const author = post.user_id;
    let guard = 0;
    while (bodyOwner.has(body) && bodyOwner.get(body) !== author && guard < 600) {
      guard += 1;
      const spare = spareEntries[spareIndex % spareEntries.length];
      spareIndex += 1;
      const candidate = String(spare.body).replace(/\{city\}/g, post.city || 'القاهرة');
      const speaker = people.find((person) => person.id === post.user_id) || {};
      if (!fitsSpeaker(spare, speaker)) continue;
      if (!bodyOwner.has(candidate) || bodyOwner.get(candidate) === author) { body = candidate; break; }
    }
    // Last resort: give the author one of their own bodies back. With fewer bodies in
    // the pool than posts, some author has to repeat themselves; the rule is only that
    // no two authors ever share a sentence.
    if (bodyOwner.has(body) && bodyOwner.get(body) !== author) {
      const own = bodiesByAuthor.get(author) || [];
      if (own.length) body = own[Math.floor(rng.next() * own.length)];
    }
    if (bodyOwner.has(body) && bodyOwner.get(body) !== author) strangers += 1;
    if (!bodyOwner.has(body)) {
      bodyOwner.set(body, author);
      if (!bodiesByAuthor.has(author)) bodiesByAuthor.set(author, []);
      bodiesByAuthor.get(author).push(body);
    }
    seenBodies.add(body);
    const head = lines.filter((line) => line && !line.startsWith('#') && !line.startsWith('@')).length > 1 ? lines[0] : '';
    post.content = head ? `${head}\n${body}` : body;
    if (post.kind === 'article') post.title = body.slice(0, 78);
  }
  console.log(`  bodies: ${seenBodies.size} distinct of ${postRows.length}; ${strangers} repeats are shared by two different authors`);
}

const postsTx = db.transaction(() => {
  for (const post of postRows) {
    const inserted = insertPost.run({
      id: post.id,
      user_id: post.user_id,
      content: post.content,
      media_url: post.media_url || null,
      media_type: post.media_type || null,
      kind: post.kind,
      title: post.title || '',
      duration_sec: post.duration_sec || 0,
      series_name: '',
      category: post.category,
      city: post.city,
      group_id: post.group_id || null,
      page_id: post.page_id || null,
      created_at: post.created_at,
      updated_at: post.created_at,
    });
    if (inserted.changes !== 1) {
      // Ignored is fine only when this post is already there from an earlier run
      // with the same seed. Ignored for any other reason means a constraint ate
      // the row, and the next insert would fail somewhere unrelated.
      const existing = db.prepare('SELECT id FROM posts WHERE id = ?').get(post.id);
      if (!existing) {
        throw new Error(`post insert was ignored for ${post.id}: a constraint would have hidden it silently`);
      }
    }
    counts.posts += 1;

    // Likes and comments are generated once, below, as engagement with rows that
    // match the counters. Inserting a random handful here as well would make the
    // number on the card disagree with the sheet behind it.
  }
});
postsTx();

// ---------------------------------------------------------------- hashtags
// The API extracts tags at write time, but a seeded post has no # in it, so the
// hashtags table was empty and the export had nothing to build a tag screen from.
// A share of the posts get a tag line appended and the rows written the same way
// the API writes them.
const hashtags = require('../../src/services/hashtags');
const tagged = { posts: 0, tags: 0 };
const tagTargets = postRows.filter((post) => !post.media_type || post.media_type === 'image');
for (const post of tagTargets) {
  if (!rng.chance(0.42)) continue;
  // A tag that has nothing to do with its post is a label on the wrong box. Tags
  // come from the post's own subject and its own city, with one loose tag now and
  // then so the tag screen is not only two words.
  const cityTag = post.city ? `#${String(post.city).replace(/\s+/g, '_')}` : null;
  const categoryTags = text.HASHTAGS_BY_CATEGORY[post.category] || [];
  const tags = [];
  if (cityTag) tags.push(cityTag);
  if (categoryTags.length) tags.push(rng.pick(categoryTags));
  if (rng.chance(0.4)) tags.push(rng.pick(text.HASHTAGS));
  const unique = [...new Set(tags)].slice(0, 3);
  const line = unique.join(' ');
  // The tags go on a line of their own. Welding them onto the last sentence only
  // moved the problem: the reader still met "#وظائف" last. What makes a tag line
  // acceptable is a body above it worth reading, which is enforced by the body floor.
  const content = `${post.content}\n${line}`;
  db.prepare('UPDATE posts SET content = ? WHERE id = ?').run(content, post.id);
  post.content = content;
  hashtags.saveTags(post.id, content, post.category, post.city);
  tagged.posts += 1;
  tagged.tags += unique.length;
}
console.log(`  hashtags: ${tagged.posts} posts tagged with ${tagged.tags} tags`);
// printed later, once the engagement block has run

// ---------------------------------------------------------------- engagement
// A feed where every post shows 0 likes, 0 comments and 0 reposts looks like a
// ghost town on the first screen. So engagement is generated as data: rows for
// likes, comments and reposts, and the counters on the post set to the number of
// rows that actually exist, so a card that says "12 comments" opens a sheet with
// twelve comments in it.
//
// The distribution is long-tailed and tied to reach: an account with eleven
// followers cannot have nine hundred likes. Reach comes from the follower graph
// already written above, engagement rates are drawn per post, and a small tail of
// posts runs hot the way real feeds do.
const insertLikeRow = db.prepare('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)');
const insertCommentLike = db.prepare('INSERT OR IGNORE INTO comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)');
const insertRepostRow = db.prepare('INSERT OR IGNORE INTO reposts (post_id, user_id, created_at) VALUES (?, ?, ?)');
const insertCommentRow = db.prepare(
  'INSERT OR IGNORE INTO comments (id, post_id, user_id, content, created_at, parent_comment_id) VALUES (?, ?, ?, ?, ?, ?)'
);
const setCounts = db.prepare(
  'UPDATE posts SET like_count = ?, comment_count = ?, repost_count = ?, view_count = ? WHERE id = ?'
);

const followersOf = new Map();
for (const row of db.prepare('SELECT follower_id, following_id FROM follows').all()) {
  if (!followersOf.has(row.following_id)) followersOf.set(row.following_id, []);
  followersOf.get(row.following_id).push(row.follower_id);
}
const everyone = people.map((person) => person.id);
const commentBank = Object.values(text.COMMENTS).flat();
// How many times each comment line has been used across the whole file.
const globalCommentUses = new Map();
// Every comment body already on the timeline, so a line is never reused across
// posts (and, inside a post, never repeated in the same thread).
const commentBodies = new Set();
const shortUses = new Map();

const engagement = { likes: 0, comments: 0, reposts: 0, views: 0, topLikes: 0 };
// Which reply family each reply came from, so the fallback's share is a number
// rather than an impression.
const replyBranches = {};
// Which reply family each reply came from, so the fallback's share is a number
// rather than an impression.
const engagementTx = db.transaction(() => {
  for (const post of postRows) {
    // Engagement is a pure function of the post id. Without this, a change anywhere
    // earlier in the build shifts the stream and every comment in the file gets a
    // new id and a new body: a seeded app then has its comments rewritten under it
    // on the next export.
    const postRng = makeRng(seedOf(`${SEED}:engagement:${post.id}`));
    const followers = followersOf.get(post.user_id) || [];
    const reach = followers.length;

    // A long tail: most posts are quiet, a couple of percent run hot.
    const hot = postRng.next() > 0.98 ? 3 + postRng.int(0, 5) : 1;
    // Most reach is followers, but a little comes from discovery, and discovery
    // is the part with the long tail: cubed random so it is usually near zero.
    const fromFollowers = reach * (0.5 + Math.pow(postRng.next(), 2) * 2);
    const fromDiscovery = Math.pow(postRng.next(), 3) * 420;
    const views = Math.max(2, Math.round((fromFollowers + fromDiscovery + postRng.int(1, 5)) * hot));

    const likeRate = 0.03 + Math.pow(postRng.next(), 2) * 0.15;
    const likeTarget = Math.min(380, Math.max(0, Math.round(views * likeRate)));
    // Likes come from people who could plausibly see the post: followers first,
    // then anyone else, never the author.
    const likers = [];
    const pool = [...postRng.sample(followers, Math.min(followers.length, likeTarget))];
    for (const id of pool) if (id !== post.user_id && likers.length < likeTarget) likers.push(id);
    if (likers.length < likeTarget) {
      for (const id of postRng.sample(everyone, everyone.length)) {
        if (likers.length >= likeTarget) break;
        if (id !== post.user_id && !likers.includes(id)) likers.push(id);
      }
    }
    const base = new Date(post.created_at).getTime();
    const after = (minutes) => new Date(base + minutes * 60000).toISOString();
    for (const [index, liker] of likers.entries()) {
      insertLikeRow.run(post.id, liker, after(postRng.int(1, 600) + index));
    }
    engagement.likes += likers.length;

    const commentTarget = Math.max(0, Math.round(likers.length * (0.03 + postRng.next() * 0.18)));
    const commenters = postRng.sample(likers.length ? likers : followers, Math.min(likers.length || followers.length, commentTarget));
    // One sheet per post, drawn without replacement: a comment line repeated
    // inside the same thread is the same defect as a repeated preview line. The
    // bodies seen set lives across every post, so a line is not reused on the
    // timeline either.
    const usedBodies = commentBodies;
    // A comment bank sampled with replacement put the same line under four different
    // posts. The anti-repetition rule existed for thread replies and not for post
    // comments; the same cap now applies here, and it is global rather than per post.
    const fresh = commentBank.filter((line) => (globalCommentUses.get(line) || 0) < 2);
    const sheet = postRng.sample(fresh.length >= 12 ? fresh : commentBank, (fresh.length >= 12 ? fresh : commentBank).length);
    const replySheet = postRng.sample(text.THREAD_REPLIES, text.THREAD_REPLIES.length);
    const saidBy = [];
    // Inside one thread a line never repeats. Across the timeline, a short reaction
    // is allowed to: people do say "تسلم إيدك" more than once, and forcing every
    // reaction to be unique turns the whole comment list into long sentences.
    const perPostBodies = new Set();
    // A thread is not fifteen copies of the same shrug: a short reaction may appear
    // at most four times on one post.
    let shortOnPost = 0;
    // Every line already said in this thread, so a reply is never its parent's own
    // sentence with another name on it.
    const threadLines = [];
    for (const [index, commenter] of commenters.entries()) {
      // On a busy post, most of what follows the first few comments is a reply to
      // somebody earlier in the sheet, addressed by name. A post with forty
      // comments has to look like a conversation, not forty unrelated one-liners.
      const replying = index > 2 && saidBy.length > 0 && postRng.chance(commenters.length >= 8 ? 0.72 : 0.3);
      // Every comment is built from this post: its own keyword, its city, its
      // category, and the comment above it in the thread. Templates over the same
      // skeleton produced 625 distinct bodies out of 4,492; a comment that answers
      // the post it sits under cannot collide with one about a different post.
      // Only a comment with something in it gets answered: a two-word reaction has
      // no subject, and a reply to it can only pretend there was one.
      const answerable = saidBy.filter((entry) => commentary.canAnswer(entry.text));
      let target = replying && answerable.length ? postRng.pick(answerable) : null;
      const postAuthor = people.find((person) => person.id === post.user_id) || {};
      let body = commentary.compose({
        rng: postRng,
        post: {
          content: post.content,
          city: post.city,
          category: post.category,
          authorName: postAuthor.displayName,
          authorFirst: postAuthor.first,
          authorFemale: !!postAuthor.female,
        },
        after: target ? { text: target.text, register: target.register, firstName: target.first, female: target.female } : null,
        person: commenter,
        nameOf: () => postAuthor.first,
      });
      // A null means no specific reply fits this parent: the comment stands alone.
      if (body === null) {
        target = null;
        body = commentary.compose({
          rng: postRng,
          post: {
            content: post.content,
            city: post.city,
            category: post.category,
            authorName: postAuthor.displayName,
            authorFirst: postAuthor.first,
            authorFemale: !!postAuthor.female,
          },
          after: null,
          person: commenter,
          nameOf: () => postAuthor.first,
        });
      }
      // The commenter's own grammatical voice.
      body = voice.inVoice(people.find((person) => person.id === commenter) || {}, body);
      // A reply template runs out before a busy thread does, and the fallback then
      // repeats the same sentence twice on one post. Recompose until the line is
      // new to this thread, then take a tail if it still is not.
      // Every step below produces the line as it will be stored, and the uniqueness
      // check runs on that: tidying and the voice pass can turn two different
      // sentences into the same one, which is how one line slipped through twice.
      const branchMeta = {};
      // A null from the composer means "no specific reply fits": never a body.
      const finish = (text) =>
        text === null ? null : commentary.tidy(voice.inVoice(people.find((person) => person.id === commenter) || {}, text));
      const isShort = body.trim().split(/\s+/).length <= 4;
      const isShortBody = () => body.trim().split(/\s+/).length <= 4;
      // A short reaction may appear more than once on the timeline, but not more
      // than a handful of times: forty-six "ينفع أبعتلك سؤال صغير؟" is a feed that
      // has stopped listening to itself.
      const seenBody = () =>
        isShortBody()
          ? perPostBodies.has(body) || (shortUses.get(body) || 0) >= 5 || shortOnPost >= 4
          : usedBodies.has(body);
      let attempts = 0;
      while (seenBody() && attempts < 10) {
        attempts += 1;
        if (attempts < 5) {
          // Recompose first: a fresh line from the same post beats stapling a tail
          // onto a sentence the timeline has already said.
          const composed = commentary.compose({
            rng: postRng,
            post: {
              content: post.content,
              city: post.city,
              category: post.category,
              authorName: postAuthor.displayName,
              authorFirst: postAuthor.first,
              authorFemale: !!postAuthor.female,
            },
            after: target ? { text: target.text, register: target.register, firstName: target.first, female: target.female } : null,
            person: commenter,
            nameOf: () => postAuthor.first,
            meta: branchMeta,
          });
          if (composed === null) { target = null; continue; }
          body = finish(composed);
          continue;
        }
        // A short comment stays short: gluing two fillers together ("خير. على فكرة")
        // is the emptiness the pruning was meant to remove, rebuilt from two halves.
        if (body.trim().split(/\s+/).length <= 4) {
          // Draw another short line rather than a longer one: a comment that was a
          // reaction should stay a reaction, not grow a sentence to be unique.
          body = finish(commentary.compose({
            rng: postRng,
            post: {
              content: post.content,
              city: post.city,
              category: post.category,
              authorName: postAuthor.displayName,
              authorFirst: postAuthor.first,
              authorFemale: !!postAuthor.female,
            },
            after: target ? { text: target.text, register: target.register, firstName: target.first, female: target.female } : null,
            person: commenter,
            nameOf: () => postAuthor.first,
          }));
          continue;
        }
        // A tail is added to the whole sentence, never to a twelve-word slice of it.
        if (!body) break;
        const tail = postRng.pick(text.COMMENT_TAILS);
        const base = /[.!؟]$/.test(body) ? body : `${body}.`;
        body = finish(`${base} ${tail}`);
      }
      // Two people saying the same sentence one under the other is worse than either
      // line alone. A reply that repeats a run of four words from its parent, or a
      // line already said in this thread, is recomposed; if it will not stop echoing
      // it stops being a reply.
      const wordsOf = (text) => String(text).replace(/@[\w.]+/g, ' ').split(/\s+/).filter(Boolean);
      const longestRun = (a, b) => {
        const A = wordsOf(a);
        const B = wordsOf(b);
        let best = 0;
        for (let i = 0; i < A.length; i += 1) {
          for (let j = 0; j < B.length; j += 1) {
            let k = 0;
            while (i + k < A.length && j + k < B.length && A[i + k] === B[j + k]) k += 1;
            if (k > best) best = k;
          }
        }
        return best;
      };
      const echoes = () =>
        Boolean(target) && (longestRun(body, target.text) >= 4 || threadLines.some((line) => longestRun(body, line) >= 4));
      let echoTries = 0;
      while (echoes() && echoTries < 5) {
        echoTries += 1;
        const recomposed = commentary.compose({
          rng: postRng,
          post: {
            content: post.content,
            city: post.city,
            category: post.category,
            authorName: postAuthor.displayName,
            authorFirst: postAuthor.first,
            authorFemale: !!postAuthor.female,
          },
          after: target ? { text: target.text, register: target.register, firstName: target.first, female: target.female } : null,
          person: commenter,
          nameOf: () => postAuthor.first,
        });
        if (recomposed === null) { target = null; break; }
        body = finish(recomposed);
      }
      if (echoes()) {
        // Still echoing: this is a comment of its own, not a reply.
        target = null;
        body = finish(commentary.compose({
          rng: postRng,
          post: {
            content: post.content,
            city: post.city,
            category: post.category,
            authorName: postAuthor.displayName,
            authorFirst: postAuthor.first,
            authorFemale: !!postAuthor.female,
          },
          after: null,
          person: commenter,
          nameOf: () => postAuthor.first,
        }));
      }
      threadLines.push(body);
      if (target) replyBranches[branchMeta.branch || 'other'] = (replyBranches[branchMeta.branch || 'other'] || 0) + 1;

      usedBodies.add(body);
      perPostBodies.add(body);
      globalCommentUses.set(body, (globalCommentUses.get(body) || 0) + 1);
      if (isShortBody()) {
        shortUses.set(body, (shortUses.get(body) || 0) + 1);
        shortOnPost += 1;
      }

      const registerGuess = /\؟$/.test(body) ? 'question' : /^هههه/.test(body) ? 'joke' : /مش متفق|مختلف|العكس/.test(body) ? 'disagree' : body.length <= 6 ? 'short' : 'agree';
      const commentId = idFor('comment', `${post.id}:e:${index}`);
      // A reply carries the comment it answers. Without the link the reply names a
      // person the reader has no way to connect to anything.
      const parentCommentId = target ? target.commentId : null;
      // A reply cannot be older than the comment it answers. Times used to come from
      // the post and the position alone, so half the reply graph pointed backwards.
      const createdAt = target
        ? new Date(Math.min(now - 60000, new Date(target.createdAt).getTime() + postRng.int(1, 90) * 60000)).toISOString()
        : after(postRng.int(2, 900) + index * 3);
      saidBy.push({
        id: commenter,
        commentId,
        createdAt,
        first: (people.find((person) => person.id === commenter) || {}).first || 'صاحبي',
        female: !!(people.find((person) => person.id === commenter) || {}).female,
        text: body,
        register: registerGuess,
      });
      insertCommentRow.run(
        commentId,
        post.id,
        commenter,
        body,
        createdAt,
        parentCommentId
      );
      engagement.comments += 1;
    }

    // Likes on the comments themselves: the app has the route, so the seed has the
    // rows, drawn from people who already engaged with the post.
    for (const [index, entry] of saidBy.entries()) {
      const fans = postRng.sample(likers.filter((id) => id !== entry.id), Math.min(likers.length, postRng.int(0, 6)));
      for (const fan of fans) {
        insertCommentLike.run(entry.commentId, fan, after(postRng.int(2, 900) + index * 3));
        engagement.commentLikes = (engagement.commentLikes || 0) + 1;
      }
    }

    const repostTarget = Math.max(0, Math.round(likers.length * (0.01 + postRng.next() * 0.05)));
    const reposters = postRng.sample(likers, Math.min(likers.length, repostTarget));
    for (const [index, reposter] of reposters.entries()) {
      insertRepostRow.run(post.id, reposter, after(postRng.int(3, 1200) + index));
      engagement.reposts += 1;
    }

    setCounts.run(likers.length, commenters.length, reposters.length, views, post.id);
    engagement.views += views;
    if (likers.length > engagement.topLikes) engagement.topLikes = likers.length;
  }
});
engagementTx();

// Two identical comments under one post are one comment with a copy of itself under
// it. The composer can land on the same line twice in a sheet; the copy is removed
// and any reply to it is re-pointed at the row that stays.
{
  const rows = db.prepare('SELECT id, post_id, content, parent_comment_id FROM comments ORDER BY rowid').all();
  const seen = new Map();
  const repoint = db.prepare('UPDATE comments SET parent_comment_id = ? WHERE parent_comment_id = ?');
  const remove = db.prepare('DELETE FROM comments WHERE id = ?');
  let removed = 0;
  for (const row of rows) {
    const body = String(row.content).replace(/\s*@[\w.]+\s*/g, ' ').trim();
    const key = `${row.post_id}\u0000${body}`;
    if (!seen.has(key)) {
      seen.set(key, row.id);
      continue;
    }
    repoint.run(seen.get(key), row.id);
    remove.run(row.id);
    removed += 1;
  }
  // The counter on the card is a count of the rows behind it, so removing a row has
  // to move the number with it.
  if (removed) {
    db.prepare('UPDATE posts SET comment_count = (SELECT COUNT(*) FROM comments WHERE comments.post_id = posts.id)').run();
    console.log(`  comments: ${removed} duplicate lines removed inside a post`);
  }

  // A comment that says "يا وليد" and carries no parent link names a stranger: the
  // reader cannot see who is being answered. Either the parent is there and the link
  // is missing, in which case the link is restored, or nobody by that name spoke in
  // the thread, in which case the name goes.
  const all = db.prepare('SELECT id, post_id, user_id, content, parent_comment_id, created_at FROM comments').all();
  const nameOf = new Map(people.map((person) => [person.id, String(person.displayName).split(' ')[0]]));
  const authorFirst = new Map(all.map((row) => [row.id, nameOf.get(row.user_id) || null]));
  const setParent = db.prepare('UPDATE comments SET parent_comment_id = ? WHERE id = ?');
  const setContent = db.prepare('UPDATE comments SET content = ? WHERE id = ?');
  const byPost = new Map();
  for (const row of all) {
    if (!byPost.has(row.post_id)) byPost.set(row.post_id, []);
    byPost.get(row.post_id).push(row);
  }
  let relinked = 0;
  let stripped = 0;
  for (const row of all) {
    const match = /(?:^|\s)يا\s+([^\s،.؟!]+)/.exec(String(row.content));
    if (!match) continue;
    const named = match[1];
    // Only a comment written before this one can be the one it answers: relinking
    // forward in time produced a reply older than its parent.
    // Nor may it be a comment it echoes: a reply that repeats four words of its
    // parent is the defect the echo gate exists to stop.
    const wordsOf = (value) => String(value).replace(/@[\w.]+/g, ' ').split(/\s+/).filter(Boolean);
    const sharesRun = (a, b, n = 4) => {
      const A = wordsOf(a);
      const B = wordsOf(b);
      for (let i = 0; i + n <= A.length; i += 1) {
        for (let j = 0; j + n <= B.length; j += 1) {
          if (A.slice(i, i + n).join(' ') === B.slice(j, j + n).join(' ')) return true;
        }
      }
      return false;
    };
    const inThread = (byPost.get(row.post_id) || []).find(
      (other) =>
        other.id !== row.id &&
        authorFirst.get(other.id) === named &&
        String(other.created_at) < String(row.created_at) &&
        !sharesRun(row.content, other.content),
    );
    if (inThread && !row.parent_comment_id) {
      setParent.run(inThread.id, row.id);
      relinked += 1;
      continue;
    }
    // A parent that is somebody else means the name is wrong, not the link: the name
    // goes and the reply keeps answering what it answers.
    if (row.parent_comment_id && authorFirst.get(row.parent_comment_id) !== named) {
      setContent.run(String(row.content).replace(/^\s*يا\s+[^\s،.؟!]+\s+/, ''), row.id);
      stripped += 1;
      continue;
    }
    if (!inThread && authorFirst.get(row.id) !== named) {
      setContent.run(String(row.content).replace(/^\s*يا\s+[^\s،.؟!]+\s+/, ''), row.id);
      stripped += 1;
    }
  }
  if (relinked || stripped) console.log(`  comments: ${relinked} vocatives relinked to the comment they answer, ${stripped} names removed`);
}

console.log(
  `  engagement: ${engagement.likes} likes, ${engagement.comments} comments, ${engagement.reposts} reposts, ${engagement.views} views (busiest post ${engagement.topLikes} likes)`
);

// ---------------------------------------------------------------- messages
const insertMessage = db.prepare(`
  INSERT OR IGNORE INTO messages (id, sender_id, recipient_id, body, created_at, read_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
// Draw without replacement from a bank, refilling only once the bank is spent.
// This is the rule the app made visible: two conversations must never open with
// the same line, and no template may repeat inside one conversation.
function bagDrawer(bank) {
  let bag = [];
  return () => {
    if (!bag.length) bag = rng.sample(bank, bank.length);
    return bag.pop();
  };
}
const drawOpener = bagDrawer(text.THREAD_OPENERS);
const drawReply = bagDrawer(text.REPLIES);
const usedPreviews = new Set();

const messagesTx = db.transaction((viewerRow) => {
  // The account owner is in his own inbox. Before this, every thread was between two
  // strangers and the app derived "my side" from the first participant, so he read
  // somebody else's conversation as his own. He is a participant in a share of the
  // threads, with people who already follow him or comment on his posts.
  const hisPeople = viewerRow ? people.filter((person) => person.id !== viewerRow.id).slice(0, 40) : [];
  for (let t = 0; t < THREADS; t += 1) {
    const withViewer = viewerRow && t % 4 === 0;
    const [a, b] = withViewer ? [viewerRow, rng.pick(hisPeople)] : rng.sample(people, 2);
    // Each exchange is a question, an answer to it, and a follow-up. Two or three
    // exchanges make a thread where every line answers the one before it, which is
    // what a conversation is and what the previous flat bank was not.
    const exchanges = rng.sample(voice.EXCHANGES, rng.int(2, 4));
    const lines = [];
    let speakerIsA = true;
    for (const [question, answer, followUp] of exchanges) {
      const say = (person, text) => lines.push({ person, text: String(text).replace(/\{city\}/g, person.area || 'القاهرة') });
      say(speakerIsA ? a : b, question);
      say(speakerIsA ? b : a, answer);
      say(speakerIsA ? a : b, followUp);
      speakerIsA = !speakerIsA;
    }
    let at = now - rng.int(1, 40) * DAY;
    const spoken = new Set();
    for (const [index, line] of lines.entries()) {
      const body = voice.inVoice(line.person, line.text);
      if (spoken.has(body)) continue;
      spoken.add(body);
      at += rng.int(2, 90) * 60000;
      insertMessage.run(
        idFor('message', `${t}:${index}`),
        line.person.id,
        line.person.id === a.id ? b.id : a.id,
        body,
        new Date(at).toISOString(),
        index < lines.length - 2 ? new Date(at + 60000).toISOString() : null
      );
      counts.messages += 1;
    }
  }
});
// ---------------------------------------------------------------- the signed-in person
// The app opens on his own profile first, so he is a real row with a face, a bio,
// posts of his own and follower counts that are the follows behind them.
const { seedViewer } = require('./viewer');
const viewer = seedViewer({ db, rng, people, text, idFor, iso, DAY, initialsAvatar, mediaDir: MEDIA_DIR, pool, viewerFace });
// Threads are seeded after the viewer exists so he can be a participant in them.
messagesTx(viewer);

// His five illustrated posts, rendered the same way every other post image is.
if (!NO_MEDIA) {
  const viewerPosts = db.prepare("SELECT id, content FROM posts WHERE user_id = ? AND media_type = 'image'").all(viewer.id);
  for (const [index, post] of viewerPosts.entries()) {
    const filename = `viewer-post-${index}.jpg`;
    const target = path.join(MEDIA_DIR, filename);
    if (!fs.existsSync(target)) media.renderPostImage({ dir: MEDIA_DIR, filename, caption: post.content, seed: SEED + 900 + index });
  }
}
// His photograph comes from the face pool, never from a person who is already in
// the product: taking one would leave that account with a letter for a face.
if (viewer.faceEntry) {
  faceAssignments[viewer.faceEntry.file] = {
    username: viewer.username,
    displayName: viewer.displayName,
    gender: 'male',
  };
  faces.push({
    file: viewer.faceEntry.file,
    width: viewer.faceEntry.width,
    height: viewer.faceEntry.height,
    sharpAtPx: viewer.faceEntry.sharpAtPx,
    placed: viewer.faceEntry.placed,
  });
}
console.log(
  `  viewer: ${viewer.username} (${viewer.displayName}) ${viewer.posts} posts, ` +
    `${viewer.following} following, ${viewer.followers} followers, ${viewer.likes} likes on his posts, ${viewer.comments} comments`
);

// ---------------------------------------------------------------- the six sets
// Spaces, communities, channels, guides, places and dating were left empty while
// the app had no screens for them. It has screens now, so they get content built
// from the same cast and the same posts, with every counter written from rows.
const { seedFeatures } = require('./features');
const featureCounts = seedFeatures({ db, rng, people, postRows, text, idFor, iso, DAY, now });
console.log(
  `  six sets: ${featureCounts.spaces} spaces (${featureCounts.spaceParticipants} participants), ` +
    `${featureCounts.communities} communities (${featureCounts.communityMembers} members, ${featureCounts.communityPosts} posts), ` +
    `${featureCounts.channels} channels (${featureCounts.channelSubs} subs, ${featureCounts.channelUpdates} updates), ` +
    `${featureCounts.guides} guides (${featureCounts.guideItems} items), ${featureCounts.places} places (${featureCounts.placePosts} tagged posts), ` +
    `dating ${featureCounts.datingPrefs} preferences, ${featureCounts.datingLikes} likes, ${featureCounts.datingMatches} mutual matches`
);

// ---------------------------------------------------------------- events, listings, groups, pages, lives
const eventTx = db.transaction(() => {
  const insertEvent = db.prepare(
    'INSERT OR IGNORE INTO events (id, title, host_id, event_time, location, is_online) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertRsvp = db.prepare('INSERT OR IGNORE INTO event_rsvps (event_id, user_id, status) VALUES (?, ?, ?)');
  for (let i = 0; i < EVENTS; i += 1) {
    const host = rng.pick(authors.length ? authors : people);
    const place = text.EVENT_PLACES[i % text.EVENT_PLACES.length];
    const id = idFor('event', i);
    const future = rng.chance(0.6);
    insertEvent.run(
      id,
      `${text.EVENT_TITLES[i % text.EVENT_TITLES.length]}`,
      host.id,
      new Date(now + (future ? 1 : -1) * rng.int(1, 45) * DAY).toISOString(),
      place,
      place === 'أونلاين' ? 1 : 0
    );
    counts.events += 1;
    for (const attendee of rng.sample(people, rng.int(3, 40))) {
      insertRsvp.run(id, attendee.id, rng.weighted([
        { weight: 70, value: 'going' },
        { weight: 20, value: 'interested' },
        { weight: 10, value: 'declined' },
      ]));
      counts.rsvps += 1;
    }
  }

  const insertListing = db.prepare(
    'INSERT OR IGNORE INTO listings (id, seller_id, title, price, city, condition, sold, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const roundPrice = (value) => {
    // A person asks 4,500 or 4,700, never 15,713. Round to the nearest hundred
    // below 5,000, the nearest five hundred above it, and drop 50 now and then.
    const step = value < 5000 ? 100 : 500;
    const rounded = Math.max(step, Math.round(value / step) * step);
    return rng.chance(0.25) ? rounded - 50 : rounded;
  };
  for (let i = 0; i < LISTINGS; i += 1) {
    const [baseTitle, basePrice, condition] = rng.pick(text.LISTINGS);
    const area = rng.pick(names.AREAS);
    // The title carries where it is and how old it is, so two people selling the
    // same phone do not post the same sentence.
    const title = rng.chance(0.55)
      ? `${baseTitle} - ${area}`
      : `${baseTitle} (${rng.pick(['استعمال خفيف', 'لسه متفتحش', 'مع الضمان', 'البطارية أصلية', 'بسعر نهائي'])})`;
    insertListing.run(
      idFor('listing', i),
      rng.pick(people).id,
      title,
      roundPrice(basePrice * (0.85 + rng.next() * 0.3)),
      area,
      condition,
      rng.chance(0.2) ? 1 : 0,
      iso(rng.int(1, 90) * DAY)
    );
    counts.listings += 1;
  }

  const insertGroup = db.prepare(
    'INSERT OR IGNORE INTO groups_ (id, name, description, admin_id, is_private, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertMember = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, status) VALUES (?, ?, ?)');
  for (let i = 0; i < GROUPS; i += 1) {
    const admin = rng.pick(people);
    const id = idFor('group', i);
    // A group described by its admin's bio is a group with no subject: "دراجات
    // القاهرة" described as a mother of two. The description belongs to the group.
    const groupName = text.GROUP_NAMES[i % text.GROUP_NAMES.length];
    insertGroup.run(
      id,
      groupName,
      voice.groupDescription(groupName, rng),
      admin.id,
      rng.chance(0.3) ? 1 : 0,
      iso(rng.int(30, 600) * DAY)
    );
    insertMember.run(id, admin.id, 'active');
    for (const member of rng.sample(people, rng.int(5, 60))) insertMember.run(id, member.id, 'active');
    counts.groups += 1;
  }

  const insertPage = db.prepare(
    'INSERT OR IGNORE INTO pages (id, owner_id, name, category, action_button, is_verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertPageFollow = db.prepare('INSERT OR IGNORE INTO page_follows (page_id, user_id, created_at) VALUES (?, ?, ?)');
  for (let i = 0; i < PAGES; i += 1) {
    const [name, category, action] = text.PAGE_NAMES[i % text.PAGE_NAMES.length];
    const owner = rng.pick(people);
    const id = idFor('page', i);
    insertPage.run(id, owner.id, `${name}`, category, action, rng.chance(0.3) ? 1 : 0, iso(rng.int(60, 900) * DAY));
    for (const follower of rng.sample(people, rng.int(10, 120))) insertPageFollow.run(id, follower.id, iso(rng.int(1, 60) * DAY));
    counts.pages += 1;
  }

  const insertLive = db.prepare(
    'INSERT OR IGNORE INTO lives (id, host_id, title, status, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const liveCommentLines = Object.values(text.COMMENTS).flat();
  const insertLiveGuest = db.prepare('INSERT OR IGNORE INTO live_guests (live_id, user_id) VALUES (?, ?)');
  const insertLiveComment = db.prepare(
    'INSERT OR IGNORE INTO live_comments (id, live_id, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  for (let i = 0; i < LIVES; i += 1) {
    const host = rng.pick(authors.length ? authors : people);
    const id = idFor('live', i);
    // A live is live only while it is running: a stream that started three days
    // ago and never ended is a row that says "live now" about nothing.
    const live = i < Math.ceil(LIVES / 3);
    const startedAt = live ? now - rng.int(5, 150) * 60000 : now - rng.int(1, 20) * DAY;
    // ended_at is NOT NULL DEFAULT '' in the schema: an empty string is "still running".
    const endedAt = live ? '' : new Date(startedAt + rng.int(40, 180) * 60000).toISOString();
    insertLive.run(id, host.id, rng.pick(text.LIVE_TITLES), live ? 'live' : 'ended', new Date(startedAt).toISOString(), endedAt);
    counts.lives += 1;
    for (let c = 0; c < rng.int(3, 25); c += 1) {
      const liveLines = liveCommentLines;
      insertLiveComment.run(idFor('livecomment', `${i}:${c}`), id, rng.pick(people).id, rng.pick(liveLines), new Date(startedAt + c * 45000).toISOString());
    }
    for (const guest of rng.sample(people, rng.int(3, 18))) {
      insertLiveGuest.run(id, guest.id);
    }
  }
});
eventTx();

// ---------------------------------------------------------------- report
try {
  db.pragma('wal_checkpoint(TRUNCATE)');
} catch (err) {
  // Not fatal: the file is still readable.
}
const manifest = cast.writeManifest(faces, MEDIA_DIR, faceAssignments);
bytes.database = media.sizeOf(config.dbPath);
const total = bytes.video + bytes.image + bytes.avatar + bytes.database;
const mb = (value) => `${(value / 1048576).toFixed(1)} MB`;

// ---------------------------------------------------------------- mentions
// Mentions are written into the text and into the table, with the character
// offset the client needs to style the span, and a notification for each person.
const { seedMentions } = require('./mentionsSeed');
const mentionCounts = seedMentions({ db, rng, idFor });


// A second dedupe after the mentions are seeded: two comments that differed only by
// a handle are one comment once the handle is stripped, and the mention pass is what
// makes them identical.
{
  const rows = db.prepare('SELECT id, post_id, content FROM comments ORDER BY rowid').all();
  const seen = new Map();
  const repoint = db.prepare('UPDATE comments SET parent_comment_id = ? WHERE parent_comment_id = ?');
  const remove = db.prepare('DELETE FROM comments WHERE id = ?');
  let removed = 0;
  for (const row of rows) {
    const body = String(row.content).replace(/\s*@[\w.]+\s*/g, ' ').trim();
    const key = `${row.post_id}\u0000${body}`;
    if (!seen.has(key)) { seen.set(key, row.id); continue; }
    repoint.run(seen.get(key), row.id);
    remove.run(row.id);
    removed += 1;
  }
  if (removed) {
    db.prepare('UPDATE posts SET comment_count = (SELECT COUNT(*) FROM comments WHERE comments.post_id = posts.id)').run();
    console.log(`  comments: ${removed} duplicates removed after mentions`);
  }
}

// A final check on the names a comment uses: after the dedupe a parent may be gone,
// and a reply that addresses somebody the reader cannot see is a name with no owner.
{
  const rows = db.prepare('SELECT id, user_id, content, parent_comment_id FROM comments').all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const firstOf = new Map(people.map((person) => [person.id, String(person.displayName).split(' ')[0]]));
  const setContent = db.prepare('UPDATE comments SET content = ? WHERE id = ?');
  let stripped = 0;
  for (const row of rows) {
    const match = /(?:^|\s)يا\s+([^\s،.؟!]+)/.exec(String(row.content));
    if (!match) continue;
    const parent = row.parent_comment_id ? byId.get(row.parent_comment_id) : null;
    const parentName = parent ? firstOf.get(parent.user_id) : null;
    if (parentName === match[1]) continue;
    setContent.run(String(row.content).replace(/^\s*يا\s+[^\s،.؟!]+\s+/, ''), row.id);
    stripped += 1;
  }
  if (stripped) console.log(`  comments: ${stripped} names removed because the comment above is not that person`);
}

// Removing a name shifts every character after it, so the mention offsets are
// recomputed from the final text. An offset that does not land on an @ is worse than
// no offset: the app highlights the wrong characters.
{
  const rows = db.prepare(
    "SELECT m.id AS mention_id, c.content AS content, u.username AS username FROM mentions m " +
      "JOIN comments c ON c.id = m.source_id JOIN users u ON u.id = m.user_id WHERE m.source_type = 'comment'",
  ).all();
  const setPosition = db.prepare('UPDATE mentions SET position = ? WHERE id = ?');
  let fixed = 0;
  for (const row of rows) {
    const at = String(row.content).lastIndexOf(`@${row.username}`);
    if (at >= 0) {
      setPosition.run(at, row.mention_id);
      fixed += 1;
    }
  }
  if (fixed) console.log(`  mentions: ${fixed} offsets recomputed from the final text`);
}

console.log(
  `  mentions: ${mentionCounts.comments} in comments, ${mentionCounts.posts} in posts, ${mentionCounts.notifications} notifications`
);

// ---------------------------------------------------------------- notifications
// Written from the engagement and relationship rows above, so the list is a mix
// of real activity rather than one type.
const { seedNotifications } = require('./notifications');
const notif = seedNotifications({ db, rng, idFor, iso, DAY });
console.log(`  notifications: ${notif.total} (${Object.entries(notif.byType).map(([t, n]) => `${t} ${n}`).join(', ')})`);

// ---------------------------------------------------------------- prune orphans
// A photograph on disk that no account holds is a file the next reader will find
// and wonder about, and the cast check rightly fails on it. Only avatar-*.jpg is
// touched; post images, clips and initials tiles are left alone.
const referenced = new Set(
  db
    .prepare("SELECT avatar_url FROM users WHERE avatar_url IS NOT NULL")
    .all()
    .map((row) => String(row.avatar_url).split('/').pop())
);
let pruned = 0;
for (const name of fs.readdirSync(MEDIA_DIR)) {
  if (!/^avatar-.*\.(jpe?g|png|webp)$/i.test(name)) continue;
  if (referenced.has(name)) continue;
  fs.unlinkSync(path.join(MEDIA_DIR, name));
  pruned += 1;
}
if (pruned) console.log(`  pruned ${pruned} orphan avatar file(s) no account holds`);

console.log('content generator');
console.log(`  seed: ${SEED}   media dir: ${MEDIA_DIR}`);
console.log(`  faces available: ${faces.length}  (one per person, never reused)`);
if (faces.length) {
  const smallest = faces.reduce((min, face) => Math.min(min, face.sharpAtPx), Infinity);
  console.log(`  face resolution: ${smallest}px short edge is the smallest; sharp at ${smallest}dp, soft above it`);
}
console.log(`  face manifest: ${path.join(MEDIA_DIR, 'faces.json')} (${manifest.count} faces)`);
console.log('');
console.log('  written to the database:');
for (const [key, value] of Object.entries(counts)) console.log(`    ${key.padEnd(10)} ${value}`);
console.log('');
console.log('  media and size:');
console.log(`    video      ${mb(bytes.video).padStart(9)}  (${clipTargets.length} clips)`);
console.log(`    images     ${mb(bytes.image).padStart(9)}  (${imageTargets.length} post images)`);
console.log(`    avatars    ${mb(bytes.avatar).padStart(9)}  (${faces.length} photographs + ${people.filter((person) => !person.face).length} initials)`);
console.log(`    database   ${mb(bytes.database).padStart(9)}  (${config.dbPath})`);
console.log(`    TOTAL      ${mb(total).padStart(9)}`);
console.log('');
console.log(`  files generated this run: ${generatedFiles}, reused: ${reusedFiles}`);
console.log(`  every content account's password: ${PASSWORD}`);
console.log('');
console.log('  Images and clips are generated illustrations with motion, not footage');
console.log('  and not photographs. Nine avatars are the real photographs, the rest are initials.');
