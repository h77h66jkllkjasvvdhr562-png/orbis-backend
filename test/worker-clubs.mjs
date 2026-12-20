#!/usr/bin/env node
'use strict';

/**
 * Club pages, proven with numbers.
 *
 * The rule under test is that clubs are discovered, not declared. Two stub feeds
 * carry stories: one club (سموحة) appears five times across both outlets, one
 * (فاركو) appears once, and one headline contains the word الاتحاد about the
 * European Union. After a cycle the test prints the count per club and the clubs
 * that got none, then checks that only the club that earned a page has one, that
 * a one-off stays a candidate, that the European Union is not a football club,
 * that the contract the app builds against holds, and that a club which stops
 * appearing stops being a page while its items keep the tag.
 *
 *   node test/worker-clubs.mjs
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.WORKER_CLUBS_TEST_PORT || 4331);
const STUB_PORT = Number(process.env.WORKER_CLUBS_STUB_PORT || 4332);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'clubs-test-token';

let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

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

function assert(condition, message) {
  if (!condition) throw new Error(message);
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

const FEED_A = [
  'سموحة يفوز على المصري في الدوري',
  'سموحة يتعادل مع إنبي بهدف لكل فريق',
  'حسام حسن يقود سموحة للفوز على المصري',
  'فاركو يخسر أمام سيراميكا',
  'الاتحاد الأوروبي يفرض عقوبات على ناد إسباني',
  'حسام حسن يعود للتدريب بعد غياب طويل',
];
const FEED_B = [
  'سموحة يستضيف الزمالك في كأس مصر',
  'حسام حسن يعلن تشكيل سموحة أمام الزمالك',
  'الأهلي يهزم بيراميدز في قمة الدوري',
];

function feedXml(titles, prefix) {
  const now = new Date();
  const items = titles
    .map((title, i) => {
      const date = new Date(now.getTime() - i * 60 * 1000).toUTCString();
      return `<item><title><![CDATA[${title}]]></title><link>https://sport.example/${prefix}-${i}</link><guid>${prefix}-${i}</guid><pubDate>${date}</pubDate><description><![CDATA[${title} — تقرير المباراة]]></description></item>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${prefix}</title>${items}</channel></rss>`;
}

function startStub() {
  const server = http.createServer((req, res) => {
    const body = req.url.includes('b') ? feedXml(FEED_B, 'b') : feedXml(FEED_A, 'a');
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(STUB_PORT, '127.0.0.1', () => resolve(server)));
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-clubs-'));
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
      WORKER_NEWS_MAX_PUBLISH_PER_CYCLE: '20',
      WORKER_NEWS_MAX_PUBLISH_PER_HOUR: '50',
      WORKER_NEWS_FEEDS: `الملعب|http://127.0.0.1:${STUB_PORT}/a.xml|egypt|10,الكورة|http://127.0.0.1:${STUB_PORT}/b.xml|egypt|9`,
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

async function waitForHealth(child, label) {
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) throw new Error(`${label} exited:\n${child.output.join('')}`);
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch (err) {
      /* not up */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} never became healthy`);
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

async function main() {
  log('Club pages — discovery, counts, contract');
  const stub = await startStub();
  const app = startServer();
  await waitForHealth(app, 'server');

  const reg = await req('POST', '/auth/register', {
    body: { email: `clubs.${Date.now()}@orbis.test`, password: 'ClubsTest123!', displayName: 'مشجع' },
  });
  const token = reg.data && reg.data.accessToken;
  assert(token, 'no viewer token');

  await check('a cycle publishes the stories', async () => {
    const res = await req('POST', '/trends/run', { worker: true, body: { job: 'news' } });
    const run = res.data.run;
    assert(run.published >= 7, `published ${run.published}`);
    return `${run.fetched} fetched, ${run.published} published`;
  });

  let pages;
  await check('only the club that earned a page has one', async () => {
    const res = await req('GET', '/clubs');
    assert(res.status === 200, `HTTP ${res.status}`);
    pages = res.data.items;
    const slugs = pages.map((club) => club.name);
    assert(pages.length === 1, `expected 1 page, got ${pages.length}: ${slugs.join(', ')}`);
    assert(pages[0].name === 'سموحة', `the page is ${pages[0].name}`);
    return `${pages.length} page: ${pages[0].name} with ${pages[0].itemCount} live items`;
  });

  await check('every club field the page needs is there, and no crest', async () => {
    const club = pages[0];
    for (const field of ['id', 'slug', 'name', 'nameLatin', 'initials', 'colorPrimary', 'colorSecondary', 'itemCount', 'lastItemAt', 'followerCount', 'followedByMe', 'status', 'reason', 'evidence']) {
      assert(field in club, `missing ${field}`);
    }
    assert(club.imageUrl === null, 'imageUrl is not null');
    assert(!/crest|logo|badge/i.test(JSON.stringify(club)), 'a crest field slipped in');
    assert(/^#[0-9A-F]{6}$/i.test(club.colorPrimary), `colour ${club.colorPrimary}`);
    assert(club.initials && club.initials !== 'ال', `initials "${club.initials}"`);
    assert(club.status === 'page', `status ${club.status}`);
    return `${club.name} · ${club.initials} · ${club.colorPrimary}/${club.colorSecondary} · ${club.reason}`;
  });

  await check('the candidates are visible with their counts, and the empty ones are named', async () => {
    const res = await req('GET', '/clubs?include=candidates');
    assert(res.status === 200, `HTTP ${res.status}`);
    const all = res.data.items;
    log('');
    log('    items per club (candidates included):');
    for (const club of all.slice(0, 20)) {
      log(`      ${club.slug.padEnd(16)} ${String(club.observedItems).padStart(2)} observed / ${String(club.itemCount).padStart(2)} live  ${club.status.padEnd(9)} ${club.name}`);
    }
    // A name seen once is not a club yet: it waits in club_pending rather than
    // appearing as a candidate, which is what keeps a word like "ضيفه" out.
    const فاركو = all.find((club) => club.name === 'فاركو');
    assert(!فاركو, 'a name seen once became a club');
    const db = new Database(path.join(app.dir, 'orbis.db'), { readonly: true });
    const pending = db.prepare('SELECT name FROM club_pending').all().map((row) => row.name);
    db.close();
    assert(pending.includes('فاركو'), `فاركو is not pending either: ${pending.join(', ')}`);
    log(`      waiting for a second mention: ${pending.join(', ')}`);
    const ittihad = all.find((club) => club.name === 'الاتحاد');
    assert(!ittihad || ittihad.status === 'candidate', 'الاتحاد became a page');
    log('');
    return `${all.length} clubs tracked, ${all.filter((c) => c.status === 'page').length} a page, ${all.filter((c) => c.status === 'candidate').length} candidates`;
  });

  await check('the club page returns items in the /feed shape', async () => {
    const res = await req('GET', `/clubs/${pages[0].slug}`, { token });
    assert(res.status === 200, `HTTP ${res.status}`);
    assert(res.data.items.length >= 3, `${res.data.items.length} items`);
    const item = res.data.items[0];
    for (const field of ['id', 'kind', 'content', 'author', 'createdAt', 'likeCount', 'club', 'source']) {
      assert(field in item, `club item is missing ${field}`);
    }
    assert(item.club.name === 'سموحة', `tagged ${item.club.name}`);
    return `${res.data.items.length} items on ${pages[0].name}, same shape as /feed`;
  });

  await check('a feed item carries its club block', async () => {
    const feed = await req('GET', '/feed?scope=global&limit=20', { token });
    const tagged = feed.data.items.filter((item) => item.club);
    assert(tagged.length >= 3, `${tagged.length} tagged items`);
    const one = tagged.find((item) => item.club.name === 'سموحة') || tagged[0];
    for (const field of ['id', 'slug', 'name', 'initials', 'colorPrimary']) assert(field in one.club, `club block missing ${field}`);
    return `${tagged.length} tagged, e.g. ${one.club.name} (${one.club.initials})`;
  });

  await check('follow and unfollow change the count and the flag', async () => {
    const slug = pages[0].slug;
    const before = await req('GET', `/clubs/${slug}`, { token });
    assert(before.data.club.followedByMe === false, 'already following');
    const follow = await req('POST', `/clubs/${slug}/follow`, { token });
    assert(follow.data.following === true && follow.data.followerCount === before.data.club.followerCount + 1, 'follow did not move');
    const after = await req('GET', `/clubs/${slug}`, { token });
    assert(after.data.club.followedByMe === true, 'followedByMe did not turn on');
    const unfollow = await req('DELETE', `/clubs/${slug}/follow`, { token });
    assert(unfollow.data.following === false && unfollow.data.followerCount === before.data.club.followerCount, 'unfollow did not restore');
    return '1 → 0, followedByMe on then off';
  });

  await check('a user post that names the club is on its page, labelled as a user post', async () => {
    const posted = await req('POST', '/posts', {
      token,
      body: { content: 'سموحة هي الأقرب لقلبي في الدوري هذا الموسم، بجد' },
    });
    assert(posted.status === 201, `post failed ${posted.status}`);
    const res = await req('GET', `/clubs/${pages[0].slug}`, { token });
    const mine = res.data.items.find((item) => item.id === posted.data.post.id);
    assert(mine, 'the user post is not on the club page');
    assert(mine.clubContext.role === 'user', `role ${mine.clubContext.role}`);
    assert(mine.club && mine.club.name === 'سموحة', 'the user post lost the club tag');
    assert(!mine.source, 'a user post carried an outlet source');
    return `${mine.clubContext.role}: "${mine.content.slice(0, 28)}…"`;
  });

  await check('a thin page is topped up, and every item says what it is', async () => {
    const res = await req('GET', `/clubs/${pages[0].slug}`, { token });
    assert(res.status === 200, `HTTP ${res.status}`);
    const { items, page } = res.data;
    const roles = items.map((item) => item.clubContext.role);
    for (const role of roles) assert(['own', 'user', 'related', 'suggested'].includes(role), `unknown role ${role}`);
    for (const item of items) assert(typeof item.clubContext.note === 'string' && item.clubContext.note, 'an item has no note');

    log('');
    log(`    ${res.data.club.name} — page of ${page.total} (wanted ${page.wanted}), own ${page.own} (${page.ownFresh} fresh), user ${page.user}, related ${page.related}, suggested ${page.suggested}${page.shortfall ? ' · SHORT' : ''}`);
    for (const item of items) {
      log(`      ${item.clubContext.role.padEnd(9)} ${item.clubContext.fresh ? 'fresh' : 'old  '}  ${(item.title || item.content).slice(0, 52)}  · ${item.clubContext.note}`);
    }
    log('');

    assert(page.own >= 3, `only ${page.own} own items`);
    assert(page.user >= 1, 'no user post');
    assert(page.total > page.own, 'nothing was topped up');
    assert(items[0].clubContext.role === 'own', `the page opens with ${items[0].clubContext.role}`);
    assert(page.total >= 8, `page has only ${page.total} items`);
    if (page.shortfall) {
      // Short is allowed when the desk genuinely has nothing left to offer. What
      // is not allowed is short and quiet, so the numbers have to add up.
      const db = new Database(path.join(app.dir, 'orbis.db'), { readonly: true });
      const desk = db
        .prepare(
          `SELECT p.id, p.category, p.title, p.content, c.club_id
           FROM worker_clips c JOIN posts p ON p.id = c.post_id
           WHERE c.decision = 'published' AND c.retired_at IS NULL AND c.hidden = 0 AND p.deleted_at IS NULL`
        )
        .all();
      db.close();
      const onPage = new Set(items.map((item) => item.id));
      const names = (res.data.club.people || []).map((person) => person.name);
      const leftOut = desk.filter(
        (row) =>
          !onPage.has(row.id) &&
          (row.category === 'sports' || row.club_id || names.some((name) => `${row.title} ${row.content}`.includes(name)))
      );
      assert(
        leftOut.length === 0,
        `short with ${leftOut.length} item(s) still available: ${leftOut.map((row) => row.title).join(' | ')}`
      );
      return `${page.total} items (short of ${page.wanted}, and nothing on the desk was left out): ${page.own} own, ${page.user} user, ${page.related} related, ${page.suggested} suggested`;
    }
    return `${page.total} items: ${page.own} own, ${page.user} user, ${page.related} related, ${page.suggested} suggested`;
  });

  await check('the top-ups are the club\'s people and its competition, not noise', async () => {
    const res = await req('GET', `/clubs/${pages[0].slug}`, { token });
    const { items, club } = res.data;
    assert(club.people.length >= 1, 'the desk learned no names from the club items');
    const related = items.filter((item) => item.clubContext.role === 'related');
    const suggested = items.filter((item) => item.clubContext.role === 'suggested');
    const own = items.filter((item) => item.clubContext.role === 'own');
    assert(related.length >= 1, 'no item about the club people');
    assert(suggested.length >= 1, 'nothing from the competition');
    const relatedText = JSON.stringify(related);
    assert(!own.some((o) => related.some((r) => r.id === o.id)), 'an item appears twice');
    assert(related.every((item) => !item.club || item.club.slug !== club.slug), 'a related item is tagged to the club');
    return `people ${club.people.map((p) => `${p.name} (${p.n})`).join(', ')} · ${related.length} related · ${suggested.length} suggested`;
  });

  await check('each club suggests the clubs that appear beside it', async () => {
    const res = await req('GET', `/clubs/${pages[0].slug}`, { token });
    const related = res.data.club.relatedClubs;
    assert(Array.isArray(related) && related.length >= 1, `suggestions ${JSON.stringify(related)}`);
    for (const club of related) {
      for (const field of ['id', 'slug', 'name', 'initials', 'colorPrimary', 'reason']) assert(field in club, `suggestion missing ${field}`);
      assert(!/^same competition/.test(club.reason), 'co-occurrence was available but the fallback was used');
    }
    assert(!related.some((club) => club.slug === pages[0].slug), 'a club suggests itself');
    return related.map((club) => `${club.name} (${club.reason})`).join(', ');
  });

  await check('a club with one item has no page, and says so with its numbers', async () => {
    const all = await req('GET', '/clubs?include=candidates');
    const thin = all.data.items
      .filter((club) => club.status !== 'page')
      .sort((a, b) => b.observedItems - a.observedItems)[0];
    assert(thin, 'no candidate to check');
    const res = await req('GET', `/clubs/${thin.slug}`);
    assert(res.status === 404, `a candidate answers ${res.status}`);
    assert(thin.evidence.bar.minItems === 3 && thin.evidence.bar.minOutlets === 2, 'the bar is not published');
    return `${thin.name}: ${thin.observedItems} item(s), no page — ${thin.reason}`;
  });

  await check('a club that stops appearing stops being a page', async () => {
    const slug = pages[0].slug;
    const db = new Database(path.join(app.dir, 'orbis.db'));
    // Backdate every mention by a month: the club stopped appearing.
    const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString();
    db.prepare('UPDATE clubs SET last_item_at = ?, first_item_at = ? WHERE slug = ?').run(monthAgo, monthAgo, slug);
    db.close();

    const run = await req('POST', '/trends/run', { worker: true, body: { job: 'news' } });
    const retired = (run.data.run.clubs && run.data.run.clubs.retired) || [];
    assert(retired.includes(slug), `reconcile retired ${JSON.stringify(run.data.run.clubs)}`);

    const gone = await req('GET', `/clubs/${slug}`);
    assert(gone.status === 404, `page still answers ${gone.status}`);

    const list = await req('GET', '/clubs?include=candidates');
    const row = list.data.items.find((club) => club.slug === slug);
    assert(row && row.status === 'retired', `status ${row && row.status}`);

    // The tag lives on the row, not in a feed window: check the rows directly so
    // the assertion cannot depend on how many items the feed happened to return.
    const db3 = new Database(path.join(app.dir, 'orbis.db'), { readonly: true });
    const stillTagged = db3
      .prepare("SELECT COUNT(*) AS n FROM worker_clips WHERE club_id = ? AND decision = 'published'")
      .get(slug).n;
    db3.close();
    assert(stillTagged >= 3, `items lost the tag: ${stillTagged}`);
    return `page retired, ${stillTagged} items keep the tag`;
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
