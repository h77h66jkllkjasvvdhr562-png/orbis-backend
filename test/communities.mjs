#!/usr/bin/env node
'use strict';

/**
 * Proof for the communities batch (PROVISIONAL).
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-comm-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'communities.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'comm-test-secret-0123456789abcdef0123';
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
  const owner = await register('hala');
  const member = await register('maged');
  const control = await register('nader');
  check('three accounts registered', Boolean(owner.token && member.token && control.token));

  section('auth gate on every route that writes');
  const noAuth = [
    ['POST', '/communities'],
    ['PATCH', '/communities/anything'],
    ['DELETE', '/communities/anything'],
    ['POST', '/communities/anything/join'],
    ['POST', '/communities/anything/leave'],
    ['PATCH', '/communities/anything/members/someone'],
    ['GET', '/communities/anything/delete-impact'],
  ];
  for (const [method, urlPath] of noAuth) {
    const res = await call(method, urlPath, method === 'GET' ? {} : { body: { name: 'x', role: 'moderator' } });
    check(`${method} ${urlPath} without a token is 401`, res.status === 401, res.data);
  }

  section('create and read');
  const created = await call('POST', '/communities', { token: owner.token, body: { name: `Cairo Builders ${stamp}` } });
  check('POST /communities creates one', created.status === 201, created.data);
  const communityId = created.data.community.id;
  check('the creator is the owner', created.data.community.roles.owner === 1, created.data.community.roles);
  const noName = await call('POST', '/communities', { token: owner.token, body: {} });
  check('a missing name is 400', noName.status === 400, noName.data);

  const list = await call('GET', '/communities', { token: member.token });
  check('GET /communities lists it for a non-member', list.status === 200 && list.data.items.some((c) => c.id === communityId), list.data);
  check('myRole is null for a non-member', list.data.items.find((c) => c.id === communityId).myRole === null);
  const mine = await call('GET', '/communities?mine=1', { token: member.token });
  check('mine=1 excludes communities I am not in', !mine.data.items.some((c) => c.id === communityId), mine.data);
  const mineOwner = await call('GET', '/communities?mine=1', { token: owner.token });
  check('mine=1 includes my own community', mineOwner.data.items.some((c) => c.id === communityId), mineOwner.data);
  const search = await call('GET', `/communities?q=Builders%20${stamp}`, { token: member.token });
  check('q= filters by name', search.data.items.length === 1, search.data);

  const detail = await call('GET', `/communities/${communityId}`, { token: control.token });
  check('GET /communities/:id answers 200 for a control viewer', detail.status === 200, detail.data);
  check('the member list carries the owner', detail.data.community.members.some((m) => m.role === 'owner' && m.user.id === owner.id), detail.data.community.members);
  const missing = await call('GET', '/communities/does-not-exist', { token: control.token });
  check('GET /communities/:id on an unknown id is 404', missing.status === 404, missing.data);

  section('join, leave, roles');
  const join = await call('POST', `/communities/${communityId}/join`, { token: member.token });
  check('joining makes you a member', join.status === 200 && join.data.role === 'member', join.data);
  const joinAgain = await call('POST', `/communities/${communityId}/join`, { token: member.token });
  check('joining twice is idempotent', joinAgain.status === 200 && joinAgain.data.role === 'member', joinAgain.data);

  const selfPromote = await call('PATCH', `/communities/${communityId}/members/${member.username}`, {
    token: member.token,
    body: { role: 'moderator' },
  });
  check('a member cannot promote themselves', selfPromote.status === 403, selfPromote.data);

  const rename = await call('PATCH', `/communities/${communityId}`, { token: member.token, body: { name: 'Nope' } });
  check('a plain member cannot rename it', rename.status === 403, rename.data);

  const promote = await call('PATCH', `/communities/${communityId}/members/${member.username}`, {
    token: owner.token,
    body: { role: 'moderator' },
  });
  check('the owner promotes a member to moderator', promote.status === 200 && promote.data.role === 'moderator', promote.data);

  const renameAsMod = await call('PATCH', `/communities/${communityId}`, { token: member.token, body: { name: `Cairo Builders Club ${stamp}` } });
  check('a moderator can rename it', renameAsMod.status === 200 && renameAsMod.data.community.name.includes('Club'), renameAsMod.data);

  const promoteOutsider = await call('PATCH', `/communities/${communityId}/members/${control.username}`, {
    token: owner.token,
    body: { role: 'moderator' },
  });
  check('promoting someone who never joined is 404', promoteOutsider.status === 404, promoteOutsider.data);

  const ownerLeave = await call('POST', `/communities/${communityId}/leave`, { token: owner.token });
  check('the owner cannot leave, they delete it', ownerLeave.status === 403 && ownerLeave.data.error.code === 'OWNER_CANNOT_LEAVE', ownerLeave.data);

  section('a blocked viewer is refused, a control viewer is not');
  const block = await call('POST', `/users/${member.id}/block`, { token: owner.token });
  check('the owner blocks the member', block.status === 200 || block.status === 201, block.data);

  const refused = await call('GET', `/communities/${communityId}`, { token: member.token });
  check('GET /communities/:id is 404 for the blocked viewer', refused.status === 404, refused.data);
  const stillVisible = await call('GET', `/communities/${communityId}`, { token: control.token });
  check('GET /communities/:id is still 200 for a control viewer', stillVisible.status === 200, stillVisible.data);

  const refusedJoin = await call('POST', `/communities/${communityId}/join`, { token: member.token });
  check('POST /communities/:id/join is 404 for the blocked viewer', refusedJoin.status === 404, refusedJoin.data);
  const controlJoin = await call('POST', `/communities/${communityId}/join`, { token: control.token });
  check('POST /communities/:id/join is 200 for a control viewer', controlJoin.status === 200, controlJoin.data);

  const refusedPosts = await call('GET', `/communities/${communityId}/posts`, { token: member.token });
  check('GET /communities/:id/posts is 404 for the blocked viewer', refusedPosts.status === 404, refusedPosts.data);
  const controlPosts = await call('GET', `/communities/${communityId}/posts`, { token: control.token });
  check('GET /communities/:id/posts is 200 for a control viewer', controlPosts.status === 200, controlPosts.data);

  const listAfterBlock = await call('GET', '/communities', { token: member.token });
  check('the blocked viewer no longer sees it in the list', !listAfterBlock.data.items.some((c) => c.id === communityId), listAfterBlock.data);

  section('posts inside a community');
  // Fresh accounts: the ones above have been blocked or have joined already, and
  // the point here is the write path, not the block rule.
  const writer = await register('waleed');
  const outsider = await register('yara');
  await call('POST', `/communities/${communityId}/join`, { token: writer.token });
  const memberPost = await call('POST', '/posts', { token: writer.token, body: { content: 'A post written inside the community', communityId } });
  check('a member can post into the community', memberPost.status === 201, memberPost.data);
  const communityPosts = await call('GET', `/communities/${communityId}/posts`, { token: control.token });
  check(
    'the post shows up in GET /communities/:id/posts',
    communityPosts.status === 200 && communityPosts.data.items.some((p) => p.id === memberPost.data.post.id),
    communityPosts.data
  );
  const impactAfterPost = await call('GET', `/communities/${communityId}/delete-impact`, { token: owner.token });
  check('delete-impact now counts a real post', impactAfterPost.data.posts >= 1, impactAfterPost.data);
  const outsiderPost = await call('POST', '/posts', { token: outsider.token, body: { content: 'Not a member', communityId } });
  check('a non-member cannot post into the community', outsiderPost.status === 403, outsiderPost.data);
  const ghostCommunity = await call('POST', '/posts', { token: writer.token, body: { content: 'x', communityId: 'nope' } });
  check('posting into an unknown community is 404', ghostCommunity.status === 404, ghostCommunity.data);
  const place = await call('POST', '/places', { token: writer.token, body: { name: `Tagged place ${stamp}`, lat: 30.05, lng: 31.23 } });
  const placePost = await call('POST', '/posts', {
    token: writer.token,
    body: { content: 'A post attached to a place', placeId: place.data.place.id },
  });
  check('a post can be attached to a place', placePost.status === 201, placePost.data);
  const placeDelete = await call('DELETE', `/places/${place.data.place.id}`, { token: writer.token });
  check('deleting the place reports the posts it detached', placeDelete.status === 200 && placeDelete.data.postsDetached >= 1, placeDelete.data);

  section('a block between two members, not against the owner');
  const group = await call('POST', '/communities', { token: owner.token, body: { name: `Third party community ${stamp}` } });
  const groupId = group.data.community.id;
  const memberB = await register('sami');
  const memberC = await register('tarek');
  await call('POST', `/communities/${groupId}/join`, { token: memberB.token });
  await call('POST', `/communities/${groupId}/join`, { token: memberC.token });

  const membersBefore = await call('GET', `/communities/${groupId}`, { token: memberC.token });
  check(
    'before the block both members are listed',
    membersBefore.data.community.members.some((m) => m.user.id === memberB.id),
    membersBefore.data.community.members
  );

  const crossBlock = await call('POST', `/users/${memberB.id}/block`, { token: memberC.token });
  check('one member blocks the other', crossBlock.status === 200 || crossBlock.status === 201, crossBlock.data);

  const membersAfterC = await call('GET', `/communities/${groupId}`, { token: memberC.token });
  check(
    'the blocked member is gone from the blocker\'s member list',
    !membersAfterC.data.community.members.some((m) => m.user.id === memberB.id),
    membersAfterC.data.community.members
  );
  const membersAfterB = await call('GET', `/communities/${groupId}`, { token: memberB.token });
  check(
    'and the blocker is gone from the blocked member\'s list',
    !membersAfterB.data.community.members.some((m) => m.user.id === memberC.id),
    membersAfterB.data.community.members
  );
  const membersOwner = await call('GET', `/communities/${groupId}`, { token: owner.token });
  check(
    'the owner still sees both members',
    membersOwner.data.community.members.some((m) => m.user.id === memberB.id) &&
      membersOwner.data.community.members.some((m) => m.user.id === memberC.id),
    membersOwner.data.community.members
  );

  section('delete impact and delete');
  const impactByOther = await call('GET', `/communities/${communityId}/delete-impact`, { token: control.token });
  check('a non-owner cannot read the delete impact', impactByOther.status === 403, impactByOther.data);
  const impact = await call('GET', `/communities/${communityId}/delete-impact`, { token: owner.token });
  check('the owner reads the delete impact before deleting', impact.status === 200 && typeof impact.data.posts === 'number', impact.data);
  check('the impact says the deletion is irreversible', impact.data.irreversible === true, impact.data);

  const deleteByOther = await call('DELETE', `/communities/${communityId}`, { token: control.token });
  check('a non-owner cannot delete it', deleteByOther.status === 403, deleteByOther.data);
  const removed = await call('DELETE', `/communities/${communityId}`, { token: owner.token });
  check('the owner deletes it', removed.status === 200 && removed.data.deleted === true, removed.data);
  check('the delete reports what went with it', typeof removed.data.postsDeleted === 'number' && typeof removed.data.membersDeleted === 'number', removed.data);
  const gone = await call('GET', `/communities/${communityId}`, { token: control.token });
  check('the deleted community is gone', gone.status === 404, gone.data);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  log('');
  if (failed) {
    log(`communities FAILED: ${failed} of ${passed + failed} checks`);
    for (const name of failures.slice(0, 12)) log(`  - ${name}`);
    process.exit(1);
  }
  log(`communities OK: ${passed} checks, 0 failures`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
