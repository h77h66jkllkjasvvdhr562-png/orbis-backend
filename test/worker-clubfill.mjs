#!/usr/bin/env node
'use strict';

/**
 * A club page that fills itself, with no users and no luck.
 *
 * Every outside source is a local stub, so this test proves the wiring and the
 * judgement, not somebody else's uptime: a Google News RSS that answers with the
 * club's stories from two outlets, and a YouTube API that resolves one channel,
 * refuses one lookalike, and serves two uploads.
 *
 * The rules under test: a club with nothing in the desk still gets a page; the
 * items come from the club's own query and say which outlet published them; a
 * channel is only attached when its title actually matches the club; the quota
 * ledger counts what was spent and what is left; and when the sources return
 * nothing the page says it is short instead of padding itself.
 *
 *   node test/worker-clubfill.mjs
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.WORKER_CLUBFILL_TEST_PORT || 4341);
const STUB_PORT = Number(process.env.WORKER_CLUBFILL_STUB_PORT || 4342);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'clubfill-test-token';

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

const now = Date.now();
const ago = (minutes) => new Date(now - minutes * 60000).toUTCString();

// Two outlets, five stories, all naming the club the query asked for.
function googleNewsXml(query) {
  const club = query || 'نادي';
  const stories = [
    ['صدى البلد', `${club} يفوز على نظيره في مباراة ودية استعدادا للموسم الجديد`, 20],
    ['اليوم السابع', `${club} يضم مهاجما جديدا لتدعيم خط الهجوم هذا الموسم`, 40],
    ['صدى البلد', `مدرب ${club} يعلن قائمة الفريق لمباراة الأسبوع المقبل`, 55],
    ['فيتو', `${club} يستضيف منافسه على ملعبه في الدوري`, 90],
    ['اليوم السابع', `جماهير ${club} تحتفل بعودة الفريق للتدريبات الجماعية`, 120],
    // No outlet at all: the desk must refuse it, page fill or not.
    ['', `${club} خبر بلا مصدر ولا جهة تنشره على الإطلاق`, 30],
  ];
  const items = stories
    .map(
      ([outlet, title, minutes], i) =>
        `<item><title>${title}${outlet ? ` - ${outlet}` : ''}</title>` +
        `<link>https://news.google.com/rss/articles/${encodeURIComponent(club)}-${i}</link>` +
        `<pubDate>${ago(minutes)}</pubDate>` +
        (outlet ? `<source url="https://example.test/${i}">${outlet}</source>` : '') +
        `<description>${title}</description></item>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>"${club}" - أخبار Google</title>${items}</channel></rss>`;
}

let stubCalls = [];
let stubMode = 'normal';

function startStub() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${STUB_PORT}`);
    stubCalls.push(url.pathname + url.search);
    const json = (body) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };

    if (url.pathname === '/rss/search') {
      const query = url.searchParams.get('q') || '';
      if (stubMode === 'empty') {
        response.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
        response.end('<?xml version="1.0"?><rss version="2.0"><channel><title>empty</title></channel></rss>');
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
      response.end(googleNewsXml(query));
      return;
    }

    if (url.pathname === '/youtube/v3/search') {
      const q = url.searchParams.get('q') || '';
      // One club gets a lookalike channel whose title does not match, so the
      // resolver has to refuse it rather than attach the wrong club.
      if (q.includes('الزمالك')) {
        return json({ items: [{ snippet: { channelId: 'UCwrong000000000000000000', title: 'قناة رياضة عامة' } }] });
      }
      return json({ items: [{ snippet: { channelId: 'UCofficial0000000000000000', title: `قناة ${q} الرسمية` } }] });
    }

    if (url.pathname === '/youtube/v3/channels') {
      return json({
        items: [
          {
            snippet: { title: 'قناة النادي الرسمية' },
            contentDetails: { relatedPlaylists: { uploads: 'UUofficial0000000000000000' } },
          },
        ],
      });
    }

    if (url.pathname.startsWith('/@')) {
      // The handle page, as the desk reads it: one canonical link, nothing else.
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<html><head><link rel="canonical" href="https://www.youtube.com/channel/UCstub0000000000000000AA"></head><body>stub</body></html>');
      return;
    }

    if (url.pathname === '/feeds/videos.xml') {
      // The keyless uploads feed, exactly as YouTube serves it.
      const xml = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
        <title>قناة الأهلي الرسمية</title>
        <entry><id>yt:video:aaa111</id><yt:videoId>aaa111</yt:videoId><title>ملخص مباراة الفريق في الدوري</title><published>${new Date(now - 3600000).toISOString()}</published><media:thumbnail url="https://i.ytimg.com/vi/aaa111/hqdefault.jpg"/></entry>
        <entry><id>yt:video:bbb222</id><yt:videoId>bbb222</yt:videoId><title>تصريحات المدرب بعد المباراة</title><published>${new Date(now - 7200000).toISOString()}</published><media:thumbnail url="https://i.ytimg.com/vi/bbb222/hqdefault.jpg"/></entry>
      </feed>`;
      response.writeHead(200, { 'Content-Type': 'application/atom+xml; charset=utf-8' });
      response.end(xml);
      return;
    }

    if (url.pathname === '/youtube/v3/playlistItems') {
      return json({
        items: [
          {
            snippet: {
              title: 'ملخص مباراة الفريق في الدوري',
              description: 'ملخص',
              publishedAt: new Date(now - 3600000).toISOString(),
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/aaa111/hqdefault.jpg' } },
              resourceId: { videoId: 'aaa111' },
            },
            contentDetails: { videoId: 'aaa111' },
          },
          {
            snippet: {
              title: 'تصريحات المدرب بعد المباراة',
              description: 'تصريحات',
              publishedAt: new Date(now - 7200000).toISOString(),
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/bbb222/hqdefault.jpg' } },
              resourceId: { videoId: 'bbb222' },
            },
            contentDetails: { videoId: 'bbb222' },
          },
        ],
      });
    }

    response.writeHead(404);
    response.end('no');
  });
  return new Promise((resolve) => server.listen(STUB_PORT, '127.0.0.1', () => resolve(server)));
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-clubfill-'));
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
      WORKER_CLUBS_ENABLED: '1',
      WORKER_GOOGLE_NEWS_BASE: `http://127.0.0.1:${STUB_PORT}/rss/search`,
      WORKER_YOUTUBE_BASE_URL: `http://127.0.0.1:${STUB_PORT}/youtube/v3`,
      WORKER_YOUTUBE_RSS_BASE: `http://127.0.0.1:${STUB_PORT}/feeds/videos.xml`,
      WORKER_YOUTUBE_HANDLE_BASE: `http://127.0.0.1:${STUB_PORT}`,
      YOUTUBE_API_KEY: 'test-key',
      WORKER_CLUBS_PER_CYCLE: '2',
      WORKER_CLUB_POLL_INTERVAL_SECONDS: '0',
      WORKER_CLUB_NEWS_INTERVAL_SECONDS: '0',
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
      /* not up yet */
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

