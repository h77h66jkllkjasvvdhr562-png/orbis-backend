#!/usr/bin/env node
'use strict';

/**
 * One page per subject type, printed.
 *
 * Six types, the same pipeline: a name goes in, its own Google News query comes
 * out, and the page is assembled in the same order with the same labels. The
 * proof is a printed page for one subject of each type, plus the numbers that
 * say the type is doing real work: each type's own bar, and the per-request cap
 * that keeps a category screen from waiting on a dozen fetches.
 *
 *   node test/worker-subjects.mjs
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.WORKER_SUBJECTS_TEST_PORT || 4351);
const STUB_PORT = Number(process.env.WORKER_SUBJECTS_STUB_PORT || 4352);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'subjects-test-token';

let passed = 0;
let failed = 0;
const failures = [];

const log = (line = '') => process.stdout.write(`${line}\n`);
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function check(name, fn) {
  try {
    const detail = await fn();
    passed += 1;
    log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, error: err.message });
    log(`  FAIL ${name} — ${err.message}`);
  }
}

async function req(method, url, { body, token, worker = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (worker) headers['x-worker-token'] = TOKEN;
  const response = await fetch(`${BASE}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = text;
  }
  return { status: response.status, data };
}

const now = Date.now();

function feedXml(query) {
  const outlets = ['اليوم السابع', 'صدى البلد', 'فيتو'];
  const items = outlets
    .map((outlet, i) => {
      const title = `${query} خبر رقم ${i + 1} عن الموضوع اللي الناس بتتكلم عنه دلوقتي`;
      return (
        `<item><title>${title} - ${outlet}</title>` +
        `<link>https://news.google.com/rss/articles/${encodeURIComponent(query)}-${i}</link>` +
        `<pubDate>${new Date(now - i * 600000).toUTCString()}</pubDate>` +
        `<source>${outlet}</source><description>${title}</description></item>`
      );
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${query}</title>${items}</channel></rss>`;
}

function startStub() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${STUB_PORT}`);
    const query = url.searchParams.get('q') || '';
    response.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    response.end(feedXml(query));
  });
  return new Promise((resolve) => server.listen(STUB_PORT, '127.0.0.1', () => resolve(server)));
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-subjects-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DB_PATH: path.join(dir, 'orbis.db'),
      UPLOAD_DIR: path.join(dir, 'uploads'),
      PORT: String(PORT),
      WORKER_ENABLED: '0',
      WORKER_ADMIN_TOKEN: TOKEN,
      WORKER_SOURCE: 'mock',
      WORKER_NEWS_ENABLED: '0',
      WORKER_CLUBS_ENABLED: '0',
      WORKER_GOOGLE_NEWS_BASE: `http://127.0.0.1:${STUB_PORT}/rss/search`,
      WORKER_SUBJECT_FILL_PER_REQUEST: '2',
      WORKER_SUBJECT_NEWS_INTERVAL_SECONDS: '0',
      JWT_ACCESS_SECRET: 'test-secret-that-is-long-enough-for-hs256-signing',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.output = [];
  child.stdout.on('data', (d) => child.output.push(String(d)));
  child.stderr.on('data', (d) => child.output.push(String(d)));
  child.dir = dir;
  return child;
}

async function waitForHealth(child) {
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) throw new Error(`server exited:\n${child.output.join('')}`);
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch (err) {
      /* not up */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('server never became healthy');
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 4000);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const SUBJECTS = [
  ['news_section', 'سياسة'],
  ['comedy', 'ستاند أب كوميدي'],
  ['celebrity', 'محمد صلاح'],
  ['social', 'ترند الساعة'],
  ['art', 'معرض القاهرة للفن'],
];

