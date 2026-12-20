#!/usr/bin/env node
'use strict';

/**
 * The mixer: relevance minus sameness, and the mix as a number.
 *
 * The failure this exists to stop is a scroll that is 56% football while every
 * item in it is good. So the test builds a pool that is deliberately unbalanced
 * — ten football items and four news items — and checks that the order
 * interleaves instead of pouring, that a run cap holds, that a pool with nothing
 * else in it says so with `forced` instead of pretending, and that the mix
 * report gives back counts per kind and the longest run from one subject.
 *
 *   node test/worker-mixer.mjs
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.WORKER_MIXER_TEST_PORT || 4361);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'mixer-test-token';
const STUB_PORT = Number(process.env.WORKER_MIXER_STUB_PORT || 4362);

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

const now = Date.now();
const CLUB_FEEDS = {
  a: ['الأهلي يفوز على المصري في الدوري بثلاثية نظيفة', 'الأهلي يضم مهاجما جديدا لتدعيم خط الهجوم هذا الموسم', 'مدرب الأهلي يعلن قائمة الفريق لمباراة الأسبوع المقبل'],
  b: ['الزمالك يتعادل مع إنبي بهدف لكل فريق في مباراة ودية', 'الزمالك يستضيف بيراميدز في كأس مصر الأسبوع المقبل', 'جماهير الزمالك تحتفل بعودة الفريق للتدريبات الجماعية'],
  c: ['بيراميدز يخسر أمام سيراميكا في مباراة ودية استعدادا للموسم', 'بيراميدز يتعاقد مع مدافع جديد لدعم خط الدفاع هذا الموسم', 'مدرب بيراميدز يعلن تشكيلته لمباراة الأسبوع المقبل'],
  d: ['الإسماعيلي يفوز على المصري في مباراة ودية استعدادا للموسم', 'الإسماعيلي يضم لاعب وسط جديد لدعم الفريق هذا الموسم', 'جماهير الإسماعيلي تحتفل بعودة الفريق للتدريبات'],
  e: ['سموحة يتعادل مع إنبي بهدف لكل فريق في مباراة ودية', 'سموحة يستضيف الزمالك في كأس مصر الأسبوع المقبل', 'مدرب سموحة يعلن تشكيلته للمباراة'],
};

let rssBatch = 0;

function rssFor(key) {
  const titles = CLUB_FEEDS[key] || CLUB_FEEDS.a;
  // Every request brings a new batch, so a few cycles build a pool big enough
  // for the mixer to have a real choice instead of forcing the tail.
  rssBatch += 1;
  const items = titles
    .map((title, i) => {
      const id = `${key}-${rssBatch}-${i}`;
      return `<item><title>${title} (${rssBatch})</title><link>https://example.test/${id}</link><guid>${id}</guid><pubDate>${new Date(now - (i + rssBatch) * 60000).toUTCString()}</pubDate><description>${title} تقرير ${rssBatch}</description></item>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${key}</title>${items}</channel></rss>`;
}

function startStub() {
  const server = http.createServer((request, response) => {
    const url = request.url || '';
    const key = ['b', 'c', 'd', 'e'].find((k) => url.includes(`/${k}.xml`)) || 'a';
    response.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    response.end(rssFor(key));
  });
  return new Promise((resolve) => server.listen(STUB_PORT, '127.0.0.1', () => resolve(server)));
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-mixer-'));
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
      WORKER_NEWS_ENABLED: '1',
      WORKER_NEWS_MAX_PUBLISH_PER_CYCLE: '15',
      WORKER_NEWS_MAX_PUBLISH_PER_HOUR: '90',
      WORKER_NEWS_FEEDS: `الملعب|http://127.0.0.1:${STUB_PORT}/a.xml|egypt|10,الكورة|http://127.0.0.1:${STUB_PORT}/b.xml|egypt|9,الرياضة|http://127.0.0.1:${STUB_PORT}/c.xml|egypt|8,الميدان|http://127.0.0.1:${STUB_PORT}/d.xml|egypt|8,الدوري|http://127.0.0.1:${STUB_PORT}/e.xml|egypt|7`,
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

async function main() {
  log('Mixer — relevance minus sameness');
  const stub = await startStub();
  const app = startServer();
  await waitForHealth(app);
  const mixer = await import('../src/worker/mixer.js').then((m) => m.default || m);

  await check('an unbalanced pool interleaves instead of pouring', async () => {
    const football = [...Array(10)].map((_, i) => ({ id: `f${i}`, kind: 'clip', subjectId: 'ahly', score: 80 }));
    const news = [...Array(4)].map((_, i) => ({ id: `n${i}`, kind: 'news', subjectId: null, score: 60 }));
    const ordered = mixer.order([...football, ...news]);
    const kinds = ordered.map((item) => item.subjectId || 'news');
    log(`    order: ${kinds.join(', ')}`);
    let run = 0;
    let worst = 0;
    let prev = null;
    // While something else could have gone in, the cap must hold. Once the four
    // news items are used up, football is all that is left, and those picks are
    // marked forced rather than hidden.
    for (const item of ordered) {
      if (item.forced) break;
      const key = item.subjectId || item.kind;
      run = key === prev ? run + 1 : 1;
      worst = Math.max(worst, item.subjectId ? run : 0);
      prev = key;
    }
    const forced = ordered.filter((i) => i.forced).length;
    assert(ordered[1].subjectId !== 'ahly', `second pick is ${kinds[1]}`);
    assert(worst <= mixer.RULES.maxRunSameSubject, `longest same-subject run before it was forced: ${worst}`);
    // Ten football items and four news: the last six are football, of which two
    // are inside the cap and the remaining four are forced and marked.
    assert(forced >= 4, `only ${forced} forced: the run past the cap was not reported`);
    return `${ordered.length} items, longest run ${worst} before the pool ran out, ${forced} forced after`;
  });

  await check('a pool with nothing else in it says so with forced, not by pretending', async () => {
    const only = [...Array(8)].map((_, i) => ({ id: `x${i}`, kind: 'clip', subjectId: 'zamalek', score: 70 }));
    const ordered = mixer.order(only);
    const forced = ordered.filter((item) => item.forced).length;
    assert(ordered.length === 8, `${ordered.length} items`);
    assert(forced >= 5, `only ${forced} forced, so the cap was not reported`);
    return `${ordered.length} items, ${forced} forced — the cap is broken openly`;
  });

  await check('the mix report counts per kind and names the longest run', async () => {
    const res = await fetch(`${BASE}/trends/mix`, { headers: { 'x-worker-token': TOKEN } });
    const data = await res.json();
    assert(res.status === 200, `HTTP ${res.status}`);
    for (const field of ['sample', 'byKind', 'share', 'taggedShare', 'longestSubjectRun', 'topSubjects', 'rules']) {
      assert(field in data.mix, `mix report missing ${field}`);
    }
    log(`    sample ${data.mix.sample} · clips ${data.mix.byKind.clip}, news ${data.mix.byKind.news} · tagged ${data.mix.taggedShare}% · longest run ${data.mix.longestSubjectRun}`);
    return `mix report answers with ${data.next.length} ordered picks`;
  });

  await check('the global feed comes back mixed, and says so', async () => {
    const reg = await fetch(`${BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `mixer.${Date.now()}@orbis.test`, password: 'MixerTest123!', displayName: 'مشاهد' }),
    }).then((r) => r.json());
    const token = reg.accessToken;
    // Publish a pool that is deliberately football-heavy: nine tagged stories
    // from three clubs, plus the mock clips.
    for (let i = 0; i < 3; i += 1) {
      await fetch(`${BASE}/trends/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-worker-token': TOKEN },
        body: JSON.stringify({ job: 'news' }),
      });
      await fetch(`${BASE}/trends/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-worker-token': TOKEN },
        body: JSON.stringify({ job: 'video', cycle: i + 1 }),
      });
    }

    const first = await fetch(`${BASE}/feed?scope=global&limit=12`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    assert(first.items.length >= 8, `feed returned ${first.items.length} items`);
    assert(first.mix, 'the feed did not report its mix');
    const subjects = first.items.map((item) => (item.club && item.club.slug) || null);
    let run = 0;
    let worst = 0;
    let prev = null;
    for (const subject of subjects) {
      run = subject && subject === prev ? run + 1 : subject ? 1 : 0;
      worst = Math.max(worst, run);
      prev = subject;
    }
    log(`    feed: ${subjects.map((s) => s || '—').join(', ')}`);
    log(`    mix: kinds ${JSON.stringify(first.mix.kinds)}, forced ${first.mix.forced}, window ${first.mix.window}`);
    assert(worst <= 2, `a club ran ${worst} times in a row`);
    const clubs = new Set(subjects.filter(Boolean));
    assert(clubs.size >= 2, `only ${clubs.size} club(s) in twelve items`);

    assert(first.nextCursor, 'the feed did not offer a next page');
    const second = await fetch(`${BASE}/feed?scope=global&limit=12&cursor=${encodeURIComponent(first.nextCursor)}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    assert(Array.isArray(second.items), `page two returned ${JSON.stringify(second).slice(0, 160)}`);
    const overlap = second.items.filter((item) => first.items.some((seen) => seen.id === item.id));
    assert(overlap.length === 0, `${overlap.length} item(s) repeated across pages`);

    // The tail has to be mixed too: a scroll that is varied for one page and
    // then reverts is a scroll that lies about itself.
    let cursor = second.nextCursor;
    let seenIds = new Set([...first.items, ...second.items].map((item) => item.id));
    let pages = 2;
    let deepWorst = 0;
    while (cursor && pages < 6) {
      const next = await fetch(`${BASE}/feed?scope=global&limit=12&cursor=${encodeURIComponent(cursor)}`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((r) => r.json());
      assert(Array.isArray(next.items), `page ${pages + 1} returned ${JSON.stringify(next).slice(0, 120)}`);
      const repeated = next.items.filter((item) => seenIds.has(item.id));
      assert(repeated.length === 0, `${repeated.length} item(s) repeated on page ${pages + 1}`);
      for (const item of next.items) seenIds.add(item.id);
      const slugs = next.items.map((item) => (item.club && item.club.slug) || null);
      let run = 0;
      let prevSlug = null;
      for (const slug of slugs) {
        run = slug && slug === prevSlug ? run + 1 : slug ? 1 : 0;
        deepWorst = Math.max(deepWorst, run);
        prevSlug = slug;
      }
      cursor = next.nextCursor;
      pages += 1;
    }
    log(`    walked ${pages} pages, ${seenIds.size} items, deepest club run ${deepWorst}`);
    assert(deepWorst <= 2, `a club ran ${deepWorst} times in a row on a later page`);
    return `no club ran more than ${worst} in a row, ${clubs.size} clubs in the first twelve, ${pages} pages walked with no repeats and no run past ${deepWorst}`;
  });

  await check('one live card sits near the top, and only one', async () => {
    const mixer = await import('../src/worker/mixer.js').then((m) => m.default || m);
    const pool = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, kind: 'live', subjectId: null, score: 90 })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, kind: 'comedy', subjectId: `s${i}`, score: 70 })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, kind: 'art', subjectId: `t${i}`, score: 60 })),
    ];
    const ordered = mixer.order(pool);
    const inFirstThree = ordered.slice(0, 3).filter((item) => item.kind === 'live').length;
    const total = ordered.filter((item) => item.kind === 'live').length;
    assert(inFirstThree === 1, `${inFirstThree} live cards in the first three`);
    assert(total === 6, `live cards lost: ${total}`);
    assert(ordered[0].kind === 'live', `first pick is ${ordered[0].kind}`);
    return `one live card in the first three, all ${total} kept in the scroll`;
  });

  stub.close();
  app.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 500));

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