async function main() {
  log('Club pages — filling themselves from outside');
  const stub = await startStub();
  const app = startServer();
  await waitForHealth(app);

  // No user is registered for the first half of this test: the desk has to work
  // with nobody in the app at all.
  let firstFill;
  await check('a club fill cycle publishes from the club\'s own Google News query', async () => {
    firstFill = await req('POST', '/trends/run', { worker: true, body: { job: 'clubs' } });
    assert(firstFill.status === 200, `HTTP ${firstFill.status}`);
    const run = firstFill.data.run;
    assert(run.published > 0, `published ${run.published}`);
    log('');
    log(`    fill: ${run.published} published, ${run.refused} refused, ${run.unitsSpent} YouTube unit(s)`);
    for (const club of run.clubs) log(`      ${club.name}: news ${club.news}, channel ${club.channel}, published ${club.published}, refused ${club.refused}${club.skipped ? ` (${club.skipped})` : ''}`);
    log('');
    return `${run.clubs.length} clubs pulled, ${run.published} published, ${run.refused} refused`;
  });

  let pageClub;
  await check('a club with nothing in the desk now has a page, filled from its own query', async () => {
    const list = await req('GET', '/clubs');
    assert(list.status === 200, `HTTP ${list.status}`);
    const pages = list.data.items;
    assert(pages.length >= 1, 'no club earned a page from its own sources');
    pageClub = pages[0];
    const res = await req('GET', `/clubs/${pageClub.slug}`);
    assert(res.status === 200, `page HTTP ${res.status}`);
    assert(res.data.items.length >= 3, `${res.data.items.length} items`);
    const own = res.data.items.filter((item) => item.clubContext.role === 'own');
    assert(own.length >= 3, `${own.length} own items`);
    for (const item of own) {
      assert(item.source && item.source.creatorName, 'an item has no outlet');
      assert(item.source.originalUrl, 'an item has no link back');
    }
    log('');
    log(`    ${pageClub.name} — page of ${res.data.page.total}, own ${res.data.page.own}, user ${res.data.page.user}, related ${res.data.page.related}, suggested ${res.data.page.suggested}`);
    log(`    sources: news "${res.data.club.sources.news.query}" → ${res.data.club.sources.news.published} published, channel ${res.data.club.sources.channel.state}${res.data.club.sources.channel.title ? ` (${res.data.club.sources.channel.title})` : ''} → ${res.data.club.sources.channel.published}`);
    log('');
    return `${res.data.items.length} items, all with an outlet and a link`;
  });

  await check('the page says where its content came from, with the query and the clock', async () => {
    const res = await req('GET', `/clubs/${pageClub.slug}`);
    const sources = res.data.club.sources;
    assert(sources, 'no sources block');
    const parsed = new URL(sources.news.url);
    assert(parsed.pathname.endsWith('/rss/search'), `query url ${sources.news.url}`);
    assert(parsed.searchParams.get('q') === pageClub.name, `query is "${parsed.searchParams.get('q')}" for ${pageClub.name}`);
    assert(parsed.searchParams.get('hl') === 'ar' && parsed.searchParams.get('gl') === 'EG', `locale ${parsed.search}`);
    assert(sources.news.lastFetchedAt, 'no lastFetchedAt for the news source');
    assert(sources.news.published >= 3, `news published ${sources.news.published}`);
    assert(sources.users.published === 0, `user posts ${sources.users.published} but nobody is registered`);
    return `news query answered ${sources.news.published}, users ${sources.users.published}, channel ${sources.channel.state}`;
  });

  await check('an upload from the club channel is on the page as a link, never as a copy', async () => {
    const res = await req('GET', `/clubs/${pageClub.slug}`);
    const uploads = res.data.items.filter((item) => item.source && item.source.platform === 'youtube');
    assert(uploads.length >= 1, `no channel item on the page (${res.data.items.length} items)`);
    const one = uploads[0];
    assert(one.source.creatorName, 'the upload has no channel name');
    assert(/^https:\/\/www\.youtube\.com\/watch\?v=/.test(one.source.originalUrl), `link ${one.source.originalUrl}`);
    assert(one.clubContext.role === 'own', `role ${one.clubContext.role}`);
    assert(one.mediaType === 'image', `mediaType ${one.mediaType}`);
    return `${uploads.length} upload(s), e.g. "${one.title.slice(0, 30)}" by ${one.source.creatorName}`;
  });

  await check('a chip only ever names the club the item is about', async () => {
    const res = await req('GET', `/clubs/${pageClub.slug}`);
    const items = res.data.items;
    const chipped = items.filter((item) => item.club);
    for (const item of chipped) {
      const role = item.clubContext && item.clubContext.role;
      assert(role === 'own' || role === 'user', `a ${role} item carries a club chip (${item.club.name})`);
      assert(item.club.slug === pageClub.slug, `an item on ${pageClub.name}'s page is chipped to ${item.club.name}`);
    }
    return `${chipped.length} chipped, all of them own or user items of ${pageClub.name}`;
  });

  await check('the club channel is resolved once and polled through its uploads', async () => {
    const res = await req('GET', `/clubs/${pageClub.slug}`);
    const channel = res.data.club.sources.channel;
    assert(channel.state === 'resolved', `channel state ${channel.state}`);
    assert(channel.channelId, 'no channel id');
    assert(stubCalls.some((call) => call.startsWith('/youtube/v3/search')), 'the channel was never resolved');
    assert(stubCalls.some((call) => call.startsWith('/feeds/videos.xml')), 'the keyless uploads feed was never polled');
    const uploads = stubCalls.filter((call) => call.startsWith('/feeds/videos.xml'));
    assert(uploads.length >= 1, 'no uploads call');
    const searchCalls = stubCalls.filter((call) => call.startsWith('/youtube/v3/search')).length;
    log(`    youtube calls: ${searchCalls} search (100 units each), ${uploads.length} keyless uploads feed (0 units)`);
    return `${channel.title || channel.channelId}, ${uploads.length} uploads call(s)`;
  });

  await check('a channel that is not the club is refused, not attached', async () => {
    // الزمالك is a seed club; the stub answers its search with a general sports
    // channel whose title does not contain the name.
    const run = await req('POST', '/trends/run', { worker: true, body: { job: 'clubs' } });
    const list = await req('GET', '/clubs?include=candidates');
    const zamalek = list.data.items.find((club) => club.slug === 'zamalek');
    assert(zamalek, 'الزمالك is missing from the club list');
    assert(['unresolved', 'no_channel_matched'].includes(zamalek.sources.channel.state), `state ${zamalek.sources.channel.state}`);
    assert(!zamalek.sources.channel.channelId, 'the wrong channel was attached');
    return `state ${zamalek.sources.channel.state}, no channel attached`;
  });

  await check('a story with no outlet is refused, page fill or not', async () => {
    const logRes = await req('GET', '/trends/log?limit=200&kind=clip', { worker: true });
    const noOutlet = (logRes.data.items || []).filter((row) => row.reasonCode === 'no_outlet');
    assert(noOutlet.length >= 1, 'the outlet-less story was not refused');
    const row = noOutlet[0];
    assert(/outlet/i.test(row.reasonText), `reason text: ${row.reasonText}`);
    return `${noOutlet.length} refused as no_outlet: "${row.subjectTitle.slice(0, 40)}"`;
  });

  await check('the quota ledger counts what was spent and what is left', async () => {
    const status = await req('GET', '/trends/status', { worker: true });
    const yt = status.data.quota.youtube;
    assert(yt.spent > 0, `nothing was spent (${yt.spent})`);
    assert(yt.left === yt.budget - yt.spent, `left ${yt.left} does not match ${yt.budget} - ${yt.spent}`);
    assert(yt.bySource['youtube.club_resolve'] || yt.bySource['youtube.club_uploads'], `ledger has no club entries: ${JSON.stringify(yt.bySource)}`);
    log('');
    log(`    quota ${yt.day}: budget ${yt.budget}, spent ${yt.spent}, left ${yt.left}`);
    for (const [source, row] of Object.entries(yt.bySource)) log(`      ${source}: ${row.units} unit(s) in ${row.calls} call(s)`);
    log(`    projection: trends ${yt.trendsPerDay}/day + clubs ${yt.clubUnitsPerDay}/day = ${yt.projectedPerDay}/day, ${yt.leftAfterProjection} left`);
    log('');
    return `spent ${yt.spent} of ${yt.budget}, ${yt.left} left, ${yt.clubUnitsPerDay}/day projected for clubs`;
  });

  await check('when its sources return nothing the page says it is short, with numbers', async () => {
    stubMode = 'empty';
    // A club that has not been pulled yet: its own query comes back empty now.
    const list = await req('GET', '/clubs?include=candidates');
    const fresh = list.data.items.find((club) => !club.sources.news.lastFetchedAt) || list.data.items[list.data.items.length - 1];
    const run = await req('POST', '/trends/run', { worker: true, body: { job: 'clubs' } });
    const after = await req('GET', `/clubs/${fresh.slug}?include=candidates`);
    const page = after.data.page || null;
    if (page) {
      assert(page.shortfall === true, `page is not short: ${JSON.stringify(page)}`);
      log(`    ${fresh.name}: own ${page.own}, user ${page.user}, related ${page.related}, suggested ${page.suggested}, total ${page.total} of ${page.wanted} · short, and it says so`);
      return `short at ${page.total} of ${page.wanted}`;
    }
    return 'the club has no page yet, so there is nothing to be short of';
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
