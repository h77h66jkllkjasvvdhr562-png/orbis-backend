#!/usr/bin/env node
'use strict';

/**
 * Verifies the demo seed through the real API:
 *
 *   node scripts/seed.js        (or npm run seed)
 *   npm start
 *   npm run test:seed
 *
 * Checks that the documented demo password actually logs in, that every demo
 * user has a distinct real avatar whose bytes the server really serves, and that
 * the seeded message threads are there with Arabic bodies and an unread message.
 *
 *   BASE_URL=http://127.0.0.1:4000 node test/seed-check.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const DEMO_PASSWORD = 'OrbisDemo123!';
const DEMO_USERS = [
  { username: 'layla', email: 'layla@orbis.demo', avatar: 'facew1.jpg' },
  { username: 'omar', email: 'omar@orbis.demo', avatar: 'face1.jpg' },
  { username: 'nour', email: 'nour@orbis.demo', avatar: 'facew2.jpg' },
];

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
    log(`  FAIL  ${name}${detail !== undefined ? ` -> ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

async function call(method, p, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = text;
  }
  return { status: res.status, data };
}

const ARABIC = /[\u0600-\u06FF]/;

async function main() {
  log(`Orbis seed check - target ${BASE} - ${new Date().toISOString()}`);

  const sessions = {};

  log('');
  log('== 1. Documented demo password logs in ====================================');
  for (const user of DEMO_USERS) {
    const login = await call('POST', '/auth/login', {
      body: { identifier: user.email, password: DEMO_PASSWORD },
    });
    log(
      `  POST /auth/login ${user.email} -> HTTP ${login.status} ${
        login.data && login.data.accessToken ? `token ${login.data.accessToken.slice(0, 24)}...` : JSON.stringify(login.data).slice(0, 200)
      }`
    );
    check(`${user.username} logs in with the documented password`, login.status === 200, login.data);
    check(`${user.username} receives an access token`, !!(login.data && login.data.accessToken), login.data);
    if (login.data && login.data.accessToken) {
      sessions[user.username] = login.data.accessToken;
    }
  }

  // The same password must also work for a login by username and by phone.
  const byUsername = await call('POST', '/auth/login', {
    body: { identifier: 'layla', password: DEMO_PASSWORD },
  });
  check('login by username works too', byUsername.status === 200, byUsername.data);
  const byPhone = await call('POST', '/auth/login', {
    body: { identifier: '+201000000001', password: DEMO_PASSWORD },
  });
  check('login by phone works too', byPhone.status === 200, byPhone.data);

  log('');
  log('== 2. Every demo user has a distinct, really served avatar ================');
  const seenUrls = new Set();
  const avatars = {};

  for (const user of DEMO_USERS) {
    const token = sessions[user.username];
    if (!token) {
      check(`${user.username} avatar`, false, 'no session');
      continue;
    }
    const me = await call('GET', '/auth/me', { token });
    const avatarUrl = me.data && me.data.user && me.data.user.avatarUrl;
    log(`  GET /auth/me ${user.username} -> avatarUrl ${JSON.stringify(avatarUrl)}`);
    check(`${user.username} has an avatarUrl`, !!avatarUrl, me.data && me.data.user);
    check(
      `${user.username} avatar is served from /static/avatars`,
      typeof avatarUrl === 'string' && avatarUrl.includes('/static/avatars/'),
      avatarUrl
    );
    check(`${user.username} avatar is not shared with another demo user`, !seenUrls.has(avatarUrl), avatarUrl);
    if (avatarUrl) {
      seenUrls.add(avatarUrl);
      avatars[user.username] = avatarUrl;
    }
  }

  for (const user of DEMO_USERS) {
    const avatarUrl = avatars[user.username];
    if (!avatarUrl) continue;

    const res = await fetch(`${BASE}${avatarUrl}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const onDisk = fs.readFileSync(path.join(__dirname, '..', 'assets', 'avatars', user.avatar));
    const servedHash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    const diskHash = crypto.createHash('sha256').update(onDisk).digest('hex').slice(0, 16);

    log(
      `  GET ${avatarUrl} -> HTTP ${res.status} ${res.headers.get('content-type')} ${bytes.length} bytes sha256:${servedHash}`
    );
    check(`${user.username} avatar returns 200`, res.status === 200, res.status);
    check(
      `${user.username} avatar is image/jpeg`,
      (res.headers.get('content-type') || '').startsWith('image/jpeg'),
      res.headers.get('content-type')
    );
    check(`${user.username} avatar has real image bytes`, bytes.length > 1000, bytes.length);
    check(
      `${user.username} avatar bytes match the bundled ${user.avatar}`,
      servedHash === diskHash,
      { servedHash, diskHash }
    );
  }

  log('');
  log('== 3. Seeded message threads ==============================================');
  const pairs = [
    ['layla', 'omar'],
    ['layla', 'nour'],
    ['omar', 'nour'],
  ];

  const profiles = {};
  for (const user of DEMO_USERS) {
    const me = await call('GET', '/auth/me', { token: sessions[user.username] });
    profiles[user.username] = me.data.user;
  }

  let totalUnread = 0;
  for (const [a, b] of pairs) {
    const thread = await call('GET', `/messages/${profiles[b].id}`, { token: sessions[a] });
    const items = (thread.data && thread.data.items) || [];
    const bodies = items.map((m) => m.body);
    const times = items.map((m) => new Date(m.createdAt).getTime());
    const spanDays = times.length > 1 ? (Math.max(...times) - Math.min(...times)) / 86400000 : 0;
    const unread = items.filter((m) => m.recipientId === profiles[a].id && !m.readAt).length;
    totalUnread += unread;

    log(`  GET /messages/${b} as ${a} -> HTTP ${thread.status}, ${items.length} messages, ${unread} unread by ${a}`);
    items.forEach((m) => {
      const who = m.senderId === profiles[a].id ? a : b;
      log(`    ${m.createdAt}  ${who}: ${m.body}${m.readAt ? '' : '   [unread]'}`);
    });

    check(`${a}<->${b} thread returns 200`, thread.status === 200, thread.data);
    check(`${a}<->${b} has several messages`, items.length >= 2, items.length);
    check(`${a}<->${b} bodies are Arabic`, bodies.length > 0 && bodies.every((x) => ARABIC.test(x)), bodies);
    check(`${a}<->${b} timestamps span at least a day`, spanDays >= 1, Math.round(spanDays * 100) / 100);
    check(`${a}<->${b} newest message first`, items.length < 2 || times[0] >= times[times.length - 1], times);
  }

  check('at least one seeded message is unread', totalUnread >= 1, totalUnread);
  const laylaUnread = await call('GET', `/messages/${profiles.omar.id}`, { token: sessions.layla });
  const laylaUnreadCount = laylaUnread.data.items.filter((m) => m.recipientId === profiles.layla.id && !m.readAt).length;
  check("layla's inbox has an unread message from omar", laylaUnreadCount >= 1, laylaUnreadCount);

  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    log(`Failed checks: ${failures.join(' | ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('seed check crashed:', err);
  process.exit(2);
});
