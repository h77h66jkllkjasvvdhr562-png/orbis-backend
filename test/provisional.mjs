#!/usr/bin/env node
'use strict';

/**
 * Proof for the the channels, guides, places and dating batch (PROVISIONAL).
 *
 * Every mounted route is exercised, and every route that can hide a room is
 * checked twice: once as a viewer who must be refused (404, not 403, so the
 * refusal does not confirm the room exists) and once as a control viewer who must
 * get 200. The control case is the one that catches a rule that refuses too much.
 *
 *   node test/spaces.mjs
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

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
    log(`  FAIL  ${name}${detail !== undefined ? ` -> ${String(text).slice(0, 260)}` : ''}`);
  }
}

function section(name) {
  log(`\n### ${name}`);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-prov-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'provisional.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'prov-test-secret-0123456789abcdef0123';
  process.env.AUTH_RATE_LIMIT_MAX = '1000';
  process.env.API_RATE_LIMIT_MAX = '20000';

  const app = require('../src/app');
  const server = http.createServer(app);
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  const BASE = `http://127.0.0.1:${port}`;

  async function call(method, urlPath, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${urlPath}`, { method, headers, body: payload });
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
      body: {
        email: `${name}.${stamp}@orbis.test`,
        username: `${name}_${stamp}`,
        password: 'Str0ngPassw0rd!',
        displayName: `${name} Tester`,
      },
    });
    if (res.status !== 201) throw new Error(`register ${name}: ${JSON.stringify(res.data)}`);
    return { token: res.data.accessToken, id: res.data.user.id, username: res.data.user.username };
  }

  section('setup');
  const A = await register('amal');
  const B = await register('basel');
  const C = await register('carmen');
  check('three accounts registered', Boolean(A.token && B.token && C.token));

  // ---------------------------------------------------------------- channels
  section('CHANNELS');
  const chGates = [
    ['POST', '/channels'],
    ['PATCH', '/channels/x'],
    ['DELETE', '/channels/x'],
    ['POST', '/channels/x/subscribe'],
    ['POST', '/channels/x/unsubscribe'],
    ['POST', '/channels/x/updates'],
  ];
  for (const [method, urlPath] of chGates) {
    const res = await call(method, urlPath, { body: { name: 'x', text: 'y' } });
    check(`${method} ${urlPath} without a token is 401`, res.status === 401, res.data);
  }

  const ch = await call('POST', '/channels', { token: A.token, body: { name: `Orbis News ${stamp}` } });
  check('POST /channels creates one', ch.status === 201, ch.data);
  const channelId = ch.data.channel.id;
  check('the creator owns it and has 0 subscribers', ch.data.channel.ownerId === A.id && ch.data.channel.subscriberCount === 0, ch.data.channel);

  const chList = await call('GET', '/channels', { token: B.token });
  check('GET /channels lists it for a non-subscriber', chList.data.items.some((c) => c.id === channelId), chList.data);
  check('subscribed is false before subscribing', chList.data.items.find((c) => c.id === channelId).subscribed === false);

  const sub = await call('POST', `/channels/${channelId}/subscribe`, { token: B.token });
  check('subscribing works', sub.status === 200 && sub.data.subscribed === true && sub.data.subscriberCount === 1, sub.data);
  const subAgain = await call('POST', `/channels/${channelId}/subscribe`, { token: B.token });
  check('subscribing twice is idempotent', subAgain.data.subscriberCount === 1, subAgain.data);
  const unsub = await call('POST', `/channels/${channelId}/unsubscribe`, { token: B.token });
  check('unsubscribing works', unsub.data.subscribed === false && unsub.data.subscriberCount === 0, unsub.data);
  await call('POST', `/channels/${channelId}/subscribe`, { token: B.token });

  const notOwnerUpdate = await call('POST', `/channels/${channelId}/updates`, { token: B.token, body: { text: 'I am not the owner' } });
  check('a subscriber cannot post an update', notOwnerUpdate.status === 403, notOwnerUpdate.data);
  const update = await call('POST', `/channels/${channelId}/updates`, { token: A.token, body: { text: 'First update from the owner' } });
  check('the owner posts an update', update.status === 201, update.data);
  const updates = await call('GET', `/channels/${channelId}/updates`, { token: B.token });
  check('subscribers read the updates', updates.status === 200 && updates.data.items.length === 1, updates.data);
  const emptyUpdate = await call('POST', `/channels/${channelId}/updates`, { token: A.token, body: { text: '   ' } });
  check('an empty update is 400', emptyUpdate.status === 400, emptyUpdate.data);

  const chBlock = await call('POST', `/users/${B.id}/block`, { token: A.token });
  check('the owner blocks the subscriber', chBlock.status === 200 || chBlock.status === 201, chBlock.data);
  const chRefused = await call('GET', `/channels/${channelId}`, { token: B.token });
  check('GET /channels/:id is 404 for the blocked viewer', chRefused.status === 404, chRefused.data);
  const chControl = await call('GET', `/channels/${channelId}`, { token: C.token });
  check('GET /channels/:id is 200 for a control viewer', chControl.status === 200, chControl.data);
  const chRefusedUpdates = await call('GET', `/channels/${channelId}/updates`, { token: B.token });
  check('GET /channels/:id/updates is 404 for the blocked viewer', chRefusedUpdates.status === 404, chRefusedUpdates.data);
  const chControlUpdates = await call('GET', `/channels/${channelId}/updates`, { token: C.token });
  check('GET /channels/:id/updates is 200 for a control viewer', chControlUpdates.status === 200, chControlUpdates.data);

  // ---------------------------------------------------------------- guides
  section('GUIDES');
  const guide = await call('POST', '/guides', { token: A.token, body: { title: `Cairo in a day ${stamp}` } });
  check('POST /guides creates one', guide.status === 201, guide.data);
  const guideId = guide.data.guide.id;

  const post = await call('POST', '/posts', { token: A.token, body: { content: 'A post worth putting in a guide' } });
  check('a post exists to add', post.status === 201, post.data);
  const postId = post.data.post.id;

  const notOwnerAdd = await call('POST', `/guides/${guideId}/items`, { token: B.token, body: { postId } });
  check('a non-owner cannot add to the guide', notOwnerAdd.status === 403, notOwnerAdd.data);
  const add = await call('POST', `/guides/${guideId}/items`, { token: A.token, body: { postId } });
  check('the owner adds a post', add.status === 201 && add.data.itemCount === 1, add.data);
  const addAgain = await call('POST', `/guides/${guideId}/items`, { token: A.token, body: { postId } });
  check('adding the same post twice does not duplicate it', addAgain.data.itemCount === 1, addAgain.data);
  const addMissing = await call('POST', `/guides/${guideId}/items`, { token: A.token, body: { postId: 'nope' } });
  check('adding an unknown post is 404', addMissing.status === 404, addMissing.data);

  const guideRead = await call('GET', `/guides/${guideId}`, { token: C.token });
  check('a control viewer reads the guide with its post', guideRead.status === 200 && guideRead.data.items.length === 1, guideRead.data);
  check('the guide count matches', guideRead.data.guide.itemCount === 1, guideRead.data.guide);

  const guideBlock = await call('POST', `/users/${B.id}/block`, { token: A.token });
  check('the owner blocks the second account', guideBlock.status === 200 || guideBlock.status === 201, guideBlock.data);
  const guideRefused = await call('GET', `/guides/${guideId}`, { token: B.token });
  check('GET /guides/:id is 404 for the blocked viewer', guideRefused.status === 404, guideRefused.data);
  const guideControl = await call('GET', `/guides/${guideId}`, { token: C.token });
  check('GET /guides/:id is 200 for a control viewer', guideControl.status === 200, guideControl.data);

  // A guide must not be able to hold a post its owner cannot read: itemCount
  // saying one while items says none leaks that a hidden post exists.
  await call('PATCH', '/users/me/settings', { token: C.token, body: { postVisibility: 'friends' } });
  const hidden = await call('POST', '/posts', { token: C.token, body: { content: 'Friends only, not for A' } });
  check('a friends-only post exists', hidden.status === 201, hidden.data);
  const addHidden = await call('POST', `/guides/${guideId}/items`, { token: A.token, body: { postId: hidden.data.post.id } });
  check('a guide refuses a post its owner cannot read', addHidden.status === 404, addHidden.data);

  const removeItem = await call('DELETE', `/guides/${guideId}/items/${postId}`, { token: A.token });
  check('the owner removes the post from the guide', removeItem.status === 200 && removeItem.data.itemCount === 0, removeItem.data);
  const removeAgain = await call('DELETE', `/guides/${guideId}/items/${postId}`, { token: A.token });
  check('removing it again is 404', removeAgain.status === 404, removeAgain.data);
  const guideDelete = await call('DELETE', `/guides/${guideId}`, { token: A.token });
  check('the owner deletes the guide without touching the post', guideDelete.status === 200 && guideDelete.data.postsDeleted === 0, guideDelete.data);
  const postStillThere = await call('GET', `/posts/${postId}`, { token: A.token });
  check('the post survives the guide', postStillThere.status === 200, postStillThere.data);

  // ---------------------------------------------------------------- places
  section('PLACES');
  const place = await call('POST', '/places', { token: A.token, body: { name: `Nile Cafe ${stamp}`, category: 'cafe', lat: 30.0444, lng: 31.2357 } });
  check('POST /places creates one', place.status === 201, place.data);
  const placeId = place.data.place.id;
  const badPlace = await call('POST', '/places', { token: A.token, body: { name: 'Nowhere', lat: 200, lng: 0 } });
  check('an impossible latitude is 400', badPlace.status === 400, badPlace.data);

  const near = await call('GET', '/places?near=30.0444,31.2357&radiusM=500&limit=50');
  check('GET /places?near= returns it with a distance', near.status === 200 && near.data.items.some((p) => p.id === placeId && typeof p.distanceM === 'number'), near.data);
  const far = await call('GET', '/places?near=31.2001,29.9187&radiusM=500&limit=50');
  check('a place outside the radius is not returned', !far.data.items.some((p) => p.id === placeId), far.data);
  const byCategory = await call('GET', '/places?category=cafe&limit=50');
  check('category filters', byCategory.data.items.some((p) => p.id === placeId), byCategory.data);
  const badCategory = await call('GET', '/places?category=nonsense');
  check('an unknown category is 400', badCategory.status === 400, badCategory.data);

  const placeRead = await call('GET', `/places/${placeId}`);
  check('GET /places/:id works without a token', placeRead.status === 200, placeRead.data);
  const placeEditOther = await call('PATCH', `/places/${placeId}`, { token: B.token, body: { name: 'Mine now' } });
  check('a non-creator cannot edit the place', placeEditOther.status === 403, placeEditOther.data);
  const placeEdit = await call('PATCH', `/places/${placeId}`, { token: A.token, body: { name: `Nile Cafe and Grill ${stamp}` } });
  check('the creator edits it', placeEdit.status === 200 && placeEdit.data.place.name.includes('Grill'), placeEdit.data);
  const placeDeleteOther = await call('DELETE', `/places/${placeId}`, { token: B.token });
  check('a non-creator cannot delete the place', placeDeleteOther.status === 403, placeDeleteOther.data);
  const placeDelete = await call('DELETE', `/places/${placeId}`, { token: A.token });
  check('the creator deletes it', placeDelete.status === 200 && placeDelete.data.deleted === true, placeDelete.data);
  const placeGone = await call('GET', `/places/${placeId}`);
  check('the deleted place is 404', placeGone.status === 404, placeGone.data);

  // ---------------------------------------------------------------- dating
  section('DATING');
  const profile = await call('GET', '/dating/profile', { token: A.token });
  check('GET /dating/profile starts empty', profile.status === 200 && profile.data.profile.lookingFor === '', profile.data);
  const setProfile = await call('PATCH', '/dating/profile', { token: A.token, body: { lookingFor: 'any' } });
  check('PATCH /dating/profile sets a preference', setProfile.status === 200 && setProfile.data.profile.lookingFor === 'any', setProfile.data);
  const badProfile = await call('PATCH', '/dating/profile', { token: A.token, body: { lookingFor: 'everyone' } });
  check('an unknown preference is 400', badProfile.status === 400, badProfile.data);
  await call('PATCH', '/dating/profile', { token: C.token, body: { lookingFor: 'any' } });

  const candidates = await call('GET', '/dating/candidates', { token: A.token });
  check('candidates exclude the viewer', !candidates.data.items.some((u) => u.id === A.id), candidates.data);
  check('candidates include someone who is looking', candidates.data.items.some((u) => u.id === C.id), candidates.data);
  check('candidates exclude someone with no preference', !candidates.data.items.some((u) => u.id === B.id), candidates.data);

  const like = await call('POST', `/dating/likes/${C.id}`, { token: A.token });
  check('a one-way like is not a match', like.status === 201 && like.data.matched === false, like.data);
  const afterLike = await call('GET', '/dating/candidates', { token: A.token });
  check('someone you liked drops out of candidates', !afterLike.data.items.some((u) => u.id === C.id), afterLike.data);

  const likesA = await call('GET', '/dating/likes', { token: A.token });
  check('likes lists who you liked and counts who liked you', likesA.data.liked.some((u) => u.id === C.id) && likesA.data.likedYou === 0, likesA.data);

  const mutual = await call('POST', `/dating/likes/${A.id}`, { token: C.token });
  check('a mutual like is a match', mutual.status === 200 && mutual.data.matched === true, mutual.data);
  const matches = await call('GET', '/dating/matches', { token: A.token });
  check('the match appears for both sides', matches.data.items.some((u) => u.id === C.id), matches.data);
  const matchesC = await call('GET', '/dating/matches', { token: C.token });
  check('and for the other side too', matchesC.data.items.some((u) => u.id === A.id), matchesC.data);

  const selfLike = await call('POST', `/dating/likes/${A.id}`, { token: A.token });
  check('liking yourself is 400', selfLike.status === 400, selfLike.data);
  const withdrawByHandle = await call('DELETE', `/dating/likes/${C.username}`, { token: A.token });
  check('a like can be withdrawn by username, not only by id', withdrawByHandle.status === 200 && withdrawByHandle.data.removed === true && withdrawByHandle.data.userId === C.id, withdrawByHandle.data);
  await call('POST', `/dating/likes/${C.id}`, { token: A.token });
  const withdraw = await call('DELETE', `/dating/likes/${C.id}`, { token: A.token });
  check('withdrawing the like works', withdraw.status === 200 && withdraw.data.removed === true, withdraw.data);
  const matchesAfter = await call('GET', '/dating/matches', { token: A.token });
  check('the match is gone after withdrawing', !matchesAfter.data.items.some((u) => u.id === C.id), matchesAfter.data);

  // A match exists first, then a block: the old test blocked before any like
  // existed and never re-read the match list, so it could not see this. The like
  // was withdrawn above, so it is given again to have a live match to block.
  await call('POST', `/dating/likes/${C.id}`, { token: A.token });
  const matchFirst = await call('GET', '/dating/matches', { token: A.token });
  check('the match list is non-empty before the block', matchFirst.data.items.length > 0, matchFirst.data);

  const datingBlock = await call('POST', `/users/${C.id}/block`, { token: A.token });
  check('the viewer blocks the candidate', datingBlock.status === 200 || datingBlock.status === 201, datingBlock.data);
  const refusedLike = await call('POST', `/dating/likes/${C.id}`, { token: A.token });
  check('liking a blocked user is 404', refusedLike.status === 404, refusedLike.data);
  const matchesAfterBlock = await call('GET', '/dating/matches', { token: A.token });
  check(
    'a blocked match disappears from the match list',
    !matchesAfterBlock.data.items.some((u) => u.id === C.id),
    matchesAfterBlock.data
  );
  const likesAfterBlock = await call('GET', '/dating/likes', { token: A.token });
  check(
    'and disappears from the liked list',
    !likesAfterBlock.data.liked.some((u) => u.id === C.id),
    likesAfterBlock.data
  );
  const likesBlockedSide = await call('GET', '/dating/likes', { token: C.token });
  check(
    'the blocked side does not see the blocker either',
    !likesBlockedSide.data.liked.some((u) => u.id === A.id),
    likesBlockedSide.data
  );
  check('the blocked side no longer counts the blocker in likedYou', likesBlockedSide.data.likedYou === 0, likesBlockedSide.data);

  const controlLike = await call('POST', `/dating/likes/${C.id}`, { token: B.token });
  check('a control viewer can still like them', controlLike.status === 201, controlLike.data);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  log('');
  if (failed) {
    log(`provisional batch FAILED: ${failed} of ${passed + failed} checks`);
    for (const name of failures.slice(0, 15)) log(`  - ${name}`);
    process.exit(1);
  }
  log(`provisional batch OK: ${passed} checks, 0 failures`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
