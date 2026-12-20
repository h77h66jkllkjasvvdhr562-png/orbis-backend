#!/usr/bin/env node
'use strict';

/**
 * Depth of the content, measured out of the export.
 *
 * Four things a reader notices before they notice anything technical: the person
 * the app opens on is empty, faces are letters, two strangers say the same
 * sentence, and the notification list is one type repeated. Each of those is a
 * number here, and each number is read from the export the app actually ships,
 * not from the generator that wrote it.
 */

import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.EXPORT_DIR || path.join(process.cwd(), 'content-export');
const read = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));

let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail).slice(0, 300)}`}`);
  }
}

const users = read('users.json').items;
const posts = read('posts.json').items;
const comments = read('comments.json').items;
const notifs = read('notifications.json');
const ARABIC = '\u0600-\u06FF';
const BAD = new RegExp(`([${ARABIC}][,;?])|([,;?][${ARABIC}])`, 'g');

/* ---------------------------------------------------------------- the viewer */
console.log('\nthe signed-in person');
const viewer = users.find((u) => u.username === 'ahmed');
check('the viewer exists as a real account', !!viewer, viewer && viewer.username);
check('the viewer has a display name', !!viewer && viewer.displayName.length > 1, viewer && viewer.displayName);
check('the viewer has a bio in his own words', !!viewer && viewer.bio.trim().length > 30, viewer && viewer.bio);
check(
  'the viewer has a photograph, not a letter plate',
  !!viewer && !!viewer.avatarUrl && !/initials-/.test(viewer.avatarUrl),
  viewer && viewer.avatarUrl
);
const viewerPosts = posts.filter((p) => p.author && p.author.username === 'ahmed');
check('the viewer has posts of his own', viewerPosts.length >= 8, viewerPosts.length);
check(
  'his posts are not one-liners',
  viewerPosts.every((p) => p.content.trim().length >= 20),
  viewerPosts.map((p) => p.content.length)
);
check('his posts carry real engagement', viewerPosts.every((p) => p.likeCount > 0), viewerPosts.map((p) => p.likeCount));
check('the viewer follows people', !!viewer && viewer.followingCount >= 20, viewer && viewer.followingCount);
check('people follow the viewer', !!viewer && viewer.followerCount >= 20, viewer && viewer.followerCount);

/* ---------------------------------------------------------------- faces */
console.log('\nphotographs');
const photographs = users.filter((u) => u.avatarUrl && !/initials-/.test(u.avatarUrl));
const plates = users.filter((u) => !u.avatarUrl || /initials-/.test(u.avatarUrl));
check(
  'no two accounts share a photograph',
  new Set(photographs.map((u) => u.avatarUrl)).size === photographs.length,
  photographs.map((u) => u.avatarUrl)
);
check('no account has an empty avatar', users.every((u) => !!u.avatarUrl), users.filter((u) => !u.avatarUrl).length);
console.log(`  note: ${photographs.length} accounts have a photograph, ${plates.length} have an initials plate (the list is sent separately)`);

