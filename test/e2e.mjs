#!/usr/bin/env node
'use strict';

/**
 * End-to-end proof for the Orbis backend. Hits every endpoint against a
 * running server and prints the real status + body it received.
 *
 *   node test/e2e.mjs            (defaults to http://127.0.0.1:4000)
 *   BASE_URL=http://host:port node test/e2e.mjs
 *
 * Exits 0 only if every check passed. The last check deliberately trips the
 * auth rate limiter, so run it against a throwaway database.
 */

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const stamp = Date.now().toString(36);

let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function trim(value, max = 420) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return '';
  return text.length > max ? `${text.slice(0, max)}... (${text.length} chars)` : text;
}

async function call(method, path, { token, body, form, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) {
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = text;
  }
  return { status: res.status, data, headers: res.headers, bytes: raw ? text : undefined };
}

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    log(`  FAIL  ${name}${detail ? ` -> ${trim(detail)}` : ''}`);
  }
}

function section(title) {
  log('');
  log(`== ${title} ${'='.repeat(Math.max(0, 62 - title.length))}`);
}

function show(label, result, max = 420) {
  log(`  ${label}: HTTP ${result.status} ${trim(result.data, max)}`);
}

async function main() {
  log(`Orbis backend e2e - target ${BASE} - ${new Date().toISOString()}`);

  /* ---------------------------------------------------------------- health */
  section('GET /health');
  const health = await call('GET', '/health');
  show('GET /health', health);
  check('health returns 200', health.status === 200, health.data);
  check('health reports database ok', health.data && health.data.database === 'ok', health.data);
  check('health reports ai.configured=false', health.data && health.data.ai && health.data.ai.configured === false, health.data);

  /* --------------------------------------------------------------- register */
  section('POST /auth/register');
  const userA = {
    email: `ahmed.${stamp}@orbis.test`,
    username: `ahmed_${stamp}`,
    password: 'Str0ngPassw0rd!',
    displayName: 'Ahmed Test',
  };
  const regA = await call('POST', '/auth/register', { body: userA });
  show('register A', regA);
  check('register returns 201', regA.status === 201, regA.data);
  check('register returns access + refresh token', !!(regA.data && regA.data.accessToken && regA.data.refreshToken), regA.data);
  check('register never returns password hash', !JSON.stringify(regA.data).includes('password'), regA.data);

  const dup = await call('POST', '/auth/register', { body: userA });
  show('duplicate email', dup);
  check('duplicate email returns 409', dup.status === 409, dup.data);
  check('duplicate error code EMAIL_TAKEN', dup.data && dup.data.error && dup.data.error.code === 'EMAIL_TAKEN', dup.data);

  const badReg = await call('POST', '/auth/register', { body: { email: 'not-an-email', password: 'short' } });
  show('invalid payload', badReg);
  check('invalid register returns 400', badReg.status === 400, badReg.data);
  check('validation error lists fields', badReg.data && Array.isArray(badReg.data.error.details) && badReg.data.error.details.length >= 2, badReg.data);

  const phoneReg = await call('POST', '/auth/register', {
    body: { phone: '+201000009999', password: 'An0therPass!', displayName: 'Phone User' },
  });
  show('register with phone only', phoneReg);
  check('register with phone returns 201', phoneReg.status === 201, phoneReg.data);
  check('auto-generated username present', !!(phoneReg.data && phoneReg.data.user && phoneReg.data.user.username), phoneReg.data);

  const userB = {
    email: `mona.${stamp}@orbis.test`,
    username: `mona_${stamp}`,
    password: 'MonaPass123!',
    displayName: 'Mona Test',
  };
  const regB = await call('POST', '/auth/register', { body: userB });
  show('register B', regB);
  check('second user registers', regB.status === 201, regB.data);

  let tokenA = regA.data.accessToken;
  let refreshA = regA.data.refreshToken;
  const idA = regA.data.user.id;
  const idB = regB.data.user.id;
  const tokenB = regB.data.accessToken;

  /* ------------------------------------------------------------------ login */
  section('POST /auth/login');
  const login = await call('POST', '/auth/login', { body: { identifier: userA.email, password: userA.password } });
  show('login by email', login);
  check('login returns 200', login.status === 200, login.data);
  check('login returns tokens', !!(login.data && login.data.accessToken && login.data.refreshToken), login.data);

  const loginByUsername = await call('POST', '/auth/login', { body: { identifier: userA.username, password: userA.password } });
  check('login by username works', loginByUsername.status === 200, loginByUsername.data);

  const loginByPhone = await call('POST', '/auth/login', { body: { identifier: '+201000009999', password: 'An0therPass!' } });
  check('login by phone works', loginByPhone.status === 200, loginByPhone.data);

  const wrongPass = await call('POST', '/auth/login', { body: { identifier: userA.email, password: 'wrong-password' } });
  show('wrong password', wrongPass);
  check('wrong password returns 401', wrongPass.status === 401, wrongPass.data);
  check('wrong password code INVALID_CREDENTIALS', wrongPass.data && wrongPass.data.error.code === 'INVALID_CREDENTIALS', wrongPass.data);

  /* -------------------------------------------------------------------- me */
  section('GET /auth/me');
  const me = await call('GET', '/auth/me', { token: tokenA });
  show('me', me);
  check('me returns 200', me.status === 200, me.data);
  check('me returns the right user', me.data && me.data.user.id === idA, me.data);
  check('me includes counts', me.data && typeof me.data.user.followerCount === 'number', me.data);

  const noToken = await call('GET', '/auth/me');
  show('me without token', noToken);
  check('missing token returns 401', noToken.status === 401, noToken.data);
  check('missing token code MISSING_TOKEN', noToken.data && noToken.data.error.code === 'MISSING_TOKEN', noToken.data);

  const badToken = await call('GET', '/auth/me', { token: 'not.a.jwt' });
  check('garbage token returns 401', badToken.status === 401, badToken.data);

  /* ---------------------------------------------------------------- refresh */
  section('POST /auth/refresh (rotation + reuse detection)');
  const refreshed = await call('POST', '/auth/refresh', { body: { refreshToken: refreshA } });
  show('refresh', refreshed);
  check('refresh returns 200', refreshed.status === 200, refreshed.data);
  check('refresh rotates the token', refreshed.data && refreshed.data.refreshToken !== refreshA, refreshed.data);

  const newTokenA = refreshed.data.accessToken;
  const newRefreshA = refreshed.data.refreshToken;

  const replay = await call('POST', '/auth/refresh', { body: { refreshToken: refreshA } });
  show('reuse old refresh token', replay);
  check('reusing a rotated token returns 401', replay.status === 401, replay.data);
  check('reuse detected as REFRESH_TOKEN_REUSED', replay.data && replay.data.error.code === 'REFRESH_TOKEN_REUSED', replay.data);

  const afterReuse = await call('POST', '/auth/refresh', { body: { refreshToken: newRefreshA } });
  show('refresh after reuse (family revoked)', afterReuse);
  check('family revoked after reuse', afterReuse.status === 401, afterReuse.data);

  // Fresh session for the rest of the run.
  const relogin = await call('POST', '/auth/login', { body: { identifier: userA.email, password: userA.password } });
  tokenA = relogin.data.accessToken;
  refreshA = relogin.data.refreshToken;
  check('re-login after revocation works', relogin.status === 200, relogin.data);

  /* ------------------------------------------------------------ user reads */
  section('GET /users/:id + PATCH /users/:id');
  const getUser = await call('GET', `/users/${idB}`, { token: tokenA });
  show('get user B', getUser);
  check('get user returns 200', getUser.status === 200, getUser.data);
  check('public profile hides email', getUser.data && getUser.data.user.email === undefined, getUser.data);
  check('isFollowing false before follow', getUser.data && getUser.data.user.isFollowing === false, getUser.data);

  const missingUser = await call('GET', '/users/does-not-exist', { token: tokenA });
  check('unknown user returns 404', missingUser.status === 404, missingUser.data);

  const patchOther = await call('PATCH', `/users/${idB}`, { token: tokenA, body: { bio: 'hijack' } });
  show('patch someone else', patchOther);
  check('patching another user returns 403', patchOther.status === 403, patchOther.data);

  const patchSelf = await call('PATCH', `/users/${idA}`, {
    token: tokenA,
    body: { displayName: 'Ahmed Updated', bio: 'Testing Orbis from the e2e script.' },
  });
  show('patch self', patchSelf);
  check('patching self returns 200', patchSelf.status === 200, patchSelf.data);
  check('patch applied displayName', patchSelf.data && patchSelf.data.user.displayName === 'Ahmed Updated', patchSelf.data);

  const patchSensitive = await call('PATCH', `/users/${idA}`, { token: tokenA, body: { email: `other.${stamp}@orbis.test` } });
  show('change email without password', patchSensitive);
  check('changing email without current password returns 400', patchSensitive.status === 400, patchSensitive.data);

  /* ---------------------------------------------------------------- follow */
  section('POST /users/:id/follow + DELETE');
  const follow = await call('POST', `/users/${idB}/follow`, { token: tokenA });
  show('follow B', follow);
  check('follow returns 200', follow.status === 200, follow.data);
  check('follow reports following=true', follow.data && follow.data.following === true, follow.data);

  const followAgain = await call('POST', `/users/${idB}/follow`, { token: tokenA });
  check('follow is idempotent', followAgain.status === 200 && followAgain.data.created === false, followAgain.data);

  const followSelf = await call('POST', `/users/${idA}/follow`, { token: tokenA });
  show('follow self', followSelf);
  check('following yourself returns 400', followSelf.status === 400, followSelf.data);

  const getAfterFollow = await call('GET', `/users/${idB}`, { token: tokenA });
  check('isFollowing true after follow', getAfterFollow.data && getAfterFollow.data.user.isFollowing === true, getAfterFollow.data);

  const followers = await call('GET', `/users/${idB}/followers`, { token: tokenA });
  show('followers of B', followers);
  check('followers list contains A', followers.data && followers.data.items.some((u) => u.id === idA), followers.data);

  /* ----------------------------------------------------------------- posts */
  section('POST /posts + GET /posts/:id');
  const createPost = await call('POST', '/posts', { token: tokenA, body: { content: `Hello Orbis ${stamp}` } });
  show('create post', createPost);
  check('create post returns 201', createPost.status === 201, createPost.data);
  check('post has author', createPost.data && createPost.data.post.author.id === idA, createPost.data);

  const postId = createPost.data.post.id;

  const emptyPost = await call('POST', '/posts', { token: tokenA, body: { content: '   ' } });
  check('empty post returns 400', emptyPost.status === 400, emptyPost.data);

  const getPost = await call('GET', `/posts/${postId}`, { token: tokenA });
  show('get post', getPost);
  check('get post returns 200', getPost.status === 200, getPost.data);
  check('post starts at 0 likes', getPost.data && getPost.data.post.likeCount === 0, getPost.data);

  /* ----------------------------------------------------------------- likes */
  section('POST /posts/:id/like + DELETE');
  const like = await call('POST', `/posts/${postId}/like`, { token: tokenB });
  show('like as B', like);
  check('like returns 200', like.status === 200, like.data);
  check('likeCount is 1', like.data && like.data.likeCount === 1, like.data);

  const likeAgain = await call('POST', `/posts/${postId}/like`, { token: tokenB });
  check('double like is idempotent', likeAgain.data && likeAgain.data.likeCount === 1, likeAgain.data);

  const postLikedByB = await call('GET', `/posts/${postId}`, { token: tokenB });
  check('likedByMe true for B', postLikedByB.data && postLikedByB.data.post.likedByMe === true, postLikedByB.data);
  const postLikedByA = await call('GET', `/posts/${postId}`, { token: tokenA });
  check('likedByMe false for A', postLikedByA.data && postLikedByA.data.post.likedByMe === false, postLikedByA.data);

  /* -------------------------------------------------------------- comments */
  section('POST /posts/:id/comments + GET + DELETE');
  const comment = await call('POST', `/posts/${postId}/comments`, { token: tokenB, body: { content: 'First comment!' } });
  show('create comment', comment);
  check('create comment returns 201', comment.status === 201, comment.data);

  const commentId = comment.data.comment.id;

  const comments = await call('GET', `/posts/${postId}/comments`, { token: tokenA });
  show('list comments', comments);
  check('comment list has 1 item', comments.data && comments.data.items.length === 1, comments.data);

  const emptyComment = await call('POST', `/posts/${postId}/comments`, { token: tokenB, body: { content: '  ' } });
  check('blank comment returns 400', emptyComment.status === 400, emptyComment.data);

  const postAfterComment = await call('GET', `/posts/${postId}`, { token: tokenA });
  check('commentCount incremented', postAfterComment.data && postAfterComment.data.post.commentCount === 1, postAfterComment.data);

  /* ------------------------------------------------------------------ feed */
  section('GET /feed + GET /reels');
  const feed = await call('GET', '/feed?limit=10', { token: tokenA });
  show('feed (following scope)', feed);
  check('feed returns 200', feed.status === 200, feed.data);
  check('feed contains own post', feed.data && feed.data.items.some((p) => p.id === postId), feed.data);

  const globalFeed = await call('GET', '/feed?scope=global&limit=5', { token: tokenB });
  check('global feed returns 200', globalFeed.status === 200, globalFeed.data);

  // B posts something so A's following feed contains both a followed author
  // and A's own post, and every item must explain itself.
  const bPost = await call('POST', '/posts', { token: tokenB, body: { content: `Post from B ${stamp}` } });
  const bPostId = bPost.data.post.id;
  const feedExplained = await call('GET', '/feed?limit=10', { token: tokenA });
  show('following feed with reasons', feedExplained, 260);
  const ownItem = feedExplained.data.items.find((p) => p.id === postId);
  const followedItem = feedExplained.data.items.find((p) => p.id === bPostId);
  check('every feed item carries a reason', feedExplained.data.items.every((p) => p.reason && p.reason.code && p.reason.label), feedExplained.data.items.map((p) => p.reason));
  check("own post is explained as own_post", ownItem && ownItem.reason.code === 'own_post', ownItem && ownItem.reason);
  check(
    "a followed author's post is explained as followed_author",
    followedItem && followedItem.reason.code === 'followed_author',
    followedItem && followedItem.reason
  );
  check(
    'feed ranking is stated as recency with no scoring',
    feedExplained.data.ranking &&
      feedExplained.data.ranking.order === 'newest_first' &&
      feedExplained.data.ranking.scoring === 'none' &&
      typeof feedExplained.data.ranking.scopeRule === 'string',
    feedExplained.data.ranking
  );

  const globalExplained = await call('GET', '/feed?scope=global&limit=10', { token: tokenA });
  const globalFollowedItem = globalExplained.data.items.find((p) => p.id === bPostId);
  check(
    'global scope explains a followed author as recent (no relationship boost)',
    globalFollowedItem && globalFollowedItem.reason.code === 'recent',
    globalFollowedItem && globalFollowedItem.reason
  );
  check('global ranking states scope=global', globalExplained.data.ranking && globalExplained.data.ranking.scope === 'global', globalExplained.data.ranking);

  const reelsExplained = await call('GET', '/reels', { token: tokenA });
  check('every reel carries a reason', reelsExplained.data.items.every((p) => p.reason && p.reason.code), reelsExplained.data.items.map((p) => p.reason));
  check(
    'reels ranking is stated as recency with no scoring',
    reelsExplained.data.ranking && reelsExplained.data.ranking.order === 'newest_first' && reelsExplained.data.ranking.scoring === 'none',
    reelsExplained.data.ranking
  );

  // Pagination needs more than one page of visible posts; a fresh database can
  // hold only one or two, which made this check depend on seed data.
  for (let i = 0; i < 3; i += 1) {
    await call('POST', '/posts', { token: tokenA, body: { content: `pagination seed ${i} ${stamp}` } });
  }
  const pageOne = await call('GET', '/feed?scope=global&limit=1', { token: tokenB });
  check('limit=1 respected', pageOne.data && pageOne.data.items.length === 1, pageOne.data);
  const cursor = pageOne.data && pageOne.data.nextCursor;
  check('nextCursor returned when more pages exist', typeof cursor === 'string' && cursor.length > 0, pageOne.data);
  if (cursor) {
    const pageTwo = await call('GET', `/feed?scope=global&limit=1&cursor=${encodeURIComponent(cursor)}`, { token: tokenB });
    check('second page returns a different post', pageTwo.status === 200 && pageTwo.data.items[0].id !== pageOne.data.items[0].id, pageTwo.data);
  }
  const badCursor = await call('GET', '/feed?cursor=not-a-cursor', { token: tokenB });
  check('bad cursor returns 400', badCursor.status === 400, badCursor.data);

  const reel = await call('POST', '/posts', {
    token: tokenB,
    body: { content: 'Reel caption', kind: 'reel', mediaUrl: '/uploads/demo-reel.mp4', mediaType: 'video' },
  });
  show('create reel', reel);
  check('create reel returns 201', reel.status === 201, reel.data);

  const reels = await call('GET', '/reels', { token: tokenA });
  show('reels', reels);
  check('reels returns 200', reels.status === 200, reels.data);
  check('reels only contains reels', reels.data && reels.data.items.every((p) => p.kind === 'reel'), reels.data);
  check('reels contains the new reel', reels.data && reels.data.items.some((p) => p.id === reel.data.post.id), reels.data);

  /* ---------------------------------------------------------------- upload */
  section('POST /media (multipart)');
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pngBytes = Buffer.from(pngBase64, 'base64');
  const form = new FormData();
  form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'orbis-test.png');
  const upload = await call('POST', '/media', { token: tokenA, form });
  show('upload png', upload);
  check('upload returns 201', upload.status === 201, upload.data);
  check('upload returns a url', !!(upload.data && upload.data.media && upload.data.media.url), upload.data);

  const mediaUrl = upload.data && upload.data.media && upload.data.media.url;
  if (mediaUrl) {
    const served = await fetch(`${BASE}${mediaUrl}`);
    const servedBytes = Buffer.from(await served.arrayBuffer());
    log(`  GET ${mediaUrl}: HTTP ${served.status} content-type=${served.headers.get('content-type')} bytes=${servedBytes.length}`);
    check('uploaded file is served', served.status === 200, served.status);
    check('served bytes match upload', servedBytes.equals(pngBytes), `${servedBytes.length} vs ${pngBytes.length}`);
    check('served with image content-type', (served.headers.get('content-type') || '').startsWith('image/png'), served.headers.get('content-type'));
  }

  const mediaId = upload.data && upload.data.media && upload.data.media.id;

  const tooBig = new FormData();
  tooBig.append('file', new Blob([Buffer.alloc(11 * 1024 * 1024)], { type: 'image/png' }), 'huge.png');
  const bigUpload = await call('POST', '/media', { token: tokenA, form: tooBig });
  show('upload 11 MB png (limit 10 MB)', bigUpload);
  check('oversize upload returns 413', bigUpload.status === 413, bigUpload.data);

  const badForm = new FormData();
  badForm.append('file', new Blob([Buffer.from('hello')], { type: 'text/plain' }), 'note.txt');
  const badUpload = await call('POST', '/media', { token: tokenA, form: badForm });
  show('upload text/plain', badUpload);
  check('unsupported mime returns 415', badUpload.status === 415, badUpload.data);

  const noFile = await call('POST', '/media', { token: tokenA, body: {} });
  check('missing file returns 400', noFile.status === 400, noFile.data);

  const myMedia = await call('GET', '/media', { token: tokenA });
  show('my media', myMedia);
  check('media list returns 200', myMedia.status === 200, myMedia.data);

  if (mediaId) {
    const delMedia = await call('DELETE', `/media/${mediaId}`, { token: tokenA });
    log(`  delete media: HTTP ${delMedia.status}`);
    check('delete own media returns 204', delMedia.status === 204, delMedia.status);
    if (mediaUrl) {
      const gone = await fetch(`${BASE}${mediaUrl}`);
      check('deleted media file is no longer served', gone.status === 404, gone.status);
    }
  }

  const foreignMedia = await call('DELETE', `/media/${mediaId}`, { token: tokenB });
  check('deleting someone else\'s media returns 404 (already gone)', foreignMedia.status === 404, foreignMedia.data);

  /* ------------------------------------------------------------------- ai */
  section('POST /ai/chat (no key configured)');
  const ai = await call('POST', '/ai/chat', { token: tokenA, body: { message: 'What is Orbis?' } });
  show('ai without key', ai);
  check('ai returns 503 without key', ai.status === 503, ai.data);
  check('ai error code AI_NOT_CONFIGURED', ai.data && ai.data.error.code === 'AI_NOT_CONFIGURED', ai.data);
  check('ai message says not configured', !!(ai.data && /not configured/i.test(ai.data.error.message)), ai.data);
  check('ai response contains no fabricated reply', !(ai.data && ai.data.reply), ai.data);

  const aiBad = await call('POST', '/ai/chat', { token: tokenA, body: {} });
  check('ai with empty body returns 400', aiBad.status === 400, aiBad.data);

  /* -------------------------------------------------------- notifications */
  section('GET /notifications + POST /notifications/:id/read');
  const notifications = await call('GET', '/notifications', { token: tokenA });
  show('notifications of A', notifications);
  check('notifications returns 200', notifications.status === 200, notifications.data);
  const types = (notifications.data && notifications.data.items.map((n) => n.type)) || [];
  check('A has a like notification (B liked A\'s post)', types.includes('like'), types);
  check('A has a comment notification (B commented)', types.includes('comment'), types);
  check('A has no follow notification (A did the following)', !types.includes('follow'), types);
  check('notification carries the actor', !!(notifications.data && notifications.data.items[0].actor && notifications.data.items[0].actor.username), notifications.data);
  check('unreadCount > 0', notifications.data && notifications.data.unreadCount > 0, notifications.data);

  const notificationsB = await call('GET', '/notifications', { token: tokenB });
  show('notifications of B', notificationsB);
  const typesB = (notificationsB.data && notificationsB.data.items.map((n) => n.type)) || [];
  check('B has a follow notification (A followed B)', typesB.includes('follow'), typesB);
  check('B has no notification for its own like/comment', !typesB.includes('like') && !typesB.includes('comment'), typesB);

  const firstNotification = notifications.data.items[0];
  const markRead = await call('POST', `/notifications/${firstNotification.id}/read`, { token: tokenA });
  show('mark one read', markRead);
  check('mark read returns 200', markRead.status === 200, markRead.data);
  check('read notification has readAt', !!(markRead.data && markRead.data.readAt), markRead.data);

  const unread = await call('GET', '/notifications?unreadOnly=true', { token: tokenA });
  check('unreadOnly filter excludes read rows', unread.data && unread.data.items.every((n) => !n.readAt), unread.data);

  const foreignRead = await call('POST', `/notifications/${firstNotification.id}/read`, { token: tokenB });
  check('reading another user\'s notification returns 403', foreignRead.status === 403, foreignRead.data);

  const readAll = await call('POST', '/notifications/read-all', { token: tokenA });
  show('mark all read', readAll);
  check('read-all returns 200', readAll.status === 200, readAll.data);
  const afterReadAll = await call('GET', '/notifications', { token: tokenA });
  check('unreadCount is 0 after read-all', afterReadAll.data && afterReadAll.data.unreadCount === 0, afterReadAll.data);

  /* ---------------------------------------------------------- delete rules */
  section('DELETE /posts/:id (author only) + DELETE /comments/:id');
  const deleteByOther = await call('DELETE', `/posts/${postId}`, { token: tokenB });
  show('delete post as non-author', deleteByOther);
  check('deleting another user\'s post returns 403', deleteByOther.status === 403, deleteByOther.data);

  const deleteComment = await call('DELETE', `/comments/${commentId}`, { token: tokenB });
  log(`  delete own comment: HTTP ${deleteComment.status}`);
  check('deleting own comment returns 204', deleteComment.status === 204, deleteComment.status);

  const commentsAfter = await call('GET', `/posts/${postId}/comments`, { token: tokenA });
  check('comment list empty after delete', commentsAfter.data && commentsAfter.data.items.length === 0, commentsAfter.data);

  const deletePost = await call('DELETE', `/posts/${postId}`, { token: tokenA });
  log(`  delete own post: HTTP ${deletePost.status}`);
  check('deleting own post returns 204', deletePost.status === 204, deletePost.status);

  const gonePost = await call('GET', `/posts/${postId}`, { token: tokenA });
  check('deleted post returns 404', gonePost.status === 404, gonePost.data);

  const followingList = await call('GET', `/users/${idA}/following`, { token: tokenA });
  show('A following list', followingList);
  check('following list returns 200', followingList.status === 200, followingList.data);
  check('following list contains B', followingList.data && followingList.data.items.some((u) => u.id === idB), followingList.data);

  const userPosts = await call('GET', `/users/${idA}/posts`, { token: tokenB });
  show('A posts', userPosts);
  check('user posts returns 200', userPosts.status === 200, userPosts.data);
  check('user posts are all A\'s', userPosts.data && userPosts.data.items.every((p) => p.author.id === idA), userPosts.data);

  // The spec addresses people by <username>; our routes accept both forms.
  const profileByUsernamePath = await call('GET', `/users/${userB.username}`, { token: tokenA });
  check('GET /users/:username resolves a username', profileByUsernamePath.status === 200 && profileByUsernamePath.data.user.id === idB, profileByUsernamePath.data);
  const followByUsernamePath = await call('POST', `/users/${userB.username}/follow`, { token: tokenA });
  check('POST /users/:username/follow resolves a username', followByUsernamePath.status === 200, followByUsernamePath.data);
  await call('DELETE', `/users/${userB.username}/follow`, { token: tokenA });

  const byUsername = await call('GET', `/users/by-username/${userB.username}`, { token: tokenA });
  check('lookup by username works', byUsername.status === 200 && byUsername.data.user.id === idB, byUsername.data);

  const emailChange = await call('PATCH', `/users/${idA}`, {
    token: tokenA,
    body: { email: `ahmed.new.${stamp}@orbis.test`, currentPassword: userA.password },
  });
  show('change email with current password', emailChange);
  check('email change with current password returns 200', emailChange.status === 200, emailChange.data);
  check('email change applied', emailChange.data && emailChange.data.user.email === `ahmed.new.${stamp}@orbis.test`, emailChange.data);
  userA.email = `ahmed.new.${stamp}@orbis.test`;

  const unfollow = await call('DELETE', `/users/${idB}/follow`, { token: tokenA });
  show('unfollow B', unfollow);
  check('unfollow returns 200', unfollow.status === 200 && unfollow.data.following === false, unfollow.data);

  /* ------------------------------------------------------------- friendship */
  section('Friendship: request, accept, friends list, feed scope, unfriend');
  const userC = {
    email: `hana.${stamp}@orbis.test`,
    username: `hana_${stamp}`,
    password: 'HanaPass123!',
    displayName: 'Hana Friend',
  };
  const userD = {
    email: `tarek.${stamp}@orbis.test`,
    username: `tarek_${stamp}`,
    password: 'TarekPass123!',
    displayName: 'Tarek Stranger',
  };
  const regC = await call('POST', '/auth/register', { body: userC });
  const regD = await call('POST', '/auth/register', { body: userD });
  check('two more users registered for the friendship flow', regC.status === 201 && regD.status === 201, [regC.status, regD.status]);
  const tokenC = regC.data.accessToken;
  const idC = regC.data.user.id;
  const tokenD = regD.data.accessToken;
  const idD = regD.data.user.id;

  const sendByUsername = await call('POST', '/friends/requests', { token: tokenA, body: { username: userC.username } });
  show('send friend request by username', sendByUsername);
  check('friend request returns 201', sendByUsername.status === 201, sendByUsername.data);
  check(
    'request is outgoing and pending',
    sendByUsername.data && sendByUsername.data.request.direction === 'outgoing' && sendByUsername.data.request.status === 'pending',
    sendByUsername.data
  );
  const requestId = sendByUsername.data.request.id;

  const dupSend = await call('POST', '/friends/requests', { token: tokenA, body: { userId: idC } });
  show('duplicate send', dupSend);
  check('duplicate request returns 409', dupSend.status === 409, dupSend.data);
  check('duplicate code REQUEST_ALREADY_PENDING', dupSend.data && dupSend.data.error.code === 'REQUEST_ALREADY_PENDING', dupSend.data);

  const crossed = await call('POST', '/friends/requests', { token: tokenC, body: { userId: idA } });
  show('crossed request (C asks A while A asks C)', crossed);
  check('crossed request returns 409', crossed.status === 409, crossed.data);
  check(
    'crossed code CROSSED_REQUEST points at the open request',
    crossed.data && crossed.data.error.code === 'CROSSED_REQUEST' && crossed.data.error.meta.requestId === requestId,
    crossed.data
  );

  const selfRequest = await call('POST', '/friends/requests', { token: tokenA, body: { userId: idA } });
  check('request to yourself returns 400', selfRequest.status === 400, selfRequest.data);
  const unknownTarget = await call('POST', '/friends/requests', { token: tokenA, body: { userId: 'no-such-user' } });
  check('request to unknown user returns 404', unknownTarget.status === 404, unknownTarget.data);

  // Two identical requests fired at the same moment: the partial unique index
  // must refuse one of them even when both pass the application-level check.
  const userE = {
    email: `race.${stamp}@orbis.test`,
    username: `race_${stamp}`,
    password: 'RacePass123!',
    displayName: 'Race Target',
  };
  const regE = await call('POST', '/auth/register', { body: userE });
  const idE = regE.data.user.id;
  const [raceA, raceB] = await Promise.all([
    call('POST', '/friends/requests', { token: tokenA, body: { userId: idE } }),
    call('POST', '/friends/requests', { token: tokenA, body: { userId: idE } }),
  ]);
  const raceStatuses = [raceA.status, raceB.status].sort();
  log(`  simultaneous duplicate sends: HTTP ${raceA.status} and ${raceB.status}`);
  check(
    'a simultaneous duplicate is refused (one 201, one 409)',
    raceStatuses[0] === 201 && raceStatuses[1] === 409,
    raceStatuses
  );

  const requestsC = await call('GET', '/friends/requests', { token: tokenC });
  show('C request inbox', requestsC, 520);
  check('C sees exactly one incoming request', requestsC.data && requestsC.data.incoming.items.length === 1, requestsC.data);
  check('C pendingIncomingCount is 1', requestsC.data && requestsC.data.pendingIncomingCount === 1, requestsC.data);
  check('C has no outgoing requests', requestsC.data && requestsC.data.outgoing.items.length === 0, requestsC.data);

  const requestsA = await call('GET', '/friends/requests', { token: tokenA });
  check(
    'A sees its outgoing requests (C and the race target)',
    requestsA.data && requestsA.data.outgoing.items.length === 2 && requestsA.data.outgoing.items.some((r) => r.id === requestId),
    requestsA.data
  );

  const acceptByWrongUser = await call('POST', `/friends/requests/${requestId}/accept`, { token: tokenD });
  show('accept by an uninvolved user', acceptByWrongUser);
  check('accepting someone else\'s request returns 403', acceptByWrongUser.status === 403, acceptByWrongUser.data);

  const accept = await call('POST', `/friends/requests/${requestId}/accept`, { token: tokenC });
  show('accept', accept, 520);
  check('accept returns 200', accept.status === 200, accept.data);
  check('request status is accepted', accept.data && accept.data.request.status === 'accepted', accept.data);
  check('accept returns the new friend', accept.data && accept.data.friend.id === idA, accept.data);

  const acceptTwice = await call('POST', `/friends/requests/${requestId}/accept`, { token: tokenC });
  check('accepting twice returns 409', acceptTwice.status === 409, acceptTwice.data);

  const friendsA = await call('GET', '/friends', { token: tokenA });
  show('A friends list', friendsA, 520);
  check('A has C as a friend', friendsA.data && friendsA.data.items.some((u) => u.id === idC), friendsA.data);
  check('friends list reports a total', friendsA.data && friendsA.data.total === 1, friendsA.data);
  const friendsC = await call('GET', '/friends', { token: tokenC });
  check('C has A as a friend', friendsC.data && friendsC.data.items.some((u) => u.id === idA), friendsC.data);

  const profileC = await call('GET', `/users/${idC}`, { token: tokenA });
  check('profile relationship is friends', profileC.data && profileC.data.user.relationship === 'friends', profileC.data);
  check(
    'profile shows isFriend and friendCount',
    profileC.data && profileC.data.user.isFriend === true && profileC.data.user.friendCount === 1,
    profileC.data
  );

  const searchFriend = await call('GET', `/users/search?q=${encodeURIComponent(userC.username)}`, { token: tokenA });
  show('search for an existing friend', searchFriend);
  check('search excludes existing friends', searchFriend.data && !searchFriend.data.items.some((u) => u.id === idC), searchFriend.data);
  const searchSelf = await call('GET', `/users/search?q=${encodeURIComponent(userA.username)}`, { token: tokenA });
  check('search never returns yourself', searchSelf.data && searchSelf.data.items.length === 0, searchSelf.data);
  const searchStranger = await call('GET', `/users/search?q=${encodeURIComponent('Tarek Stranger')}`, { token: tokenA });
  show('search by display name', searchStranger);
  check('search by display name finds D', searchStranger.data && searchStranger.data.items.some((u) => u.id === idD), searchStranger.data);
  const searchNoQuery = await call('GET', '/users/search', { token: tokenA });
  check('search without q returns 400', searchNoQuery.status === 400, searchNoQuery.data);

  const friendPost = await call('POST', '/posts', { token: tokenA, body: { content: `Friends feed post ${stamp}` } });
  const friendPostId = friendPost.data.post.id;
  const strangerPost = await call('POST', '/posts', { token: tokenD, body: { content: `Stranger post ${stamp}` } });
  const strangerPostId = strangerPost.data.post.id;

  const feedC = await call('GET', '/feed?scope=friends&limit=20', { token: tokenC });
  show("C friends-only feed", feedC, 300);
  check('scope=friends includes a friend\'s post', feedC.data && feedC.data.items.some((p) => p.id === friendPostId), feedC.data);
  check('scope=friends excludes a stranger\'s post', feedC.data && !feedC.data.items.some((p) => p.id === strangerPostId), feedC.data);
  const friendItem = feedC.data.items.find((p) => p.id === friendPostId);
  check(
    "a friend's post in scope=friends is explained as friend_post",
    friendItem && friendItem.reason.code === 'friend_post',
    friendItem && friendItem.reason
  );
  check(
    'friends feed states its scope rule',
    feedC.data.ranking && feedC.data.ranking.scope === 'friends' && /mutually friends/.test(feedC.data.ranking.scopeRule),
    feedC.data.ranking
  );

  const feedD = await call('GET', '/feed?scope=friends&limit=20', { token: tokenD });
  check("scope=friends excludes posts from a non-friend", feedD.data && !feedD.data.items.some((p) => p.id === friendPostId), feedD.data);

  const dToA = await call('POST', '/friends/requests', { token: tokenD, body: { userId: idA } });
  show('D requests A', dToA, 300);
  check('D can send a request to A', dToA.status === 201, dToA.data);
  const decline = await call('POST', `/friends/requests/${dToA.data.request.id}/decline`, { token: tokenA });
  show('decline', decline, 300);
  check('decline returns 200', decline.status === 200, decline.data);
  check('declined status recorded', decline.data && decline.data.request.status === 'declined', decline.data);
  const friendsAfterDecline = await call('GET', '/friends', { token: tokenA });
  check('a declined request creates no friendship', !friendsAfterDecline.data.items.some((u) => u.id === idD), friendsAfterDecline.data);

  const aToD = await call('POST', '/friends/requests', { token: tokenA, body: { userId: idD } });
  check('A can request D after the earlier decline', aToD.status === 201, aToD.data);
  const cancel = await call('DELETE', `/friends/requests/${aToD.data.request.id}`, { token: tokenA });
  show('cancel my outgoing request', cancel, 300);
  check('cancel returns 200 and marks it cancelled', cancel.status === 200 && cancel.data.request.status === 'cancelled', cancel.data);
  const cancelAnswered = await call('DELETE', `/friends/requests/${dToA.data.request.id}`, { token: tokenA });
  check('cancelling an already answered request returns 409', cancelAnswered.status === 409, cancelAnswered.data);

  const notifC = await call('GET', '/notifications', { token: tokenC });
  check('C received a friend_request notification', notifC.data.items.some((n) => n.type === 'friend_request'), notifC.data.items.map((n) => n.type));
  const notifA = await call('GET', '/notifications', { token: tokenA });
  check('A received a friend_accepted notification', notifA.data.items.some((n) => n.type === 'friend_accepted'), notifA.data.items.map((n) => n.type));
  check(
    'friend notifications carry friendRequestId',
    notifA.data.items.filter((n) => n.type === 'friend_accepted').every((n) => !!n.friendRequestId),
    notifA.data.items
  );

  const unfriend = await call('DELETE', `/friends/${idC}`, { token: tokenA });
  show('unfriend C', unfriend);
  check('unfriend returns 200', unfriend.status === 200 && unfriend.data.friends === false, unfriend.data);
  const friendsAfter = await call('GET', '/friends', { token: tokenA });
  check('C is gone from the friends list', !friendsAfter.data.items.some((u) => u.id === idC), friendsAfter.data);
  const profileAfter = await call('GET', `/users/${idC}`, { token: tokenA });
  check('relationship is none after unfriend', profileAfter.data.user.relationship === 'none', profileAfter.data);
  const unfriendAgain = await call('DELETE', `/friends/${idC}`, { token: tokenA });
  check('unfriending a non-friend returns 404', unfriendAgain.status === 404, unfriendAgain.data);
  const reRequest = await call('POST', '/friends/requests', { token: tokenA, body: { userId: idC } });
  check('a new request is allowed after unfriending', reRequest.status === 201, reRequest.data);
  await call('DELETE', `/friends/requests/${reRequest.data.request.id}`, { token: tokenA });

  section('Friend request rate limit (per user per hour)');
  let sawFriendLimit = false;
  let friendSends = 0;
  for (let i = 0; i < 30 && !sawFriendLimit; i += 1) {
    const r = await call('POST', '/friends/requests', { token: tokenA, body: { userId: idD } });
    if (r.status === 429) {
      sawFriendLimit = true;
      show(`429 after ${friendSends} sends in this loop`, r);
      check('friend limit code is FRIEND_REQUEST_RATE_LIMITED', r.data && r.data.error.code === 'FRIEND_REQUEST_RATE_LIMITED', r.data);
      check('friend limit reports a retry window', !!(r.data && r.data.error.meta && r.data.error.meta.retryAfterSeconds > 0), r.data);
    } else if (r.status === 201) {
      friendSends += 1;
      await call('DELETE', `/friends/requests/${r.data.request.id}`, { token: tokenA });
    }
  }
  check('per-user friend request rate limiter kicks in', sawFriendLimit, `no 429 after ${friendSends} sends`);

  /* -------------------------------------------------------------- search */
  section('GET /search (post text, comment text, author names, Arabic normalisation)');
  const arabicPosts = {};
  for (const [key, content] of Object.entries({
    cairo: 'ذهبت إلى القاهرة اليوم',
    ahmed: 'أحمد يحب القهوة',
    mohamed: 'مُحَمَّد سعيد',
    mostafa: 'مصطفى في الجيزة',
  })) {
    const created = await call('POST', '/posts', { token: tokenA, body: { content } });
    arabicPosts[key] = created.data.post.id;
  }
  check('four Arabic posts created', Object.keys(arabicPosts).length === 4, arabicPosts);

  const arabicComment = await call('POST', `/posts/${arabicPosts.cairo}/comments`, {
    token: tokenB,
    body: { content: 'أفضل مطعم في الجيزه' },
  });
  check('Arabic comment created', arabicComment.status === 201, arabicComment.data);

  const searchNoAuth = await call('GET', '/search?q=cairo');
  check('search requires auth', searchNoAuth.status === 401, searchNoAuth.data);

  const searchCairo = await call('GET', `/search?q=${encodeURIComponent('ذهبت القاهره')}&limit=50`, { token: tokenA });
  show('search القاهره (ta-marbuta variant)', searchCairo, 560);
  check('search returns 200', searchCairo.status === 200, searchCairo.data);
  check(
    'search reports its engine (fts5, or like when SEARCH_ENGINE=like)',
    searchCairo.data && ['fts5', 'like'].includes(searchCairo.data.engine),
    searchCairo.data.engine
  );
  check(
    'ة in the post is found by ه in the query',
    searchCairo.data.items.some((i) => i.post.id === arabicPosts.cairo),
    searchCairo.data.items.map((i) => i.post.id)
  );
  const cairoHit = searchCairo.data.items.find((i) => i.post.id === arabicPosts.cairo);
  check('hit reports matchedField post_text', cairoHit && cairoHit.matchedField === 'post_text', cairoHit && cairoHit.matchedField);
  check('snippet wraps the match in the documented markers', cairoHit && cairoHit.snippet.includes('⟦') && cairoHit.snippet.includes('⟧'), cairoHit && cairoHit.snippet);
  check(
    'highlight keeps the original spelling (القاهرة, not القاهره)',
    cairoHit && cairoHit.highlights.includes('القاهرة'),
    cairoHit && cairoHit.highlights
  );

  const searchAhmed = await call('GET', `/search?q=${encodeURIComponent('احمد القهوة')}&limit=50`, { token: tokenA });
  check('bare alef finds أ (hamza)', searchAhmed.data.items.some((i) => i.post.id === arabicPosts.ahmed), searchAhmed.data.items.map((i) => i.post.id));

  const searchMohamed = await call('GET', `/search?q=${encodeURIComponent('محمد سعيد')}&limit=50`, { token: tokenA });
  const mohamedHit = searchMohamed.data.items.find((i) => i.post.id === arabicPosts.mohamed);
  show('search محمد against مُحَمَّد', searchMohamed, 380);
  check('diacritics are stripped before matching', !!mohamedHit, searchMohamed.data.items.map((i) => i.post.id));
  check('diacritic match still highlights the original word', mohamedHit && mohamedHit.highlights.length > 0, mohamedHit && mohamedHit.highlights);

  const searchMostafa = await call('GET', `/search?q=${encodeURIComponent('مصطفي الجيزة')}&limit=50`, { token: tokenA });
  check('ى in the post is found by ي in the query', searchMostafa.data.items.some((i) => i.post.id === arabicPosts.mostafa), searchMostafa.data.items.map((i) => i.post.id));

  const searchComment = await call('GET', `/search?q=${encodeURIComponent('مطعم الجيزة')}&limit=50`, { token: tokenA });
  show('search الجيزة (post + comment)', searchComment, 420);
  const commentHit = searchComment.data.items.find((i) => i.kind === 'comment');
  check('a comment is searchable', !!commentHit, searchComment.data.items.map((i) => i.kind));
  check('comment hit reports matchedField comment_text', commentHit && commentHit.matchedField === 'comment_text', commentHit && commentHit.matchedField);
  check('comment hit carries the comment and its post', commentHit && commentHit.comment && commentHit.comment.content.includes('مطعم') && !!commentHit.post.id, commentHit);

  const searchAuthor = await call('GET', `/search?q=${encodeURIComponent(userB.username)}`, { token: tokenA });
  show('search by author name', searchAuthor, 320);
  check('author name hits are reported as author_name', searchAuthor.data.items.length > 0 && searchAuthor.data.items.every((i) => i.matchedFields.includes('author_name')), searchAuthor.data.items.map((i) => i.matchedFields));

  const searchEnglish = await call('GET', '/search?q=reel', { token: tokenA });
  check('search works for latin text too', searchEnglish.status === 200, searchEnglish.data);

  const searchEmpty = await call('GET', '/search?q=zzzzzznothing', { token: tokenA });
  check('no matches returns an empty list', searchEmpty.data.total === 0 && searchEmpty.data.items.length === 0, searchEmpty.data);
  const searchMissingQuery = await call('GET', '/search', { token: tokenA });
  check('search without q returns 400', searchMissingQuery.status === 400, searchMissingQuery.data);

  const searchPage1 = await call('GET', `/search?q=${encodeURIComponent('ا')}&limit=1`, { token: tokenA });
  show('search page 1 (limit=1)', searchPage1, 200);
  check('search paginates', searchPage1.data.items.length === 1 && !!searchPage1.data.nextCursor, searchPage1.data);
  const searchPage2 = await call(
    'GET',
    `/search?q=${encodeURIComponent('ا')}&limit=1&cursor=${encodeURIComponent(searchPage1.data.nextCursor)}`,
    { token: tokenA }
  );
  check(
    'second search page returns a different hit',
    searchPage2.status === 200 &&
      searchPage2.data.items.length === 1 &&
      searchPage2.data.items[0].post.id !== searchPage1.data.items[0].post.id,
    searchPage2.data
  );
  check('search total is stable across pages', searchPage2.data.total === searchPage1.data.total, [searchPage1.data.total, searchPage2.data.total]);
  const searchBadCursor = await call('GET', '/search?q=test&cursor=nonsense', { token: tokenA });
  check('bad search cursor returns 400', searchBadCursor.status === 400, searchBadCursor.data);

  const searchRanking = searchPage1.data.ranking;
  check(
    'search states its ranking and snippet markers',
    searchRanking &&
      ['bm25_desc', 'match_score_desc'].includes(searchRanking.order) &&
      !!searchRanking.scoring &&
      searchRanking.snippetMarkers.open === '⟦' &&
      searchRanking.snippetMarkers.close === '⟧',
    searchRanking
  );

  const delArabic = await call('DELETE', `/posts/${arabicPosts.mostafa}`, { token: tokenA });
  const searchAfterDelete = await call('GET', `/search?q=${encodeURIComponent('مصطفي')}`, { token: tokenA });
  check(
    'a deleted post disappears from search',
    delArabic.status === 204 && !searchAfterDelete.data.items.some((i) => i.post.id === arabicPosts.mostafa),
    searchAfterDelete.data.items.map((i) => i.post.id)
  );

  /* --------------------------------------------------- account settings */
  section('Account settings + postVisibility / friendRequestPolicy / messagePolicy');
  const settingsDefaults = await call('GET', '/users/me/settings', { token: tokenD });
  show('default settings', settingsDefaults);
  check('settings endpoint returns 200', settingsDefaults.status === 200, settingsDefaults.data);
  check(
    'defaults are public / everyone / everyone',
    settingsDefaults.data.settings.postVisibility === 'public' &&
      settingsDefaults.data.settings.friendRequestPolicy === 'everyone' &&
      settingsDefaults.data.settings.messagePolicy === 'everyone',
    settingsDefaults.data.settings
  );
  check(
    'default notification preferences are all on',
    settingsDefaults.data.notifications.friendRequest === true &&
      settingsDefaults.data.notifications.like === true &&
      settingsDefaults.data.notifications.comment === true &&
      settingsDefaults.data.notifications.muteAll === false,
    settingsDefaults.data.notifications
  );

  const badSetting = await call('PATCH', '/users/me/settings', { token: tokenD, body: { postVisibility: 'secret' } });
  check('invalid setting value returns 400', badSetting.status === 400, badSetting.data);
  const emptySetting = await call('PATCH', '/users/me/settings', { token: tokenD, body: {} });
  check('empty settings patch returns 400', emptySetting.status === 400, emptySetting.data);

  const setFriendsOnly = await call('PATCH', '/users/me/settings', { token: tokenD, body: { postVisibility: 'friends' } });
  show('postVisibility=friends', setFriendsOnly);
  check('postVisibility can be set to friends', setFriendsOnly.data.settings.postVisibility === 'friends', setFriendsOnly.data);

  const meWithSettings = await call('GET', '/auth/me', { token: tokenD });
  check(
    '/auth/me returns settings and notification preferences',
    meWithSettings.data.settings && meWithSettings.data.settings.postVisibility === 'friends' && meWithSettings.data.notificationPreferences,
    meWithSettings.data
  );

  const friendsOnlyPost = await call('POST', '/posts', {
    token: tokenD,
    body: { content: `Friends only note ${stamp}` },
  });
  const friendsOnlyPostId = friendsOnlyPost.data.post.id;
  check('post created on a friends-only account', friendsOnlyPost.status === 201, friendsOnlyPost.data);

  const strangerGlobalFeed = await call('GET', '/feed?scope=global&limit=50', { token: tokenA });
  check(
    'a non-friend does not see a friends-only post in scope=global',
    !strangerGlobalFeed.data.items.some((p) => p.id === friendsOnlyPostId),
    strangerGlobalFeed.data.items.map((p) => p.id)
  );
  const strangerSingle = await call('GET', `/posts/${friendsOnlyPostId}`, { token: tokenA });
  check('a non-friend gets 404 for the post itself', strangerSingle.status === 404, strangerSingle.data);
  const strangerProfilePosts = await call('GET', `/users/${idD}/posts`, { token: tokenA });
  check('a non-friend gets 403 on a friends-only profile post list', strangerProfilePosts.status === 403, strangerProfilePosts.data);
  const strangerSearch = await call('GET', `/search?q=${encodeURIComponent(`Friends only note ${stamp}`)}`, { token: tokenA });
  check(
    'a friends-only post is not in a stranger\'s search results',
    !strangerSearch.data.items.some((i) => i.post.id === friendsOnlyPostId),
    strangerSearch.data.items.map((i) => i.post.id)
  );
  const ownerSees = await call('GET', `/posts/${friendsOnlyPostId}`, { token: tokenD });
  check('the author still sees their own friends-only post', ownerSees.status === 200, ownerSees.data);

  // C becomes D's friend, then C must see the same post.
  const cToD = await call('POST', '/friends/requests', { token: tokenC, body: { userId: idD } });
  check('C can request D while D accepts everyone', cToD.status === 201, cToD.data);
  const dAcceptsC = await call('POST', `/friends/requests/${cToD.data.request.id}/accept`, { token: tokenD });
  check('D accepts C', dAcceptsC.status === 200, dAcceptsC.data);
  const friendSeesPost = await call('GET', `/posts/${friendsOnlyPostId}`, { token: tokenC });
  check('a friend does see the friends-only post', friendSeesPost.status === 200, friendSeesPost.data);
  const friendFeed = await call('GET', '/feed?scope=global&limit=50', { token: tokenC });
  check(
    'a friend sees it in scope=global too',
    friendFeed.data.items.some((p) => p.id === friendsOnlyPostId),
    friendFeed.data.items.map((p) => p.id)
  );

  await call('PATCH', '/users/me/settings', { token: tokenD, body: { postVisibility: 'public' } });

  /* ------------------------------------------- friend request policy */
  section('friendRequestPolicy is enforced, not just stored');
  const userPolicy = {
    email: `policy.${stamp}@orbis.test`,
    username: `policy_${stamp}`,
    password: 'PolicyPass123!',
    displayName: 'Policy Tester',
  };
  const regPolicy = await call('POST', '/auth/register', { body: userPolicy });
  const tokenPolicy = regPolicy.data.accessToken;
  const idPolicy = regPolicy.data.user.id;
  check('policy tester registered', regPolicy.status === 201, regPolicy.data);

  await call('PATCH', '/users/me/settings', { token: tokenD, body: { friendRequestPolicy: 'nobody' } });
  const eToD = await call('POST', '/friends/requests', { token: tokenPolicy, body: { userId: idD } });
  show('request to a "nobody" account', eToD);
  check('policy=nobody refuses the request', eToD.status === 403, eToD.data);
  check('refusal code is FRIEND_REQUESTS_DISABLED', eToD.data && eToD.data.error.code === 'FRIEND_REQUESTS_DISABLED', eToD.data);

  await call('PATCH', '/users/me/settings', { token: tokenD, body: { friendRequestPolicy: 'friends_of_friends' } });
  const eToDfof = await call('POST', '/friends/requests', { token: tokenPolicy, body: { userId: idD } });
  show('request to a friends_of_friends account from a stranger', eToDfof);
  check('policy=friends_of_friends refuses a stranger', eToDfof.status === 403, eToDfof.data);
  check(
    'refusal code is FRIEND_REQUESTS_FRIENDS_OF_FRIENDS',
    eToDfof.data && eToDfof.data.error.code === 'FRIEND_REQUESTS_FRIENDS_OF_FRIENDS',
    eToDfof.data
  );

  // E becomes C's friend, so E is a friend of D's friend C.
  const eToC = await call('POST', '/friends/requests', { token: tokenPolicy, body: { userId: idC } });
  check('E can request C (C accepts everyone)', eToC.status === 201, eToC.data);
  const cAcceptsE = await call('POST', `/friends/requests/${eToC.data.request.id}/accept`, { token: tokenC });
  check('C accepts E', cAcceptsE.status === 200, cAcceptsE.data);

  const eToDviaMutual = await call('POST', '/friends/requests', { token: tokenPolicy, body: { userId: idD } });
  show('friends_of_friends request through a mutual friend', eToDviaMutual, 300);
  check('policy=friends_of_friends allows a friend of a friend', eToDviaMutual.status === 201, eToDviaMutual.data);

  // Clean up that pending request so later checks start clean.
  if (eToDviaMutual.status === 201) {
    await call('DELETE', `/friends/requests/${eToDviaMutual.data.request.id}`, { token: tokenPolicy });
  }
  await call('PATCH', '/users/me/settings', { token: tokenD, body: { friendRequestPolicy: 'everyone' } });

  /* -------------------------------------------------- message policy */
  section('messagePolicy is enforced on the messaging endpoint');
  await call('PATCH', '/users/me/settings', { token: tokenD, body: { messagePolicy: 'nobody' } });
  const eMsgNobody = await call('POST', '/messages', { token: tokenPolicy, body: { toUserId: idD, body: 'hello there' } });
  show('message to a "nobody" account', eMsgNobody);
  check('policy=nobody refuses the message', eMsgNobody.status === 403, eMsgNobody.data);
  check('refusal code is MESSAGES_DISABLED', eMsgNobody.data && eMsgNobody.data.error.code === 'MESSAGES_DISABLED', eMsgNobody.data);

  await call('PATCH', '/users/me/settings', { token: tokenD, body: { messagePolicy: 'friends' } });
  const eMsgFriendsOnly = await call('POST', '/messages', { token: tokenPolicy, body: { toUserId: idD, body: 'hello again' } });
  show('message to a friends-only account from a non-friend', eMsgFriendsOnly);
  check('policy=friends refuses a non-friend', eMsgFriendsOnly.status === 403, eMsgFriendsOnly.data);
  check('refusal code is MESSAGES_FRIENDS_ONLY', eMsgFriendsOnly.data && eMsgFriendsOnly.data.error.code === 'MESSAGES_FRIENDS_ONLY', eMsgFriendsOnly.data);

  const cMsgD = await call('POST', '/messages', { token: tokenC, body: { toUserId: idD, body: 'we are friends, so this works' } });
  show('message from a friend', cMsgD, 300);
  check('policy=friends allows a friend', cMsgD.status === 201, cMsgD.data);

  await call('PATCH', '/users/me/settings', { token: tokenD, body: { messagePolicy: 'everyone' } });
  const eMsgOpen = await call('POST', '/messages', { token: tokenPolicy, body: { toUserId: idD, body: 'open inbox now' } });
  check('policy=everyone allows anyone', eMsgOpen.status === 201, eMsgOpen.data);

  const thread = await call('GET', `/messages/${idC}`, { token: tokenD });
  show('thread with C', thread, 400);
  check('the thread returns the conversation', thread.status === 200 && thread.data.items.length >= 1, thread.data);
  const selfMessage = await call('POST', '/messages', { token: tokenD, body: { toUserId: idD, body: 'note to self' } });
  check('messaging yourself returns 400', selfMessage.status === 400, selfMessage.data);

  /* ----------------------------------------- notification preferences */
  section('Notification preferences change behaviour');
  const dBeforeLikes = await call('GET', '/notifications', { token: tokenD });
  const likeCountBefore = dBeforeLikes.data.items.filter((n) => n.type === 'like').length;

  await call('PATCH', '/users/me/settings/notifications', { token: tokenD, body: { like: false } });
  const likeMuted = await call('POST', `/posts/${friendsOnlyPostId}/like`, { token: tokenA });
  check('A can still like the post while D mutes like notifications', likeMuted.status === 200, likeMuted.data);
  const dAfterMutedLike = await call('GET', '/notifications', { token: tokenD });
  check(
    'a muted like creates no notification row',
    dAfterMutedLike.data.items.filter((n) => n.type === 'like').length === likeCountBefore,
    dAfterMutedLike.data.items.map((n) => n.type)
  );

  await call('PATCH', '/users/me/settings/notifications', { token: tokenD, body: { like: true } });
  const likeUnmuted = await call('DELETE', `/posts/${friendsOnlyPostId}/like`, { token: tokenA });
  const likeUnmutedAgain = await call('POST', `/posts/${friendsOnlyPostId}/like`, { token: tokenA });
  const dAfterLike = await call('GET', '/notifications', { token: tokenD });
  check(
    'turning like notifications back on lets them through again',
    likeUnmutedAgain.status === 200 && dAfterLike.data.items.filter((n) => n.type === 'like').length === likeCountBefore + 1,
    dAfterLike.data.items.map((n) => n.type)
  );
  check('unlike worked', likeUnmuted.status === 200, likeUnmuted.data);

  await call('PATCH', '/users/me/settings/notifications', { token: tokenD, body: { muteAll: true } });
  const commentWhileMuted = await call('POST', `/posts/${friendsOnlyPostId}/comments`, {
    token: tokenA,
    body: { content: `Muted comment ${stamp}` },
  });
  check('A can still comment while D has notifications muted', commentWhileMuted.status === 201, commentWhileMuted.data);
  const dAfterMuteAll = await call('GET', '/notifications', { token: tokenD });
  check(
    'muteAll drops the comment notification',
    !dAfterMuteAll.data.items.some((n) => n.type === 'comment'),
    dAfterMuteAll.data.items.map((n) => n.type)
  );

  await call('PATCH', '/users/me/settings/notifications', { token: tokenD, body: { muteAll: false, comment: true } });
  const commentAfterUnmute = await call('POST', `/posts/${friendsOnlyPostId}/comments`, {
    token: tokenA,
    body: { content: `Unmuted comment ${stamp}` },
  });
  const dAfterUnmute = await call('GET', '/notifications', { token: tokenD });
  check(
    'unmuting lets comment notifications through',
    commentAfterUnmute.status === 201 && dAfterUnmute.data.items.some((n) => n.type === 'comment'),
    dAfterUnmute.data.items.map((n) => n.type)
  );

  const friendReqCountBefore = (await call('GET', '/notifications', { token: tokenD })).data.items.filter(
    (n) => n.type === 'friend_request'
  ).length;
  await call('PATCH', '/users/me/settings/notifications', { token: tokenD, body: { friendRequest: false } });
  const friendReqMuted = await call('POST', '/friends/requests', { token: tokenPolicy, body: { userId: idD } });
  check('E can send the request while D mutes friend-request notifications', friendReqMuted.status === 201, friendReqMuted.data);
  const dAfterMutedRequest = await call('GET', '/notifications', { token: tokenD });
  check(
    'a muted friend request creates no notification row',
    dAfterMutedRequest.data.items.filter((n) => n.type === 'friend_request').length === friendReqCountBefore,
    dAfterMutedRequest.data.items.map((n) => n.type)
  );
  if (friendReqMuted.status === 201) {
    await call('DELETE', `/friends/requests/${friendReqMuted.data.request.id}`, { token: tokenPolicy });
  }
  await call('PATCH', '/users/me/settings/notifications', { token: tokenD, body: { friendRequest: true } });

  /* ---------------------------------------------------- change password */
  section('PATCH /auth/password');
  const userP = {
    email: `pw.${stamp}@orbis.test`,
    username: `pw_${stamp}`,
    password: 'FirstPass123!',
    displayName: 'Password Tester',
  };
  const regP = await call('POST', '/auth/register', { body: userP });
  check('password tester registered', regP.status === 201, regP.data);
  let tokenP = regP.data.accessToken;
  const refreshP = regP.data.refreshToken;

  const wrongCurrent = await call('PATCH', '/auth/password', {
    token: tokenP,
    body: { currentPassword: 'not-my-password', newPassword: 'SecondPass123!' },
  });
  show('wrong current password', wrongCurrent);
  check('wrong current password returns 401', wrongCurrent.status === 401, wrongCurrent.data);

  const samePassword = await call('PATCH', '/auth/password', {
    token: tokenP,
    body: { currentPassword: 'FirstPass123!', newPassword: 'FirstPass123!' },
  });
  check('reusing the same password returns 400', samePassword.status === 400, samePassword.data);

  const shortPassword = await call('PATCH', '/auth/password', {
    token: tokenP,
    body: { currentPassword: 'FirstPass123!', newPassword: 'short' },
  });
  check('a too-short new password returns 400', shortPassword.status === 400, shortPassword.data);

  const changed = await call('PATCH', '/auth/password', {
    token: tokenP,
    body: { currentPassword: 'FirstPass123!', newPassword: 'SecondPass123!' },
  });
  show('password changed', changed, 320);
  check('password change returns 200', changed.status === 200, changed.data);
  check('change reports how many sessions were revoked', typeof changed.data.revokedSessions === 'number', changed.data);
  check('change hands back a fresh session', !!(changed.data.accessToken && changed.data.refreshToken), changed.data);

  tokenP = changed.data.accessToken;
  const meAfterChange = await call('GET', '/auth/me', { token: tokenP });
  check('the caller stays signed in with the new access token', meAfterChange.status === 200, meAfterChange.data);

  const oldPasswordLogin = await call('POST', '/auth/login', { body: { identifier: userP.email, password: 'FirstPass123!' } });
  check('the old password no longer works', oldPasswordLogin.status === 401, oldPasswordLogin.data);
  const newPasswordLogin = await call('POST', '/auth/login', { body: { identifier: userP.email, password: 'SecondPass123!' } });
  check('the new password works', newPasswordLogin.status === 200, newPasswordLogin.data);

  const oldRefresh = await call('POST', '/auth/refresh', { body: { refreshToken: refreshP } });
  check('the pre-change refresh token is revoked', oldRefresh.status === 401, oldRefresh.data);
  const newRefresh = await call('POST', '/auth/refresh', { body: { refreshToken: changed.data.refreshToken } });
  check('the new refresh token works', newRefresh.status === 200, newRefresh.data);

  /* ---------------------------------------------------------- blocking */
  section('Blocking takes effect everywhere');
  const userG = {
    email: `blocker.${stamp}@orbis.test`,
    username: `blocker_${stamp}`,
    password: 'BlockerPass123!',
    displayName: 'Block Tester',
  };
  const userH = {
    email: `blocked.${stamp}@orbis.test`,
    username: `blocked_${stamp}`,
    password: 'BlockedPass123!',
    displayName: 'Blocked Tester',
  };
  const regG = await call('POST', '/auth/register', { body: userG });
  const regH = await call('POST', '/auth/register', { body: userH });
  check('block test users registered', regG.status === 201 && regH.status === 201, [regG.status, regH.status]);
  const tokenG = regG.data.accessToken;
  const idG = regG.data.user.id;
  const tokenH = regH.data.accessToken;
  const idH = regH.data.user.id;

  const gPost = await call('POST', '/posts', { token: tokenG, body: { content: `Block test post ${stamp}` } });
  const gPostId = gPost.data.post.id;
  const hPost = await call('POST', '/posts', { token: tokenH, body: { content: `Blocked persons post ${stamp}` } });
  const hPostId = hPost.data.post.id;
  check('both block test users can post', gPost.status === 201 && hPost.status === 201, [gPost.status, hPost.status]);

  const gToH = await call('POST', '/friends/requests', { token: tokenG, body: { userId: idH } });
  const hAcceptsG = await call('POST', `/friends/requests/${gToH.data.request.id}/accept`, { token: tokenH });
  check('G and H are friends before the block', hAcceptsG.status === 200, hAcceptsG.data);
  const hLikesG = await call('POST', `/posts/${gPostId}/like`, { token: tokenH });
  check('H can like G\'s post before the block', hLikesG.status === 200, hLikesG.data);
  const gNotifsBefore = await call('GET', '/notifications', { token: tokenG });
  check('G has a like notification before the block', gNotifsBefore.data.items.some((n) => n.type === 'like'), gNotifsBefore.data.items.map((n) => n.type));

  const selfBlock = await call('POST', `/users/${idG}/block`, { token: tokenG });
  check('blocking yourself returns 400', selfBlock.status === 400, selfBlock.data);

  const block = await call('POST', `/users/${idH}/block`, { token: tokenG });
  show('block H', block);
  check('block returns 200', block.status === 200 && block.data.blocked === true, block.data);
  check('blocking removed the friendship', block.data.removedFriendshipAndRequests === 1, block.data);

  const gFriends = await call('GET', '/friends', { token: tokenG });
  check('the friendship is gone for the blocker', !gFriends.data.items.some((u) => u.id === idH), gFriends.data);
  const hFriends = await call('GET', '/friends', { token: tokenH });
  check('the friendship is gone for the blocked user too', !hFriends.data.items.some((u) => u.id === idG), hFriends.data);

  const hProfileG = await call('GET', `/users/${idG}`, { token: tokenH });
  show('blocked user opens the profile', hProfileG);
  check('the profile is hidden from the blocked user', hProfileG.status === 404, hProfileG.data);
  const gProfileH = await call('GET', `/users/${idG}`, { token: tokenG });
  check('the blocker can still open their own profile', gProfileH.status === 200, gProfileH.data);

  const hFeed = await call('GET', '/feed?scope=global&limit=50', { token: tokenH });
  check(
    "the blocked user's feed no longer contains the blocker's posts",
    !hFeed.data.items.some((p) => p.id === gPostId),
    hFeed.data.items.map((p) => p.id)
  );
  const hSingle = await call('GET', `/posts/${gPostId}`, { token: tokenH });
  check('the blocked user gets 404 for the post', hSingle.status === 404, hSingle.data);
  const hLike = await call('POST', `/posts/${gPostId}/like`, { token: tokenH });
  check('the blocked user cannot like the post', hLike.status === 404, hLike.data);
  const hComment = await call('POST', `/posts/${gPostId}/comments`, { token: tokenH, body: { content: 'let me in' } });
  check('the blocked user cannot comment on the post', hComment.status === 404, hComment.data);
  const hFollow = await call('POST', `/users/${idG}/follow`, { token: tokenH });
  // A block answers 404 everywhere: a 403 would tell the blocked person they were blocked.
  check('the blocked user cannot follow the blocker', hFollow.status === 404, hFollow.data);
  const hRequest = await call('POST', '/friends/requests', { token: tokenH, body: { userId: idG } });
  show('blocked user sends a friend request', hRequest);
  check('the blocked user cannot send a friend request', hRequest.status === 404, hRequest.data);
  check('the refusal does not reveal a block', hRequest.data && hRequest.data.error.code === 'NOT_FOUND', hRequest.data);
  const gRequestH = await call('POST', '/friends/requests', { token: tokenG, body: { userId: idH } });
  check('the blocker cannot send a request either', gRequestH.status === 404, gRequestH.data);
  const hMessageG = await call('POST', '/messages', { token: tokenH, body: { toUserId: idG, body: 'hello?' } });
  check('the blocked user cannot message the blocker', hMessageG.status === 404, hMessageG.data);

  const gSearchH = await call('GET', `/users/search?q=${encodeURIComponent(userH.username)}`, { token: tokenG });
  show('blocker searches for the blocked user', gSearchH);
  check('the blocked user does not appear in the blocker\'s people search', gSearchH.data.items.length === 0, gSearchH.data);
  const hSearchG = await call('GET', `/users/search?q=${encodeURIComponent(userG.username)}`, { token: tokenH });
  check('the blocker does not appear in the blocked user\'s people search', hSearchG.data.items.length === 0, hSearchG.data);
  const gContentSearch = await call('GET', `/search?q=${encodeURIComponent(`Blocked persons post ${stamp}`)}`, { token: tokenG });
  check(
    'the blocked user\'s posts do not appear in the blocker\'s content search',
    gContentSearch.data.items.length === 0,
    gContentSearch.data.items.map((i) => i.post.id)
  );

  const blocksList = await call('GET', '/blocks', { token: tokenG });
  show('block list', blocksList);
  check('GET /blocks lists the blocked user', blocksList.data.items.some((u) => u.id === idH), blocksList.data);
  check('block list carries blockedAt', blocksList.data.items.every((u) => !!u.blockedAt), blocksList.data.items);
  check('block list reports a total', blocksList.data.total === 1, blocksList.data.total);

  const thirdParty = await call('GET', `/posts/${gPostId}`, { token: tokenA });
  check('a block does not hide the post from everyone else', thirdParty.status === 200, thirdParty.data);

  const unblock = await call('DELETE', `/users/${idH}/block`, { token: tokenG });
  show('unblock H', unblock);
  check('unblock returns 200', unblock.status === 200 && unblock.data.blocked === false, unblock.data);
  check('unblock reports that a block row was removed', unblock.data.removed === true, unblock.data);

  const hProfileAfter = await call('GET', `/users/${idG}`, { token: tokenH });
  check('the profile is visible again after unblocking', hProfileAfter.status === 200, hProfileAfter.data);
  const gFriendsAfter = await call('GET', '/friends', { token: tokenG });
  check('unblocking does not restore the friendship', !gFriendsAfter.data.items.some((u) => u.id === idH), gFriendsAfter.data);
  const hRequestAfter = await call('POST', '/friends/requests', { token: tokenH, body: { userId: idG } });
  check('the previously blocked user can send a new request after unblocking', hRequestAfter.status === 201, hRequestAfter.data);
  if (hRequestAfter.status === 201) {
    await call('DELETE', `/friends/requests/${hRequestAfter.data.request.id}`, { token: tokenH });
  }
  const blocksAfter = await call('GET', '/blocks', { token: tokenG });
  check('the block list is empty after unblocking', blocksAfter.data.items.length === 0, blocksAfter.data);
  const unblockAgain = await call('DELETE', `/users/${idH}/block`, { token: tokenG });
  check('unblocking twice is harmless', unblockAgain.status === 200 && unblockAgain.data.removed === false, unblockAgain.data);

  const gPostsStillThere = await call('GET', `/posts/${gPostId}`, { token: tokenH });
  check('the post is reachable again after unblocking', gPostsStillThere.status === 200, gPostsStillThere.data);
  check('H\'s own post was never removed', (await call('GET', `/posts/${hPostId}`, { token: tokenH })).status === 200, hPostId);

  /* --------------------------------------------- spec routes (CONTRACT.md) */
  section('Close friends + people suggestions');
  const userK = {
    email: `kate.${stamp}@orbis.test`,
    username: `kate_${stamp}`,
    password: 'KatePass123!',
    displayName: 'Kate Spec',
  };
  const userL = {
    email: `leo.${stamp}@orbis.test`,
    username: `leo_${stamp}`,
    password: 'LeoPass123!',
    displayName: 'Leo Spec',
  };
  const regK = await call('POST', '/auth/register', { body: userK });
  const regL = await call('POST', '/auth/register', { body: userL });
  check('spec test users registered', regK.status === 201 && regL.status === 201, [regK.status, regL.status]);
  const tokenK = regK.data.accessToken;
  const idK = regK.data.user.id;
  const tokenL = regL.data.accessToken;
  const idL = regL.data.user.id;

  // A follows K, K follows L, L follows K: so A's suggestions should offer L.
  await call('POST', `/users/${idK}/follow`, { token: tokenA });
  await call('POST', `/users/${idL}/follow`, { token: tokenK });
  await call('POST', `/users/${idK}/follow`, { token: tokenL });

  const closeFriend = await call('POST', `/close-friends/${userK.username}`, { token: tokenA });
  show('add close friend', closeFriend);
  check('close friend returns 200', closeFriend.status === 200 && closeFriend.data.closeFriend === true, closeFriend.data);
  check('close friend reports it was created', closeFriend.data.created === true, closeFriend.data);
  const closeFriendAgain = await call('POST', `/close-friends/${userK.username}`, { token: tokenA });
  check('adding a close friend twice is idempotent', closeFriendAgain.status === 200 && closeFriendAgain.data.created === false, closeFriendAgain.data);
  const closeSelf = await call('POST', `/close-friends/${userA.username}`, { token: tokenA });
  check('adding yourself as a close friend returns 400', closeSelf.status === 400, closeSelf.data);
  const closeUnknown = await call('POST', '/close-friends/nobody_at_all', { token: tokenA });
  check('adding an unknown close friend returns 404', closeUnknown.status === 404, closeUnknown.data);

  const suggestions = await call('GET', '/people/suggestions', { token: tokenA });
  show('people suggestions', suggestions, 420);
  check('suggestions returns 200', suggestions.status === 200, suggestions.data);
  check('suggestions include a friend of a friend', suggestions.data.items.some((u) => u.id === idL), suggestions.data.items.map((u) => u.username));
  check('suggestions exclude people already followed', !suggestions.data.items.some((u) => u.id === idK), suggestions.data.items.map((u) => u.username));
  check('suggestions exclude yourself', !suggestions.data.items.some((u) => u.id === idA), suggestions.data.items.map((u) => u.username));
  check('suggestions carry a mutual count', suggestions.data.items.every((u) => typeof u.mutualConnections === 'number'), suggestions.data.items);

  section('Posts from the spec: tags, reel, video, article, coauthors');
  const kPost = await call('POST', '/posts', {
    token: tokenK,
    body: { content: `Cairo nights are unbeatable #Cairo #city`, category: 'travel', city: 'Cairo' },
  });
  const kPostId = kPost.data.post.id;
  const kReel = await call('POST', '/posts', {
    token: tokenK,
    body: { content: 'Rooftop reel #Cairo', kind: 'reel', mediaUrl: '/uploads/demo-reel.mp4', mediaType: 'video', durationSec: 12 },
  });
  const lVideo = await call('POST', '/posts', {
    token: tokenL,
    body: { content: 'Long walk video #city', kind: 'video', mediaUrl: '/uploads/demo-reel.mp4', mediaType: 'video', durationSec: 120, title: 'A walk' },
  });
  const lArticle = await call('POST', '/posts', {
    token: tokenL,
    body: { content: 'A longer piece about the city and its streets.', kind: 'article', title: 'City notes' },
  });
  check('a tagged post is created', kPost.status === 201, kPost.data);
  check('a reel is created', kReel.status === 201, kReel.data);
  check('a video post is created', lVideo.status === 201, lVideo.data);
  check('an article is created', lArticle.status === 201, lArticle.data);
  check('video keeps its title and duration', lVideo.data.post.title === 'A walk' && lVideo.data.post.durationSec === 120, lVideo.data.post);

  const postWithTags = await call('GET', `/posts/${kPostId}`, { token: tokenA });
  check('post returns its hashtags', postWithTags.data.post.tags.includes('cairo'), postWithTags.data.post.tags);
  check('post returns its category and city', postWithTags.data.post.category === 'travel' && postWithTags.data.post.city === 'Cairo', postWithTags.data.post);

  const coauthored = await call('POST', '/posts', {
    token: tokenL,
    body: { content: 'Collab post with Kate', coauthors: [userK.username] },
  });
  show('coauthored post', coauthored, 300);
  check('a post can invite coauthors', coauthored.status === 201, coauthored.data);
  check('the invite starts as pending', coauthored.data.post.coauthors.some((c) => c.username === userK.username && c.status === 'pending'), coauthored.data.post.coauthors);

  const notInvited = await call('POST', `/posts/${coauthored.data.post.id}/coauthor-response`, { token: tokenA, body: { accept: true } });
  check('answering an invitation you do not have returns 404', notInvited.status === 404, notInvited.data);
  const acceptCollab = await call('POST', `/posts/${coauthored.data.post.id}/coauthor-response`, { token: tokenK, body: { accept: true } });
  show('accept coauthor invite', acceptCollab, 300);
  check('the coauthor can accept', acceptCollab.status === 200 && acceptCollab.data.status === 'accepted', acceptCollab.data);
  const acceptAgain = await call('POST', `/posts/${coauthored.data.post.id}/coauthor-response`, { token: tokenK, body: { accept: false } });
  check('answering twice returns 409', acceptAgain.status === 409, acceptAgain.data);

  section('Repost, bookmark, bookmarks list');
  const repost = await call('POST', `/posts/${kPostId}/repost`, { token: tokenA });
  show('repost', repost);
  check('repost returns 200', repost.status === 200 && repost.data.reposted === true, repost.data);
  check('repost count is 1', repost.data.repostCount === 1, repost.data);
  const repostAgain = await call('POST', `/posts/${kPostId}/repost`, { token: tokenA });
  check('reposting twice is idempotent', repostAgain.data.repostCount === 1 && repostAgain.data.created === false, repostAgain.data);

  const bookmark = await call('POST', `/posts/${kPostId}/bookmark`, { token: tokenA });
  show('bookmark', bookmark);
  check('bookmark returns 200', bookmark.status === 200 && bookmark.data.bookmarked === true, bookmark.data);
  const bookmarkAgain = await call('POST', `/posts/${kPostId}/bookmark`, { token: tokenA });
  check('bookmarking twice is idempotent', bookmarkAgain.data.created === false, bookmarkAgain.data);

  const bookmarks = await call('GET', '/me/bookmarks', { token: tokenA });
  show('my bookmarks', bookmarks, 300);
  check('bookmarks list returns 200', bookmarks.status === 200, bookmarks.data);
  check('bookmarks list contains the saved post', bookmarks.data.items.some((p) => p.id === kPostId), bookmarks.data.items.map((p) => p.id));
  const bookmarksOther = await call('GET', '/me/bookmarks', { token: tokenL });
  check('bookmarks are private to the owner', !bookmarksOther.data.items.some((p) => p.id === kPostId), bookmarksOther.data.items.map((p) => p.id));

  const postWithFlags = await call('GET', `/posts/${kPostId}`, { token: tokenA });
  check('post reports repostedByMe and bookmarkedByMe', postWithFlags.data.post.repostedByMe === true && postWithFlags.data.post.bookmarkedByMe === true, postWithFlags.data.post);
  check('opening a post records a view', postWithFlags.data.post.viewCount >= 1, postWithFlags.data.post.viewCount);

  section('Feeds from the spec: following, for-you, explore, trending');
  const followingAlias = await call('GET', '/feed/following', { token: tokenA });
  show('feed/following', followingAlias, 260);
  check('feed/following returns 200', followingAlias.status === 200, followingAlias.data);
  check('feed/following uses the following scope', followingAlias.data.scope === 'following', followingAlias.data.scope);
  check("feed/following contains a followed author's post", followingAlias.data.items.some((p) => p.id === kPostId), followingAlias.data.items.map((p) => p.id));
  check(
    "a followed author's post is explained",
    followingAlias.data.items.find((p) => p.id === kPostId).reason.code === 'followed_author',
    followingAlias.data.items.find((p) => p.id === kPostId).reason
  );

  const forYou = await call('GET', '/feed/for-you?limit=50', { token: tokenA });
  show('feed/for-you', forYou, 300);
  check('for-you returns 200', forYou.status === 200, forYou.data);
  // The defect this guards against is a feed that filters kinds out entirely, so
  // the check pages through the feed rather than demanding every kind on page
  // one: with 2,000 posts and 39 reels, where a reel lands is ranking, not
  // exclusion. Five pages of fifty is 250 posts, a quarter of the timeline.
  const forYouKinds = forYou.data.items.map((p) => p.kind);
  const kindPages = {};
  for (const k of forYouKinds) kindPages[k] = 1;
  let kindCursor = forYou.data.nextCursor;
  let kindPage = 1;
  while (kindCursor && kindPage < 5) {
    kindPage += 1;
    const more = await call('GET', `/feed/for-you?limit=50&cursor=${encodeURIComponent(kindCursor)}`, { token: tokenA });
    for (const p of more.data.items) if (!kindPages[p.kind]) kindPages[p.kind] = kindPage;
    for (const k of more.data.items.map((p) => p.kind)) if (!forYouKinds.includes(k)) forYouKinds.push(k);
    kindCursor = more.data.nextCursor;
  }
  check('for-you includes reels', forYouKinds.includes('reel'), forYouKinds);
  check('for-you includes videos', forYouKinds.includes('video'), forYouKinds);
  check('for-you includes articles', forYouKinds.includes('article'), forYouKinds);
  check(
    'for-you kinds are reachable in the first five pages',
    ['post', 'reel', 'video', 'article'].every((k) => kindPages[k]),
    kindPages
  );
  check(
    'for-you states its real scoring formula',
    forYou.data.ranking.scoring.includes('engagement') && forYou.data.ranking.scoring.includes('freshness') && forYou.data.ranking.scoring.includes('relation'),
    forYou.data.ranking.scoring
  );
  check(
    'for-you reasons name a relationship or engagement driver',
    forYou.data.items.every((p) => ['own_post', 'close_friend_post', 'followed_author', 'popular', 'recent'].includes(p.reason.code)),
    forYou.data.items.map((p) => p.reason.code)
  );
  check(
    'for-you explains the arithmetic behind each score',
    forYou.data.items.every((p) => /score [\d.]+ = \(1 \+ [\d.]+ engagement\) × [\d.]+ freshness × [\d.]+ relation/.test(p.reason.detail)),
    forYou.data.items[0] && forYou.data.items[0].reason.detail
  );
  check(
    "a close friend's post is explained as such",
    forYou.data.items.some((p) => p.id === kPostId && p.reason.code === 'close_friend_post'),
    forYou.data.items.filter((p) => p.id === kPostId).map((p) => p.reason.code)
  );

  const forYouPage = await call('GET', '/feed/for-you?limit=1', { token: tokenA });
  check('for-you paginates', forYouPage.data.items.length === 1 && !!forYouPage.data.nextCursor, forYouPage.data);

  // A likes the tagged post, so explore has interests to work from.
  await call('POST', `/posts/${kPostId}/like`, { token: tokenA });
  const explore = await call('GET', '/explore', { token: tokenA });
  show('explore', explore, 320);
  check('explore returns 200', explore.status === 200, explore.data);
  check('explore works from liked tags', explore.data.basis === 'interests', explore.data.basis);
  check('explore reports the tags it used', explore.data.interestTags.includes('cairo'), explore.data.interestTags);
  check(
    'explore returns posts carrying those tags',
    explore.data.items.length > 0 && explore.data.items.every((p) => p.reason.code === 'interest_tag'),
    explore.data.items.map((p) => p.reason.code)
  );

  const trendingPublic = await call('GET', '/trending');
  show('trending (no auth)', trendingPublic, 300);
  check('trending is public', trendingPublic.status === 200, trendingPublic.data);
  check('trending lists the tag', trendingPublic.data.items.some((t) => t.tag === 'cairo'), trendingPublic.data.items);
  check('trending counts uses', trendingPublic.data.items.every((t) => t.uses >= 1), trendingPublic.data.items);
  const trendingFiltered = await call('GET', '/trending?category=travel', { token: tokenA });
  check('trending can be filtered by category', trendingFiltered.status === 200, trendingFiltered.data);
  const trendingBadHours = await call('GET', '/trending?hours=9999', { token: tokenA });
  check('trending rejects a silly window', trendingBadHours.status === 400, trendingBadHours.data);

  section('Lists');
  const listCreated = await call('POST', '/lists', { token: tokenA, body: { name: 'Cairo people', private: false } });
  show('create list', listCreated);
  check('list creation returns 201', listCreated.status === 201, listCreated.data);
  const listId = listCreated.data.list.id;
  const addMember = await call('POST', `/lists/${listId}/members/${userK.username}`, { token: tokenA });
  show('add list member', addMember, 300);
  check('adding a member returns 200', addMember.status === 200 && addMember.data.added === true, addMember.data);
  const listFeed = await call('GET', `/lists/${listId}/feed`, { token: tokenA });
  show('list feed', listFeed, 260);
  check('list feed returns 200', listFeed.status === 200, listFeed.data);
  check("list feed contains the member's post", listFeed.data.items.some((p) => p.id === kPostId), listFeed.data.items.map((p) => p.id));
  check('list feed explains why items are there', listFeed.data.items.every((p) => p.reason.code === 'list_member'), listFeed.data.items.map((p) => p.reason.code));

  const addByOther = await call('POST', `/lists/${listId}/members/${userL.username}`, { token: tokenL });
  check('only the owner can add members', addByOther.status === 403, addByOther.data);
  const privateList = await call('POST', '/lists', { token: tokenA, body: { name: 'Secret list', private: true } });
  const privateFeedOther = await call('GET', `/lists/${privateList.data.list.id}/feed`, { token: tokenL });
  check('a private list is refused to others', privateFeedOther.status === 403, privateFeedOther.data);
  const privateFeedOwner = await call('GET', `/lists/${privateList.data.list.id}/feed`, { token: tokenA });
  check('a private list opens for its owner', privateFeedOwner.status === 200, privateFeedOwner.data);
  const unknownList = await call('GET', '/lists/nope/feed', { token: tokenA });
  check('an unknown list returns 404', unknownList.status === 404, unknownList.data);

  section('Stories and notes');
  const story = await call('POST', '/stories', {
    token: tokenK,
    body: { content: 'Morning walk', mediaUrl: '/uploads/demo-reel.mp4', mediaType: 'image' },
  });
  show('create story', story);
  check('story creation returns 201', story.status === 201, story.data);
  const storyId = story.data.story.id;
  const closeStory = await call('POST', '/stories', { token: tokenK, body: { content: 'Only for close friends', closeFriendsOnly: true } });
  check('a close-friends story can be created', closeStory.status === 201 && closeStory.data.story.closeFriendsOnly === true, closeStory.data);
  const emptyStory = await call('POST', '/stories', { token: tokenK, body: {} });
  check('an empty story returns 400', emptyStory.status === 400, emptyStory.data);

  // Close-friends stories are gated by the AUTHOR's list, so K has to put A on it.
  const kAddsA = await call('POST', `/close-friends/${userA.username}`, { token: tokenK });
  check("the author can add someone to their own close friends", kAddsA.status === 200 && kAddsA.data.created === true, kAddsA.data);

  const storiesForA = await call('GET', '/stories', { token: tokenA });
  show("A's stories (follows K, and K put A on their close friends list)", storiesForA, 300);
  check('stories returns 200', storiesForA.status === 200, storiesForA.data);
  check('A sees the public story', storiesForA.data.items.some((s) => s.id === storyId), storiesForA.data.items.map((s) => s.content));
  check('A sees the close-friends story', storiesForA.data.items.some((s) => s.content === 'Only for close friends'), storiesForA.data.items.map((s) => s.content));

  const storiesForL = await call('GET', '/stories', { token: tokenL });
  show("L's stories (follows K, not a close friend)", storiesForL, 260);
  check('L sees the public story', storiesForL.data.items.some((s) => s.id === storyId), storiesForL.data.items.map((s) => s.content));
  check('L does not see the close-friends story', !storiesForL.data.items.some((s) => s.content === 'Only for close friends'), storiesForL.data.items.map((s) => s.content));

  const storyView = await call('POST', `/stories/${storyId}/view`, { token: tokenA });
  check('viewing a story returns 200', storyView.status === 200 && storyView.data.viewed === true, storyView.data);
  check('the view is counted', storyView.data.viewCount >= 1, storyView.data);
  const viewers = await call('GET', `/stories/${storyId}/viewers`, { token: tokenK });
  show('story viewers', viewers, 300);
  check('the author sees the viewers', viewers.status === 200 && viewers.data.items.some((u) => u.id === idA), viewers.data);
  const viewersByOther = await call('GET', `/stories/${storyId}/viewers`, { token: tokenL });
  check('a non-author cannot see viewers', viewersByOther.status === 403, viewersByOther.data);

  const note = await call('POST', '/notes', { token: tokenK, body: { text: 'shipping the spec routes today' } });
  show('create note', note);
  check('note creation returns 201', note.status === 201, note.data);
  const longNote = await call('POST', '/notes', { token: tokenK, body: { text: 'x'.repeat(80) } });
  check('a note over 60 characters returns 400', longNote.status === 400, longNote.data);
  const notesForA = await call('GET', '/notes', { token: tokenA });
  check("A sees a followed user's note", notesForA.data.items.some((n) => n.text === 'shipping the spec routes today'), notesForA.data.items);
  check('notes carry their author', notesForA.data.items.every((n) => n.author && n.author.username), notesForA.data.items);

  section('Hashtag search');
  const tagSearch = await call('GET', `/search?q=${encodeURIComponent('#Cairo')}`, { token: tokenA });
  show('search #Cairo', tagSearch, 300);
  check('hashtag search returns 200', tagSearch.status === 200, tagSearch.data);
  check('hashtag search reports its mode', tagSearch.data.engine === 'hashtag' && tagSearch.data.query.tag === 'cairo', tagSearch.data.query);
  check('hashtag search finds tagged posts', tagSearch.data.items.some((i) => i.post.id === kPostId), tagSearch.data.items.map((i) => i.post.id));
  check('hashtag hits report matchedField hashtag', tagSearch.data.items.every((i) => i.matchedField === 'hashtag'), tagSearch.data.items.map((i) => i.matchedField));
  const bareHash = await call('GET', `/search?q=${encodeURIComponent('#')}`, { token: tokenA });
  check('a bare # returns 400', bareHash.status === 400, bareHash.data);

  section('Blocking reaches the spec routes');
  await call('POST', `/users/${idK}/block`, { token: tokenA });
  const forYouBlocked = await call('GET', '/feed/for-you', { token: tokenA });
  check('a blocked author leaves the ranked feed', !forYouBlocked.data.items.some((p) => p.id === kPostId), forYouBlocked.data.items.map((p) => p.id));
  const listFeedBlocked = await call('GET', `/lists/${listId}/feed`, { token: tokenA });
  check('a blocked author leaves the list feed', !listFeedBlocked.data.items.some((p) => p.id === kPostId), listFeedBlocked.data.items.map((p) => p.id));
  const tagSearchBlocked = await call('GET', `/search?q=${encodeURIComponent('#Cairo')}`, { token: tokenA });
  check('a blocked author leaves hashtag search', !tagSearchBlocked.data.items.some((i) => i.post.id === kPostId), tagSearchBlocked.data.items.map((i) => i.post.id));
  await call('DELETE', `/users/${idK}/block`, { token: tokenA });

  /* ------------------------------------------------------- errors + logout */
  section('404 shape + POST /auth/logout');
  const corsCheck = await fetch(`${BASE}/health`, { headers: { Origin: 'https://orbis.example' } });
  log(`  CORS: access-control-allow-origin=${corsCheck.headers.get('access-control-allow-origin')}`);
  check('CORS header present', !!corsCheck.headers.get('access-control-allow-origin'), corsCheck.headers.get('access-control-allow-origin'));
  check('X-Request-Id echoed on responses', !!corsCheck.headers.get('x-request-id'), corsCheck.headers.get('x-request-id'));

  const unknown = await call('GET', '/nope', { token: tokenA });
  show('unknown route', unknown);
  check('unknown route returns 404', unknown.status === 404, unknown.data);
  check('error shape has code/message/requestId', !!(unknown.data && unknown.data.error && unknown.data.error.code && unknown.data.error.requestId), unknown.data);

  const logout = await call('POST', '/auth/logout', { token: tokenA, body: { refreshToken: refreshA } });
  show('logout', logout);
  check('logout returns 200', logout.status === 200, logout.data);

  const refreshAfterLogout = await call('POST', '/auth/refresh', { body: { refreshToken: refreshA } });
  show('refresh after logout', refreshAfterLogout);
  check('refresh after logout is rejected', refreshAfterLogout.status === 401, refreshAfterLogout.data);

  const logoutNoToken = await call('POST', '/auth/logout', { body: {} });
  check('logout without access token returns 401', logoutNoToken.status === 401, logoutNoToken.data);

  /* ------------------------------------------------------------ rate limit */
  section('Auth rate limiting');
  let sawLimit = false;
  let attempts = 0;
  for (let i = 0; i < 40 && !sawLimit; i += 1) {
    attempts += 1;
    const r = await call('POST', '/auth/login', { body: { identifier: userA.email, password: 'wrong-on-purpose' } });
    if (r.status === 429) {
      sawLimit = true;
      show(`429 after ${attempts} rapid logins`, r);
      check('rate limiter returns code RATE_LIMITED', r.data && r.data.error.code === 'RATE_LIMITED', r.data);
    }
  }
  check('auth rate limiter kicks in', sawLimit, `no 429 after ${attempts} attempts`);

  /* ------------------------------------------------------------------ done */
  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    log(`Failed checks: ${failures.join(' | ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('e2e crashed:', err);
  process.exit(2);
});
