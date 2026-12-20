#!/usr/bin/env node
'use strict';

/**
 * The auditor's probe, kept as a test.
 *
 * Each section enumerates the routes that can return someone else's content and
 * asserts the rule on all of them, rather than testing one route and trusting the
 * rest. That is the shape that catches the next route somebody adds without the
 * rule.
 *
 *   node test/security.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;
const failures = [];

const log = (line = '') => process.stdout.write(`${line}\n`);
const trim = (value, max = 260) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}...` : String(text);
};
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    log(`  FAIL  ${name}${detail !== undefined ? ` -> ${trim(detail)}` : ''}`);
  }
}
const section = (name) => log(`\n### ${name}`);

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function main() {
  // Stub model provider, so the assistant's context can be read directly.
  const captured = [];
  const stub = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        captured.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        captured.push(null);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'stub', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    });
  });
  const stubPort = await listen(stub);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-sec-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'sec.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'security-test-secret-0123456789abcdef01';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = `http://127.0.0.1:${stubPort}/v1`;
  process.env.AI_MODEL = 'stub';
  process.env.AUTH_RATE_LIMIT_MAX = '2000';
  process.env.API_RATE_LIMIT_MAX = '20000';

  const app = require('../src/app');
  const server = http.createServer(app);
  const port = await listen(server);
  const BASE = `http://127.0.0.1:${port}`;

  async function call(method, urlPath, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${BASE}${urlPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (err) {
      data = text;
    }
    return { status: res.status, data };
  }

  const stamp = Date.now().toString(36);
  async function register(name) {
    const res = await call('POST', '/auth/register', {
      body: { email: `${name}.${stamp}@orbis.test`, username: `${name}_${stamp}`, password: 'Str0ngPassw0rd!', displayName: name },
    });
    if (res.status !== 201) throw new Error(`register ${name}: ${trim(res.data)}`);
    return { token: res.data.accessToken, refreshToken: res.data.refreshToken, id: res.data.user.id, username: res.data.user.username, password: 'Str0ngPassw0rd!' };
  }

  const A = await register('amira');
  const B = await register('bassem');
  const C = await register('camila');
  const E = await register('eslam'); // a viewer with no relationship: the control

  // ---------------------------------------------------------------------------
  section('1. A private group post is invisible on every read route');
  const group = await call('POST', '/groups', { token: A.token, body: { name: `Private ${stamp}`, private: true } });
  const groupId = group.data.group.id;
  const secretPost = await call('POST', `/groups/${groupId}/posts`, { token: A.token, body: { content: `PRIVATESECRET ${stamp} #privatetag` } });
  const secretId = secretPost.data.post.id;
  check('the owner can read their own private post', (await call('GET', `/posts/${secretId}`, { token: A.token })).status === 200);

  const nonMemberReads = [
    ['GET /posts/:id', () => call('GET', `/posts/${secretId}`, { token: C.token })],
    ['GET /feed?scope=global', () => call('GET', '/feed?scope=global&limit=50', { token: C.token })],
    ['GET /feed?scope=following', () => call('GET', '/feed?scope=following&limit=50', { token: C.token })],
    ['GET /feed/following', () => call('GET', '/feed/following?limit=50', { token: C.token })],
    ['GET /feed/for-you', () => call('GET', '/feed/for-you?limit=50', { token: C.token })],
    ['GET /explore', () => call('GET', '/explore?limit=50', { token: C.token })],
    ['GET /reels', () => call('GET', '/reels?limit=50', { token: C.token })],
    ['GET /watch', () => call('GET', '/watch?limit=50', { token: C.token })],
    ['GET /users/:id/posts', () => call('GET', `/users/${A.id}/posts?limit=50`, { token: C.token })],
    ['GET /search', () => call('GET', `/search?q=PRIVATESECRET`, { token: C.token })],
    ['GET /me/bookmarks', () => call('GET', '/me/bookmarks?limit=50', { token: C.token })],
  ];

  for (const [name, fn] of nonMemberReads) {
    const res = await fn();
    // Compare against the results only: a search response echoes the query back,
    // so a whole-body substring check would flag the caller's own search term.
    const body = JSON.stringify((res.data && res.data.items) || res.data || {});
    const leaks = body.includes('PRIVATESECRET');
    check(`${name} does not leak the private post`, !leaks && (res.status === 200 || res.status === 404), res.data);
  }

  const trending = await call('GET', '/trending?hours=720', { token: C.token });
  check('GET /trending does not publish a tag from a private group', !JSON.stringify(trending.data).includes('privatetag'), trending.data);
  check('trending says its counts are viewer-scoped when signed in', trending.data.scope === 'viewer', trending.data.scope);
  const trendingAnon = await call('GET', '/trending?hours=720');
  check('trending says its counts are public when signed out', trendingAnon.data.scope === 'public', trendingAnon.data.scope);

  const writeAttempts = [
    ['POST /posts/:id/like', () => call('POST', `/posts/${secretId}/like`, { token: C.token })],
    ['DELETE /posts/:id/like', () => call('DELETE', `/posts/${secretId}/like`, { token: C.token })],
    ['POST /posts/:id/repost', () => call('POST', `/posts/${secretId}/repost`, { token: C.token })],
    ['POST /posts/:id/bookmark', () => call('POST', `/posts/${secretId}/bookmark`, { token: C.token })],
    ['POST /posts/:id/comments', () => call('POST', `/posts/${secretId}/comments`, { token: C.token, body: { content: 'intruding' } })],
    ['POST /posts with quoteOf', () => call('POST', '/posts', { token: C.token, body: { content: 'quoting', quoteOf: secretId } })],
    ['POST /posts with parentId', () => call('POST', '/posts', { token: C.token, body: { content: 'replying', parentId: secretId } })],
  ];
  for (const [name, fn] of writeAttempts) {
    const res = await fn();
    check(`${name} on a hidden post is refused`, res.status === 404, res.data);
  }

  section('2. The assistant context carries nothing the caller cannot open');
  captured.length = 0;
  const chat = await call('POST', '/ai/chat', { token: C.token, body: { message: 'what is new', context: 'feed' } });
  check('the assistant answers', chat.status === 200, chat.data);
  const sent = JSON.stringify(captured[0] || {});
  check('the private post never reaches the model', !sent.includes('PRIVATESECRET'), sent.slice(0, 400));

  section('3. A block is absolute on every route that returns another user content');
  const publicPost = await call('POST', '/posts', { token: A.token, body: { content: `PUBLICPOST ${stamp}` } });
  const publicId = publicPost.data.post.id;
  await call('POST', `/posts/${publicId}/comments`, { token: B.token, body: { content: `reply by bassem ${stamp}` } });
  await call('POST', '/stories', { token: A.token, body: { content: `story ${stamp}` } });
  const event = await call('POST', '/events', { token: A.token, body: { title: `Event ${stamp}`, eventTime: '2027-05-01T10:00:00Z' } });
  await call('POST', `/events/${event.data.event.id}/rsvp`, { token: B.token, body: { status: 'going' } });
  const listing = await call('POST', '/listings', { token: A.token, body: { title: `Listing ${stamp}`, price: 100 } });
  const productForBlock = await call('POST', '/products', { token: A.token, body: { name: `Product ${stamp}`, price: 75, stock: 3 } });
  const live = await call('POST', '/lives', { token: A.token, body: { title: `Live ${stamp}` } });
  await call('POST', `/posts/${publicId}/bookmark`, { token: C.token });

  // A and E follow each other, so the followers/following lists have content and
  // the control direction is a real assertion rather than an empty array.
  await call('POST', `/users/${E.id}/follow`, { token: A.token });
  await call('POST', `/users/${A.id}/follow`, { token: E.token });

  const block = await call('POST', `/users/${A.id}/block`, { token: C.token });
  check('C blocks A', block.status === 200, block.data);

  // Assert the refusal, not the absence of a marker word. A whole event object
  // contains no marker, so a substring check passed while the route leaked. And
  // assert the same route still works for a normal viewer, so a filter that hides
  // everything cannot pass either.
  // Detail routes must refuse outright. List routes filter instead of refusing,
  // so for those the assertion is "200 and none of the blocked author's content",
  // which is the shape that would have caught the leaks this probe was written
  // for.
  const detailCases = [
    ['GET /users/:id/posts', (t) => call('GET', `/users/${A.id}/posts?limit=50`, { token: t })],
    ['GET /events/:id', (t) => call('GET', `/events/${event.data.event.id}`, { token: t })],
    ['GET /events/:id/attendees', (t) => call('GET', `/events/${event.data.event.id}/attendees?status=going`, { token: t })],
    ['GET /listings/:id', (t) => call('GET', `/listings/${listing.data.listing.id}`, { token: t })],
    ['GET /products/:id', (t) => call('GET', `/products/${productForBlock.data.product.id}`, { token: t })],
    ['GET /lives/:id', (t) => call('GET', `/lives/${live.data.live.id}`, { token: t })],
    ['GET /lives/:id/comments', (t) => call('GET', `/lives/${live.data.live.id}/comments`, { token: t })],
    ['GET /posts/:id (replies)', (t) => call('GET', `/posts/${publicId}`, { token: t })],
    ['GET /users/:id/followers', (t) => call('GET', `/users/${A.id}/followers`, { token: t })],
    ['GET /users/:id/following', (t) => call('GET', `/users/${A.id}/following`, { token: t })],
  ];

  for (const [name, fn] of detailCases) {
    const blocked = await fn(C.token);
    check(`${name} answers a blocked viewer with 404`, blocked.status === 404, blocked.data);
    const control = await fn(E.token);
    check(`${name} still answers a normal viewer`, control.status === 200, control.data);
  }

  const listCases = [
    ['GET /listings?seller=', (t) => call('GET', `/listings?seller=${A.id}`, { token: t }), A.id],
    ['GET /feed?scope=global', (t) => call('GET', '/feed?scope=global&limit=50', { token: t }), 'PUBLICPOST'],
    ['GET /search', (t) => call('GET', `/search?q=PUBLICPOST%20${stamp}`, { token: t }), 'PUBLICPOST'],
  ];

  const resultsOf = (data) => JSON.stringify((data && data.items) || data || {});
  for (const [name, fn, marker] of listCases) {
    const blocked = await fn(C.token);
    check(`${name} shows a blocked viewer nothing of the author`, blocked.status === 200 && !resultsOf(blocked.data).includes(marker), blocked.data);
    const control = await fn(E.token);
    check(`${name} still answers a normal viewer`, control.status === 200 && resultsOf(control.data).includes(marker), control.data);
  }

  // Bookmarks are the viewer's own list: the blocked author's post must not be in
  // it, and must be there again once the block is lifted.
  const blockedBookmarks = await call('GET', '/me/bookmarks?limit=50', { token: C.token });
  check(
    "a blocked author's post is not in my bookmarks",
    blockedBookmarks.status === 200 && !JSON.stringify(blockedBookmarks.data.items).includes('PUBLICPOST'),
    blockedBookmarks.data
  );

  await call('DELETE', `/users/${A.id}/block`, { token: C.token });
  const unblockedBookmarks = await call('GET', '/me/bookmarks?limit=50', { token: C.token });
  check(
    'the bookmarked post returns once the block is lifted',
    JSON.stringify(unblockedBookmarks.data.items).includes('PUBLICPOST'),
    unblockedBookmarks.data
  );

  section('4. A quote never carries a post the caller cannot read');
  // B shares with friends only; A is B's friend, C is not. A quotes B's post.
  // A's quote is public, so C can read the quote and must not receive B's text.
  await call('PATCH', '/users/me/settings', { token: B.token, body: { postVisibility: 'friends' } });
  const friendsOnly = await call('POST', '/posts', { token: B.token, body: { content: `FRIENDSONLY ${stamp}` } });
  const request = await call('POST', '/friends/requests', { token: A.token, body: { username: B.username } });
  const requestId = request.data.friendRequest ? request.data.friendRequest.id : (request.data.request && request.data.request.id);
  const accept = await call('POST', `/friends/requests/${requestId}/accept`, { token: B.token });
  check('A and B are friends', accept.status === 200, accept.data);
  const quote = await call('POST', '/posts', { token: A.token, body: { content: `quoting a friend ${stamp}`, quoteOf: friendsOnly.data.post.id } });
  check('A can quote a post A can read', quote.status === 201, quote.data);
  const quoteRead = await call('GET', `/posts/${quote.data.post.id}`, { token: C.token });
  check('the quote itself is readable by a stranger', quoteRead.status === 200, quoteRead.data);
  check('the quoted friends-only body is not', !JSON.stringify(quoteRead.data).includes('FRIENDSONLY'), quoteRead.data);

  section('4b. A container decides its own visibility, not the owner\'s personal setting');
  // F is friends-only. A post on F's page and a post in F's public group must
  // stay visible; a post on F's personal profile must not.
  const F = await register('fouad');
  await call('PATCH', '/users/me/settings', { token: F.token, body: { postVisibility: 'friends' } });
  const personal = await call('POST', '/posts', { token: F.token, body: { content: `PERSONAL ${stamp}` } });
  const page = await call('POST', '/pages', { token: F.token, body: { name: `Fouad Bakery ${stamp}` } });
  const pagePost = await call('POST', `/pages/${page.data.page.id}/posts`, { token: F.token, body: { content: `PAGEPOST ${stamp}` } });
  const fGroup = await call('POST', '/groups', { token: F.token, body: { name: `Fouad Group ${stamp}` } });
  const groupPost = await call('POST', `/groups/${fGroup.data.group.id}/posts`, { token: F.token, body: { content: `GROUPPOST ${stamp}` } });

  check('a personal post of a friends-only account stays hidden', (await call('GET', `/posts/${personal.data.post.id}`, { token: C.token })).status === 404);
  check('a page post stays visible when the owner is friends-only', (await call('GET', `/posts/${pagePost.data.post.id}`, { token: C.token })).status === 200);
  check('a public group post stays visible when the author is friends-only', (await call('GET', `/posts/${groupPost.data.post.id}`, { token: C.token })).status === 200);

  section('4c. A personal block does not reach a page');
  const bizPage = await call('POST', '/pages', { token: E.token, body: { name: `Bakery ${stamp}`, category: 'bakery' } });
  const bizPost = await call('POST', `/pages/${bizPage.data.page.id}/posts`, { token: E.token, body: { content: `PAGECONTENT ${stamp}` } });
  await call('POST', `/users/${E.id}/block`, { token: C.token });
  const pageStillReadable = await call('GET', `/pages/${bizPage.data.page.id}`, { token: C.token });
  check('a blocked viewer still sees the page', pageStillReadable.status === 200, pageStillReadable.data);
  const pageFeedStillReadable = await call('GET', `/pages/${bizPage.data.page.id}/posts`, { token: C.token });
  check('a blocked viewer still sees the page feed', pageFeedStillReadable.status === 200 && pageFeedStillReadable.data.items.length === 1, pageFeedStillReadable.data);
  const pagePostStillReadable = await call('GET', `/posts/${bizPost.data.post.id}`, { token: C.token });
  check("a blocked viewer can still open the page's post", pagePostStillReadable.status === 200, pagePostStillReadable.data);
  await call('DELETE', `/users/${E.id}/block`, { token: C.token });

  section('4d. A wider container warns the author before publishing');
  const H = await register('hany');
  await call('PATCH', '/users/me/settings', { token: H.token, body: { postVisibility: 'friends' } });
  const hGroup = await call('POST', '/groups', { token: H.token, body: { name: `Public ${stamp}` } });
  const preflight = await call('GET', `/posts/audience?groupId=${hGroup.data.group.id}`, { token: H.token });
  check('the preflight names the audience', preflight.data.audience.audience === 'public_group', preflight.data.audience);
  check('the preflight warns a friends-only author', typeof preflight.data.audience.warning === 'string' && preflight.data.audience.warning.includes('visible to everyone'), preflight.data.audience);
  const warned = await call('POST', `/groups/${hGroup.data.group.id}/posts`, { token: H.token, body: { content: 'into a public group' } });
  check('the create response carries the warning too', warned.data.audience && warned.data.audience.warning, warned.data.audience);
  const ownPreflight = await call('GET', '/posts/audience', { token: H.token });
  check('a personal post preflight names the friends audience with no warning', ownPreflight.data.audience.audience === 'friends' && ownPreflight.data.audience.warning === null, ownPreflight.data.audience);

  section('5. Story views enforce follow and close-friends');
  const story = await call('POST', '/stories', { token: A.token, body: { content: `story2 ${stamp}` } });
  const storyId = story.data.story ? story.data.story.id : story.data.id;
  const strangerView = await call('POST', `/stories/${storyId}/view`, { token: C.token });
  check('a stranger cannot record a view', strangerView.status === 404, strangerView.data);
  await call('POST', `/users/${A.id}/follow`, { token: C.token });
  const followerView = await call('POST', `/stories/${storyId}/view`, { token: C.token });
  check('a follower can record a view', followerView.status === 200, followerView.data);
  const closeStory = await call('POST', '/stories', { token: A.token, body: { content: `close ${stamp}`, closeFriendsOnly: true } });
  const closeId = closeStory.data.story ? closeStory.data.story.id : closeStory.data.id;
  const closeView = await call('POST', `/stories/${closeId}/view`, { token: C.token });
  check('a follower who is not a close friend cannot view a close story', closeView.status === 404, closeView.data);
  // The other direction: a close friend who does NOT follow must still get in,
  // so an over-strict rule cannot pass this section.
  const G = await register('gamal');
  const addClose = await call("POST", `/close-friends/${G.username}`, { token: A.token });
  check('A adds G as a close friend', addClose.status === 200 || addClose.status === 201, addClose.data);
  const closeByFriend = await call('POST', `/stories/${closeId}/view`, { token: G.token });
  check('a close friend who does not follow can still view the close story', closeByFriend.status === 200, closeByFriend.data);

  section('6. Notification types say what happened');
  const notifTypes = async (token) => {
    const res = await call('GET', '/notifications?limit=50', { token });
    return (res.data.items || []).map((n) => n.type);
  };
  await call('POST', `/posts/${publicId}/repost`, { token: C.token });
  const aTypes = await notifTypes(A.token);
  check('a repost notifies as repost, not like', aTypes.includes('repost') && !aTypes.includes('like'), aTypes);

  section('7. Account deletion is real, re-authenticated, and confirmed');
  const D = await register('dalia');
  const post = await call('POST', '/posts', { token: D.token, body: { content: `to be deleted ${stamp}` } });
  await call('POST', '/stories', { token: D.token, body: { content: 'story to delete' } });

  const wrong = await call('DELETE', '/me', { token: D.token, body: { password: 'not-the-password' } });
  check('deletion with the wrong password is refused', wrong.status === 401 && wrong.data.error.code === 'WRONG_PASSWORD', wrong.data);
  const stillThere = await call('GET', '/auth/me', { token: D.token });
  check('a refused deletion leaves the account working', stillThere.status === 200, stillThere.data);

  const noPassword = await call('DELETE', '/me', { token: D.token, body: {} });
  check('deletion without a password is refused', noPassword.status === 400, noPassword.data);

  // Give D content that is not only their own, so the impact numbers mean something.
  const dGroup = await call('POST', '/groups', { token: D.token, body: { name: `D group ${stamp}` } });
  await call('POST', `/groups/${dGroup.data.group.id}/join`, { token: B.token });
  await call('POST', `/groups/${dGroup.data.group.id}/posts`, { token: B.token, body: { content: `bassem wrote this in dalia's group ${stamp}` } });
  const dPage = await call('POST', '/pages', { token: D.token, body: { name: `D page ${stamp}` } });
  await call('POST', `/pages/${dPage.data.page.id}/posts`, { token: D.token, body: { content: 'a page post' } });
  const dEvent = await call('POST', '/events', { token: D.token, body: { title: `D event ${stamp}`, eventTime: '2027-06-01T10:00:00Z' } });
  await call('POST', `/events/${dEvent.data.event.id}/rsvp`, { token: B.token, body: { status: 'going' } });

  const impact = await call('GET', '/me/impact', { token: D.token });
  check('GET /me/impact answers', impact.status === 200, impact.data);
  check('impact counts the group posts others wrote', impact.data.impact.groupPostsDeleted === 1, impact.data.impact);
  check('impact counts the page posts', impact.data.impact.pagePostsDeleted === 1, impact.data.impact);
  check("impact counts other people's RSVPs", impact.data.impact.rsvpsDeleted === 1, impact.data.impact);
  check('impact carries a sentence the client can show', String(impact.data.warning).includes('written by other members'), impact.data.warning);

  const deleted = await call('DELETE', '/me', { token: D.token, body: { password: D.password } });
  check('deletion succeeds with the password', deleted.status === 200 && deleted.data.deleted === true, deleted.data);
  check('the response reports what was removed', deleted.data.removed && deleted.data.removed.posts >= 1, deleted.data.removed);
  check(
    'the delete reports the same cascades the impact promised',
    deleted.data.removed.groupPostsDeleted === impact.data.impact.groupPostsDeleted &&
      deleted.data.removed.pagePostsDeleted === impact.data.impact.pagePostsDeleted &&
      deleted.data.removed.rsvpsDeleted === impact.data.impact.rsvpsDeleted,
    { after: deleted.data.removed, before: impact.data.impact }
  );
  check('the response says it cannot be undone', String(deleted.data.note).includes('cannot be undone'), deleted.data.note);

  const afterDelete = await call('GET', '/auth/me', { token: D.token });
  check('the access token no longer works', afterDelete.status === 401, afterDelete.data);
  const refreshAfter = await call('POST', '/auth/refresh', { body: { refreshToken: D.refreshToken } });
  check('the refresh token family is revoked', refreshAfter.status === 401, refreshAfter.data);
  const loginAfter = await call('POST', '/auth/login', { body: { email: `dalia.${stamp}@orbis.test`, password: D.password } });
  check('the account cannot log in again', loginAfter.status === 401, loginAfter.data);
  const postGone = await call('GET', `/posts/${post.data.post.id}`, { token: A.token });
  check("the deleted user's post is gone", postGone.status === 404, postGone.data);

  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => stub.close(resolve));

  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    log(`FAILED: ${failures.join('; ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  log(`ERROR: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