async function main() {
  log('Subject pages — one machine, every type');
  const stub = await startStub();
  const app = startServer();
  await waitForHealth(app);

  const reg = await req('POST', '/auth/register', {
    body: { email: `subjects.${Date.now()}@orbis.test`, password: 'SubjectsTest123!', displayName: 'مشاهد' },
  });
  const token = reg.data && reg.data.accessToken;
  assert(token, 'no viewer token');

  await check('every type registers, and each carries its own bar', async () => {
    const rows = [];
    for (const [kind, name] of SUBJECTS) {
      const res = await req('POST', '/subjects', { token, worker: true, body: { kind, name } });
      assert(res.status === 201, `${kind} HTTP ${res.status}: ${JSON.stringify(res.data).slice(0, 160)}`);
      rows.push(res.data.subject);
    }
    const list = await req('GET', '/subjects');
    assert(list.status === 200, `list HTTP ${list.status}`);
    // Clubs are subjects too, so the list holds them alongside the five
    // registered here; what matters is that each of the five is present with its
    // own type.
    const byName = new Map(list.data.items.map((item) => [item.name, item]));
    for (const [kind, name] of SUBJECTS) {
      assert(byName.has(name), `${name} is missing from the subject list`);
      assert(byName.get(name).kind === kind, `${name} came back as ${byName.get(name).kind}`);
    }
    assert(list.data.items.some((item) => item.kind === 'club'), 'clubs are not subjects');
    log('');
    for (const [kind] of Object.entries(list.data.types)) {
      const bar = list.data.types[kind];
      log(`    ${kind.padEnd(13)} earns a page at ${bar.minItems} items from ${bar.minOutlets} outlet(s) in ${bar.promoteWindowDays}d, stops after ${bar.retireAfterDays} quiet day(s)`);
    }
    log('');
    assert(list.data.types.club.retireAfterDays !== list.data.types.social.retireAfterDays, 'every type shares one retirement clock');
    return `${rows.length} registered, ${list.data.items.length} subjects in total, ${Object.keys(list.data.types).length} types, no shared clock`;
  });

  await check('a page for one subject of each type, filled from its own query', async () => {
    log('');
    for (const [kind, name] of SUBJECTS) {
      const res = await req('GET', `/subjects/${encodeURIComponent(name)}`, { token });
      assert(res.status === 200, `${kind} HTTP ${res.status}: ${JSON.stringify(res.data).slice(0, 160)}`);
      const { subject, items, page, filled } = res.data;
      assert(subject.kind === kind, `${name} came back as ${subject.kind}`);
      assert(items.length >= 1, `${name} has no items`);
      assert(page.own >= 1, `${name} has no own items`);
      const first = items[0];
      assert(first.subjectContext && first.subjectContext.role, 'an item has no label');
      assert(first.source && first.source.creatorName, 'an item has no outlet');
      log(`    ${kind.padEnd(13)} ${name.padEnd(22)} items ${String(page.total).padStart(2)} · own ${page.own}, user ${page.user}, suggested ${page.suggested} · fetched ${filled ? filled.fetched : '-'}, published ${filled ? filled.published : '-'}`);
      log(`      first: ${first.title.slice(0, 58)} [${first.subjectContext.role}] ${first.source.creatorName}`);
    }
    log('');
    return `${SUBJECTS.length} types, each with its own page`;
  });

  await check('one request pulls a little, not everything', async () => {
    const res = await req('GET', `/subjects/${encodeURIComponent('سياسة')}`, { token });
    const filled = res.data.filled;
    assert(filled, 'nothing was filled on the second visit');
    assert(filled.fetched >= 3, `only ${filled.fetched} item(s) fetched, so the cap proves nothing`);
    assert(filled.published <= 2, `published ${filled.published} in one request`);
    return `capped at 2 per request (published ${filled.published} of ${filled.fetched} fetched)`;
  });

  await check('a user post that names a subject lands on its page, labelled', async () => {
    const posted = await req('POST', '/posts', { token, body: { content: 'ستاند أب كوميدي في القاهرة النهاردة كان حلو جدًا' } });
    assert(posted.status === 201, `post HTTP ${posted.status}`);
    const res = await req('GET', `/subjects/${encodeURIComponent('ستاند أب كوميدي')}`, { token });
    const mine = res.data.items.find((item) => item.id === posted.data.post.id);
    assert(mine, 'the user post is not on the page');
    assert(mine.subjectContext.role === 'user', `role ${mine.subjectContext.role}`);
    return `"${mine.content.slice(0, 30)}…" as ${mine.subjectContext.role}`;
  });

  await check('an unknown type is refused, not guessed', async () => {
    const res = await req('POST', '/subjects', { token, worker: true, body: { kind: 'football', name: 'حاجة' } });
    assert(res.status === 400, `HTTP ${res.status}`);
    assert(/Unknown subject type/.test(JSON.stringify(res.data)), JSON.stringify(res.data).slice(0, 160));
    const unknown = await req('GET', '/subjects/nothing-here', { token });
    assert(unknown.status === 404, `unknown subject answers ${unknown.status}`);
    return 'POST with a bad kind → 400, unknown slug → 404';
  });

  await stopServer(app);
  stub.close();

  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed) {
    for (const failure of failures) log(`  ${failure.name}: ${failure.error}`);
    process.exit(1);
  }
}

main().catch((err) => {
  log(`FATAL: ${err && err.stack}`);
  process.exit(1);
});
