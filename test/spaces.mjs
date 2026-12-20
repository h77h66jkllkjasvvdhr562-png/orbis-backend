#!/usr/bin/env node
'use strict';

/**
 * Proof for the spaces batch (PROVISIONAL, metadata only).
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-spaces-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'spaces.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'spaces-test-secret-0123456789abcdef0123';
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
  const host = await register('hala');
  const member = await register('maged');
  const control = await register('nader');
  check('three accounts registered', Boolean(host.token && member.token && control.token));

  section('auth gate on every mutating route');
  const noAuth = [
    ['POST', '/spaces'],
    ['POST', '/spaces/anything/join'],
    ['POST', '/spaces/anything/leave'],
    ['PATCH', '/spaces/anything/participants/someone'],
    ['POST', '/spaces/anything/end'],
  ];
  for (const [method, urlPath] of noAuth) {
    const res = await call(method, urlPath, { body: { title: 'x', role: 'speaker' } });
    check(`${method} ${urlPath} without a token is 401`, res.status === 401, res.data);
  }

  section('create and read');
  const created = await call('POST', '/spaces', { token: host.token, body: { title: `Cairo Talk ${stamp}` } });
  check('POST /spaces creates a live room', created.status === 201 && created.data.space.status === 'live', created.data);
  const spaceId = created.data.space.id;
  check('the response says transport none', created.data.space.transport === 'none', created.data.space);
  check('the host is in the roster as host', created.data.space.roles.host === 1, created.data.space.roles);

  const scheduled = await call('POST', '/spaces', {
    token: host.token,
    body: { title: `Later ${stamp}`, scheduledFor: '2027-03-14T18:30:00Z' },
  });
  check('a future scheduledFor makes the status scheduled', scheduled.status === 201 && scheduled.data.space.status === 'scheduled', scheduled.data);
  const badDate = await call('POST', '/spaces', { token: host.token, body: { title: 'Bad', scheduledFor: 'not a date' } });
  check('an unparseable scheduledFor is 400', badDate.status === 400, badDate.data);
  const noTitle = await call('POST', '/spaces', { token: host.token, body: {} });
  check('a missing title is 400', noTitle.status === 400, noTitle.data);

  const list = await call('GET', '/spaces', { token: member.token });
  check('GET /spaces lists the live room for a non-member', list.status === 200 && list.data.items.some((s) => s.id === spaceId), list.data);
  const listScheduled = await call('GET', '/spaces?status=scheduled', { token: member.token });
  check('status=scheduled lists the scheduled room', listScheduled.data.items.some((s) => s.id === scheduled.data.space.id), listScheduled.data);

  const detail = await call('GET', `/spaces/${spaceId}`, { token: member.token });
  check('GET /spaces/:id answers 200 for a control viewer', detail.status === 200, detail.data);
  check('the roster carries the host', detail.data.space.participants.some((p) => p.role === 'host' && p.user.id === host.id), detail.data.space.participants);
  const missing = await call('GET', '/spaces/does-not-exist', { token: member.token });
  check('GET /spaces/:id on an unknown id is 404', missing.status === 404, missing.data);

  section('join, leave, promote');
  const join = await call('POST', `/spaces/${spaceId}/join`, { token: member.token });
  check('joining makes you a listener', join.status === 200 && join.data.role === 'listener', join.data);
  const joinAgain = await call('POST', `/spaces/${spaceId}/join`, { token: member.token });
  check('joining twice is idempotent', joinAgain.status === 200 && joinAgain.data.role === 'listener', joinAgain.data);

  const selfPromote = await call('PATCH', `/spaces/${spaceId}/participants/${member.username}`, {
    token: member.token,
    body: { role: 'speaker' },
  });
  check('a listener cannot promote themselves', selfPromote.status === 403, selfPromote.data);

  const promote = await call('PATCH', `/spaces/${spaceId}/participants/${member.username}`, {
    token: host.token,
    body: { role: 'speaker' },
  });
  check('the host promotes a listener to speaker', promote.status === 200 && promote.data.role === 'speaker', promote.data);
  check('the role counts follow the promotion', promote.data.roles.speaker === 1 && promote.data.roles.listener === 0, promote.data.roles);

  const promoteOutsider = await call('PATCH', `/spaces/${spaceId}/participants/${control.username}`, {
    token: host.token,
    body: { role: 'speaker' },
  });
  check('promoting someone who never joined is 404', promoteOutsider.status === 404, promoteOutsider.data);

  const promoteHost = await call('PATCH', `/spaces/${spaceId}/participants/${host.username}`, {
    token: host.token,
    body: { role: 'speaker' },
  });
  check('promoting the host is 400', promoteHost.status === 400, promoteHost.data);

  const hostLeave = await call('POST', `/spaces/${spaceId}/leave`, { token: host.token });
  check('the host cannot leave, they end it', hostLeave.status === 403 && hostLeave.data.error.code === 'HOST_CANNOT_LEAVE', hostLeave.data);
  const leave = await call('POST', `/spaces/${spaceId}/leave`, { token: member.token });
  check('a speaker can leave', leave.status === 200 && leave.data.left === true, leave.data);

  section('a blocked viewer is refused, a control viewer is not');
  const block = await call('POST', `/users/${member.id}/block`, { token: host.token });
  check('the host blocks the member', block.status === 200 || block.status === 201, block.data);

  const refused = await call('GET', `/spaces/${spaceId}`, { token: member.token });
  check('GET /spaces/:id is 404 for the blocked viewer', refused.status === 404, refused.data);
  const stillVisible = await call('GET', `/spaces/${spaceId}`, { token: control.token });
  check('GET /spaces/:id is still 200 for a control viewer', stillVisible.status === 200, stillVisible.data);

  const refusedJoin = await call('POST', `/spaces/${spaceId}/join`, { token: member.token });
  check('POST /spaces/:id/join is 404 for the blocked viewer', refusedJoin.status === 404, refusedJoin.data);
  const controlJoin = await call('POST', `/spaces/${spaceId}/join`, { token: control.token });
  check('POST /spaces/:id/join is 200 for a control viewer', controlJoin.status === 200, controlJoin.data);

  const listAfterBlock = await call('GET', '/spaces', { token: member.token });
  check('the blocked viewer no longer sees the room in the list', !listAfterBlock.data.items.some((s) => s.id === spaceId), listAfterBlock.data);

  section('a block between two listeners, not against the host');
  // The old test only ever blocked against the host, which is why a roster that
  // checked the host boundary and nothing else passed it. Here two listeners
  // block each other inside a third person's room.
  const room = await call('POST', '/spaces', { token: host.token, body: { title: `Third party room ${stamp}` } });
  const roomId = room.data.space.id;
  await call('POST', `/spaces/${roomId}/join`, { token: control.token });
  const listenerB = await register('sami');
  const listenerC = await register('tarek');
  await call('POST', `/spaces/${roomId}/join`, { token: listenerB.token });
  await call('POST', `/spaces/${roomId}/join`, { token: listenerC.token });

  const rosterBefore = await call('GET', `/spaces/${roomId}`, { token: listenerC.token });
  check(
    'before the block both listeners are on the roster',
    rosterBefore.data.space.participants.some((p) => p.user.id === listenerB.id),
    rosterBefore.data.space.participants
  );

  const crossBlock = await call('POST', `/users/${listenerB.id}/block`, { token: listenerC.token });
  check('one listener blocks the other', crossBlock.status === 200 || crossBlock.status === 201, crossBlock.data);

  const rosterAfterC = await call('GET', `/spaces/${roomId}`, { token: listenerC.token });
  check(
    'the blocked listener is gone from the blocker\'s roster',
    !rosterAfterC.data.space.participants.some((p) => p.user.id === listenerB.id),
    rosterAfterC.data.space.participants
  );
  const rosterAfterB = await call('GET', `/spaces/${roomId}`, { token: listenerB.token });
  check(
    'and the blocker is gone from the blocked listener\'s roster',
    !rosterAfterB.data.space.participants.some((p) => p.user.id === listenerC.id),
    rosterAfterB.data.space.participants
  );
  const rosterHost = await call('GET', `/spaces/${roomId}`, { token: host.token });
  check(
    'a third person in the room still sees both of them',
    rosterHost.data.space.participants.some((p) => p.user.id === listenerB.id) &&
      rosterHost.data.space.participants.some((p) => p.user.id === listenerC.id),
    rosterHost.data.space.participants
  );
  const hostSeesBlocked = await call('GET', `/spaces/${roomId}`, { token: control.token });
  check(
    'a control viewer is unaffected by a block they are not part of',
    hostSeesBlocked.data.space.participants.some((p) => p.user.id === listenerB.id),
    hostSeesBlocked.data.space.participants
  );

  const promoteBlocked = await call('PATCH', `/spaces/${roomId}/participants/${listenerB.username}`, {
    token: host.token,
    body: { role: 'speaker' },
  });
  check('the host can still promote the blocked listener', promoteBlocked.status === 200, promoteBlocked.data);
  const blockedLeave = await call('POST', `/spaces/${roomId}/leave`, { token: listenerB.token });
  check('leaving still works for a blocked listener', blockedLeave.status === 200, blockedLeave.data);

  section('end');
  const endByOther = await call('POST', `/spaces/${spaceId}/end`, { token: control.token });
  check('a non-host cannot end the room', endByOther.status === 403, endByOther.data);
  const end = await call('POST', `/spaces/${spaceId}/end`, { token: host.token });
  check('the host ends the room', end.status === 200 && end.data.space.status === 'ended', end.data);
  const endAgain = await call('POST', `/spaces/${spaceId}/end`, { token: host.token });
  check('ending twice is idempotent', endAgain.status === 200 && endAgain.data.space.status === 'ended', endAgain.data);
  const joinEnded = await call('POST', `/spaces/${spaceId}/join`, { token: control.token });
  check('joining an ended room is 400', joinEnded.status === 400, joinEnded.data);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  log('');
  if (failed) {
    log(`spaces FAILED: ${failed} of ${passed + failed} checks`);
    for (const name of failures.slice(0, 12)) log(`  - ${name}`);
    process.exit(1);
  }
  log(`spaces OK: ${passed} checks, 0 failures`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