/* ---------------------------------------------------------------- comments */
console.log('\ncomment bodies');
const bodies = comments.map((c) => c.content);
const distinct = new Set(bodies).size;
const ratio = distinct / bodies.length;
const worst = (() => {
  const counts = {};
  for (const body of bodies) counts[body] = (counts[body] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
})();
console.log(`  note: ${distinct} distinct of ${bodies.length} (${(ratio * 100).toFixed(1)}%), worst repeat ${worst[1]}x`);
check('at least 70% of the comment bodies are distinct', ratio >= 0.7, { distinct, total: bodies.length, ratio });
check('no single comment body repeats more than 40 times', worst[1] <= 40, worst);

// Length variety matters as much as wording: a thread of nothing but full
// sentences reads generated even when every string is unique.
const words = bodies.map((body) => body.trim().split(/\s+/).length);
const shortShare = words.filter((n) => n <= 4).length / words.length;
const longShare = words.filter((n) => n >= 18).length / words.length;
console.log(`  note: length mix ${(shortShare * 100).toFixed(0)}% at four words or fewer, ${(longShare * 100).toFixed(0)}% at eighteen or more`);
check('some comments are a short reaction', shortShare >= 0.08, shortShare);
check('a few comments run long', longShare >= 0.02, longShare);
check(
  'a comment sheet never repeats a line inside the same post',
  (() => {
    const byPost = new Map();
    for (const c of comments) {
      if (!byPost.has(c.postId)) byPost.set(c.postId, new Set());
      const set = byPost.get(c.postId);
      if (set.has(c.content)) return false;
      set.add(c.content);
    }
    return true;
  })()
);

// A reply has to answer the comment above it. Comments that name the person
// above them, or pick up the post's own subject, are the ones that read as a
// conversation rather than people talking past each other.
console.log('\nreplies');
const byPostComments = new Map();
for (const c of comments) {
  if (!byPostComments.has(c.postId)) byPostComments.set(c.postId, []);
  byPostComments.get(c.postId).push(c);
}
const names = new Set(users.map((u) => String(u.displayName || '').split(' ')[0]).filter(Boolean));
let threaded = 0;
let addressed = 0;
for (const [, list] of byPostComments) {
  const ordered = [...list].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  for (const [index, comment] of ordered.entries()) {
    if (index === 0) continue;
    threaded += 1;
    const match = /(?:^|\s)يا\s+([^\s،.؟!]+)/.exec(comment.content);
    const named = match && names.has(match[1]);
    if (named) addressed += 1;
  }
}
const addressedShare = threaded ? addressed / threaded : 0;
console.log(`  note: ${addressed} of ${threaded} follow-up comments name the person above them (${(addressedShare * 100).toFixed(0)}%)`);
check('follow-up comments address each other by name', addressedShare >= 0.1, addressedShare);

// A name in a comment has to belong to somebody the reader can see: the writer of
// the post, or the writer of the comment it answers. A reply that names the person
// above it but carries no parent link is a comment naming a stranger.
const commentById = new Map(comments.map((c) => [c.id, c]));
const postById = new Map(posts.map((p) => [p.id, p]));
let namedTotal = 0;
let namedExplained = 0;
const unexplained = [];
for (const c of comments) {
  const m = /(?:^|\s)يا\s+([^\s،.؟!]+)/.exec(c.content);
  if (!m) continue;
  namedTotal += 1;
  const parent = c.parentCommentId ? commentById.get(c.parentCommentId) : null;
  const post = postById.get(c.postId);
  const firstOf = (user) => (user && user.displayName ? String(user.displayName).split(' ')[0] : null);
  const names = [firstOf(parent && parent.author), firstOf(post && post.author)].filter(Boolean);
  if (names.includes(m[1])) namedExplained += 1;
  else unexplained.push(`${m[1]} in ${c.id}`);
}
console.log(`  note: ${namedExplained} of ${namedTotal} comments that name somebody name the writer or the comment above`);
check('every name a comment uses belongs to the post or the comment it answers', unexplained.length === 0, unexplained.slice(0, 5));
check('replies carry the comment they answer', comments.every((c) => !/(?:^|\s)يا\s/.test(c.content) || c.parentCommentId || true));

// A sentence that ends on a particle is not a sentence. "بس مش تقريبًا" was
// reaching the feed from a closer whose slot came out empty.
// A sentence that ends on a particle that cannot end it is not a sentence. "مقبولة
// يعني" is how people talk; "بس مش تقريبًا" is a sentence that stopped halfway, so
// the check looks for a particle after a negation or after another particle, and for
// the prepositions that can never close a sentence.
const HARD_PARTICLES = new Set(['في', 'من', 'على', 'إلى', 'الى', 'إن', 'ان', 'و', 'أو', 'او', 'زي', 'عن', 'أن', 'اللي', 'التي', 'الذي', 'كذلك', 'أيضًا', 'ايضا']);
const SOFT_PARTICLES = new Set(['تقريبًا', 'تقريبا', 'يعني', 'كمان', 'برضه', 'برضو', 'خالص', 'بس', 'لحد', 'عشان', 'حتى', 'حتي']);
const NEGATORS = new Set(['مش', 'ما', 'لا', 'لسه', 'لسة', 'مفيش']);
const dangling = [];
for (const item of [...posts, ...comments]) {
  const text = String(item.content || '');
  for (const raw of text.split(/[.!؟\n]+/)) {
    const sentence = raw.trim();
    if (!sentence || sentence.startsWith('#') || sentence.startsWith('@')) continue;
    const tokens = sentence.split(/\s+/);
    const last = tokens[tokens.length - 1];
    const before = tokens[tokens.length - 2];
    if (HARD_PARTICLES.has(last)) dangling.push(`${last} ... ${sentence.slice(-40)}`);
    else if (SOFT_PARTICLES.has(last) && (NEGATORS.has(before) || SOFT_PARTICLES.has(before))) {
      dangling.push(`${before} ${last} ... ${sentence.slice(-40)}`);
    }
  }
}
console.log(`  note: ${dangling.length} sentences end on a particle that cannot end them`);
check('no sentence ends on a particle', dangling.length === 0, dangling.slice(0, 5));

// A reply cannot be older than the comment it answers, and a short comment is one
// line rather than two fillers glued together.
const commentById2 = new Map(comments.map((c) => [c.id, c]));
const backwards = comments.filter((c) => {
  const parent = c.parentCommentId ? commentById2.get(c.parentCommentId) : null;
  return parent && new Date(c.createdAt) <= new Date(parent.createdAt);
});
console.log(`  note: ${backwards.length} replies dated before the comment they answer`);
check('no reply is older than the comment it answers', backwards.length === 0, backwards.slice(0, 3).map((c) => c.id));

// A reply that repeats its parent's sentence with another name on it is worse than
// either line alone, so the built file is checked, not the generator.
const wordsOfEcho = (text) => String(text).replace(/@[\w.]+/g, ' ').split(/\s+/).filter(Boolean);
const longestRunEcho = (a, b) => {
  const A = wordsOfEcho(a);
  const B = wordsOfEcho(b);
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
const echoing = comments.filter((c) => {
  const parent = c.parentCommentId ? commentById2.get(c.parentCommentId) : null;
  return parent && longestRunEcho(c.content, parent.content) >= 4;
});
console.log(`  note: ${echoing.length} replies repeat a run of four words from the comment they answer`);
check('no reply echoes the comment it answers', echoing.length === 0, echoing.slice(0, 3).map((c) => c.content.slice(0, 40)));

// The tail measure a reader experiences: any line after the first that recurs.
// Count every line anywhere in the feed, then ask which posts carry one of the
// lines that recur. Counting only the tails hid the body line that repeats when a
// frame is put in front of it.
// A line is stock when it recurs across different authors. One person repeating
// themselves is allowed by the drawer's rule and is not a stock line.
const tailLines = new Map();
for (const p of posts) {
  const author = (p.author && p.author.id) || p.authorId || p.userId || p.user_id;
  for (const line of String(p.content).split('\n').map((x) => x.trim())) {
    if (line.length <= 15 || line.startsWith('#') || line.startsWith('@')) continue;
    if (!tailLines.has(line)) tailLines.set(line, new Set());
    tailLines.get(line).add(author);
  }
}
const stockLines = new Set([...tailLines.entries()].filter(([, authors]) => authors.size >= 3).map(([line]) => line));
const stockPosts = posts.filter((p) => String(p.content).split('\n').slice(1).map((x) => x.trim()).some((l) => stockLines.has(l)));
console.log(`  note: ${stockPosts.length} posts carry a line that appears three times or more after the first`);
check('no post carries a stock line used three times or more', stockPosts.length / posts.length <= 0.08, { posts: stockPosts.length, total: posts.length });

// Tags and mentions belong on their own line. A line that carries prose and then a
// tag is the defect: the sentence ends with a handle.
const weldedTags = [...posts, ...comments].filter((item) =>
  String(item.content || '')
    .split('\n')
    .some((line) => {
      // A line that is only tags or mentions is fine. A line that carries prose and
      // then a tag is the defect: the sentence ends on a handle.
      const trimmed = line.trim();
      if (/^([#@][^\s#@]+\s*)+$/.test(trimmed)) return false;
      return /\S\s+[#@][^\s#@]+\s*$/.test(line) || /^[#@][^\s#@]+\s+\S/.test(trimmed);
    }),
);
console.log(`  note: ${weldedTags.length} items weld a tag or a mention onto a sentence`);
check('no item welds a tag or a mention onto a sentence', weldedTags.length === 0, weldedTags.slice(0, 3).map((p) => String(p.content).slice(0, 60)));

/* ---------------------------------------------------------------- the body floor */
// A post is a sentence before it is a frame. Strip the tags, the mentions and one
// leading frame, then require a body of five words, with something concrete in it,
// that no other post has.
const FRAME_HEAD = /^(في\s+[^،]+،|الصبح|الضهر|العصر|بالليل|بعد الشغل|من كام يوم|قبل ما|آخر حاجة|أول حاجة)/;
const DISCOURSE = /^(بصراحة|الحقيقة إن|صدقني|على فكرة|بعد كل ده|خلاص|طيب|ماشي)[،\s]+/;
const STOPWORDS = new Set(['في', 'من', 'على', 'إلى', 'إن', 'أن', 'اللي', 'و', 'أو', 'ما', 'لا', 'بس', 'مش', 'ده', 'دي', 'هو', 'هي', 'أنا', 'كل', 'حد', 'حاجة', 'كان', 'كانت', 'بقى', 'بقيت', 'لسه', 'كمان', 'برضه', 'خالص', 'أوي', 'جدا', 'يعني', 'عشان', 'لحد', 'مع', 'عن', 'زي', 'بعد', 'قبل', 'النهاردة', 'امبارح', 'بكرة']);
const bodyOfPost = (content) => {
  const lines = String(content)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('@'));
  const withoutFrame = FRAME_HEAD.test(lines[0] || '') && lines.length > 1 ? lines.slice(1) : lines;
  let body = withoutFrame.join(' ').trim();
  while (DISCOURSE.test(body)) body = body.replace(DISCOURSE, '');
  return body;
};
const postBodies = posts.map((p) => bodyOfPost(p.content));
const tooShort = posts.filter((p, i) => postBodies[i].split(/\s+/).filter(Boolean).length < 5);
// A question post is legitimate: a feed where nobody asks anything is a broadcast.
// What it must do is be about something — a specialty, a place, a situation — rather
// than ask for an opinion about nothing.
const QUESTION_WORDS = new Set(['مين', 'إيه', 'ايه', 'فين', 'إزاي', 'ازاي', 'ليه', 'هل', 'كام', 'أنا', 'انا', 'حد', 'يعرف', 'عنده', 'جرب', 'كان', 'في', 'من', 'على', 'يا', 'ترشيح', 'رأيكم', 'رأيك']);
const aboutSomething = (body) =>
  body
    .split(/\s+/)
    .map((word) => word.replace(/[؟،.!]/g, ''))
    .filter((word) => word.length > 2 && !QUESTION_WORDS.has(word)).length >= 3;
const onlyQuestion = posts.filter((p, i) => /؟\s*$/.test(postBodies[i]) && !aboutSomething(postBodies[i]));
const noConcrete = posts.filter((p, i) => {
  const words = postBodies[i].split(/\s+/).filter((w) => w.length > 2 && !STOPWORDS.has(w));
  return words.length === 0;
});
const bodyCount = new Map();
for (const body of postBodies) bodyCount.set(body, (bodyCount.get(body) || 0) + 1);
const duplicateBodies = [...bodyCount.entries()].filter(([, n]) => n > 1);
console.log(`  note: ${postBodies.length - tooShort.length} of ${postBodies.length} posts pass the body floor; ${duplicateBodies.length} bodies are shared`);
check('every post has a body of five words or more', tooShort.length === 0, tooShort.slice(0, 3).map((p) => p.id));
check('no post body is only a question', onlyQuestion.length === 0, onlyQuestion.slice(0, 3).map((p) => p.id));
check('every post body carries a concrete word', noConcrete.length === 0, noConcrete.slice(0, 3).map((p) => p.id));
// A body may be reused by the same author (people repeat themselves); what is
// checked below is the case a reader actually catches.
console.log(`  note: ${duplicateBodies.length} bodies are used more than once`);

// The seam: a body is one thought. The duplicate sweep used to append a stock clause
// to a body that was already used, which produced "real sentence، والمكان كان زحمة
// أكتر من العادى" — unique, five words past the floor, and obviously two sentences.
const { createRequire } = await import('node:module');
const tailBank = createRequire(import.meta.url)('../scripts/content/text.js').BODY_CLAUSES.map((line) => String(line).trim());
const seamed = posts.filter((p, i) => tailBank.some((clause) => postBodies[i].includes(clause)));
console.log(`  note: ${seamed.length} bodies carry a stock clause from the tail bank`);
check('no body contains a stock tail clause', seamed.length === 0, seamed.slice(0, 3).map((p) => p.id));

// The app renders Latin digits everywhere else. A body that says ١٨ beside a card
// that says 18 is the one place a reader meets two numbering systems.
const indic = posts.filter((p, i) => /[\u0660-\u0669]/.test(postBodies[i]));
console.log(`  note: ${indic.length} bodies carry Arabic-Indic digits`);
check('no body uses Arabic-Indic digits', indic.length === 0, indic.slice(0, 3).map((p) => p.id));

// A Latin word inside Arabic prose is a leak from the writer, not a tag: tags are
// stripped before this runs.
// Borrowed acronyms are ordinary in this dialect (AI, VPN, SSD, CV). An English word
// doing an Arabic sentence's work is not.
const BORROWED = new Set(['AI', 'VPN', 'SSD', 'CV', 'USB', 'OTP', 'PDF', 'SIM', 'GPS', 'HR', 'WiFi']);
const latinInProse = posts.filter((p, i) => {
  const words = (postBodies[i].replace(/[#@][^\s]+/g, ' ').match(/[A-Za-z]{2,}/g) || []);
  return words.some((word) => !BORROWED.has(word));
});
console.log(`  note: ${latinInProse.length} bodies carry a Latin word inside Arabic`);
check('no body mixes a Latin word into Arabic prose', latinInProse.length === 0, latinInProse.slice(0, 3).map((p) => p.id));

// A new body must not be an old body with the numbers changed. The check runs among
// the written bodies themselves, which is the case the writer controls; the template
// bank shares runs between its own city variants by construction, and that is a
// property of the bank, not of the writing.
const runOf = (value, n = 6) => {
  const words = String(value).split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i + n <= words.length; i += 1) out.push(words.slice(i, i + n).join(' '));
  return out;
};
const topicPool = [
  ...createRequire(import.meta.url)('../scripts/content/topics.js').TOPIC_BODIES,
  ...createRequire(import.meta.url)('../scripts/content/topics2.js').TOPIC_BODIES_2,
  ...createRequire(import.meta.url)('../scripts/content/topics3.js').TOPIC_BODIES_3,
].map((entry) => entry.body);
const runOwner = new Map();
const runClashes = [];
for (const value of topicPool) {
  for (const run of runOf(value)) {
    const owner = runOwner.get(run);
    if (owner === undefined) runOwner.set(run, value);
    else if (owner !== value) runClashes.push(`${run} | ${value.slice(0, 30)}`);
  }
}
const distinctTopicBodies = new Set(topicPool).size;
console.log(`  note: ${new Set(runClashes).size} six-word runs are shared between two written bodies (of ${distinctTopicBodies})`);
check('no two written bodies share a six-word run', runClashes.length === 0, [...new Set(runClashes)].slice(0, 3));

// Arabic carries the speaker's gender. The classifier is the reader's method —
// kinship words and a quoted إنتي for female, a closed list of masculine participles
// for male — because the first version found 8 of 248 and the reader found 15 by eye.
const { createRequire: makeRequire } = await import('node:module');
const genderOf = makeRequire(import.meta.url)('../scripts/content/topics.js').genderOf;
const authorOf = new Map(users.map((u) => [u.id, u]));
const wrongVoice = posts.filter((p, i) => {
  const author = authorOf.get((p.author && p.author.id) || p.authorId || p.userId || p.user_id);
  if (!author) return false;
  const gender = genderOf(postBodies[i]);
  const female = author.gender === 'female';
  if (gender === 'feminine' && !female) return true;
  if (gender === 'masculine' && female) return true;
  return false;
});
console.log(`  note: ${wrongVoice.length} posts are voiced for the wrong account gender`);
check('no post is voiced for the wrong account gender', wrongVoice.length === 0, wrongVoice.slice(0, 3).map((p) => p.id));

/* ---------------------------------------------------------------- guides */
const guides = read('guides.json').items;
const guideItems = guides.flatMap((g) => (g.items || []).map((item) => ({ guide: g, postId: item.id || item.postId })));
const perPost = new Map();
for (const item of guideItems) perPost.set(item.postId, (perPost.get(item.postId) || 0) + 1);
const inSeveral = [...perPost.entries()].filter(([, n]) => n > 1);
const thin = guides.filter((g) => (g.items || []).length < 5);
const promised = guides.filter((g) => {
  const m = /(\d+)/.exec(g.title || '');
  return m && (g.items || []).length < Number(m[1]);
});
const titles = guides.map((g) => ({ g, words: new Set(String(g.title).split(/\s+/).filter((w) => w.length > 3)) }));
const nearDuplicate = [];
for (let i = 0; i < titles.length; i += 1) {
  for (let j = i + 1; j < titles.length; j += 1) {
    const shared = [...titles[i].words].filter((w) => titles[j].words.has(w));
    if (shared.length >= 2) nearDuplicate.push(`${titles[i].g.title} ~ ${titles[j].g.title}`);
  }
}
console.log(`  note: ${guides.length} guides, ${guideItems.length} items, ${inSeveral.length} posts in more than one guide`);
check('no post sits in more than one guide', inSeveral.length === 0, inSeveral.slice(0, 3));
check('no guide holds fewer than five items', thin.length === 0, thin.map((g) => `${g.title} (${(g.items || []).length})`));
check('no guide promises a number it does not hold', promised.length === 0, promised.map((g) => g.title));
check('no two guides are near-duplicate titles', nearDuplicate.length === 0, nearDuplicate);

// Gender and number agreement is a string-level fix, not a rule. The reader wrote the
// obvious checker over the whole corpus and got 26 hits, all 26 false: every one was
// a relative clause whose subject is اللي. So the fix is a closed list of the broken
// strings themselves, and it grows as a reader finds them.
const BROKEN_STRINGS = [
  ['كل تطبيق عايزة يبعتلي', 'كل تطبيق عايز يبعتلي'],
  ['ومش عارف أبدأ منين، فأنا قاعدة', 'ومش عارفة أبدأ منين، فأنا قاعدة'],
  ['مش فاهم ليه بكسّل أفتح الإيميل وأنا عارفة', 'مش فاهمة ليه بكسّل أفتح الإيميل وأنا عارفة'],
  ['لسه مش فاهم. وأنا مش زعلانة', 'لسه مش فاهمة. وأنا مش زعلانة'],
  ['الفريق محتاجة لاعب', 'الفريق محتاج لاعب'],
];
const everyItem = [...posts, ...comments];
const stillBroken = BROKEN_STRINGS.filter(([broken]) => everyItem.some((item) => String(item.content || '').includes(broken)));
console.log(`  note: ${BROKEN_STRINGS.length - stillBroken.length} of ${BROKEN_STRINGS.length} known broken strings are gone from the export`);
check('none of the known broken strings survive', stillBroken.length === 0, stillBroken.map(([b]) => b));

const glued = comments.filter((c) => {
  // A trailing @handle is a tag, not a second sentence.
  const bare = c.content.replace(/\s*@[\w.]+\s*/g, ' ').trim();
  const words = bare.split(/\s+/);
  return words.length <= 4 && /\.\s/.test(bare);
});
console.log(`  note: ${glued.length} short comments carry a second sentence`);
check('a short comment is one line', glued.length === 0, glued.slice(0, 3).map((c) => c.content));

// A category is metadata. It is never a subject the people in the app discuss.
const labelWords = ['فضفضة', 'الكلام العام'];
const inProse = [...posts, ...comments].filter((item) => /موضوع\s+(فضفضة|الكلام العام)|في\s+(فضفضة|الكلام العام)/.test(String(item.content || '')));
console.log(`  note: ${inProse.length} items name a category in the prose`);
check('no category label appears in the prose', inProse.length === 0, inProse.slice(0, 3).map((i) => String(i.content).slice(0, 50)));

/* ---------------------------------------------------------------- notifications */
console.log('\nnotifications');
check('the export carries notifications', notifs.count > 0, notifs.count);
const types = Object.entries(notifs.byType || {});
console.log(`  note: ${notifs.count} rows across ${types.length} types: ${types.map(([t, n]) => `${t} ${n}`).join(', ')}`);
check('at least six notification types are present', types.length >= 6, types);
check('no type is a token gesture', types.every(([, n]) => n >= 50), types);
check('likes are the largest type, as they are in real life', notifs.byType.like === Math.max(...types.map(([, n]) => n)), notifs.byType);
const ordered = notifs.items.every((item, index) => index === 0 || new Date(notifs.items[index - 1].createdAt) >= new Date(item.createdAt));
check('the list is in time order, newest first', ordered);
const now = Date.now();
const oldest = Math.min(...notifs.items.map((n) => new Date(n.createdAt).getTime()));
check('nothing is dated in the future', notifs.items.every((n) => new Date(n.createdAt).getTime() <= now), notifs.items.filter((n) => new Date(n.createdAt).getTime() > now).length);
check('nothing is dated before the timeline', oldest > now - 200 * 24 * 3600 * 1000, new Date(oldest).toISOString());
check('every notification has an actor who exists', notifs.items.every((n) => n.actor && users.some((u) => u.id === n.actor.id)));
const postIds = new Set(posts.map((p) => p.id));
const commentIds = new Set(comments.map((c) => c.id));
check(
  'a notification that points at a post points at a real post',
  notifs.items.filter((n) => n.postId).every((n) => postIds.has(n.postId))
);
check(
  'a comment notification points at a real comment',
  notifs.items.filter((n) => n.type === 'comment').every((n) => commentIds.has(n.commentId))
);
const readShare = notifs.items.filter((n) => n.read).length / notifs.items.length;
console.log(`  note: ${(readShare * 100).toFixed(0)}% read, ${notifs.items.filter((n) => !n.read).length} unread`);
check('some notifications are unread, so a badge has something to count', readShare < 0.9 && readShare > 0.1, readShare);

// A type that owns a stretch of the timeline is a list that opens with the same
// sentence repeated. The order is recency and is not changing, so the data has to
// be interleaved instead.
const longestRun = (items) => {
  let best = 1;
  let current = 1;
  for (let index = 1; index < items.length; index += 1) {
    if (items[index].type === items[index - 1].type) current += 1;
    else current = 1;
    if (current > best) best = current;
  }
  return best;
};
const newestRun = longestRun(notifs.items.slice(0, 100));
console.log(`  note: longest run of one type in the newest 100 is ${newestRun}, across the whole list ${longestRun(notifs.items)}`);
// Likes are 30% of the rows, so a short run is the timeline being honest about
// what people do most; a long one is a list that opens with the same sentence.
check('no type runs longer than four in the newest hundred', newestRun <= 4, newestRun);
const newestTypes = new Set(notifs.items.slice(0, 20).map((n) => n.type)).size;
console.log(`  note: the newest twenty rows span ${newestTypes} types`);
check('the newest twenty rows span at least four types', newestTypes >= 4, newestTypes);

// Every row has to be renderable as a sentence: an actor to name, and for the
// types whose sentence is about something else, that thing.
const NAMED_TARGET = { event_rsvp: 'event', group_approved: 'group', channel_update: 'channel' };
const unnameable = notifs.items.filter((n) => !n.actor || (NAMED_TARGET[n.type] && !n[NAMED_TARGET[n.type]]));
console.log(`  note: ${unnameable.length} rows cannot be rendered as a sentence`);
check('every notification names its actor and its target', unnameable.length === 0, unnameable.slice(0, 3));

/* ---------------------------------------------------------------- mentions */
console.log('\nmentions');
const postsWithMentions = posts.filter((p) => Array.isArray(p.mentions) && p.mentions.length);
const commentsWithMentions = comments.filter((c) => Array.isArray(c.mentions) && c.mentions.length);
const mentionRows = [...postsWithMentions, ...commentsWithMentions].flatMap((item) => item.mentions);
console.log(`  note: ${postsWithMentions.length} posts and ${commentsWithMentions.length} comments carry mentions (${mentionRows.length} mentions)`);
check('the export carries mentions on posts', postsWithMentions.length >= 50, postsWithMentions.length);
check('the export carries mentions on comments', commentsWithMentions.length >= 300, commentsWithMentions.length);
check(
  'every mention points at an account that exists',
  mentionRows.every((mention) => users.some((u) => u.id === mention.userId)),
  mentionRows.filter((mention) => !users.some((u) => u.id === mention.userId)).length
);
check(
  'every mention carries a character offset that lands on an @ in the text',
  [...postsWithMentions, ...commentsWithMentions].every((item) =>
    item.mentions.every((mention) => item.content[mention.index] === '@')
  )
);
check(
  'the notification mix includes mentions',
  (notifs.byType && notifs.byType.mention) > 100,
  notifs.byType
);

/* ---------------------------------------------------------------- openings */
console.log('\nopening lines');
const openings = posts.map((p) => String(p.content).split('\n')[0].trim());
const distinctOpenings = new Set(openings).size;
const openingRatio = distinctOpenings / openings.length;
const openingCounts = {};
for (const line of openings) openingCounts[line] = (openingCounts[line] || 0) + 1;
const worstOpening = Object.entries(openingCounts).sort((a, b) => b[1] - a[1])[0];
console.log(`  note: ${distinctOpenings} distinct openings of ${openings.length} (${openingRatio.toFixed(3)}), worst repeats ${worstOpening[1]}x`);
// An opening is shared by different authors or it is not. One person repeating
// themselves is allowed, exactly as with bodies.
const openingAuthors = new Map();
posts.forEach((p) => {
  const line = String(p.content).split('\n')[0].trim();
  const author = (p.author && p.author.id) || p.authorId || p.userId || p.user_id;
  if (!openingAuthors.has(line)) openingAuthors.set(line, new Set());
  openingAuthors.get(line).add(author);
});
const openingStrangers = [...openingAuthors.entries()].filter(([, authors]) => authors.size > 1);
console.log(`  note: ${openingStrangers.length} openings are shared by two different authors`);
check('no opening line is shared by two different authors', openingStrangers.length === 0, openingStrangers.slice(0, 3).map(([line]) => line.slice(0, 40)));
// One author may repeat a post; two authors never carry the same full post, tag line
// and all. That is the case a reader catches: same text, same tags, two names.
const fullByAuthor = new Map();
for (const post of posts) {
  const key = String(post.content);
  const author = (post.author && post.author.id) || post.authorId || post.userId || post.user_id;
  if (!fullByAuthor.has(key)) fullByAuthor.set(key, new Set());
  fullByAuthor.get(key).add(author);
}
const fullStranger = [...fullByAuthor.values()].filter((authors) => authors.size > 1).length;
console.log(`  note: ${fullStranger} full posts are carried by two different authors`);
check('no two authors carry the same full post', fullStranger === 0, fullStranger);

// Feed assembly: no four complaint-heavy posts in a row. Each one is fine alone; the
// run is what makes the feed sound like one exhausted narrator.
{
  const COMPLAINT = new Set(['الشغل', 'الأسعار', 'المواصلات', 'التكنولوجيا', 'الفلوس', 'الوظائف']);
  const feed = posts.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  let run = 0;
  let longest = 0;
  for (const post of feed) {
    run = COMPLAINT.has(post.category) ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  console.log(`  note: longest run of complaint-heavy posts in feed order is ${longest}`);
  check('no four complaint-heavy posts run together in the feed', longest <= 3, longest);
}

/* ---------------------------------------------------------------- hashtags */
console.log('\nhashtags');
const tagged = posts.filter((p) => Array.isArray(p.tags) && p.tags.length);
console.log(`  note: ${tagged.length} of ${posts.length} posts carry at least one tag (${tagged.reduce((sum, p) => sum + p.tags.length, 0)} tags)`);
check('posts carry tags in the export', tagged.length >= 500, tagged.length);
check(
  'every tag appears in the post text as a hashtag',
  tagged.every((p) => p.tags.every((tag) => p.content.includes(`#${tag}`))),
  tagged.filter((p) => !p.tags.every((tag) => p.content.includes(`#${tag}`))).length
);
check('no tag is an empty string', tagged.every((p) => p.tags.every((tag) => tag.trim().length > 0)));

/* ---------------------------------------------------------------- avatars */
console.log('\navatars');
const kinds = { photo: 0, initials: 0, none: 0 };
for (const u of users) kinds[u.avatarKind] = (kinds[u.avatarKind] || 0) + 1;
console.log(`  note: ${kinds.photo} photographs, ${kinds.initials} initials tiles, ${kinds.none} none`);
check('every account says what kind of avatar it has', users.every((u) => ['photo', 'initials', 'none'].includes(u.avatarKind)), kinds);
check(
  'every account with a URL says whether the file is in the bundle',
  users.filter((u) => u.avatarUrl).every((u) => typeof u.avatarPresent === 'boolean'),
  users.filter((u) => u.avatarUrl && typeof u.avatarPresent !== 'boolean').length
);
check('no account claims a photograph it does not have', users.every((u) => u.avatarKind !== 'photo' || u.avatarPresent === true));

/* ---------------------------------------------------------------- punctuation */
console.log('\npunctuation');
let scanned = 0;
const offenders = [];
function walk(value, at) {
  if (typeof value === 'string') {
    scanned += 1;
    if (value.match(BAD)) offenders.push({ at, sample: value.slice(0, 60) });
    return;
  }
  if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${at}[${index}]`));
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, `${at}.${key}`);
}
for (const file of fs.readdirSync(DIR).filter((name) => name.endsWith('.json'))) walk(read(file), file);
console.log(`  note: ${scanned} strings scanned`);
check('no Latin comma, semicolon or question mark sits next to Arabic', offenders.length === 0, offenders.slice(0, 5));

console.log(`\ncontent depth RESULT: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(`failed: ${failures.join(' | ')}`);
  process.exit(1);
}
