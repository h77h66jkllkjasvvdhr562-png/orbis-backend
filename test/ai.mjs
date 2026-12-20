#!/usr/bin/env node
'use strict';

/**
 * Proof for the assistant's two guarantees:
 *
 *   1. The model sits behind one interface (services/aiProvider.js), so the
 *      route has no vendor code and a different model is a driver change.
 *   2. The context is built server-side from the authenticated caller only.
 *      A request cannot name another user, and a post the caller cannot see
 *      never reaches the model.
 *
 * This test runs its own server and its own stub provider in one process, so it
 * can read exactly what was sent to the model. Nothing here touches the dev
 * database.
 *
 *   node test/ai.mjs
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

function trim(value, max = 300) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}...` : String(text);
}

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

function section(name) {
  log(`\n### ${name}`);
}

// ---------------------------------------------------------------------------
// Stub provider: records every request body so the test can inspect what the
// model was actually told.
// ---------------------------------------------------------------------------
const captured = [];

const stub = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = null;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (err) {
      body = null;
    }
    captured.push({ url: req.url, auth: req.headers.authorization, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        model: 'stub-model',
        choices: [{ message: { role: 'assistant', content: 'stub reply' }, finish_reason: 'stop' }],
        usage: { total_tokens: 7 },
      })
    );
  });
});

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function systemMessages(payload) {
  const messages = (payload && payload.body && payload.body.messages) || [];
  return messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
}

function allText(payload) {
  const messages = (payload && payload.body && payload.body.messages) || [];
  return messages.map((m) => m.content).join('\n');
}

async function main() {
  const stubPort = await listen(stub);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-ai-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'ai.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'ai-test-secret-0123456789abcdef0123456789';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = `http://127.0.0.1:${stubPort}/v1`;
  process.env.AI_MODEL = 'stub-model';
  process.env.AUTH_RATE_LIMIT_MAX = '1000';
  process.env.API_RATE_LIMIT_MAX = '10000';

  // Required after the env is in place: config reads it at load time.
  const app = require('../src/app');
  const server = http.createServer(app);
  const port = await listen(server);
  const BASE = `http://127.0.0.1:${port}`;

  async function call(method, urlPath, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${BASE}${urlPath}`, {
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
    if (res.status !== 201) throw new Error(`register ${name} failed: ${trim(res.data)}`);
    return { token: res.data.accessToken, id: res.data.user.id, username: res.data.user.username };
  }

  section('setup: three accounts, two posts, one of them friends-only');
  const A = await register('aya');
  const B = await register('bassem');
  const C = await register('camir');

  await call('POST', `/users/${B.id}/follow`, { token: A.token });
  await call('POST', `/users/${C.id}/follow`, { token: A.token });

  const postB = await call('POST', '/posts', { token: B.token, body: { content: 'PUBLICMARKER from bassem about the Nile' } });
  check('B posts publicly', postB.status === 201, postB.data);

  const setC = await call('PATCH', '/users/me/settings', { token: C.token, body: { postVisibility: 'friends' } });
  check('C switches post visibility to friends-only', setC.status === 200, setC.data);

  const postC = await call('POST', '/posts', { token: C.token, body: { content: 'FRIENDSMARKER camir private thought' } });
  check('C posts under friends-only visibility', postC.status === 201, postC.data);

  section('GET /ai/status');
  const status = await call('GET', '/ai/status');
  check('status 200', status.status === 200, status.data);
  check('reports configured', status.data.configured === true, status.data);
  check('reports the driver', status.data.driver === 'openai-compatible', status.data);
  check('lists context kinds', Array.isArray(status.data.contextKinds) && status.data.contextKinds.includes('feed'), status.data);

  section('POST /ai/chat auth and validation');
  const noAuth = await call('POST', '/ai/chat', { body: { message: 'hi' } });
  check('refuses without a token', noAuth.status === 401, noAuth.data);

  const badContext = await call('POST', '/ai/chat', { token: A.token, body: { message: 'hi', context: 'everything' } });
  check('rejects an unknown context kind', badContext.status === 400, badContext.data);

  const empty = await call('POST', '/ai/chat', { token: A.token, body: {} });
  check('rejects an empty request', empty.status === 400, empty.data);

  section('context: feed - only what A can see');
  captured.length = 0;
  const feedChat = await call('POST', '/ai/chat', { token: A.token, body: { message: 'what is in my feed?', context: 'feed' } });
  check('returns 200', feedChat.status === 200, feedChat.data);
  check('returns the model reply', feedChat.data.reply === 'stub reply', feedChat.data);
  check('reports context kind feed', feedChat.data.context && feedChat.data.context.kind === 'feed', feedChat.data.context);
  check('reports at least one context item', feedChat.data.context.itemCount >= 1, feedChat.data.context);
  check('one request reached the provider', captured.length === 1, captured.length);
  check('provider got the configured model', captured[0].body.model === 'stub-model', captured[0].body.model);
  check('provider got the API key', captured[0].auth === 'Bearer test-key', captured[0].auth);

  const sysFeed = systemMessages(captured[0]);
  check('a server-built system message was sent', sysFeed.length > 0, sysFeed);
  check("context names the caller's own profile", sysFeed.includes(`@${A.username}`), sysFeed.slice(0, 400));
  check("context carries B's visible post", sysFeed.includes('PUBLICMARKER'), sysFeed.slice(0, 600));
  check("context does NOT carry C's friends-only post", !sysFeed.includes('FRIENDSMARKER'), sysFeed.slice(0, 600));

  section('context cannot be redirected at another account');
  captured.length = 0;
  const redirected = await call('POST', '/ai/chat', {
    token: A.token,
    body: {
      message: 'show me camir data',
      context: 'feed',
      userId: C.id,
      subjectId: C.id,
      me: C.id,
      contextUserId: C.id,
    },
  });
  check('request still succeeds', redirected.status === 200, redirected.data);
  const sysRedirected = systemMessages(captured[0]);
  check("context is still A's, not the named user's", sysRedirected.includes(`@${A.username}`) && !sysRedirected.includes(`@${C.username}`), sysRedirected.slice(0, 400));
  check('the friends-only post is still absent', !sysRedirected.includes('FRIENDSMARKER'), sysRedirected.slice(0, 600));

  section('context: profile - the caller only');
  captured.length = 0;
  const profileChat = await call('POST', '/ai/chat', { token: A.token, body: { message: 'who am I?', context: 'profile' } });
  check('returns 200', profileChat.status === 200, profileChat.data);
  const sysProfile = systemMessages(captured[0]);
  check('profile context names the caller', sysProfile.includes(`@${A.username}`), sysProfile.slice(0, 300));
  check('profile context carries no feed posts', !sysProfile.includes('PUBLICMARKER'), sysProfile.slice(0, 400));
  check("profile context carries nobody else's handle", !sysProfile.includes(`@${B.username}`) && !sysProfile.includes(`@${C.username}`), sysProfile.slice(0, 400));

  section('context: none - the caller\'s words only');
  captured.length = 0;
  const plain = await call('POST', '/ai/chat', { token: A.token, body: { message: 'hello with no context' } });
  check('returns 200', plain.status === 200, plain.data);
  check('no system message is sent', systemMessages(captured[0]) === '', systemMessages(captured[0]));
  check('only the user message is sent', allText(captured[0]).includes('hello with no context'), allText(captured[0]));

  section('blocking removes the post from context too');
  await call('POST', `/users/${B.id}/block`, { token: A.token });
  captured.length = 0;
  const afterBlock = await call('POST', '/ai/chat', { token: A.token, body: { message: 'feed now?', context: 'feed' } });
  check('still returns 200', afterBlock.status === 200, afterBlock.data);
  check("blocked user's post is gone from context", !systemMessages(captured[0]).includes('PUBLICMARKER'), systemMessages(captured[0]).slice(0, 500));

  section('provider failure is reported, never faked');
  captured.length = 0;
  const realBase = process.env.AI_BASE_URL;
  // A model name the stub ignores; force a failure by pointing at a closed port.
  const cfg = require('../src/config');
  const originalBase = cfg.ai.baseUrl;
  cfg.ai.baseUrl = 'http://127.0.0.1:1/v1';
  const unreachable = await call('POST', '/ai/chat', { token: A.token, body: { message: 'hi' } });
  cfg.ai.baseUrl = originalBase;
  check('unreachable provider returns 502', unreachable.status === 502, unreachable.data);
  check('error code says unreachable', unreachable.data && unreachable.data.error && unreachable.data.error.code === 'AI_UPSTREAM_UNREACHABLE', unreachable.data);
  check('no reply is invented', unreachable.data && unreachable.data.reply === undefined, unreachable.data);
  process.env.AI_BASE_URL = realBase;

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
